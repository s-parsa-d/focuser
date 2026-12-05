# Domain invariants

The application validates input before queries; PostgreSQL remains the authority for invariants that must survive races, bugs, and alternate clients.

## Accounts and groups

- Usernames are normalized to lowercase and match ASCII `[a-z0-9_]{3,24}`. The database stores only this canonical form and enforces uniqueness.
- Passwords are stored only as `scrypt:<32 lowercase hex salt>:<128 lowercase hex derived key>`; plaintext passwords never enter PostgreSQL.
- Every user belongs to one existing group. Invite codes are unique uppercase ASCII alphanumeric strings of exactly eight characters.
- Every group owner is a user in that same group. `groups_owner_must_be_member` is deferred until transaction commit so a newly registered user and their group can be inserted atomically.
- Registration is one transaction. A duplicate-username race fails as a whole; it must not leave the losing registration's group behind.
- API reads and writes derive the group from the authenticated database user. Caller-provided IDs never grant access to another user's records.

## Sessions and study time

- Auth cookies contain a random 32-byte token; only its lowercase 64-character SHA-256 hex digest is stored. Expiry is checked on every authenticated request.
- Auth sessions, study sessions, and personal goals are removed when their user is removed. Group goals survive individual member removal; removing a group cascades its users and group goals.
- Epoch times are non-negative integer milliseconds. Public durations remain integer seconds.
- A study session's end is null (active) or at/after its start and at most 86,400,000 milliseconds later.
- A partial unique index allows no more than one active session for each user. Starting when one is active and stopping when none is active are idempotent operations.
- Old active sessions are closed at their start plus 24 hours before they are used for dashboard or streak totals.

## Streak goals

- Personal goals are controlled by their user; group goals are controlled only by the current group's owner.
- Goal minutes are integers in the inclusive range 1–1440.
- Effective days are UTC-midnight epoch milliseconds (`effective_day % 86_400_000 = 0`). A subject has at most one goal per effective day.
- Goal rows are historical facts: changing a target creates/updates the appropriate effective-day record and does not rewrite earned past days.
- Group-goal member limits are at least one. Members who joined after activation become eligible on the following local calendar day; application streak calculations use the configured timezone.
- Streaks are derived from the session and goal history; there is no mutable streak counter or scheduled updater.
