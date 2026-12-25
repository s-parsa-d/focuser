import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase } from './helpers/postgres.mjs';

const passwordHash = `scrypt:${'0'.repeat(32)}:${'0'.repeat(128)}`;

async function migrated(t) {
  const database = await createTestDatabase(t);
  const result = await database.runMigration();
  assert.equal(result.code, 0, result.stderr || result.stdout);
  return database;
}

async function createOwner(pool, { username = 'owner', inviteCode = 'A1B2C3D4' } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [reserved] } = await client.query("SELECT nextval(pg_get_serial_sequence('users','id')) AS id");
    const ownerId = Number(reserved.id);
    const { rows: [group] } = await client.query(
      'INSERT INTO groups(name,invite_code,created_at,owner_id) VALUES($1,$2,$3,$4) RETURNING id',
      ['Study group', inviteCode, 1_800_000_000_000, ownerId],
    );
    await client.query(
      'INSERT INTO users(id,username,name,password_hash,group_id,created_at) VALUES($1,$2,$3,$4,$5,$6)',
      [ownerId, username, username, passwordHash, group.id, 1_800_000_000_000],
    );
    await client.query('COMMIT');
    return { ownerId, groupId: group.id };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

test('migrations are repeatable and serialize concurrent runners', async t => {
  const database = await createTestDatabase(t);
  const results = await Promise.all([database.runMigration(), database.runMigration()]);
  assert.deepEqual(results.map(result => result.code), [0, 0], results.map(result => result.stderr).join('\n'));
  const { rows } = await database.pool.query('SELECT name FROM schema_migrations ORDER BY name');
  assert.deepEqual(rows.map(row => row.name), ['001_initial.sql', '002_admin_sessions.sql']);
});

test('usernames and invite codes are unique', async t => {
  const { pool } = await migrated(t);
  const { ownerId, groupId } = await createOwner(pool);
  await assert.rejects(
    pool.query('INSERT INTO users(username,name,password_hash,group_id,created_at) VALUES($1,$2,$3,$4,$5)', ['owner', 'Other', passwordHash, groupId, 2]),
    error => error.code === '23505',
  );
  await assert.rejects(
    pool.query('INSERT INTO groups(name,invite_code,created_at,owner_id) VALUES($1,$2,$3,$4)', ['Other', 'A1B2C3D4', 2, ownerId]),
    error => error.code === '23505',
  );
});

test('group owners must belong to their group', async t => {
  const { pool } = await migrated(t);
  const { ownerId } = await createOwner(pool, { inviteCode: 'A1B2C3D4' });
  await assert.rejects((async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [group] } = await client.query(
        'INSERT INTO groups(name,invite_code,created_at,owner_id) VALUES($1,$2,$3,$4) RETURNING id',
        ['Wrong owner', 'B1B2C3D4', 2, ownerId],
      );
      const { rows: [user] } = await client.query(
        'INSERT INTO users(username,name,password_hash,group_id,created_at) VALUES($1,$2,$3,$4,$5) RETURNING id',
        ['member', 'Member', passwordHash, group.id, 2],
      );
      await client.query('COMMIT');
      return user.id;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  })(), error => error.code === '23503');
});

test('study sessions enforce one active row and the 24-hour bound', async t => {
  const { pool } = await migrated(t);
  const { ownerId } = await createOwner(pool);
  const day = 86_400_000;
  await pool.query('INSERT INTO study_sessions(user_id,started_at,ended_at) VALUES($1,$2,$3)', [ownerId, 1_800_000_000_000, 1_800_000_000_000 + day]);
  await pool.query('INSERT INTO study_sessions(user_id,started_at) VALUES($1,$2)', [ownerId, 1_800_000_000_000 + day + 1]);
  await assert.rejects(
    pool.query('INSERT INTO study_sessions(user_id,started_at) VALUES($1,$2)', [ownerId, 1_800_000_000_000 + day + 2]),
    error => error.code === '23505',
  );
  await assert.rejects(
    pool.query('INSERT INTO study_sessions(user_id,started_at,ended_at) VALUES($1,$2,$3)', [ownerId, 1_800_000_000_000 + 2 * day + 1, 1_800_000_000_000 + 3 * day + 2]),
    error => error.code === '23514',
  );
  await assert.rejects(
    pool.query('INSERT INTO study_sessions(user_id,started_at,ended_at) VALUES($1,$2,$3)', [ownerId, 1_800_000_000_000 + 3 * day + 1, 1_800_000_000_000 + 3 * day]),
    error => error.code === '23514',
  );
});

test('goal constraints enforce the inclusive minute range', async t => {
  const { pool } = await migrated(t);
  const { ownerId, groupId } = await createOwner(pool);
  const today = 1_799_971_200_000;
  for (const minutes of [1, 1440]) {
    await pool.query('INSERT INTO personal_streak_goals(user_id,effective_day,minutes) VALUES($1,$2,$3)', [ownerId, today + (minutes === 1 ? 0 : 86_400_000), minutes]);
  }
  await assert.rejects(
    pool.query('INSERT INTO personal_streak_goals(user_id,effective_day,minutes) VALUES($1,$2,$3)', [ownerId, today, 60]),
    error => error.code === '23505',
  );
  await assert.rejects(
    pool.query('INSERT INTO personal_streak_goals(user_id,effective_day,minutes) VALUES($1,$2,$3)', [ownerId, today + 1, 60]),
    error => error.code === '23514',
  );
  for (const [index, minutes] of [0, 1441].entries()) {
    await assert.rejects(
      pool.query('INSERT INTO personal_streak_goals(user_id,effective_day,minutes) VALUES($1,$2,$3)', [ownerId, today + (index + 2) * 86_400_000, minutes]),
      error => error.code === '23514',
    );
  }
  await pool.query('INSERT INTO group_streak_goals(group_id,effective_day,minutes,member_limit) VALUES($1,$2,$3,$4)', [groupId, today, 1, ownerId]);
  await assert.rejects(
    pool.query('INSERT INTO group_streak_goals(group_id,effective_day,minutes,member_limit) VALUES($1,$2,$3,$4)', [groupId, today + 86_400_000, 1, 0]),
    error => error.code === '23514',
  );
});

test('dependent rows cascade only where specified', async t => {
  const { pool } = await migrated(t);
  const { ownerId, groupId } = await createOwner(pool);
  const { rows: [member] } = await pool.query(
    'INSERT INTO users(username,name,password_hash,group_id,created_at) VALUES($1,$2,$3,$4,$5) RETURNING id',
    ['member', 'Member', passwordHash, groupId, 2],
  );
  await pool.query('INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)', ['a'.repeat(64), member.id, 2_000_000_000_000]);
  await pool.query('INSERT INTO study_sessions(user_id,started_at,ended_at) VALUES($1,$2,$3)', [member.id, 1_800_000_000_000, 1_800_000_000_001]);
  await pool.query('INSERT INTO personal_streak_goals(user_id,effective_day,minutes) VALUES($1,$2,$3)', [member.id, 1_799_971_200_000, 60]);
  await pool.query('INSERT INTO group_streak_goals(group_id,effective_day,minutes,member_limit) VALUES($1,$2,$3,$4)', [groupId, 1_799_971_200_000, 60, ownerId]);
  await pool.query('DELETE FROM users WHERE id=$1', [member.id]);
  const { rows: [counts] } = await pool.query(`
    SELECT
      (SELECT count(*)::integer FROM auth_sessions WHERE user_id=$1) AS auth,
      (SELECT count(*)::integer FROM study_sessions WHERE user_id=$1) AS studies,
      (SELECT count(*)::integer FROM personal_streak_goals WHERE user_id=$1) AS personal,
      (SELECT count(*)::integer FROM groups WHERE id=$2) AS groups,
      (SELECT count(*)::integer FROM group_streak_goals WHERE group_id=$2) AS group_goals
  `, [member.id, groupId]);
  assert.deepEqual(counts, { auth: 0, studies: 0, personal: 0, groups: 1, group_goals: 1 });
});
