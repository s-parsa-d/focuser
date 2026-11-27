# Personal and group study streaks

## Intent and scope
Add independent configurable personal and group daily study streaks. A group day qualifies only when every eligible member individually reaches the group target. A personal day uses only that person's study. The creator leads the group and alone can configure its target; every user controls only their own target.

## Decisions
- Use the existing Node/SQLite application, Persian interface and configured calendar timezone (Asia/Tehran by default), without dependencies.
- Add compact personal and group streak cards and goal forms in the existing group/reports view. Preserve the home screen, countdown, fullscreen and floating timer.
- Goals are integer minutes from 1 to 1440. Meeting the target (at least the configured duration) qualifies. Goals start disabled until explicitly configured.
- First configuration takes effect today. Subsequent changed values take effect tomorrow; preserve historical goal values. Re-saving the same active/pending value is idempotent. Saving the active value cancels tomorrow's pending change.
- Count a day once. Current streak includes today if qualified; otherwise retain the run through yesterday until today's deadline. A missed completed day breaks the current run. Also display best run and today's progress.
- Derive streaks from existing study sessions, including live sessions, splitting across calendar midnights with the existing 24-hour session cap. No browser authority or scheduled worker.
- Existing groups gain their earliest member as leader without deleting or replacing records. New group creators become leaders in the registration transaction.
- Members already in the group when its target is activated participate immediately. Members joining later participate from tomorrow, avoiding loss of a day the group already earned.

## Approaches
Use historical goal rows and derive daily qualification from the authoritative sessions: this preserves prior targets and works across restarts without a job. A single mutable goal would rewrite the meaning of previous days. A scheduled increment counter would require backfill and missed-job recovery. Choose historical goals with derived streaks as the smallest reliable fit.

## Checks
Cover leader authorization, isolation between users/groups, validation, target boundary, daily reset, consecutive/missed days, independent personal and group results, live/midnight sessions, changed goals, later joins, migration/restart, and accessible responsive forms. No notifications, grace tokens, leader transfer or membership management in this change.
