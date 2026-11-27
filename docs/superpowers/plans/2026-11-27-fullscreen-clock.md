# Fullscreen Clock Implementation Plan

> **For agentic workers:** Use executing-plans to implement this small change inline.

**Goal:** Add a quiet, customizable fullscreen local clock, with all controls on the dashboard.

**Architecture:** Add an isolated clock-only fullscreen surface and a dashboard settings card. Use the browser Fullscreen API, the existing bundled font and system font stacks, and guarded localStorage. Keep the study timer and API unchanged.

**Tech Stack:** Existing vanilla HTML/CSS/JavaScript and Node test runner; no dependencies.

## Constraints

- Persian RTL interface; the clock itself reads left to right.
- Fullscreen contains only time, without controls, labels, date, notifications, or decoration.
- Dashboard controls: font, size, color, seconds; persist locally with validated defaults.
- Default: dark background, large light numerals, Vazirmatn, no seconds.
- Escape exits; focus returns to the entry button. Explain this before entry.
- Unsupported or denied fullscreen shows an accessible dashboard message.
- Suppress automatic authentication dialogs during entry/fullscreen, and defer them until exit.
- No dependencies, backend changes, remote font services, or git commits.

## Review Focus

- Broken/blocked storage must not stop startup or changing clock appearance.
- Fullscreen failure must leave a usable page and recover deferred authentication.
- A session expiring during fullscreen must not reveal a dialog over the clock.
- Clock must fit mobile portrait and desktop, including widest font/size with seconds.
- Clock must reflect device time after backgrounding; study timing must keep working.

## Task 1: Implement and verify the complete clock feature

**Files:** Modify `public/index.html`, `public/app.js`, `public/styles.css`. Add `test/clock.test.mjs`.

- [ ] Add Node VM behavior tests against the existing frontend script for preference validation, persistence failures, clock rendering, fullscreen entry/exit/failure, and deferred auth. Run and confirm failure before implementing.
- [ ] Add dashboard settings/preview and a separate fullscreen surface containing a single time element. Keep all configuration outside fullscreen.
- [ ] Add scoped styling, responsive font sizing, local preferences, fresh local time rendering, native fullscreen entry/exit, and deferred-auth cleanup. Reuse the existing timer tick.
- [ ] Run `npm test` and `npm run check`.
- [ ] Test real browser interactions: settings, reload persistence, enter fullscreen, Esc, clock-only content, auth expiry, and narrow viewport fit. Report any browser limitation.
