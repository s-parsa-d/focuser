# هم‌درس — design

User delegated all implementation decisions and asked for Superpowers and Ponytail. Build a complete Persian RTL single-page blue study-with-friends web app in this empty directory. No approval pause needed: user said to do everything autonomously.

## Approach
Use Node.js 26 native HTTP, crypto and node:sqlite, plain HTML/CSS/JavaScript. No build step or runtime dependencies. Alternatives React/Express/Postgres add setup and services without improving this small group's requested core behavior. SQLite is persistent on a single host; multi-instance deployment would need a shared database.

## Features
Username/password signup and login, display name optional (fallback username), create a private group or join with invitation code. The first registration creates a group; join uses its code. Authenticated dashboard displays only the user's group, member active study state, personal current-session timer, personal and group totals today/week/all time, seven-day bar chart, daily leaderboard, recent sessions. One main button starts/stops study; server timestamps persist across reloads. Server updates through polling every 5 seconds, local timer each second. One active session per person, idempotent explicit start/stop endpoints. Invite code can be copied. No mock members or fake study statistics in production. Empty states are deliberate.

## Security and data
Use async scrypt salted password hashes, random opaque session tokens hashed in SQLite, HttpOnly SameSite=Lax cookies, secure cookies when configured HTTPS, server-side expiry, input validation, prepared SQL, same-origin checks for mutations, generic login errors and rate limits. Private group separation. Transactions for multi-row signup. SQLite WAL and foreign keys. 24-hour maximum study session to limit forgotten timers, clear UI wording. Timezone Asia/Tehran default, validated optional env override. Tests can inject a clock. No email, reset-email, chat, social auth or paid external services.

## Layout
Desktop RTL dark navy frame/header and optional slim navigation rail, a large electric-blue focus timer card and white/very pale blue content area. Rounded cards, restrained blue/teal highlights, Persian digits and day labels, original SVG icons, native responsive bar visualization. Mobile single column with comfortable touch targets. Auth is an in-page modal, app initial guest state gives a clear signup CTA. Font local system fallback or self-host Vazirmatn if available; no required network requests. Accessible labels, keyboard focus, reduced-motion support, error/status messages and loading states.

## API contract
All timestamps Unix milliseconds, durations seconds. JSON requests; cookie auth. Errors {error: Persian message}. GET /api/me returns {user:null} or {user:{id,username,name,groupId}}. POST /api/register {username,password,name?,groupName?,inviteCode?}; POST /api/login {username,password}; POST /api/logout {}. Successful register/login return {user}. GET /api/dashboard returns {now,timeZone,user,group:{id,name,inviteCode},members:[{id,username,name,studying,startedAt,todaySeconds,weekSeconds,totalSeconds}],stats:{todaySeconds,weekSeconds,totalSeconds,activeCount},personal:{todaySeconds,weekSeconds,totalSeconds,sessionCount},daily:[{date,label,seconds}],recent:[{id,userId,name,startedAt,endedAt,seconds}]}. POST /api/study/start {}, POST /api/study/stop {} return {ok:true}. GET /api/health {ok:true}. GET /api/dashboard unauthorized 401. Frontend fetches dashboard after any state change.

## Delivery
Run locally port 3000 bound 0.0.0.0 for LAN use. README Persian quickstart/env/backup/security. Example env with no credentials. Integration tests using node:test and isolated in-memory/file temporary SQLite databases. Browser acceptance on desktop/mobile and two-member signup/join/start/stop/logout/login. Do not publish externally without user request.
