# PostgreSQL self-hosted deployment Implementation Plan

> **For agentic workers:** Use the native in-session execution path. Implement each task in order and verify its tests before moving on.

**Goal:** Replace SQLite with a fresh PostgreSQL database and ship a tested, self-hosted Docker Compose deployment.

**Architecture:** Keep the existing JavaScript HTTP app and API, move persistence to `pg`, and use ordered SQL migrations for PostgreSQL constraints. Compose runs one app, a private PostgreSQL service with a named data volume, and Caddy as the only public HTTP(S) entry point.

**Tech Stack:** Node.js 24+, `pg`, PostgreSQL 17, Docker Compose, Caddy 2, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-05-postgres-self-hosted-design.md`

## Global Constraints

- Preserve current routes, response shapes, session security, timezone calculations, study timing, and streak semantics.
- Initialize a fresh PostgreSQL database; do not import existing SQLite records.
- Use plain JavaScript and add only `pg` as a runtime dependency.
- Store epoch timestamps as integer milliseconds and durations in public responses as seconds.
- Store effective goal days as UTC-midnight epoch milliseconds, divisible by `86_400_000`.
- Keep PostgreSQL private; publish only Caddy on ports 80 and 443.
- Support one application replica; do not claim shared rate limiting or horizontal scaling.
- Public HTTPS requires DNS to point at the host and inbound ports 80/443.
- Remove only the old SQLite database files after the new implementation is verified; do not delete source or UI files.

## Review Focus

- A database outage or failed migration must prevent startup/readiness, not expose a healthy app: test startup/readiness failure and PostgreSQL-down handling.
- Two concurrent registrations for the same username must not leave an orphan group: test concurrent API registration and assert one user/group plus one `409`.
- Concurrent study starts for one user must remain idempotent: test parallel start requests and assert exactly one active row.
- A group owner must be a member of that group, including attempted cross-group ownership: test the composite deferred foreign key directly.
- Boundary and invalid values must agree at both API and database level: test the 24-hour session bound and goal minutes `1`, `1440`, `0`, and `1441`.

---

### Task 1: PostgreSQL schema, migrations, and invariant tests

**Files:**
- Create: `lib/database.mjs`
- Create: `migrations/001_initial.sql`
- Create: `scripts/migrate.mjs`
- Create: `compose.test.yaml` (initial test-database service)
- Create: `test/helpers/postgres.mjs`
- Create: `test/database.test.mjs`
- Create: `docs/invariants.md`
- Modify: `package.json`, `package-lock.json`

**Interfaces:**
- `createPool({ connectionString, max } = {})` in `lib/database.mjs` returns a `pg.Pool`; it requires `DATABASE_URL` unless a connection string is passed.
- `migrate(pool)` applies ordered `.sql` files under a PostgreSQL advisory lock, records applied migration names in `schema_migrations`, and is safe to run concurrently or repeatedly.
- `startApp({ pool, host, port, ...options })` migrates before listening; if migration fails, it closes the pool and rejects without opening the HTTP port.
- `createTestDatabase(t)` in `test/helpers/postgres.mjs` requires `TEST_DATABASE_URL`, creates a unique temporary schema per test, runs migrations there, and drops the schema/ends its pools in `t.after`.
- Use `INTEGER` identity IDs, `BIGINT` epoch-millisecond columns, and a deferred composite foreign key `(groups.owner_id, groups.id) -> users(id, group_id)` so an owner must belong to their own group while registration can be atomic.

- [ ] **Step 1: Add a disposable PostgreSQL test service and write failing invariant tests** named `migrations are repeatable and serialize concurrent runners`, `usernames and invite codes are unique`, `group owners must belong to their group`, `study sessions enforce one active row and the 24-hour bound`, `goal constraints enforce the inclusive minute range`, and `dependent rows cascade only where specified`. `compose.test.yaml` starts PostgreSQL 17 with a tmpfs data directory and loopback-only test port `55432`; `createTestDatabase(t)` uses `TEST_DATABASE_URL`, creates a unique schema per test, and drops it in cleanup. Assert duplicate/invalid writes reject, a matching owner/member transaction commits, and repeated/concurrent migration calls record the schema once.
- [ ] **Step 2: Run the focused tests and confirm they fail** because the PostgreSQL helper/schema is not implemented yet.

Run: `docker compose -f compose.test.yaml up -d test-db && TEST_DATABASE_URL=postgres://hamdars_test:test-only-password@localhost:55432/hamdars_test node --test test/database.test.mjs`

Expected: FAIL with missing database helper/schema; it must not silently skip when `TEST_DATABASE_URL` is absent.

- [ ] **Step 3: Add `pg`, the pool, migration runner, and initial schema.** Add the `pg` runtime dependency. In `migrations/001_initial.sql`, create `groups`, `users`, `auth_sessions`, `study_sessions`, `personal_streak_goals`, and `group_streak_goals`; encode the documented invariants using checks, foreign keys, `ON DELETE CASCADE` where specified, unique keys, and the partial unique active-session index. Require `effective_day % 86_400_000 = 0`. For a new group, reserve the user identity with `nextval(pg_get_serial_sequence('users','id'))`, insert the group with that owner ID, then insert that user in the same transaction so the deferred composite membership foreign key is valid at commit. No SQLite syntax or data importer.
- [ ] **Step 4: Write `docs/invariants.md`** as the operator/developer reference for normalization, group ownership, auth digests/expiry, study-session bounds, goals/history, isolation, and units. Keep the list aligned with the database checks and API tests.
- [ ] **Step 5: Run the focused tests and confirm they pass.** Exercise migration repeatability/concurrency and all direct constraint violations against a real PostgreSQL test database.

Run: `TEST_DATABASE_URL=postgres://hamdars_test:test-only-password@localhost:55432/hamdars_test node --test test/database.test.mjs`

Expected: PASS with all database invariant assertions.

---

### Task 2: Move application behavior from SQLite to PostgreSQL

**Files:**
- Modify: `server.mjs`
- Modify: `test/server.test.mjs`
- Modify: `test/helpers/postgres.mjs`
- Modify: `test/database.test.mjs`
- Modify: `package.json`

**Interfaces:**
- `createApp({ pool, now, timeZone, secureCookies, trustProxy } = {})` returns `{ server, pool, close() }`; `close()` is idempotent, closes the HTTP server, then awaits `pool.end()`.
- `startApp({ pool, host, port, ...options })` awaits `migrate(pool)` before listening when run as the main module; tests inject a pool and call `migrate(pool)` through the test helper. Migration failure closes the pool and rejects before the server listens.
- Replace all `DatabaseSync` calls with parameterized `pool.query` calls (`$1`, `$2`, …). Preserve JSON API contracts and convert PostgreSQL `BIGINT` milliseconds into JavaScript safe integers at the database boundary.

- [ ] **Step 1: Port the existing integration fixture to isolated PostgreSQL schemas.** Replace `dbPath: ':memory:'` with `createTestDatabase(t)`, change direct `app.db.prepare(...)` assertions to awaited parameterized SQL, and retain all current test names and API expectations.
- [ ] **Step 2: Add failing behavior tests** named `concurrent duplicate registration rolls back the losing group`, `health check reports PostgreSQL readiness`, `health check returns 503 after PostgreSQL becomes unavailable`, and `database migration failure prevents listening`. Assert the duplicate response is `409`, only one user/group exists, healthy response is `{ ok: true }`, unavailable DB returns `503`, and failed migration leaves `server.listening === false`.
- [ ] **Step 3: Run the server tests and verify they fail** against the current SQLite implementation or missing PostgreSQL adapter.

Run: `TEST_DATABASE_URL=postgres://hamdars_test:test-only-password@localhost:55432/hamdars_test node --test test/server.test.mjs`

Expected: FAIL on the new PostgreSQL-specific tests, with no silent SQLite fallback.

- [ ] **Step 4: Convert `server.mjs` to asynchronous PostgreSQL queries.** Await auth/session, group/member/session, streak, goal, and study operations. Use a checked-out client for registration transactions; return `409` for the named username-unique violation and roll back all group/user writes. Use `INSERT ... ON CONFLICT ... DO NOTHING` against the partial active-session index so parallel starts remain idempotent. Make `/api/health` verify `SELECT 1` and return a non-200 readiness result on DB failure.
- [ ] **Step 5: Run all database and server tests.** Confirm existing login, invite, isolation, timers, streak, restart/persistence, malformed input, proxy, and expiry behavior remains unchanged on PostgreSQL.

Run: `TEST_DATABASE_URL=postgres://hamdars_test:test-only-password@localhost:55432/hamdars_test npm test`

Expected: PASS, including the two new race/readiness cases and all pre-existing API behavior.

---

### Task 3: Docker Compose deployment, operations docs, and cutover cleanup

**Files:**
- Create: `Dockerfile`
- Create: `.dockerignore`
- Create: `compose.yaml`
- Modify: `compose.test.yaml`
- Create: `Caddyfile`
- Modify: `.env.example`
- Modify: `README.md`
- Delete after verification only: `data/focus.db`, `data/focus.db-shm`, `data/focus.db-wal`, `artifacts/browser-test.db`, `artifacts/browser-test.db-shm`, `artifacts/browser-test.db-wal` (only those files if present)

**Interfaces:**
- `compose.yaml` services are named `app`, `db`, and `proxy`; only `proxy` publishes `80:80` and `443:443`. PostgreSQL is reachable to `app` only and persists in a named volume; Caddy data/config also use named volumes.
- The app receives `DATABASE_URL`, `APP_TIMEZONE`, `COOKIE_SECURE=true`, and `TRUST_PROXY=true`; the proxy preserves the original `Host` and forwards client IP headers.
- `compose.test.yaml` defines an ephemeral PostgreSQL test service and a `tests` service that runs `npm test` with `TEST_DATABASE_URL`; no production volume/credentials are shared.
- `.env.example` contains `DOMAIN=localhost`, `POSTGRES_USER=hamdars`, `POSTGRES_DB=hamdars`, and an explicitly replaceable password placeholder; `.env` remains gitignored.

- [ ] **Step 1: Add the deployment configuration.** Build a non-root Node 24 Alpine app image; ignore `.git`, `.env`, `node_modules`, SQLite data, and generated artifacts in the build context. Compose PostgreSQL 17 with a health check and persistent named volume, an app health check and migration-before-listen behavior, and Caddy 2 with persistent certificate/config volumes. Do not publish app or database ports.
- [ ] **Step 2: Validate Compose configuration and image build.**

Run: `docker compose --env-file .env.example config --quiet && docker compose --env-file .env.example build`

Expected: exit code 0; the app image builds without copying `.env` or SQLite data.

- [ ] **Step 3: Add the isolated test runner to `compose.test.yaml` and run the PostgreSQL suite in Docker.** Reuse its dedicated ephemeral `test-db`; never attach the tests service to `compose.yaml`'s production database or volume.

Run: `docker compose -f compose.test.yaml up --build --abort-on-container-exit --exit-code-from tests`

Expected: test service exits 0 after all `npm test` assertions pass against its disposable PostgreSQL database.

- [ ] **Step 4: Rewrite the Persian README deployment and operations instructions.** Document `.env` setup and strong password generation, `docker compose up -d`, local `localhost` TLS behavior, public DNS/ports for automatically trusted HTTPS, health/log commands, database backup/restore using `pg_dump`/`pg_restore`, volume persistence, migration-on-start upgrades, test commands, and the fact that old SQLite records are not imported.
- [ ] **Step 5: Run final verification and an app smoke test.** Validate the Compose config, run `npm test` and `npm run check`, start a fresh stack, verify health and a register/login/dashboard/study request flow, and confirm PostgreSQL persists through an app restart.
- [ ] **Step 6: Remove only the explicitly listed legacy SQLite files.** Do this after the fresh PostgreSQL stack and tests pass; do not remove any other ignored files or directories.

---
