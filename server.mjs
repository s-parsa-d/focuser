import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import { mkdirSync, statSync, createReadStream } from 'node:fs';
import { dirname, resolve, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const derive = promisify(scrypt);
const DAY = 86_400_000;
const SESSION_LIFETIME = 30 * DAY;
const digest = value => createHash('sha256').update(value).digest('hex');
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

export function createApp({ dbPath = resolve(root, 'data/focus.db'), now = Date.now, timeZone = 'Asia/Tehran', secureCookies = false, trustProxy = false } = {}) {
  const dates = calendar(timeZone);
  if (dbPath !== ':memory:') mkdirSync(dirname(resolve(dbPath)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      invite_code TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      group_id INTEGER NOT NULL REFERENCES groups(id),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS study_sessions (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      CHECK (ended_at IS NULL OR ended_at >= started_at)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_study ON study_sessions(user_id) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS study_user_time ON study_sessions(user_id,started_at);
    CREATE INDEX IF NOT EXISTS users_group ON users(group_id);
    CREATE INDEX IF NOT EXISTS auth_expiration ON auth_sessions(expires_at);
  `);
  if (!db.prepare('PRAGMA table_info(groups)').all().some(column => column.name === 'owner_id')) {
    db.exec('ALTER TABLE groups ADD COLUMN owner_id INTEGER REFERENCES users(id)');
  }
  db.exec(`
    UPDATE groups SET owner_id=(SELECT id FROM users WHERE group_id=groups.id ORDER BY created_at,id LIMIT 1) WHERE owner_id IS NULL;
    CREATE TABLE IF NOT EXISTS personal_streak_goals (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      effective_day INTEGER NOT NULL,
      minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 1440),
      PRIMARY KEY(user_id,effective_day)
    );
    CREATE TABLE IF NOT EXISTS group_streak_goals (
      group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      effective_day INTEGER NOT NULL,
      minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 1440),
      member_limit INTEGER NOT NULL,
      PRIMARY KEY(group_id,effective_day)
    );
  `);
  const dummyHash = `scrypt:${'0'.repeat(32)}:${'0'.repeat(128)}`;
  const limits = new Map();
  const publicRoot = resolve(root, 'public');
  let closed = false;

  function json(res, status, value, headers = {}) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(value));
  }
  function cookie(res, value, maxAge) {
    res.setHeader('set-cookie', `hamdars_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`);
  }
  function token(req) {
    const value = /(?:^|;\s*)hamdars_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    return value ? digest(value) : null;
  }
  function authenticate(req) {
    const hash = token(req);
    return hash ? db.prepare('SELECT u.* FROM auth_sessions a JOIN users u ON u.id=a.user_id WHERE a.token_hash=? AND a.expires_at>?').get(hash, now()) : undefined;
  }
  function setSession(res, userId) {
    const value = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM auth_sessions WHERE expires_at<=?').run(now());
    db.prepare('INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(digest(value), userId, now() + SESSION_LIFETIME);
    cookie(res, value, SESSION_LIFETIME / 1000);
  }
  function rateLimit(req, res) {
    const time = now();
    for (const [key, value] of limits) if (value.reset <= time) limits.delete(key);
    let key = req.socket.remoteAddress || 'unknown';
    if (trustProxy && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(key)) {
      const forwarded = req.headers['x-forwarded-for']?.split(',').at(-1)?.trim();
      if (forwarded && isIP(forwarded)) key = forwarded;
    }
    const record = limits.get(key) || { count: 0, reset: time + 15 * 60_000 };
    record.count++;
    limits.set(key, record);
    if (record.count > 20) {
      res.setHeader('retry-after', Math.ceil((record.reset - time) / 1000));
      throw new HttpError(429, 'تلاش‌های زیادی انجام شده؛ چند دقیقهٔ دیگر دوباره امتحان کن.');
    }
  }
  function finishForgotten(time) {
    db.prepare('UPDATE study_sessions SET ended_at=started_at+? WHERE ended_at IS NULL AND started_at<=?').run(DAY, time - DAY);
  }
  function streak(kind, id, people, sessions, time) {
    const table = kind === 'personal' ? 'personal_streak_goals' : 'group_streak_goals';
    const column = kind === 'personal' ? 'user_id' : 'group_id';
    const goals = db.prepare(`SELECT * FROM ${table} WHERE ${column}=? ORDER BY effective_day`).all(id);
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
  function saveStreakGoal(kind, user, minutes) {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new HttpError(400, 'هدف روزانه باید یک عدد صحیح بین ۱ تا ۱۴۴۰ دقیقه باشد.');
    const group = db.prepare('SELECT owner_id FROM groups WHERE id=?').get(user.group_id);
    if (kind === 'group' && group.owner_id !== user.id) throw new HttpError(403, 'فقط سرگروه می‌تواند هدف استریک گروه را تغییر دهد.');
    const table = kind === 'personal' ? 'personal_streak_goals' : 'group_streak_goals';
    const column = kind === 'personal' ? 'user_id' : 'group_id';
    const id = kind === 'personal' ? user.id : user.group_id;
    const today = dates.localDate(now());
    const active = db.prepare(`SELECT minutes FROM ${table} WHERE ${column}=? AND effective_day<=? ORDER BY effective_day DESC LIMIT 1`).get(id, today);
    const day = active && active.minutes !== minutes ? today + DAY : today;
    if (active?.minutes === minutes) db.prepare(`DELETE FROM ${table} WHERE ${column}=? AND effective_day>?`).run(id, today);
    else if (kind === 'group') {
      const memberLimit = db.prepare('SELECT MAX(id) AS id FROM users WHERE group_id=?').get(user.group_id).id;
      db.prepare(`INSERT INTO ${table}(${column},effective_day,minutes,member_limit) VALUES(?,?,?,?) ON CONFLICT(${column},effective_day) DO UPDATE SET minutes=excluded.minutes`).run(id, day, minutes, memberLimit);
    } else db.prepare(`INSERT INTO ${table}(${column},effective_day,minutes) VALUES(?,?,?) ON CONFLICT(${column},effective_day) DO UPDATE SET minutes=excluded.minutes`).run(id, day, minutes);
    return { ok: true, effectiveDate: new Date(day).toISOString().slice(0, 10) };
  }
  function dashboard(user) {
    const time = now();
    finishForgotten(time);
    const windows = dates.windows(time);
    const group = db.prepare('SELECT id,name,invite_code AS inviteCode,owner_id AS ownerId FROM groups WHERE id=?').get(user.group_id);
    const people = db.prepare('SELECT id,username,name,created_at AS createdAt FROM users WHERE group_id=? ORDER BY created_at,id').all(user.group_id);
    const sessions = db.prepare('SELECT s.*,u.name FROM study_sessions s JOIN users u ON u.id=s.user_id WHERE u.group_id=? ORDER BY s.started_at DESC,s.id DESC').all(user.group_id);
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
    const streaks = { personal: streak('personal', user.id, people, sessions, time), group: streak('group', user.group_id, people, sessions, time) };
    return { now: time, timeZone, user: publicUser(user), group, members, stats, personal: { todaySeconds: me.todaySeconds, weekSeconds: me.weekSeconds, totalSeconds: me.totalSeconds, sessionCount }, daily, recent, streaks };
  }

  const server = createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (secureCookies) res.setHeader('strict-transport-security', 'max-age=31536000');
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      if (!path.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, 'این روش پشتیبانی نمی‌شود.');
        const file = resolve(publicRoot, `.${decodeURIComponent(path === '/' ? '/index.html' : path)}`);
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
      if (req.method === 'GET' && path === '/api/health') return json(res, 200, { ok: true });
      if (!['GET', 'POST'].includes(req.method)) throw new HttpError(405, 'این روش پشتیبانی نمی‌شود.');
      if (req.method === 'POST') {
        if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'این درخواست مجاز نیست.');
        if (req.headers.origin) {
          let origin;
          try { origin = new URL(req.headers.origin); } catch { throw new HttpError(403, 'این درخواست مجاز نیست.'); }
          if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== req.headers.host) throw new HttpError(403, 'این درخواست مجاز نیست.');
        }
      }
      const user = authenticate(req);
      if (req.method === 'GET' && path === '/api/me') return json(res, 200, { user: user ? publicUser(user) : null });
      if (req.method === 'POST' && (path === '/api/register' || path === '/api/login')) {
        rateLimit(req, res);
        const body = await readJson(req);
        const username = text(body.username, '', 24, 'آیدی').toLowerCase();
        if (!/^[a-z0-9_]{3,24}$/.test(username)) throw new HttpError(400, 'آیدی باید ۳ تا ۲۴ حرف انگلیسی، عدد یا زیرخط باشد.');
        if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) throw new HttpError(400, 'رمز عبور باید ۸ تا ۱۲۸ نویسه باشد.');
        if (path === '/api/login') {
          const found = db.prepare('SELECT * FROM users WHERE username=?').get(username);
          const valid = await passwordMatches(body.password, found?.password_hash || dummyHash);
          if (!found || !valid) throw new HttpError(401, 'آیدی یا رمز عبور درست نیست.');
          setSession(res, found.id);
          return json(res, 200, { user: publicUser(found) });
        }
        const name = text(body.name, username, 40, 'نام نمایشی');
        const groupName = text(body.groupName, 'گروه هم‌درس', 60, 'نام گروه');
        const inviteCode = body.inviteCode === undefined ? '' : text(body.inviteCode, '', 12, 'کد دعوت').toUpperCase();
        if (inviteCode && !/^[A-Z0-9]{8}$/.test(inviteCode)) throw new HttpError(400, 'کد دعوت باید ۸ حرف یا عدد باشد.');
        if (db.prepare('SELECT id FROM users WHERE username=?').get(username)) throw new HttpError(409, 'این آیدی قبلاً انتخاب شده است.');
        const existingGroup = inviteCode ? db.prepare('SELECT id FROM groups WHERE invite_code=?').get(inviteCode) : null;
        if (inviteCode && !existingGroup) throw new HttpError(404, 'گروهی با این کد دعوت پیدا نشد.');
        const passwordHash = await hashPassword(body.password);
        let userId;
        db.exec('BEGIN IMMEDIATE');
        try {
          const groupId = existingGroup?.id ?? Number(db.prepare('INSERT INTO groups(name,invite_code,created_at) VALUES(?,?,?)').run(groupName, randomBytes(4).toString('hex').toUpperCase(), now()).lastInsertRowid);
          userId = Number(db.prepare('INSERT INTO users(username,name,password_hash,group_id,created_at) VALUES(?,?,?,?,?)').run(username, name, passwordHash, groupId, now()).lastInsertRowid);
          if (!existingGroup) db.prepare('UPDATE groups SET owner_id=? WHERE id=?').run(userId, groupId);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          if (error.code?.startsWith('ERR_SQLITE') && /UNIQUE constraint failed: users.username/.test(error.message)) throw new HttpError(409, 'این آیدی قبلاً انتخاب شده است.');
          throw error;
        }
        const created = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
        setSession(res, userId);
        return json(res, 201, { user: publicUser(created) });
      }
      if (!user) throw new HttpError(401, 'برای ادامه وارد حساب خودت شو.');
      if (req.method === 'GET' && path === '/api/dashboard') return json(res, 200, dashboard(user));
      if (req.method === 'POST' && ['/api/streak/personal', '/api/streak/group'].includes(path)) {
        const body = await readJson(req);
        return json(res, 200, saveStreakGoal(path.endsWith('/group') ? 'group' : 'personal', user, body.minutes));
      }
      if (req.method === 'POST' && path === '/api/logout') {
        await readJson(req);
        const hash = token(req);
        if (hash) db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').run(hash);
        cookie(res, '', 0);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && ['/api/study/start', '/api/study/stop'].includes(path)) {
        await readJson(req);
        const time = now();
        finishForgotten(time);
        if (path.endsWith('/start')) db.prepare('INSERT INTO study_sessions(user_id,started_at) SELECT ?,? WHERE NOT EXISTS (SELECT 1 FROM study_sessions WHERE user_id=? AND ended_at IS NULL)').run(user.id, time, user.id);
        else db.prepare('UPDATE study_sessions SET ended_at=? WHERE user_id=? AND ended_at IS NULL').run(time, user.id);
        return json(res, 200, { ok: true });
      }
      throw new HttpError(404, 'پیدا نشد.');
    } catch (error) {
      if (!error.status) console.error('Request failed:', error);
      if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : 'مشکلی پیش آمد؛ دوباره امتحان کن.' });
      else res.end();
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return {
    server, db,
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise((resolveClose, reject) => {
        server.close(error => {
          db.close();
          if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error); else resolveClose();
        });
        server.closeIdleConnections();
      });
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535');
  const app = createApp({ dbPath: process.env.DB_PATH || resolve(root, 'data/focus.db'), timeZone: process.env.APP_TIMEZONE || 'Asia/Tehran', secureCookies: process.env.COOKIE_SECURE === 'true', trustProxy: process.env.TRUST_PROXY === 'loopback' });
  app.server.on('error', error => { console.error(error.message); process.exitCode = 1; app.close(); });
  app.server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`هم‌درس is ready at http://localhost:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await app.close(); process.exit(0); });
}
