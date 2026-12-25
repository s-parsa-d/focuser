import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { createTestDatabase } from './helpers/postgres.mjs';

const ADMIN_USER = 'admin';
const ADMIN_PASS = 'test-admin-secret-123';

async function fixture(t, options = {}) {
  const { createApp } = await import('../server.mjs');
  let app;
  t.after(() => app?.close());
  const database = options.database || await createTestDatabase(t);
  const migration = await database.runMigration();
  assert.equal(migration.code, 0, migration.stderr);
  let time = Date.parse('2026-11-27T06:30:00Z');
  app = createApp({
    pool: database.newPool(),
    now: () => time,
    adminUsername: ADMIN_USER,
    adminPassword: ADMIN_PASS,
    ...options,
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  function client() {
    let cookie = '';
    return {
      get cookie() { return cookie; },
      async request(path, body, extra = {}) {
        const response = await fetch(base + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(cookie ? { cookie } : {}),
            ...extra,
          },
          body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        });
        const setCookie = response.headers.get('set-cookie');
        if (setCookie) cookie = setCookie.split(';')[0];
        const text = await response.text();
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        return { status: response.status, data, headers: response.headers };
      },
    };
  }
  function rawGet(path) {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port, path, method: 'GET' }, res => {
        let body = '';
        res.setEncoding('utf8').on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      });
      req.on('error', reject);
      req.end();
    });
  }
  return { app, database, base, client, rawGet, advance: ms => { time += ms; } };
}

test('admin panel serves HTML on /admin, /admin/, //admin and blocks traversal', async t => {
  const f = await fixture(t);
  for (const path of ['/admin', '/admin/', '//admin', '//admin/']) {
    const res = await f.rawGet(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.match(res.body, /پنل ادمین/);
  }
  const traversal = await f.rawGet('//..%2fpackage.json');
  assert.equal(traversal.status, 404);
});

test('admin login fails closed when env credentials are not configured', async t => {
  const f = await fixture(t, { adminUsername: '', adminPassword: '' });
  const c = f.client();
  const me = await c.request('/api/admin/me');
  assert.equal(me.status, 200);
  assert.deepEqual(me.data, { configured: false, authenticated: false, username: null });
  const login = await c.request('/api/admin/login', { username: ADMIN_USER, password: ADMIN_PASS });
  assert.equal(login.status, 503);
});

test('admin authentication uses HttpOnly cookie, rejects bad credentials, isolates user cookies and enforces CSRF', async t => {
  const f = await fixture(t);
  const user = f.client();
  const reg = await user.request('/api/register', { username: 'student', password: 'strong-pass-42', groupName: 'گروه اول' });
  assert.equal(reg.status, 201);

  assert.equal((await user.request('/api/admin/overview')).status, 401);
  assert.equal((await f.client().request('/api/admin/login', { username: ADMIN_USER, password: 'wrong' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await f.client().request('/api/admin/login', { username: ADMIN_USER, password: 'wrong' })).status, 401);
  assert.equal((await f.client().request('/api/admin/login', { username: 'other', password: ADMIN_PASS })).status, 401);

  const admin = f.client();
  const ok = await admin.request('/api/admin/login', { username: ADMIN_USER, password: ADMIN_PASS });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.username, ADMIN_USER);
  assert.match(ok.headers.get('set-cookie'), /hamdars_admin_session=/);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly/);
  assert.match(ok.headers.get('set-cookie'), /SameSite=Lax/);

  const oldCookie = admin.cookie;
  assert.equal((await admin.request('/api/admin/me')).data.authenticated, true);
  assert.equal((await admin.request('/api/admin/logout', {})).status, 200);
  assert.equal((await f.client().request('/api/admin/me', undefined, { cookie: oldCookie })).data.authenticated, false);
});

test('admin login is rate limited independently from regular login', async t => {
  const f = await fixture(t);
  const c = f.client();
  let last;
  for (let i = 0; i < 21; i++) last = await c.request('/api/admin/login', { username: ADMIN_USER, password: 'wrong' });
  assert.equal(last.status, 429);
  const reg = await f.client().request('/api/register', { username: 'still_ok', password: 'strong-pass-42' });
  assert.equal(reg.status, 201);
});

test('admin can inspect stats, manage users, sessions and groups without leaking password hashes', async t => {
  const f = await fixture(t);
  const owner = f.client();
  const ownerReg = await owner.request('/api/register', { username: 'owner', name: 'سرگروه', password: 'strong-pass-42', groupName: 'تیم تمرکز' });
  const ownerId = ownerReg.data.user.id;
  const inviteCode = (await owner.request('/api/dashboard')).data.group.inviteCode;

  const member = f.client();
  const memberReg = await member.request('/api/register', { username: 'member', name: 'عضو', password: 'strong-pass-42', inviteCode });
  const memberId = memberReg.data.user.id;

  const solo = f.client();
  const soloReg = await solo.request('/api/register', { username: 'solo', name: 'تنها', password: 'strong-pass-42', groupName: 'گروه تنها' });
  const soloId = soloReg.data.user.id;

  await owner.request('/api/study/start', {});
  f.advance(180_000);

  const admin = f.client();
  assert.equal((await admin.request('/api/admin/login', { username: ADMIN_USER, password: ADMIN_PASS })).status, 200);

  const overview = (await admin.request('/api/admin/overview')).data;
  assert.equal(overview.totalUsers, 3);
  assert.equal(overview.totalGroups, 2);
  assert.equal(overview.activeStudies, 1);
  assert.equal(overview.todaySeconds, 180);
  assert.equal(overview.daily.length, 7);

  const usersRes = (await admin.request('/api/admin/users')).data.users;
  assert.equal(usersRes.length, 3);
  assert.equal(JSON.stringify(usersRes).includes('scrypt:'), false);
  assert.equal((await admin.request('/api/admin/users?q=member')).data.users.length, 1);

  const groupsRes = (await admin.request('/api/admin/groups?q=تیم')).data.groups;
  assert.equal(groupsRes.length, 1);
  const teamId = groupsRes[0].id;
  assert.equal(groupsRes[0].memberCount, 2);

  // Active session filter & stop study
  const activeSessions = (await admin.request('/api/admin/sessions?active=1')).data.sessions;
  assert.equal(activeSessions.length, 1);
  const stopRes = await admin.request('/api/admin/study/stop', { userId: ownerId });
  assert.equal(stopRes.data.stopped, true);
  assert.equal((await admin.request('/api/admin/sessions?active=1')).data.sessions.length, 0);

  // Delete session
  const delSession = await admin.request('/api/admin/sessions/delete', { sessionId: activeSessions[0].id });
  assert.equal(delSession.status, 200);
  assert.equal((await admin.request('/api/admin/sessions')).data.sessions.length, 0);

  // Rotate invite code
  const rotated = await admin.request('/api/admin/groups/rotate-invite', { groupId: teamId });
  assert.equal(rotated.status, 200);
  assert.match(rotated.data.inviteCode, /^[A-Z0-9]{8}$/);
  assert.notEqual(rotated.data.inviteCode, inviteCode);

  // Reset password revokes existing sessions and allows new password
  const oldMemberCookie = member.cookie;
  const reset = await admin.request('/api/admin/users/reset-password', { userId: memberId, password: 'new-strong-password' });
  assert.equal(reset.status, 200);
  assert.equal((await f.client().request('/api/me', undefined, { cookie: oldMemberCookie })).data.user, null);
  assert.equal((await member.request('/api/login', { username: 'member', password: 'new-strong-password' })).status, 200);

  // Revoke sessions
  const revoke = await admin.request('/api/admin/users/revoke-sessions', { userId: memberId });
  assert.equal(revoke.data.revoked, 1);
  assert.equal((await member.request('/api/me')).data.user, null);

  // Delete owner transfers ownership to member
  const delOwner = await admin.request('/api/admin/users/delete', { userId: ownerId });
  assert.equal(delOwner.status, 200);
  assert.equal(delOwner.data.groupDeleted, false);
  assert.equal(delOwner.data.newOwnerId, memberId);

  // Delete sole member deletes their group too
  const delSolo = await admin.request('/api/admin/users/delete', { userId: soloId });
  assert.equal(delSolo.status, 200);
  assert.equal(delSolo.data.groupDeleted, true);
  assert.equal((await admin.request('/api/admin/groups')).data.groups.length, 1);

  // Delete remaining group cascades member
  const delGroup = await admin.request('/api/admin/groups/delete', { groupId: teamId });
  assert.equal(delGroup.status, 200);
  assert.equal((await admin.request('/api/admin/overview')).data.totalUsers, 0);
  assert.equal((await admin.request('/api/admin/overview')).data.totalGroups, 0);
});
