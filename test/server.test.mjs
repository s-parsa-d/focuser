import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createTestDatabase } from './helpers/postgres.mjs';

async function fixture(t, options = {}) {
  const { createApp } = await import('../server.mjs');
  let app;
  t.after(() => app?.close());
  const database = options.database || await createTestDatabase(t);
  const migration = await database.runMigration();
  assert.equal(migration.code, 0, migration.stderr);
  let time = Date.parse('2026-11-27T06:30:00Z');
  app = createApp({ pool: database.newPool(), now: () => time, ...options });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  function client() {
    let cookie = '';
    return {
      get cookie() { return cookie; },
      async request(path, body, extra = {}) {
        const response = await fetch(base + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), ...extra },
          body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        });
        const setCookie = response.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        return { status: response.status, data: await response.json(), headers: response.headers };
      },
      register(username, extras = {}) {
        return this.request('/api/register', { username, password: 'strong-pass-42', ...extras });
      },
    };
  }
  return { app, database, base, client, advance: ms => { time += ms; }, setTime: ms => { time = ms; } };
}

test('dashboard requires authentication and registration produces a private group and secure session', async t => {
  const f = await fixture(t);
  const c = f.client();
  assert.equal((await c.request('/api/dashboard')).status, 401);
  assert.equal((await c.request('/api/me')).data.user, null);
  const result = await c.register('student', { name: 'دوست من', groupName: 'باشگاه تمرکز' });
  assert.equal(result.status, 201);
  assert.equal(result.data.user.username, 'student');
  assert.match(result.headers.get('set-cookie'), /HttpOnly/);
  assert.match(result.headers.get('set-cookie'), /SameSite=Lax/);
  const board = (await c.request('/api/dashboard')).data;
  assert.equal(board.group.name, 'باشگاه تمرکز');
  assert.equal(board.members.length, 1);
  assert.equal(board.members[0].name, 'دوست من');
  assert.equal(board.stats.totalSeconds, 0);
  assert.equal(board.daily.length, 7);
  const stored = (await f.app.pool.query('SELECT password_hash FROM users')).rows[0].password_hash;
  assert.notEqual(stored, 'strong-pass-42');
  assert.match(stored, /^scrypt:/);
  assert.equal(JSON.stringify(board).includes(stored), false);
});

test('login is case insensitive, rejects incorrect passwords and logout invalidates the old token', async t => {
  const f = await fixture(t);
  const c = f.client();
  await c.register('Student');
  const oldCookie = c.cookie;
  assert.equal((await c.request('/api/logout', {})).status, 200);
  assert.equal((await c.request('/api/me', undefined, { cookie: oldCookie })).data.user, null);
  assert.equal((await c.request('/api/login', { username: 'student', password: 'wrong-password' })).status, 401);
  assert.equal((await c.request('/api/login', { username: 'STUDENT', password: 'strong-pass-42' })).status, 200);
  assert.equal((await c.request('/api/me')).data.user.username, 'student');
});

test('joining by invitation exposes only that private group', async t => {
  const f = await fixture(t);
  const owner = f.client();
  await owner.register('owner');
  const inviteCode = (await owner.request('/api/dashboard')).data.group.inviteCode;
  const friend = f.client();
  assert.equal((await friend.register('friend', { inviteCode: inviteCode.toLowerCase() })).status, 201);
  const outsider = f.client();
  await outsider.register('outsider');
  assert.equal((await owner.request('/api/dashboard')).data.members.length, 2);
  assert.equal((await outsider.request('/api/dashboard')).data.members.length, 1);
  assert.equal((await friend.request('/api/dashboard')).data.group.inviteCode, inviteCode);
});

test('invalid registration and invitation never leave partial accounts or groups', async t => {
  const f = await fixture(t);
  const c = f.client();
  for (const extras of [{ username: 'a' }, { username: '../a' }, { password: 'short' }, { username: 42 }, { name: ['bad'] }, { groupName: 'a'.repeat(61) }, { inviteCode: 'NOPE0000' }]) {
    const result = await c.register('student', extras);
    assert.ok([400, 404].includes(result.status), JSON.stringify(result));
  }
  assert.equal((await f.app.pool.query('SELECT count(*)::integer AS n FROM users')).rows[0].n, 0);
  assert.equal((await f.app.pool.query('SELECT count(*)::integer AS n FROM groups')).rows[0].n, 0);
  await c.register('student');
  assert.equal((await f.client().register('STUDENT')).status, 409);
  assert.equal((await f.app.pool.query('SELECT count(*)::integer AS n FROM groups')).rows[0].n, 1);
});

test('start and stop are idempotent and live durations contribute once to personal and group totals', async t => {
  const f = await fixture(t);
  const c = f.client();
  await c.register('student');
  const starts = await Promise.all(Array.from({ length: 10 }, () => c.request('/api/study/start', {})));
  assert.deepEqual(starts.map(result => result.status), Array(10).fill(200));
  f.advance(125000);
  let board = (await c.request('/api/dashboard')).data;
  assert.equal(board.members[0].studying, true);
  assert.equal(board.personal.todaySeconds, 125);
  assert.equal(board.stats.totalSeconds, 125);
  assert.equal(board.stats.activeCount, 1);
  await c.request('/api/study/stop', {});
  await c.request('/api/study/stop', {});
  f.advance(60000);
  board = (await c.request('/api/dashboard')).data;
  assert.equal(board.personal.totalSeconds, 125);
  assert.equal(board.personal.sessionCount, 1);
  assert.equal(board.members[0].studying, false);
  assert.equal(board.recent[0].seconds, 125);
  assert.equal((await f.app.pool.query('SELECT count(*)::integer AS n FROM study_sessions')).rows[0].n, 1);
});

test('group totals aggregate friends without exposing other groups', async t => {
  const f = await fixture(t);
  const a = f.client();
  await a.register('first');
  const code = (await a.request('/api/dashboard')).data.group.inviteCode;
  const b = f.client();
  await b.register('second', { inviteCode: code });
  const other = f.client();
  await other.register('other');
  await a.request('/api/study/start', {});
  await b.request('/api/study/start', {});
  await other.request('/api/study/start', {});
  f.advance(90000);
  const board = (await a.request('/api/dashboard')).data;
  assert.equal(board.personal.totalSeconds, 90);
  assert.equal(board.stats.totalSeconds, 180);
  assert.equal(board.stats.activeCount, 2);
  assert.equal(board.members.length, 2);
});

test('sessions crossing Tehran midnight split correctly and Saturday begins a new week', async t => {
  const f = await fixture(t);
  f.setTime(Date.parse('2026-11-27T20:29:00Z'));
  const c = f.client();
  await c.register('student');
  await c.request('/api/study/start', {});
  f.advance(120000);
  const board = (await c.request('/api/dashboard')).data;
  assert.equal(board.personal.totalSeconds, 120);
  assert.equal(board.personal.todaySeconds, 60);
  assert.equal(board.personal.weekSeconds, 60);
  assert.equal(board.daily[5].seconds, 60);
  assert.equal(board.daily[6].seconds, 60);
  assert.equal(board.daily[6].date, '2026-11-28');
});

test('forgotten study sessions stop automatically at 24 hours', async t => {
  const f = await fixture(t);
  const c = f.client();
  await c.register('student');
  await c.request('/api/study/start', {});
  f.advance(25 * 3600000);
  const board = (await c.request('/api/dashboard')).data;
  assert.equal(board.personal.totalSeconds, 86400);
  assert.equal(board.members[0].studying, false);
  await c.request('/api/study/start', {});
  f.advance(10000);
  assert.equal((await c.request('/api/dashboard')).data.personal.totalSeconds, 86410);
});

test('expired authentication is rejected and cookies can use Secure', async t => {
  const f = await fixture(t, { secureCookies: true });
  const c = f.client();
  const result = await c.register('student');
  assert.match(result.headers.get('set-cookie'), /; Secure/);
  f.advance(31 * 86400000);
  assert.equal((await c.request('/api/dashboard')).status, 401);
});

test('rejects cross-origin writes, malformed JSON, non-object payloads and oversized input', async t => {
  const f = await fixture(t);
  const c = f.client();
  assert.equal((await c.request('/api/register', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await c.request('/api/register', {}, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await c.request('/api/register', '{')).status, 400);
  assert.equal((await c.request('/api/register', 'null')).status, 400);
  assert.equal((await c.request('/api/register', '[]')).status, 400);
  assert.equal((await c.request('/api/register', { username: 'a'.repeat(10000) })).status, 413);
  assert.equal((await c.request('/api/register', {}, { 'content-type': 'text/plain' })).status, 415);
});

test('repeated login failures are rate limited', async t => {
  const f = await fixture(t);
  const c = f.client();
  let result;
  for (let i = 0; i < 21; i++) result = await c.request('/api/login', { username: 'missing', password: 'wrong-password' });
  assert.equal(result.status, 429);
  assert.ok(Number(result.headers.get('retry-after')) > 0);
});

test('Persian credentials survive UTF-8 characters split across request chunks', async t => {
  const f = await fixture(t);
  const payload = Buffer.from(JSON.stringify({ username: 'persian', password: 'رمزعبورفارسی', name: 'دوست' }));
  const split = payload.indexOf(Buffer.from('ر')) + 1;
  const response = await new Promise((resolveResponse, reject) => {
    const req = httpRequest(f.base + '/api/register', { method: 'POST', headers: { 'content-type': 'application/json' } }, res => {
      res.resume();
      res.on('end', () => resolveResponse(res.statusCode));
    });
    req.on('error', reject);
    req.write(payload.subarray(0, split));
    delay(20).then(() => req.end(payload.subarray(split)), reject);
  });
  assert.equal(response, 201);
  const login = await f.client().request('/api/login', { username: 'persian', password: 'رمزعبورفارسی' });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.name, 'دوست');
});

test('supplied empty invitation never silently creates a group', async t => {
  const f = await fixture(t);
  for (const inviteCode of ['', '   ']) {
    assert.equal((await f.client().register('student', { inviteCode })).status, 400);
  }
  assert.equal((await f.app.pool.query('SELECT count(*)::integer AS n FROM users')).rows[0].n, 0);
  assert.equal((await f.app.pool.query('SELECT count(*)::integer AS n FROM groups')).rows[0].n, 0);
});

test('trusted loopback proxy separates rate limits while untrusted headers cannot bypass them', async t => {
  const f = await fixture(t, { trustProxy: true });
  const c = f.client();
  for (let i = 0; i < 21; i++) await c.request('/api/login', { username: 'missing', password: 'wrong-password' }, { 'x-forwarded-for': '192.0.2.1' });
  assert.equal((await c.register('friend', {})).status, 201);
  assert.equal((await c.request('/api/login', { username: 'missing', password: 'wrong-password' }, { 'x-forwarded-for': '192.0.2.1' })).status, 429);
  const untrusted = await fixture(t);
  for (let i = 0; i < 21; i++) {
    const result = await untrusted.client().request('/api/login', { username: 'missing', password: 'wrong-password' }, { 'x-forwarded-for': `192.0.2.${i + 1}` });
    if (i === 20) assert.equal(result.status, 429);
  }
});

test('streak goals require authentication, enforce leadership and keep personal targets private', async t => {
  const f = await fixture(t);
  const owner = f.client();
  const registration = await owner.register('leader');
  let board = (await owner.request('/api/dashboard')).data;
  assert.equal(board.group.ownerId, registration.data.user.id);
  assert.equal(board.streaks.personal.enabled, false);
  assert.equal(board.streaks.group.enabled, false);
  const member = f.client();
  const joined = await member.register('member', { inviteCode: board.group.inviteCode });
  assert.equal((await f.client().request('/api/streak/personal', { minutes: 60 })).status, 401);
  assert.equal((await member.request('/api/streak/group', { minutes: 60 })).status, 403);
  assert.equal((await owner.request('/api/streak/group', { minutes: 60 })).status, 200);
  assert.equal((await member.request('/api/streak/personal', { minutes: 120, userId: registration.data.user.id })).status, 200);
  board = (await owner.request('/api/dashboard')).data;
  assert.equal(board.streaks.personal.enabled, false);
  assert.equal(board.streaks.group.goalMinutes, 60);
  const memberBoard = (await member.request('/api/dashboard')).data;
  assert.equal(memberBoard.user.id, joined.data.user.id);
  assert.equal(memberBoard.streaks.personal.goalMinutes, 120);
  for (const minutes of [0, -1, 1441, 1.5, '60', null]) {
    assert.equal((await owner.request('/api/streak/group', { minutes })).status, 400);
    assert.equal((await owner.request('/api/streak/personal', { minutes })).status, 400);
  }
});

test('personal streaks count live targets once, retain yesterday until midnight and break after a missed day', async t => {
  const f = await fixture(t);
  const c = f.client();
  await c.register('student');
  await c.request('/api/streak/personal', { minutes: 60 });
  for (let day = 0; day < 2; day++) {
    f.setTime(Date.parse(`2026-11-${27 + day}T06:30:00Z`));
    await c.request('/api/study/start', {});
    f.advance(3599000);
    let streak = (await c.request('/api/dashboard')).data.streaks.personal;
    assert.equal(streak.todayComplete, false);
    assert.equal(streak.current, day);
    f.advance(1000);
    streak = (await c.request('/api/dashboard')).data.streaks.personal;
    assert.equal(streak.todayComplete, true);
    assert.equal(streak.current, day + 1);
    assert.equal(streak.best, day + 1);
    assert.equal((await c.request('/api/dashboard')).data.streaks.personal.current, day + 1);
    await c.request('/api/study/stop', {});
  }
  f.setTime(Date.parse('2026-11-29T06:30:00Z'));
  assert.equal((await c.request('/api/dashboard')).data.streaks.personal.current, 2);
  f.setTime(Date.parse('2026-11-30T06:30:00Z'));
  const streak = (await c.request('/api/dashboard')).data.streaks.personal;
  assert.equal(streak.current, 0);
  assert.equal(streak.best, 2);
});

test('group streak needs every member and remains independent of personal targets', async t => {
  const f = await fixture(t);
  const owner = f.client();
  const registered = await owner.register('leader');
  const group = (await owner.request('/api/dashboard')).data.group;
  const friend = f.client();
  const joined = await friend.register('friend', { inviteCode: group.inviteCode });
  await owner.request('/api/streak/group', { minutes: 60 });
  await owner.request('/api/streak/personal', { minutes: 120 });
  const start = Date.parse('2026-11-27T03:30:00Z');
  await f.app.pool.query('INSERT INTO study_sessions(user_id,started_at,ended_at) VALUES($1,$2,$3)', [registered.data.user.id, start, start + 7200000]);
  let board = (await owner.request('/api/dashboard')).data;
  assert.equal(board.streaks.personal.current, 1);
  assert.equal(board.streaks.group.current, 0);
  assert.equal(board.streaks.group.completedMembers, 1);
  assert.equal(board.streaks.group.totalMembers, 2);
  await f.app.pool.query('INSERT INTO study_sessions(user_id,started_at,ended_at) VALUES($1,$2,$3)', [joined.data.user.id, start, start + 3600000]);
  board = (await owner.request('/api/dashboard')).data;
  assert.equal(board.streaks.group.current, 1);
  assert.equal(board.streaks.group.todayComplete, true);
  const late = f.client();
  await late.register('late', { inviteCode: group.inviteCode });
  assert.equal((await owner.request('/api/dashboard')).data.streaks.group.current, 1);
  assert.equal((await owner.request('/api/dashboard')).data.streaks.group.totalMembers, 2);
  f.advance(86400000);
  assert.equal((await owner.request('/api/dashboard')).data.streaks.group.totalMembers, 3);
});

test('goal changes take effect tomorrow and never rewrite earned days', async t => {
  const f = await fixture(t);
  const c = f.client();
  await c.register('student');
  for (const kind of ['personal', 'group']) {
    assert.equal((await c.request(`/api/streak/${kind}`, { minutes: 60 })).data.effectiveDate, '2026-11-27');
  }
  await c.request('/api/study/start', {});
  f.advance(3600000);
  await c.request('/api/study/stop', {});
  for (const kind of ['personal', 'group']) {
    assert.equal((await c.request(`/api/streak/${kind}`, { minutes: 120 })).data.effectiveDate, '2026-11-28');
    let streak = (await c.request('/api/dashboard')).data.streaks[kind];
    assert.equal(streak.goalMinutes, 60);
    assert.equal(streak.pendingGoalMinutes, 120);
    assert.equal(streak.current, 1);
    await c.request(`/api/streak/${kind}`, { minutes: 60 });
    assert.equal((await c.request('/api/dashboard')).data.streaks[kind].pendingGoalMinutes, null);
    await c.request(`/api/streak/${kind}`, { minutes: 120 });
  }
  f.advance(86400000);
  for (const kind of ['personal', 'group']) {
    const streak = (await c.request('/api/dashboard')).data.streaks[kind];
    assert.equal(streak.goalMinutes, 120);
    assert.equal(streak.pendingGoalMinutes, null);
    assert.equal(streak.current, 1);
    assert.equal(streak.best, 1);
  }
});

test('streaks split active study at Tehran midnight', async t => {
  const f = await fixture(t);
  f.setTime(Date.parse('2026-11-27T20:29:00Z'));
  const c = f.client();
  await c.register('student');
  await c.request('/api/streak/personal', { minutes: 1 });
  await c.request('/api/study/start', {});
  f.advance(120000);
  const streak = (await c.request('/api/dashboard')).data.streaks.personal;
  assert.equal(streak.todaySeconds, 60);
  assert.equal(streak.current, 2);
  assert.equal(streak.best, 2);
});

test('database survives a server restart including active study and authentication', async t => {
  const first = await fixture(t);
  const c = first.client();
  await c.register('student');
  await c.request('/api/streak/personal', { minutes: 1 });
  await c.request('/api/streak/group', { minutes: 1 });
  await c.request('/api/streak/personal', { minutes: 120 });
  await c.request('/api/streak/group', { minutes: 60 });
  await c.request('/api/study/start', {});
  const cookie = c.cookie;
  await first.app.close();
  const second = await fixture(t, { database: first.database });
  second.advance(60000);
  const board = await second.client().request('/api/dashboard', undefined, { cookie });
  assert.equal(board.status, 200);
  assert.equal(board.data.members[0].studying, true);
  assert.equal(board.data.personal.totalSeconds, 60);
  assert.equal(board.data.group.ownerId, board.data.user.id);
  for (const [kind, pending] of [['personal', 120], ['group', 60]]) {
    const streak = board.data.streaks[kind];
    assert.equal(streak.goalMinutes, 1);
    assert.equal(streak.pendingGoalMinutes, pending);
    assert.equal(streak.current, 1);
    assert.equal(streak.todayComplete, true);
  }
});

test('concurrent duplicate registration rolls back the losing group', async t => {
  const f = await fixture(t);
  const results = await Promise.all([f.client().register('racer'), f.client().register('RACER')]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  const { rows: [counts] } = await f.app.pool.query(`SELECT
    (SELECT count(*)::integer FROM users) AS users,
    (SELECT count(*)::integer FROM groups) AS groups`);
  assert.deepEqual(counts, { users: 1, groups: 1 });
});

test('health check reports PostgreSQL readiness', async t => {
  const f = await fixture(t);
  const result = await f.client().request('/api/health');
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { ok: true });
});

test('health check returns 503 after PostgreSQL becomes unavailable', async t => {
  const f = await fixture(t);
  await f.app.pool.end();
  const result = await f.client().request('/api/health');
  assert.equal(result.status, 503);
  assert.deepEqual(result.data, { ok: false });
});

test('malformed percent-encoded paths return 400 instead of 500', async t => {
  const f = await fixture(t);
  const response = await fetch(`${f.base}/%E0%A4%A`);
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(typeof body.error, 'string');
});

test('database migration failure prevents listening', async t => {
  const { startApp } = await import('../server.mjs');
  const database = await createTestDatabase(t);
  // A table incompatible with the migration makes actual DDL fail.
  await database.pool.query('CREATE TABLE groups (wrong_column text)');
  await assert.rejects(startApp({ pool: database.newPool(), host: '127.0.0.1', port: 0 }), /groups/);
});
