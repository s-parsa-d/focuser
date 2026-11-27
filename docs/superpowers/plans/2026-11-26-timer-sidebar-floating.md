# Timer Sidebar and Floating Window Implementation Plan

**Goal:** Move the fullscreen timer settings off the dashboard into a timer destination, with an always-on-top study timer for reading notes.

**Design:** Keep the existing vanilla web app, server timestamp calculations, preferences and fullscreen behavior. Add a hash-based timer view to the sidebar and retain navigation on mobile. Use the browser's Document Picture-in-Picture API for a small movable window with live elapsed time, session status and the existing start/stop action. A normal popup cannot guarantee always-on-top, so unsupported browsers receive an explicit explanation. The parent tab must stay open; the browser controls placement.

**Files:** `public/index.html`, `public/styles.css`, `public/app.js`, `test/clock.test.mjs`, `README.md`.

**Constraints:** No dependencies, no server/storage/schema changes, no changes to the study session semantics. Reuse the existing clock preferences and render path. Do not create or modify real user data during verification.

## Task 1: Dedicated timer view
- [x] Add tests for hash navigation, current sidebar state and dashboard restoration.
- [x] Move the existing clock card into a hidden sibling view and add desktop/mobile timer navigation.
- [x] Keep errors visible in either view and expose the shared study action in the timer view.

## Task 2: Floating timer
- [x] Add failing tests for unsupported/denied requests, successful rendering, settings/server corrections, focus/reopen and closing without stopping the session.
- [x] Implement native Document Picture-in-Picture with a same-origin stylesheet and template, accessible controls and window lifecycle cleanup.
- [x] Render from the existing server-derived timestamp, refresh while the parent is hidden using timers belonging to the visible floating window, and mirror busy/auth/connection states.

## Task 3: Verification
- [x] Run `npm test` and `npm run check`.
- [x] Test dashboard/timer navigation, fullscreen, live time and study controls through the browser on an isolated test database. Actual PiP creation was attempted but the embedded browser rejected it with InvalidStateError: Internal error: no window; successful creation/lifecycle is covered with the browser API test double, not a real independent browser.
- [x] Check narrow/mobile layout and unsupported-browser explanation.
- [x] Document supported context, parent-tab lifetime and browser placement limitations.

## Verification outcome

`npm test`: 27 passed, 0 failed. `npm run check`: passed. Browser: dedicated view, running timer, digit settings, fullscreen entry/exit, mobile 390px controls and return to members view verified. Screenshot rendering could not be visually inspected by this model; mobile widths and control positions were checked from rendered DOM geometry. Real cross-application always-on-top behavior remains unverified because the available embedded browser cannot create a Document PiP window. No production database changes, dependencies or commits.
