# PostgreSQL and self-hosted deployment — design

## Intent

Make Hamdars a dependable single-host self-hosted app, backed only by PostgreSQL, with a reproducible Docker Compose deployment. The existing SQLite contents are explicitly disposable: initialize a new empty PostgreSQL database and do not build a data importer. Preserve the current product behavior and API while rebuilding persistence and deployment around that target.

## Approaches

1. **Chosen: `pg` plus versioned SQL migrations; Compose with PostgreSQL and Caddy.** Keeps the application in its existing plain JavaScript/Node style, makes schema rules and transactions explicit, and gives the operator one `docker compose up -d` path with persistent database storage and automatic HTTPS for a configured domain.
2. **ORM plus migrations (e.g. Prisma).** Improves generated query/model ergonomics, but adds a larger runtime/tooling surface for this small existing application and does not remove the need to understand database constraints.
3. **PostgreSQL only, with an externally managed reverse proxy.** Fewer containers, but leaves TLS and an important part of “ready to deploy” to undocumented operator setup; not the default chosen here.

No SQLite compatibility mode or import path is planned. The old ignored SQLite database files will be removed after the PostgreSQL implementation and tests are verified; source, UI, and project history remain intact.

## Goals

- Replace all application reads and writes with PostgreSQL through `pg`; preserve routes, response shapes, session security, timezone calculations, study timing, and streak semantics.
- Store schema changes as ordered SQL migrations, applied safely and once under a PostgreSQL advisory lock.
- Record the domain invariants in `docs/invariants.md` and enforce them in database constraints/indexes and application transactions where appropriate.
- Test those invariants against real PostgreSQL, including duplicate registration, foreign-key/cascade behavior, one-active-session concurrency, session bounds, streak-goal ranges, group ownership, and per-group isolation.
- Provide a production Dockerfile and Compose stack for the app, PostgreSQL, and Caddy; keep PostgreSQL private, persist its data, expose only HTTP(S) through Caddy, and document secrets, DNS/TLS, upgrades, backup, restore, and test commands.
- Add database-aware readiness/health checks and graceful connection-pool shutdown.

## Non-goals

- Importing, retaining, or migrating existing SQLite records.
- Changing the UI, user-facing feature set, API contract, password/session model, or calendar rules.
- Supporting multiple application replicas, shared rate limiting, Kubernetes, hosted services, or an external proxy as the primary documented deployment.
- Replacing the existing product code wholesale; “from scratch” applies to the fresh PostgreSQL schema and deployment path, not deleting the working product/UI.

## Invariants to codify

- A username is normalized to lowercase ASCII `[a-z0-9_]`, length 3–24, and unique; passwords are never stored in plaintext.
- Every user belongs to exactly one existing group. Every group has one owner, and the owner is a member of that same group. Invite codes are unique, normalized uppercase, and eight characters.
- Only a group owner may change that group’s goal; users may only change their own personal goal. Goal values are integer minutes in `[1, 1440]`; historical effective-day rows are retained, unique per subject/day, and encoded at UTC midnight (`effective_day % 86_400_000 = 0`).
- A user has at most one active study session. End time is null or in `[started_at, started_at + 24h]`; starting/stopping is idempotent and timed-out sessions are capped at 24 hours.
- Auth sessions reference an existing user, store only a 64-character token digest, and are accepted only while unexpired. Deleting a user cascades their sessions, goals, and auth records where the existing domain semantics require it.
- Reads and writes are scoped to the authenticated user’s group; registration is atomic, so failed or racing signup cannot leave an orphan group or duplicate username.
- Persisted epoch timestamps remain integer milliseconds; public duration values remain seconds. Streak results are derived from sessions and historical goals, not mutable counters.

## Deployment decisions

- Keep the app as plain JavaScript and the existing Node HTTP server; add only the `pg` runtime dependency.
- Use `node:24-alpine`, `postgres:17-alpine`, and `caddy:2-alpine`; compose named volumes persist PostgreSQL and Caddy state.
- Caddy is the only published service (80/443). App and PostgreSQL have no host-published ports; the app trusts forwarded client IPs only in this private proxy-only Compose topology.
- Use a `.env` file ignored by Git for the database password and domain. Default local deployment can use `localhost`; public HTTPS requires a DNS name pointing to the host and inbound ports 80/443.
- Apply migrations on app startup, guarded by a PostgreSQL advisory lock and a migration ledger. A fresh volume creates a fresh empty database.
- PostgreSQL integration tests use an isolated test database/service and never point at the deployment database.

## Acceptance

- Existing functional tests retain their behavior against PostgreSQL, with added invariant and migration tests.
- `npm test`, static syntax checks, and the documented PostgreSQL integration test command pass.
- `docker compose config` validates; the app image builds; a fresh Compose stack becomes healthy; smoke tests can register/login, create/join a group, start/stop study, and read dashboard/streak data through the app.
- README instructions cover first boot, local/private vs public TLS, persistent storage, backup/restore, safe upgrades, testing, and the explicit absence of a SQLite import.
