import { createServer } from 'node:http';
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import { statSync, createReadStream } from 'node:fs';
import { dirname, resolve, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPool } from './lib/database.mjs';
import { migrate } from './scripts/migrate.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const derive = promisify(scrypt);
const DAY = 86_400_000;
const SESSION_LIFETIME = 30 * DAY;
const ADMIN_SESSION_LIFETIME = 12 * 3_600_000;
const digest = value => createHash('sha256').update(value).digest('hex');
const rawDigest = value => createHash('sha256').update(value).digest();
const publicUser = user => ({ id: user.id, username: user.username, name: user.name, groupId: user.group_id });

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const key = await derive(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt}:${key.toString('hex')}`;
}

async function passwordMatches(password, stored) {
  const actual = await hashPassword(password, stored.split(':')[1]);
  return timingSafeEqual(Buffer.from(actual), Buffer.from(stored));
}

function text(value, fallback, max, label) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new HttpError(400, `${label} معتبر نیست.`);
  }
  return value.trim();
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'درخواست باید با قالب JSON ارسال شود.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw new HttpError(413, 'حجم درخواست بیش از حد مجاز است.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new HttpError(400, 'اطلاعات ارسالی معتبر نیست.'); }
}

function positiveId(value, label = 'شناسه') {
  if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new HttpError(400, `${label} معتبر نیست.`);
  }
  return value;
}

function calendar(timeZone) {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const label = new Intl.DateTimeFormat('fa-IR', { timeZone: 'UTC', weekday: 'short' });
  function parts(ms) {
    return Object.fromEntries(format.formatToParts(new Date(ms)).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
  }
  function localDate(ms) {
    const p = parts(ms);
    return Date.UTC(p.year, p.month - 1, p.day);
  }
  function midnight(local) {
    let utc = local;
    for (let i = 0; i < 4; i++) {
      const p = parts(utc);
      const observed = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
      const next = utc + local - observed;
      if (next === utc) break;
      utc = next;
    }
    return utc;
  }
  return {
    localDate, midnight,
    windows(now) {
      const day = localDate(now);
      const saturdayOffset = (new Date(day).getUTCDay() + 1) % 7;
      return {
        today: midnight(day), week: midnight(day - saturdayOffset * DAY),
        days: Array.from({ length: 7 }, (_, i) => {
          const local = day - (6 - i) * DAY;
          return { date: new Date(local).toISOString().slice(0, 10), label: label.format(new Date(local)), from: midnight(local), to: midnight(local + DAY) };
        }),
      };
    },
  };
}

export function createApp({ pool = createPool(), now = Date.now, timeZone = 'Asia/Tehran', secureCookies = false, trustProxy = false, adminUsername = '', adminPassword = '' } = {}) {
  const dates = calendar(timeZone);
  const dummyHash = `scrypt:${'0'.repeat(32)}:${'0'.repeat(128)}`;
  const adminUser = typeof adminUsername === 'string' ? adminUsername.trim() : '';
  const adminPass = typeof adminPassword === 'string' ? adminPassword : '';
  const adminConfigured = adminUser.length > 0 && adminPass.length > 0;
  const adminUserDigest = adminConfigured ? rawDigest(adminUser) : null;
  const adminPassDigest = adminConfigured ? rawDigest(adminPass) : null;
  const limits = new Map();
  const publicRoot = resolve(root, 'public');
  let closing;
  async function rows(sql, parameters = [], connection = pool) {
    return (await connection.query(sql, parameters)).rows;
  }
  async function one(sql, parameters = [], connection = pool) {
    return (await rows(sql, parameters, connection))[0];
  }

  function json(res, status, value, headers = {}) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(value));
  }
  function cookie(res, value, maxAge, name = 'hamdars_session') {
    res.setHeader('set-cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`);
  }
  function cookieToken(req, name) {
    const match = new RegExp(`(?:^|;\\s*)${name}=([a-f0-9]{64})(?:;|$)`).exec(req.headers.cookie || '');
    return match ? digest(match[1]) : null;
  }
  function token(req) {
    return cookieToken(req, 'hamdars_session');
  }
  function adminToken(req) {
    return cookieToken(req, 'hamdars_admin_session');
  }
  async function authenticate(req) {
    const hash = token(req);
    return hash ? one('SELECT u.* FROM auth_sessions a JOIN users u ON u.id=a.user_id WHERE a.token_hash=$1 AND a.expires_at>$2', [hash, now()]) : undefined;
  }
  async function authenticateAdmin(req) {
    if (!adminConfigured) return false;
    const hash = adminToken(req);
    if (!hash) return false;
    return Boolean(await one('SELECT 1 FROM admin_sessions WHERE token_hash=$1 AND expires_at>$2', [hash, now()]));
  }
  async function setSession(res, userId) {
    const value = randomBytes(32).toString('hex');
    await pool.query('DELETE FROM auth_sessions WHERE expires_at<=$1', [now()]);
    await pool.query('INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)', [digest(value), userId, now() + SESSION_LIFETIME]);
    cookie(res, value, SESSION_LIFETIME / 1000);
  }
  async function setAdminSession(res) {
    const value = randomBytes(32).toString('hex');
    const time = now();
    await pool.query('DELETE FROM admin_sessions WHERE expires_at<=$1', [time]);
    await pool.query('INSERT INTO admin_sessions(token_hash,created_at,expires_at) VALUES($1,$2,$3)', [digest(value), time, time + ADMIN_SESSION_LIFETIME]);
    cookie(res, value, ADMIN_SESSION_LIFETIME / 1000, 'hamdars_admin_session');
  }
  function rateLimit(req, res, scope = 'auth') {
    const time = now();
    for (const [key, value] of limits) if (value.reset <= time) limits.delete(key);
    let ip = req.socket.remoteAddress || 'unknown';
    if (trustProxy === true || (trustProxy === 'loopback' && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip))) {
      const forwarded = req.headers['x-forwarded-for']?.split(',').at(-1)?.trim();
      if (forwarded && isIP(forwarded)) ip = forwarded;
    }
    const key = `${scope}:${ip}`;
    if (!limits.has(key) && limits.size >= 10_000) limits.delete(limits.keys().next().value);
    const record = limits.get(key) || { count: 0, reset: time + 15 * 60_000 };
    record.count++;
    limits.set(key, record);
    if (record.count > 20) {
      res.setHeader('retry-after', Math.ceil((record.reset - time) / 1000));
      throw new HttpError(429, 'تلاش‌های زیادی انجام شده؛ چند دقیقهٔ دیگر دوباره امتحان کن.');
    }
  }
  async function finishForgotten(time, groupId) {
    await pool.query(`UPDATE study_sessions SET ended_at=started_at+$1
      WHERE ended_at IS NULL AND started_at<=$2
      AND user_id IN (SELECT id FROM users WHERE group_id=$3)`, [DAY, time - DAY, groupId]);
  }
  async function finishAllForgotten(time) {
    await pool.query('UPDATE study_sessions SET ended_at=started_at+$1 WHERE ended_at IS NULL AND started_at<=$2', [DAY, time - DAY]);
  }
  function streak(kind, id, people, sessions, time, goals) {
    const today = dates.localDate(time);
    const active = goals.filter(goal => goal.effective_day <= today).at(-1);
    const result = { enabled: Boolean(active), goalMinutes: active?.minutes ?? null, pendingGoalMinutes: goals.find(goal => goal.effective_day > today)?.minutes ?? null, current: 0, best: 0, todayComplete: false, todaySeconds: 0, completedMembers: 0, totalMembers: 0 };
    if (!active) return result;
    const firstDay = goals[0].effective_day;
    const totals = new Map();
    for (const session of sessions) {
      if (kind === 'personal' && session.user_id !== id) continue;
      const end = Math.min(session.ended_at ?? time, session.started_at + DAY, time);
      for (let day = Math.max(firstDay, dates.localDate(session.started_at)); day <= today && dates.midnight(day) < end; day += DAY) {
        const seconds = Math.max(0, Math.floor((Math.min(end, dates.midnight(day + DAY)) - Math.max(session.started_at, dates.midnight(day))) / 1000));
        if (!seconds) continue;
        if (!totals.has(day)) totals.set(day, new Map());
        const members = totals.get(day);
        members.set(session.user_id, (members.get(session.user_id) || 0) + seconds);
      }
    }
    let run = 0;
    let goalIndex = 0;
    for (let day = firstDay; day <= today; day += DAY) {
      while (goalIndex + 1 < goals.length && goals[goalIndex + 1].effective_day <= day) goalIndex++;
      const target = goals[goalIndex].minutes * 60;
      const eligible = kind === 'personal' ? people.filter(person => person.id === id) : people.filter(person => person.id <= goals[0].member_limit || dates.localDate(person.createdAt) < day);
      const daily = totals.get(day);
      const completed = eligible.filter(person => (daily?.get(person.id) || 0) >= target).length;
      const qualified = eligible.length > 0 && completed === eligible.length;
      if (qualified) run++;
      else if (day < today) run = 0;
      result.best = Math.max(result.best, run);
      if (day === today) {
        result.current = run;
        result.todayComplete = qualified;
        result.todaySeconds = daily?.get(id) || 0;
        result.completedMembers = completed;
        result.totalMembers = eligible.length;
      }
    }
    return result;
  }
  async function saveStreakGoal(kind, user, minutes) {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new HttpError(400, 'هدف روزانه باید یک عدد صحیح بین ۱ تا ۱۴۴۰ دقیقه باشد.');
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      if (kind === 'group') {
        const group = await one('SELECT owner_id FROM groups WHERE id=$1 FOR UPDATE', [user.group_id], connection);
        if (group.owner_id !== user.id) throw new HttpError(403, 'فقط سرگروه می‌تواند هدف استریک گروه را تغییر دهد.');
      } else await connection.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user.id]);
      const table = kind === 'personal' ? 'personal_streak_goals' : 'group_streak_goals';
      const column = kind === 'personal' ? 'user_id' : 'group_id';
      const id = kind === 'personal' ? user.id : user.group_id;
      const today = dates.localDate(now());
      const active = await one(`SELECT minutes FROM ${table} WHERE ${column}=$1 AND effective_day<=$2 ORDER BY effective_day DESC LIMIT 1`, [id, today], connection);
      const day = active && active.minutes !== minutes ? today + DAY : today;
      if (active?.minutes === minutes) await connection.query(`DELETE FROM ${table} WHERE ${column}=$1 AND effective_day>$2`, [id, today]);
      else if (kind === 'group') {
        const { id: memberLimit } = await one('SELECT MAX(id) AS id FROM users WHERE group_id=$1', [user.group_id], connection);
        await connection.query(`INSERT INTO ${table}(${column},effective_day,minutes,member_limit) VALUES($1,$2,$3,$4) ON CONFLICT(${column},effective_day) DO UPDATE SET minutes=excluded.minutes`, [id, day, minutes, memberLimit]);
      } else await connection.query(`INSERT INTO ${table}(${column},effective_day,minutes) VALUES($1,$2,$3) ON CONFLICT(${column},effective_day) DO UPDATE SET minutes=excluded.minutes`, [id, day, minutes]);
      await connection.query('COMMIT');
      return { ok: true, effectiveDate: new Date(day).toISOString().slice(0, 10) };
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally { connection.release(); }
  }
  async function dashboard(user) {
    const time = now();
    await finishForgotten(time, user.group_id);
    const windows = dates.windows(time);
    const connection = await pool.connect();
    let group, people, sessions, personalGoals, groupGoals;
    try {
      await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      group = await one('SELECT id,name,invite_code AS "inviteCode",owner_id AS "ownerId" FROM groups WHERE id=$1', [user.group_id], connection);
      people = await rows('SELECT id,username,name,created_at AS "createdAt" FROM users WHERE group_id=$1 ORDER BY created_at,id', [user.group_id], connection);
      sessions = await rows('SELECT s.*,u.name FROM study_sessions s JOIN users u ON u.id=s.user_id WHERE u.group_id=$1 ORDER BY s.started_at DESC,s.id DESC', [user.group_id], connection);
      personalGoals = await rows('SELECT * FROM personal_streak_goals WHERE user_id=$1 ORDER BY effective_day', [user.id], connection);
      groupGoals = await rows('SELECT * FROM group_streak_goals WHERE group_id=$1 ORDER BY effective_day', [user.group_id], connection);
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally { connection.release(); }
    const totals = new Map(people.map(p => [p.id, { ...p, studying: false, startedAt: null, todaySeconds: 0, weekSeconds: 0, totalSeconds: 0 }]));
    const daily = windows.days.map(({ date, label }) => ({ date, label, seconds: 0 }));
    const recent = [];
    let sessionCount = 0;
    for (const session of sessions) {
      const end = Math.min(session.ended_at ?? time, session.started_at + DAY, time);
      const overlap = (from = 0, to = time) => Math.max(0, Math.floor((Math.min(end, to) - Math.max(session.started_at, from)) / 1000));
      const member = totals.get(session.user_id);
      member.todaySeconds += overlap(windows.today);
      member.weekSeconds += overlap(windows.week);
      member.totalSeconds += overlap();
      if (session.ended_at === null) { member.studying = true; member.startedAt = session.started_at; }
      if (session.user_id === user.id) sessionCount++;
      windows.days.forEach((day, i) => { daily[i].seconds += overlap(day.from, day.to); });
      if (session.ended_at !== null && recent.length < 8) recent.push({ id: session.id, userId: session.user_id, name: session.name, startedAt: session.started_at, endedAt: session.ended_at, seconds: overlap() });
    }
    const members = [...totals.values()];
    const me = totals.get(user.id);
    const stats = members.reduce((sum, m) => ({ todaySeconds: sum.todaySeconds + m.todaySeconds, weekSeconds: sum.weekSeconds + m.weekSeconds, totalSeconds: sum.totalSeconds + m.totalSeconds, activeCount: sum.activeCount + Number(m.studying) }), { todaySeconds: 0, weekSeconds: 0, totalSeconds: 0, activeCount: 0 });
    const streaks = { personal: streak('personal', user.id, people, sessions, time, personalGoals), group: streak('group', user.group_id, people, sessions, time, groupGoals) };
    return { now: time, timeZone, user: publicUser(user), group, members, stats, personal: { todaySeconds: me.todaySeconds, weekSeconds: me.weekSeconds, totalSeconds: me.totalSeconds, sessionCount }, daily, recent, streaks };
  }

  async function adminOverview() {
    const time = now();
    await finishAllForgotten(time);
    const windows = dates.windows(time);
    const connection = await pool.connect();
    let counts, sessions;
    try {
      await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      counts = await one(`SELECT
        (SELECT count(*)::integer FROM users) AS "totalUsers",
        (SELECT count(*)::integer FROM groups) AS "totalGroups",
        (SELECT count(*)::integer FROM study_sessions WHERE ended_at IS NULL) AS "activeStudies",
        (SELECT count(*)::integer FROM study_sessions) AS "totalSessions",
        (SELECT count(*)::integer FROM auth_sessions WHERE expires_at>$1) AS "activeAuthSessions"`, [time], connection);
      sessions = await rows('SELECT started_at, ended_at FROM study_sessions', [], connection);
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally { connection.release(); }
    const daily = windows.days.map(({ date, label }) => ({ date, label, seconds: 0 }));
    let todaySeconds = 0;
    let weekSeconds = 0;
    let totalSeconds = 0;
    for (const session of sessions) {
      const end = Math.min(session.ended_at ?? time, session.started_at + DAY, time);
      const overlap = (from = 0, to = time) => Math.max(0, Math.floor((Math.min(end, to) - Math.max(session.started_at, from)) / 1000));
      todaySeconds += overlap(windows.today);
      weekSeconds += overlap(windows.week);
      totalSeconds += overlap();
      windows.days.forEach((day, i) => { daily[i].seconds += overlap(day.from, day.to); });
    }
    return {
      now: time,
      timeZone,
      ...counts,
      todaySeconds,
      weekSeconds,
      totalSeconds,
      daily,
      server: { nodeVersion: process.version, uptimeSeconds: Math.floor(process.uptime()) },
    };
  }

  async function adminUsers(query = '') {
    const time = now();
    await finishAllForgotten(time);
    const windows = dates.windows(time);
    const term = query.trim().toLowerCase();
    const connection = await pool.connect();
    let users, sessions, authCounts;
    try {
      await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      users = await rows(`SELECT u.id, u.username, u.name, u.group_id AS "groupId", u.created_at AS "createdAt",
        g.name AS "groupName", g.owner_id AS "groupOwnerId"
        FROM users u JOIN groups g ON g.id=u.group_id
        ORDER BY u.created_at DESC, u.id DESC`, [], connection);
      sessions = await rows('SELECT user_id, started_at, ended_at FROM study_sessions', [], connection);
      authCounts = await rows('SELECT user_id, count(*)::integer AS count FROM auth_sessions WHERE expires_at>$1 GROUP BY user_id', [time], connection);
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally { connection.release(); }
    const authMap = new Map(authCounts.map(row => [row.user_id, row.count]));
    const totals = new Map(users.map(u => [u.id, {
      id: u.id,
      username: u.username,
      name: u.name,
      groupId: u.groupId,
      groupName: u.groupName,
      isOwner: u.groupOwnerId === u.id,
      createdAt: u.createdAt,
      studying: false,
      activeStartedAt: null,
      todaySeconds: 0,
      totalSeconds: 0,
      sessionCount: 0,
      activeAuthSessions: authMap.get(u.id) || 0,
    }]));
    for (const session of sessions) {
      const entry = totals.get(session.user_id);
      if (!entry) continue;
      const end = Math.min(session.ended_at ?? time, session.started_at + DAY, time);
      const overlap = (from = 0, to = time) => Math.max(0, Math.floor((Math.min(end, to) - Math.max(session.started_at, from)) / 1000));
      entry.todaySeconds += overlap(windows.today);
      entry.totalSeconds += overlap();
      entry.sessionCount++;
      if (session.ended_at === null) { entry.studying = true; entry.activeStartedAt = session.started_at; }
    }
    const list = [...totals.values()];
    if (!term) return { users: list };
    return {
      users: list.filter(u =>
        u.username.toLowerCase().includes(term)
        || u.name.toLowerCase().includes(term)
        || u.groupName.toLowerCase().includes(term)),
    };
  }

  async function adminGroups(query = '') {
    const time = now();
    await finishAllForgotten(time);
    const windows = dates.windows(time);
    const term = query.trim().toLowerCase();
    const connection = await pool.connect();
    let groups, members, sessions;
    try {
      await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      groups = await rows(`SELECT g.id, g.name, g.invite_code AS "inviteCode", g.owner_id AS "ownerId", g.created_at AS "createdAt",
        u.name AS "ownerName", u.username AS "ownerUsername"
        FROM groups g LEFT JOIN users u ON u.id=g.owner_id
        ORDER BY g.created_at DESC, g.id DESC`, [], connection);
      members = await rows('SELECT id, group_id FROM users', [], connection);
      sessions = await rows('SELECT s.user_id, u.group_id, s.started_at, s.ended_at FROM study_sessions s JOIN users u ON u.id=s.user_id', [], connection);
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally { connection.release(); }
    const totals = new Map(groups.map(g => [g.id, { ...g, memberCount: 0, activeCount: 0, todaySeconds: 0, totalSeconds: 0 }]));
    for (const member of members) {
      const group = totals.get(member.group_id);
      if (group) group.memberCount++;
    }
    for (const session of sessions) {
      const group = totals.get(session.group_id);
      if (!group) continue;
      const end = Math.min(session.ended_at ?? time, session.started_at + DAY, time);
      const overlap = (from = 0, to = time) => Math.max(0, Math.floor((Math.min(end, to) - Math.max(session.started_at, from)) / 1000));
      group.todaySeconds += overlap(windows.today);
      group.totalSeconds += overlap();
      if (session.ended_at === null) group.activeCount++;
    }
    const list = [...totals.values()];
    if (!term) return { groups: list };
    return {
      groups: list.filter(g =>
        g.name.toLowerCase().includes(term)
        || g.inviteCode.toLowerCase().includes(term)
        || (g.ownerUsername || '').toLowerCase().includes(term)),
    };
  }

  async function adminSessions(activeOnly = false, rawLimit = '50') {
    const time = now();
    await finishAllForgotten(time);
    const parsedLimit = Number(rawLimit);
    const limit = Number.isInteger(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 200) : 50;
    const where = activeOnly ? 'WHERE s.ended_at IS NULL' : '';
    const list = await rows(`SELECT s.id, s.user_id AS "userId", u.username, u.name AS "userName", g.name AS "groupName",
      s.started_at AS "startedAt", s.ended_at AS "endedAt"
      FROM study_sessions s
      JOIN users u ON u.id=s.user_id
      JOIN groups g ON g.id=u.group_id
      ${where}
      ORDER BY (s.ended_at IS NULL) DESC, s.started_at DESC, s.id DESC
      LIMIT $1`, [limit]);
    return {
      sessions: list.map(session => {
        const end = Math.min(session.endedAt ?? time, session.startedAt + DAY, time);
        return {
          ...session,
          active: session.endedAt === null,
          seconds: Math.max(0, Math.floor((end - session.startedAt) / 1000)),
        };
      }),
    };
  }

  async function deleteUserAsAdmin(userId) {
    const initial = await one('SELECT group_id FROM users WHERE id=$1', [userId]);
    if (!initial) throw new HttpError(404, 'کاربر پیدا نشد.');
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      const group = await one('SELECT id, owner_id FROM groups WHERE id=$1 FOR UPDATE', [initial.group_id], connection);
      if (!group) throw new HttpError(404, 'کاربر پیدا نشد.');
      const target = await one('SELECT id, group_id FROM users WHERE id=$1 FOR UPDATE', [userId], connection);
      if (!target || target.group_id !== group.id) throw new HttpError(404, 'کاربر پیدا نشد.');
      if (group.owner_id === target.id) {
        const successor = await one('SELECT id FROM users WHERE group_id=$1 AND id<>$2 ORDER BY created_at, id LIMIT 1', [group.id, target.id], connection);
        if (successor) {
          await connection.query('UPDATE groups SET owner_id=$1 WHERE id=$2', [successor.id, group.id]);
          await connection.query('DELETE FROM users WHERE id=$1', [target.id]);
          await connection.query('COMMIT');
          return { ok: true, groupDeleted: false, newOwnerId: successor.id };
        }
        await connection.query('DELETE FROM groups WHERE id=$1', [group.id]);
        await connection.query('COMMIT');
        return { ok: true, groupDeleted: true, newOwnerId: null };
      }
      await connection.query('DELETE FROM users WHERE id=$1', [target.id]);
      await connection.query('COMMIT');
      return { ok: true, groupDeleted: false, newOwnerId: null };
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally { connection.release(); }
  }

  async function handleAdminApi(req, res, path, url) {
    const isAdmin = await authenticateAdmin(req);
    if (req.method === 'GET' && path === '/api/admin/me') {
      return json(res, 200, { configured: adminConfigured, authenticated: isAdmin, username: isAdmin ? adminUser : null });
    }
    if (req.method === 'POST' && path === '/api/admin/login') {
      rateLimit(req, res, 'admin');
      if (!adminConfigured) throw new HttpError(503, 'ورود ادمین در تنظیمات سرور فعال نشده است.');
      const body = await readJson(req);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!username || username.length > 128 || !password || password.length > 128) {
        throw new HttpError(400, 'نام کاربری و رمز عبور ادمین را وارد کن.');
      }
      const userOk = timingSafeEqual(rawDigest(username), adminUserDigest);
      const passOk = timingSafeEqual(rawDigest(password), adminPassDigest);
      if (!userOk || !passOk) throw new HttpError(401, 'نام کاربری یا رمز عبور ادمین درست نیست.');
      await setAdminSession(res);
      return json(res, 200, { ok: true, username: adminUser });
    }
    if (req.method === 'POST' && path === '/api/admin/logout') {
      await readJson(req);
      const hash = adminToken(req);
      if (hash) await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1', [hash]);
      cookie(res, '', 0, 'hamdars_admin_session');
      return json(res, 200, { ok: true });
    }
    if (!isAdmin) throw new HttpError(401, 'برای دسترسی به پنل ادمین وارد شو.');
    if (req.method === 'GET' && path === '/api/admin/overview') return json(res, 200, await adminOverview());
    if (req.method === 'GET' && path === '/api/admin/users') return json(res, 200, await adminUsers(url.searchParams.get('q') || ''));
    if (req.method === 'GET' && path === '/api/admin/groups') return json(res, 200, await adminGroups(url.searchParams.get('q') || ''));
    if (req.method === 'GET' && path === '/api/admin/sessions') {
      return json(res, 200, await adminSessions(url.searchParams.get('active') === '1', url.searchParams.get('limit') || '50'));
    }
    if (req.method === 'POST' && path === '/api/admin/study/stop') {
      const body = await readJson(req);
      const userId = positiveId(body.userId, 'شناسه کاربر');
      const time = now();
      const result = await pool.query('UPDATE study_sessions SET ended_at=GREATEST(started_at,LEAST($1,started_at+$2)) WHERE user_id=$3 AND ended_at IS NULL', [time, DAY, userId]);
      return json(res, 200, { ok: true, stopped: result.rowCount > 0 });
    }
    if (req.method === 'POST' && path === '/api/admin/users/reset-password') {
      const body = await readJson(req);
      const userId = positiveId(body.userId, 'شناسه کاربر');
      if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) {
        throw new HttpError(400, 'رمز عبور باید ۸ تا ۱۲۸ نویسه باشد.');
      }
      const passwordHash = await hashPassword(body.password);
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const updated = await connection.query('UPDATE users SET password_hash=$1 WHERE id=$2', [passwordHash, userId]);
        if (!updated.rowCount) throw new HttpError(404, 'کاربر پیدا نشد.');
        await connection.query('DELETE FROM auth_sessions WHERE user_id=$1', [userId]);
        await connection.query('COMMIT');
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally { connection.release(); }
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && path === '/api/admin/users/revoke-sessions') {
      const body = await readJson(req);
      const userId = positiveId(body.userId, 'شناسه کاربر');
      const result = await pool.query('DELETE FROM auth_sessions WHERE user_id=$1', [userId]);
      return json(res, 200, { ok: true, revoked: result.rowCount });
    }
    if (req.method === 'POST' && path === '/api/admin/users/delete') {
      const body = await readJson(req);
      const userId = positiveId(body.userId, 'شناسه کاربر');
      return json(res, 200, await deleteUserAsAdmin(userId));
    }
    if (req.method === 'POST' && path === '/api/admin/groups/delete') {
      const body = await readJson(req);
      const groupId = positiveId(body.groupId, 'شناسه گروه');
      const result = await pool.query('DELETE FROM groups WHERE id=$1', [groupId]);
      if (!result.rowCount) throw new HttpError(404, 'گروه پیدا نشد.');
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && path === '/api/admin/groups/rotate-invite') {
      const body = await readJson(req);
      const groupId = positiveId(body.groupId, 'شناسه گروه');
      for (let attempt = 0; attempt < 5; attempt++) {
        const nextCode = randomBytes(4).toString('hex').toUpperCase();
        try {
          const updated = await one('UPDATE groups SET invite_code=$1 WHERE id=$2 RETURNING invite_code AS "inviteCode"', [nextCode, groupId]);
          if (!updated) throw new HttpError(404, 'گروه پیدا نشد.');
          return json(res, 200, { ok: true, inviteCode: updated.inviteCode });
        } catch (error) {
          if (error.code === '23505' && error.constraint === 'groups_invite_code_key') continue;
          throw error;
        }
      }
      throw new HttpError(500, 'ساخت کد دعوت جدید ناموفق بود.');
    }
    if (req.method === 'POST' && path === '/api/admin/sessions/delete') {
      const body = await readJson(req);
      const sessionId = positiveId(body.sessionId, 'شناسه جلسه');
      const result = await pool.query('DELETE FROM study_sessions WHERE id=$1', [sessionId]);
      if (!result.rowCount) throw new HttpError(404, 'جلسه پیدا نشد.');
      return json(res, 200, { ok: true });
    }
    throw new HttpError(404, 'پیدا نشد.');
  }

  const server = createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (secureCookies) res.setHeader('strict-transport-security', 'max-age=31536000');
    try {
      const rawUrl = req.url || '/';
      const normalizedUrl = rawUrl.replace(/^\/+/, '/');
      const url = new URL(normalizedUrl, 'http://localhost');
      const path = url.pathname.replace(/\/{2,}/g, '/');
      if (!path.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, 'این روش پشتیبانی نمی‌شود.');
        let decodedPath;
        const targetPath = path === '/' ? '/index.html' : (path === '/admin' || path === '/admin/') ? '/admin.html' : path;
        try { decodedPath = decodeURIComponent(targetPath); }
        catch { throw new HttpError(400, 'مسیر درخواست معتبر نیست.'); }
        const file = resolve(publicRoot, `.${decodedPath}`);
        if (!file.startsWith(publicRoot + sep)) throw new HttpError(404, 'پیدا نشد.');
        let stat;
        try { stat = statSync(file); } catch { throw new HttpError(404, 'پیدا نشد.'); }
        if (!stat.isFile()) throw new HttpError(404, 'پیدا نشد.');
        const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon' };
        res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'content-length': stat.size, 'cache-control': 'no-cache' });
        if (req.method === 'HEAD') res.end();
        else { const stream = createReadStream(file); stream.on('error', () => res.destroy()); stream.pipe(res); }
        return;
      }
      if (req.method === 'GET' && path === '/api/health') {
        try { await pool.query('SELECT 1'); }
        catch { return json(res, 503, { ok: false }); }
        return json(res, 200, { ok: true });
      }
      if (!['GET', 'POST'].includes(req.method)) throw new HttpError(405, 'این روش پشتیبانی نمی‌شود.');
      if (req.method === 'POST') {
        if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'این درخواست مجاز نیست.');
        if (req.headers.origin) {
          let origin;
          try { origin = new URL(req.headers.origin); } catch { throw new HttpError(403, 'این درخواست مجاز نیست.'); }
          if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== req.headers.host) throw new HttpError(403, 'این درخواست مجاز نیست.');
        }
      }
      if (path.startsWith('/api/admin/')) {
        return await handleAdminApi(req, res, path, url);
      }
      const user = await authenticate(req);
      if (req.method === 'GET' && path === '/api/me') return json(res, 200, { user: user ? publicUser(user) : null });
      if (req.method === 'POST' && (path === '/api/register' || path === '/api/login')) {
        rateLimit(req, res);
        const body = await readJson(req);
        const username = text(body.username, '', 24, 'آیدی').toLowerCase();
        if (!/^[a-z0-9_]{3,24}$/.test(username)) throw new HttpError(400, 'آیدی باید ۳ تا ۲۴ حرف انگلیسی، عدد یا زیرخط باشد.');
        if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) throw new HttpError(400, 'رمز عبور باید ۸ تا ۱۲۸ نویسه باشد.');
        if (path === '/api/login') {
          const found = await one('SELECT * FROM users WHERE username=$1', [username]);
          const valid = await passwordMatches(body.password, found?.password_hash || dummyHash);
          if (!found || !valid) throw new HttpError(401, 'آیدی یا رمز عبور درست نیست.');
          await setSession(res, found.id);
          return json(res, 200, { user: publicUser(found) });
        }
        const name = text(body.name, username, 40, 'نام نمایشی');
        const groupName = text(body.groupName, 'گروه هم‌درس', 60, 'نام گروه');
        const inviteCode = body.inviteCode === undefined ? '' : text(body.inviteCode, '', 12, 'کد دعوت').toUpperCase();
        if (inviteCode && !/^[A-Z0-9]{8}$/.test(inviteCode)) throw new HttpError(400, 'کد دعوت باید ۸ حرف یا عدد باشد.');
        if (await one('SELECT id FROM users WHERE username=$1', [username])) throw new HttpError(409, 'این آیدی قبلاً انتخاب شده است.');
        const passwordHash = await hashPassword(body.password);
        let created;
        const connection = await pool.connect();
        try {
          await connection.query('BEGIN');
          const existingGroup = inviteCode ? await one('SELECT id FROM groups WHERE invite_code=$1 FOR UPDATE', [inviteCode], connection) : null;
          if (inviteCode && !existingGroup) throw new HttpError(404, 'گروهی با این کد دعوت پیدا نشد.');
          const { id: userId } = await one("SELECT nextval(pg_get_serial_sequence('users','id'))::integer AS id", [], connection);
          const groupId = existingGroup?.id ?? (await one('INSERT INTO groups(name,invite_code,created_at,owner_id) VALUES($1,$2,$3,$4) RETURNING id', [groupName, randomBytes(4).toString('hex').toUpperCase(), now(), userId], connection)).id;
          created = await one('INSERT INTO users(id,username,name,password_hash,group_id,created_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING *', [userId, username, name, passwordHash, groupId, now()], connection);
          await connection.query('COMMIT');
        } catch (error) {
          await connection.query('ROLLBACK');
          if (error.code === '23505' && error.constraint === 'users_username_key') throw new HttpError(409, 'این آیدی قبلاً انتخاب شده است.');
          throw error;
        } finally { connection.release(); }
        await setSession(res, created.id);
        return json(res, 201, { user: publicUser(created) });
      }
      if (!user) throw new HttpError(401, 'برای ادامه وارد حساب خودت شو.');
      if (req.method === 'GET' && path === '/api/dashboard') return json(res, 200, await dashboard(user));
      if (req.method === 'POST' && ['/api/streak/personal', '/api/streak/group'].includes(path)) {
        const body = await readJson(req);
        return json(res, 200, await saveStreakGoal(path.endsWith('/group') ? 'group' : 'personal', user, body.minutes));
      }
      if (req.method === 'POST' && path === '/api/logout') {
        await readJson(req);
        const hash = token(req);
        if (hash) await pool.query('DELETE FROM auth_sessions WHERE token_hash=$1', [hash]);
        cookie(res, '', 0);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && ['/api/study/start', '/api/study/stop'].includes(path)) {
        await readJson(req);
        const time = now();
        await finishForgotten(time, user.group_id);
        if (path.endsWith('/start')) await pool.query('INSERT INTO study_sessions(user_id,started_at) VALUES($1,$2) ON CONFLICT (user_id) WHERE ended_at IS NULL DO NOTHING', [user.id, time]);
        else await pool.query('UPDATE study_sessions SET ended_at=GREATEST(started_at,LEAST($1,started_at+$2)) WHERE user_id=$3 AND ended_at IS NULL', [time, DAY, user.id]);
        return json(res, 200, { ok: true });
      }
      throw new HttpError(404, 'پیدا نشد.');
    } catch (error) {
      if (!error.status) console.error('Request failed:', error.code || error.name);
      if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : 'مشکلی پیش آمد؛ دوباره امتحان کن.' });
      else res.end();
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return {
    server, pool,
    close() {
      if (closing) return closing;
      closing = new Promise((resolveClose, reject) => {
        server.close(error => error && error.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolveClose());
        server.closeIdleConnections();
      }).finally(async () => { if (!pool.ended) await pool.end(); });
      return closing;
    },
  };
}

export async function startApp({ pool = createPool(), host = '0.0.0.0', port = 3000, ...options } = {}) {
  let app;
  try {
    app = createApp({ pool, ...options });
    await migrate(pool);
    await new Promise((resolveListen, reject) => {
      app.server.once('error', reject);
      app.server.listen(port, host, () => {
        app.server.removeListener('error', reject);
        resolveListen();
      });
    });
    return app;
  } catch (error) {
    if (app) await app.close();
    else if (!pool.ended) await pool.end();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535');
  const app = await startApp({
    port,
    host: process.env.HOST || '0.0.0.0',
    timeZone: process.env.APP_TIMEZONE || 'Asia/Tehran',
    secureCookies: process.env.COOKIE_SECURE === 'true',
    trustProxy: process.env.TRUST_PROXY === 'true' ? true : process.env.TRUST_PROXY === 'loopback' ? 'loopback' : false,
    adminUsername: process.env.ADMIN_USERNAME || '',
    adminPassword: process.env.ADMIN_PASSWORD || '',
  });
  app.server.on('error', error => { console.error(error.code || error.name); process.exitCode = 1; app.close(); });
  console.log(`هم‌درس is ready on port ${port}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await app.close(); process.exit(0); });
}
