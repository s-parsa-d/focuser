import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { setImmediate } from 'node:timers/promises';

const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

function frontend({ saved = null, storageBlocked = false, fullscreenDenied = false, fullscreenSupported = true, pipSupported = false, pipDenied = false } = {}) {
  const nodes = new Map();
  const stored = new Map(saved === null ? [] : [['hamdars.clock', saved]]);
  const links = ['#main', '#timerView', '#groupView'].map(hash => ({ hash, classList: { toggle(name, value) { this[name] = value; } }, setAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; } }));
  const document = { documentElement: { dataset: {} }, fullscreenElement: null, activeElement: null, hidden: false, body: { children: [{ inert: false }, { inert: true }] }, addEventListener() {}, querySelectorAll(selector) { return selector === '.rail-link' ? links : []; }, async exitFullscreen() { this.fullscreenElement = null; }, getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, {
      value: '', checked: false, hidden: false, disabled: false, textContent: '', open: false,
      style: { values: {}, setProperty(key, value) { this.values[key] = value; } },
      classList: { toggle(name, value) { this[name] = value; } }, firstElementChild: { setAttribute() {} },
      focus() { document.activeElement = this; }, scrollIntoView() { this.scrolled = true; },
      addEventListener(name, handler) { this[name] = handler; },
      append() {}, replaceChildren() {},
      content: { cloneNode() { return {}; } },
      showModal() { this.open = true; },
      setAttribute(key, value) { this[key] = value; },
    });
    return nodes.get(id);
  } };
  document.getElementById('clockFloatingButton').setAttribute('aria-pressed', 'false');
  const screen = document.getElementById('clockScreen');
  if (fullscreenSupported) screen.requestFullscreen = async () => {
    if (fullscreenDenied) throw new Error('Denied');
    document.fullscreenElement = screen;
  };
  const pipNodes = new Map();
  const pipWindow = { closed: false, intervals: new Map(), document: { title: '', documentElement: { dataset: {} }, head: { append() {} }, body: { append() {} }, createElement: () => ({}), getElementById(id) { if (!pipNodes.has(id)) pipNodes.set(id, { textContent: '', disabled: false, style: { setProperty() {} }, addEventListener(name, handler) { this[name] = handler; } }); return pipNodes.get(id); } }, setInterval(fn, ms) { this.intervals.set(ms, fn); return ms; }, clearInterval(id) { this.intervals.delete(id); }, addEventListener(name, handler) { this[name] = handler; }, focus() { this.focused = true; }, close() { this.closed = true; this.pagehide?.(); } };
  const window = { scrollTo(options) { this.scrollPosition = options.top; }, location: { hash: '', href: 'http://localhost:3000/' }, isSecureContext: true, ...(pipSupported ? { documentPictureInPicture: { async requestWindow() { if (pipDenied) throw new Error('Denied'); pipWindow.closed = false; return pipWindow; } } } : {}) };
  let time = 1000;
  let timerId = 0;
  const timers = new Map();
  const context = vm.createContext({ document, window, URL, HTMLElement: class {}, Intl, Date, console, performance: { now: () => time },
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, at: time + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    localStorage: {
      getItem(key) { if (storageBlocked) throw new Error('Blocked'); return stored.get(key) ?? null; },
      setItem(key, value) { if (storageBlocked) throw new Error('Blocked'); stored.set(key, value); },
    },
    requestAnimationFrame(callback) { callback(); },
  });
  vm.runInContext(source, context);
  return { run: code => vm.runInContext(code, context), node: id => document.getElementById(id), document, stored, window, links, pipWindow, pipNode: id => pipWindow.document.getElementById(id),
    async advance(ms) {
      time += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= time) { timers.delete(id); timer.callback(); }
      }
      await setImmediate();
    },
  };
}

function studyPage(options) {
  const page = frontend(options);
  page.node('clockScreen').hidden = true;
  page.run(`
    state.user = { id: 7 }; state.loading = false;
    state.dashboard = { members: [{ id: 7, studying: false, startedAt: null }] };
    const requests = [];
    api = async path => { requests.push(path); };
    syncDashboard = async () => {
      state.dashboard.members[0].studying = requests.at(-1) === 'study/start';
      state.dashboard.members[0].startedAt = 1000;
      return true;
    };
  `);
  return page;
}

test('starting study shows 3, 2, 1 before recording study and keeps the clock open', async () => {
  const page = studyPage();
  const starting = page.run('toggleStudy()');
  await setImmediate();
  assert.equal(page.node('clockScreen').hidden, false);
  assert.equal(page.document.fullscreenElement, page.node('clockScreen'));
  assert.equal(page.node('studyCountdown').textContent, '۳');
  assert.equal(page.node('fullscreenClock').hidden, true);
  assert.equal(page.node('studyButton').disabled, true);
  assert.equal(page.run('requests.length'), 0);
  page.run('renderClock()');
  assert.equal(page.node('studyCountdown').textContent, '۳');
  await page.run('toggleStudy()');
  for (const digit of ['۲', '۱']) {
    await page.advance(1000);
    assert.equal(page.node('studyCountdown').textContent, digit);
    assert.equal(page.run('requests.length'), 0);
  }
  await page.advance(1000);
  await starting;
  assert.equal(page.run('requests.join(",")'), 'study/start');
  assert.equal(page.run('currentMember().studying'), true);
  assert.equal(page.node('studyCountdown').hidden, true);
  assert.equal(page.node('fullscreenClock').hidden, false);
  assert.equal(page.node('clockScreen').hidden, false);
  assert.equal(page.node('studyButton').disabled, false);
});

test('Escape cancels the countdown without starting study and restores the start button', async () => {
  const page = studyPage();
  page.node('studyButton').focus();
  const starting = page.run('toggleStudy()');
  await setImmediate();
  await page.advance(1000);
  await page.run('handleClockKeydown({ key: "Escape" })');
  page.run('handleClockFullscreenChange()');
  await starting;
  await page.advance(5000);
  assert.equal(page.run('requests.length'), 0);
  assert.equal(page.run('currentMember().studying'), false);
  assert.equal(page.node('clockScreen').hidden, true);
  assert.equal(page.node('studyButton').disabled, false);
  assert.equal(page.document.activeElement, page.node('studyButton'));
});

test('study countdown covers the page even when browser fullscreen is denied or unsupported', async () => {
  for (const options of [{ fullscreenDenied: true }, { fullscreenSupported: false }]) {
    const page = studyPage(options);
    const starting = page.run('toggleStudy()');
    await setImmediate();
    assert.equal(page.node('clockScreen').hidden, false);
    assert.equal(page.node('studyCountdown').textContent, '۳');
    for (let second = 0; second < 3; second++) await page.advance(1000);
    await starting;
    assert.equal(page.run('requests.join(",")'), 'study/start');
    await page.run('handleClockKeydown({ key: "Escape" })');
    assert.equal(page.node('clockScreen').hidden, true);
  }
});

test('a failed start returns to the page and shows the server error', async () => {
  const page = studyPage({ fullscreenDenied: true });
  page.run('api = async () => { throw new Error("Connection failed"); }');
  const starting = page.run('toggleStudy()');
  await setImmediate();
  for (let second = 0; second < 3; second++) await page.advance(1000);
  await starting;
  assert.equal(page.node('clockScreen').hidden, true);
  assert.equal(page.node('errorBanner').hidden, false);
  assert.equal(page.node('errorMessage').textContent, 'Connection failed');
  assert.equal(page.node('studyButton').disabled, false);
});

test('countdown follows English digit settings and elapsed time after a delayed tick', async () => {
  const page = studyPage();
  page.run('clockState.settings.digits = "en"');
  const starting = page.run('toggleStudy()');
  await setImmediate();
  assert.equal(page.node('studyCountdown').textContent, '3');
  await page.advance(2100);
  assert.equal(page.node('studyCountdown').textContent, '1');
  assert.equal(page.run('requests.length'), 0);
  await page.advance(900);
  await starting;
  assert.equal(page.run('requests.join(",")'), 'study/start');
});

test('stopping study skips the countdown and does not open fullscreen', async () => {
  const page = studyPage();
  page.run('state.dashboard.members[0].studying = true');
  await page.run('toggleStudy()');
  assert.equal(page.run('requests.join(",")'), 'study/stop');
  assert.equal(page.node('clockScreen').hidden, true);
  assert.equal(page.run('currentMember().studying'), false);
});

test('streak cards show personal and all-member progress with leader-only group settings', () => {
  const page = frontend();
  page.run(`
    state.user = { id: 7 };
    state.dashboard = { group: { ownerId: 7 }, streaks: {
      personal: { enabled: true, goalMinutes: 120, pendingGoalMinutes: null, current: 4, best: 8, todayComplete: false, todaySeconds: 3600 },
      group: { enabled: true, goalMinutes: 60, pendingGoalMinutes: 90, current: 2, best: 5, todayComplete: true, completedMembers: 3, totalMembers: 3 }
    } };
    renderStreaks();
  `);
  assert.equal(page.node('personalStreakCurrent').textContent, '۴');
  assert.equal(page.node('groupStreakCurrent').textContent, '۲');
  assert.equal(page.node('personalStreakProgress').value, 3600);
  assert.equal(page.node('personalStreakProgress').max, 7200);
  assert.match(page.node('groupStreakStatus').textContent, /۳.*۳/);
  assert.match(page.node('groupStreakGoal').textContent, /از فردا: ۱ ساعت و ۳۰ دقیقه/);
  assert.equal(page.node('groupStreakMinutes').value, 90);
  assert.equal(page.node('groupStreakForm').hidden, false);
  page.run('state.dashboard.group.ownerId = 8; renderStreaks()');
  assert.equal(page.node('groupStreakForm').hidden, true);
});

test('dashboard flames distinguish personal and group streaks and update their counts', () => {
  const page = frontend();
  page.run(`
    state.user = { id: 7 };
    state.dashboard = { group: { ownerId: 7 }, streaks: {
      personal: { enabled: true, goalMinutes: 120, current: 4, best: 8, todayComplete: false, todaySeconds: 3600 },
      group: { enabled: true, goalMinutes: 60, current: 2, best: 5, todayComplete: true, completedMembers: 3, totalMembers: 3 }
    } };
    renderStreaks();
  `);
  assert.equal(page.node('personalStreakCount').textContent, '۴');
  assert.equal(page.node('groupStreakCount').textContent, '۲');
  assert.match(page.node('personalStreakIndicator')['aria-label'], /استریک شخصی.*۴ روز/);
  assert.match(page.node('groupStreakIndicator')['aria-label'], /استریک گروهی.*۲ روز/);
  assert.match(page.node('personalStreakTooltip').textContent, /استریک شخصی/);
  assert.match(page.node('groupStreakTooltip').textContent, /استریک گروهی/);
  assert.equal(page.node('personalStreakIndicator').classList.complete, false);
  assert.equal(page.node('groupStreakIndicator').classList.complete, true);
  page.run('state.dashboard.streaks.personal.current = 5; renderStreaks()');
  assert.equal(page.node('personalStreakCount').textContent, '۵');
});

test('dashboard flames show unconfigured goals and clear private counts for guests', () => {
  const page = frontend();
  page.run(`
    state.user = { id: 7 };
    state.dashboard = { group: { ownerId: 7 }, streaks: {
      personal: { enabled: false, current: 0, best: 0 },
      group: { enabled: true, goalMinutes: 60, current: 3, best: 3, todayComplete: true, completedMembers: 2, totalMembers: 2 }
    } };
    renderStreaks();
  `);
  assert.equal(page.node('personalStreakCount').textContent, '۰');
  assert.match(page.node('personalStreakTooltip').textContent, /هدف.*تعیین/);
  assert.equal(page.node('personalStreakIndicator').classList.inactive, true);
  page.run('state.user = null; state.dashboard = null; renderStreaks()');
  for (const kind of ['personal', 'group']) {
    assert.equal(page.node(kind + 'StreakCount').textContent, '—');
    assert.match(page.node(kind + 'StreakTooltip').textContent, /وارد شو/);
    assert.equal(page.node(kind + 'StreakIndicator').classList.complete, false);
  }
});

test('streak polling preserves a draft goal and guest reset hides private progress', () => {
  const page = frontend();
  page.run(`
    state.user = { id: 7 };
    state.dashboard = { group: { ownerId: 7 }, streaks: {
      personal: { enabled: true, goalMinutes: 120, pendingGoalMinutes: null, current: 3, best: 4, todayComplete: false, todaySeconds: 0 },
      group: { enabled: false, goalMinutes: null, pendingGoalMinutes: null, current: 0, best: 0, todayComplete: false, completedMembers: 0, totalMembers: 0 }
    } };
    renderStreaks();
    streakState.personal.dirty = true;
  `);
  page.node('personalStreakMinutes').value = '150';
  page.run('renderStreaks()');
  assert.equal(page.node('personalStreakMinutes').value, '150');
  page.run('state.user = null; state.dashboard = null; renderStreaks()');
  assert.equal(page.node('personalStreakCurrent').textContent, '—');
  assert.equal(page.node('personalStreakFields').disabled, true);
  assert.equal(page.node('groupStreakForm').hidden, true);
  assert.equal(Number(page.node('personalStreakMinutes').value), 120);
  assert.equal(page.run('streakState.personal.dirty'), false);
});

test('saving a personal goal uses the authenticated endpoint and clears its draft', async () => {
  const page = frontend();
  page.run(`
    state.user = { id: 7 }; state.dashboard = { group: { ownerId: 8 } };
    state.loading = false;
    const requests = [];
    api = async (path, body) => { requests.push({ path, body }); return { ok: true, effectiveDate: '2026-11-27' }; };
    syncDashboard = async () => true;
    streakState.personal.dirty = true;
  `);
  page.node('personalStreakMinutes').value = '150';
  await page.run('saveStreakGoal({ preventDefault() {} }, "personal")');
  assert.equal(page.run('requests[0].path'), 'streak/personal');
  assert.equal(page.run('requests[0].body.minutes'), 150);
  assert.equal(page.run('streakState.personal.dirty'), false);
  assert.equal(page.run('streakState.personal.busy'), false);
  await page.run('saveStreakGoal({ preventDefault() {} }, "group")');
  assert.equal(page.run('requests.length'), 1);
});

test('sidebar switches between separate home, timer and group pages', () => {
  const page = frontend();
  for (const [hash, visible, title, selected] of [
    ['#timerView', 'timerView', 'timerViewTitle', 1],
    ['#groupView', 'groupView', 'groupViewTitle', 2],
    ['#main', 'dashboardView', 'greeting', 0],
    ['', 'dashboardView', 'greeting', 0],
    ['#unknown', 'dashboardView', 'greeting', 0],
  ]) {
    page.window.location.hash = hash;
    page.run('renderView()');
    for (const id of ['dashboardView', 'timerView', 'groupView']) assert.equal(page.node(id).hidden, id !== visible);
    assert.equal(page.document.activeElement, page.node(title));
    assert.equal(page.window.scrollPosition, 0);
    page.links.forEach((link, index) => assert.equal(link['aria-current'], index === selected ? 'page' : undefined));
  }
});

test('old member and report links open the combined group page', () => {
  const page = frontend();
  for (const hash of ['#membersSection', '#activitySection']) {
    page.window.location.hash = hash;
    page.run('renderView()');
    assert.equal(page.node('dashboardView').hidden, true);
    assert.equal(page.node('timerView').hidden, true);
    assert.equal(page.node('groupView').hidden, false);
    assert.equal(page.links[2]['aria-current'], 'page');
    assert.equal(page.node(hash.slice(1)).scrolled, true);
  }
});

test('theme choices persist, reject unknown values and tolerate blocked storage', () => {
  const page = frontend();
  page.run('loadTheme()');
  assert.equal(page.document.documentElement.dataset.theme, 'blue');
  for (const theme of ['purple', 'red', 'dark']) {
    page.run(`setTheme('${theme}')`);
    assert.equal(page.document.documentElement.dataset.theme, theme);
    assert.equal(page.stored.get('hamdars.theme'), theme);
    page.run('loadTheme()');
    assert.equal(page.document.documentElement.dataset.theme, theme);
  }
  page.stored.set('hamdars.theme', 'invalid');
  page.run('loadTheme()');
  assert.equal(page.document.documentElement.dataset.theme, 'blue');
  page.run('setTheme("__proto__")');
  assert.equal(page.document.documentElement.dataset.theme, 'blue');
  const blocked = frontend({ storageBlocked: true });
  assert.doesNotThrow(() => blocked.run('loadTheme(); setTheme("dark")'));
  assert.equal(blocked.document.documentElement.dataset.theme, 'dark');
});

test('floating timer reports unsupported and denied requests without leaving controls busy', async () => {
  for (const options of [{}, { pipSupported: true, pipDenied: true }]) {
    const page = frontend(options);
    await page.run('openFloatingClock()');
    assert.equal(page.node('clockError').hidden, false);
    assert.ok(page.node('clockError').textContent.length > 0);
    assert.equal(page.node('clockFloatingButton').disabled, false);
    assert.equal(page.node('clockFloatingButton')['aria-pressed'], 'false');
  }
});

test('floating timer follows study timestamps and settings and survives a hidden parent', async () => {
  const page = frontend({ pipSupported: true });
  page.run('loadClockSettings(); state.user = { id: 7 }; state.loading = false; state.connected = true; state.dashboard = { members: [{ id: 7, studying: true, startedAt: 100000 }] }; state.serverNow = 5515000; state.syncedAt = 1000;');
  await page.run('openFloatingClock()');
  assert.equal(page.node('clockFloatingButton')['aria-pressed'], 'true');
  assert.equal(page.pipNode('floatingClock').textContent, '۰۱:۳۰:۱۵');
  assert.equal(page.pipNode('floatingStudyButton').textContent, 'پایان مطالعه');
  page.document.hidden = true;
  page.run('state.serverNow = 5520000');
  page.pipWindow.intervals.get(1000)();
  assert.equal(page.pipNode('floatingClock').textContent, '۰۱:۳۰:۲۰');
  page.node('clockSeconds').checked = false;
  page.node('clockDigits').value = 'en';
  page.run('saveClockSettings()');
  assert.equal(page.pipNode('floatingClock').textContent, '01:30');
  assert.equal(page.pipWindow.intervals.has(5000), true);
  page.run('state.busy = true; renderClock()');
  assert.equal(page.pipNode('floatingStudyButton').disabled, true);
  page.run('state.busy = false; state.dashboard.members[0].studying = false; renderClock()');
  assert.equal(page.pipNode('floatingClock').textContent, '00:00');
  assert.equal(page.pipNode('floatingStudyButton').textContent, 'شروع مطالعه');
});

test('closing floating timer cleans up without stopping study and opening twice focuses it', async () => {
  const page = frontend({ pipSupported: true });
  page.run('state.user = { id: 7 }; state.dashboard = { members: [{ id: 7, studying: true, startedAt: 100000 }] };');
  await page.run('openFloatingClock()');
  await page.run('openFloatingClock()');
  assert.equal(page.pipWindow.focused, true);
  page.pipWindow.close();
  assert.equal(page.pipWindow.intervals.size, 0);
  assert.equal(page.run('currentMember().studying'), true);
  assert.equal(page.run('clockState.floatingWindow'), null);
  assert.equal(page.node('clockFloatingButton')['aria-pressed'], 'false');
  await page.run('openFloatingClock()');
  assert.equal(page.pipWindow.closed, false);
  assert.equal(page.node('clockFloatingButton')['aria-pressed'], 'true');
});

test('always-on-top toggle closes and reopens the floating timer without stopping study', async () => {
  const page = studyPage({ pipSupported: true });
  page.run('state.dashboard.members[0].studying = true');
  await page.run('toggleFloatingClock()');
  assert.equal(page.node('clockFloatingButton')['aria-pressed'], 'true');
  await page.run('toggleFloatingClock()');
  assert.equal(page.pipWindow.closed, true);
  assert.equal(page.node('clockFloatingButton')['aria-pressed'], 'false');
  assert.equal(page.pipWindow.intervals.size, 0);
  assert.equal(page.run('currentMember().studying'), true);
  assert.equal(page.run('requests.length'), 0);
  await page.run('toggleFloatingClock()');
  assert.equal(page.pipWindow.closed, false);
  assert.equal(page.node('clockFloatingButton')['aria-pressed'], 'true');
});

test('always-on-top stays off and disabled until a pending window request succeeds', async () => {
  const page = frontend({ pipSupported: true });
  let resolve;
  page.window.documentPictureInPicture.requestWindow = () => new Promise(done => { resolve = done; });
  const opening = page.run('openFloatingClock()');
  assert.equal(page.node('clockFloatingButton').disabled, true);
  assert.equal(page.node('clockFloatingButton')['aria-pressed'], 'false');
  await page.run('openFloatingClock()');
  resolve(page.pipWindow);
  await opening;
  assert.equal(page.node('clockFloatingButton').disabled, false);
  assert.equal(page.node('clockFloatingButton')['aria-pressed'], 'true');
});

test('clock preferences restore valid choices and reject corrupt stored settings', () => {
  const page = frontend({ saved: JSON.stringify({ font: 'mono', size: 125, color: '#aabbcc', seconds: true, digits: 'en' }) });
  page.run('loadClockSettings()');
  assert.equal(page.node('clockFont').value, 'mono');
  assert.equal(page.node('clockSize').value, 125);
  assert.equal(page.node('clockColor').value, '#aabbcc');
  assert.equal(page.node('clockSeconds').checked, true);
  assert.equal(page.node('clockDigits').value, 'en');
  for (const saved of ['{', 'null', '[]', '{"font":{"toString":null},"color":{"toString":null}}', '{"font":"__proto__","size":100000,"color":"red;display:none","seconds":"yes","digits":"other"}']) {
    const invalid = frontend({ saved });
    assert.doesNotThrow(() => invalid.run('loadClockSettings()'));
    assert.equal(invalid.node('clockFont').value, 'vazir');
    assert.equal(invalid.node('clockSize').value, 100);
    assert.equal(invalid.node('clockColor').value, '#e8edf5');
    assert.equal(invalid.node('clockSeconds').checked, true);
    assert.equal(invalid.node('clockDigits').value, 'fa');
  }
});

test('clock settings update live and still work when browser storage is blocked', () => {
  for (const storageBlocked of [false, true]) {
    const page = frontend({ storageBlocked });
    page.run('loadClockSettings()');
    page.node('clockFont').value = 'serif';
    page.node('clockSize').value = '120';
    page.node('clockColor').value = '#b8d4ff';
    page.node('clockSeconds').checked = true;
    page.node('clockDigits').value = 'en';
    assert.doesNotThrow(() => page.run('saveClockSettings()'));
    assert.equal(page.node('clockScreen').style.values['--clock-color'], '#b8d4ff');
    assert.match(page.node('clockPreview').textContent, /^\d{2}:\d{2}:\d{2}$/);
    if (!storageBlocked) {
      const restored = frontend({ saved: page.stored.get('hamdars.clock') });
      restored.run('loadClockSettings()');
      assert.equal(restored.node('clockFont').value, 'serif');
      assert.equal(restored.node('clockSize').value, 120);
    }
  }
});

test('fullscreen shows elapsed study time and follows server corrections, not wall time', () => {
  const page = frontend();
  page.run(`loadClockSettings(); clockState.settings.seconds = false; state.user = { id: 7 }; state.dashboard = { members: [{ id: 7, studying: true, startedAt: 100000 }] }; state.serverNow = 5515000; state.syncedAt = 1000; renderClock()`);
  assert.equal(page.node('fullscreenClock').textContent, '۰۱:۳۰');
  assert.equal(page.node('clockPreview').textContent, '۰۱:۳۰');
  page.node('clockSeconds').checked = true;
  page.node('clockDigits').value = 'en';
  page.run('saveClockSettings(); renderClock()');
  assert.equal(page.node('fullscreenClock').textContent, '01:30:15');
  page.run('state.serverNow = 5520000; renderClock()');
  assert.equal(page.node('fullscreenClock').textContent, '01:30:20');
  page.run('state.serverNow = 100000000; renderClock()');
  assert.equal(page.node('fullscreenClock').textContent, '24:00:00');
  page.run('state.dashboard.members[0].studying = false; renderClock()');
  assert.equal(page.node('fullscreenClock').textContent, '00:00:00');
});

test('fullscreen shows zero before study starts', () => {
  const page = frontend();
  page.run('loadClockSettings(); renderClock()');
  assert.equal(page.node('fullscreenClock').textContent, '۰۰:۰۰:۰۰');
});

test('fullscreen reveals the clock and restores focus after exit', async () => {
  const page = frontend();
  page.node('clockScreen').hidden = true;
  await page.run('enterClockFullscreen()');
  assert.equal(page.node('clockScreen').hidden, false);
  assert.equal(page.document.fullscreenElement, page.node('clockScreen'));
  assert.equal(page.document.body.children[0].inert, true);
  page.run('handleClockFullscreenChange()');
  page.document.fullscreenElement = null;
  page.run('handleClockFullscreenChange()');
  assert.equal(page.node('clockScreen').hidden, true);
  assert.equal(page.document.activeElement, page.node('clockFullscreenButton'));
  assert.equal(page.document.body.children[0].inert, false);
  assert.equal(page.document.body.children[1].inert, true);
});

test('Escape explicitly exits study fullscreen in embedded browsers', async () => {
  const page = frontend();
  await page.run('enterClockFullscreen()');
  await page.run('handleClockKeydown({ key: "Escape" })');
  assert.equal(page.document.fullscreenElement, null);
});

test('denied or unsupported fullscreen leaves a usable dashboard with an error', async () => {
  for (const options of [{ fullscreenDenied: true }, { fullscreenSupported: false }]) {
    const page = frontend(options);
    await page.run('enterClockFullscreen()');
    assert.equal(page.node('clockScreen').hidden, true);
    assert.equal(page.document.fullscreenElement, null);
    assert.equal(page.node('clockFullscreenButton').disabled, false);
    assert.equal(page.node('clockError').hidden, false);
    assert.ok(page.node('clockError').textContent.length > 0);
  }
});

test('authentication waits until the clock exits fullscreen', async () => {
  const page = frontend();
  await page.run('enterClockFullscreen()');
  page.run('openAuth()');
  assert.equal(page.node('authDialog').open, false);
  page.document.fullscreenElement = null;
  page.run('handleClockFullscreenChange()');
  assert.equal(page.node('authDialog').open, true);
});
