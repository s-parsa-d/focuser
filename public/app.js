'use strict';

const MAX_SESSION_SECONDS = 24 * 60 * 60;
const faNumber = new Intl.NumberFormat('fa-IR', { useGrouping: false });
const state = { user: null, dashboard: null, period: 'today', mode: 'register', groupMode: 'create', connected: false, loading: true, busy: false, authBusy: false, generation: 0, syncPromise: null, serverNow: 0, syncedAt: 0, authTrigger: null, toastTimeout: null, capRequested: false };
const $ = id => document.getElementById(id);
const CLOCK_FONTS = {
  vazir: { family: 'Vazirmatn, sans-serif', weight: 500 },
  minimal: { family: 'Vazirmatn, sans-serif', weight: 200 },
  mono: { family: 'ui-monospace, "Cascadia Code", "DejaVu Sans Mono", monospace', weight: 400 },
  serif: { family: '"Noto Naskh Arabic", "DejaVu Serif", Georgia, serif', weight: 400 },
};
const clockState = { settings: { font: 'vazir', size: 100, color: '#e8edf5', seconds: true, digits: 'fa' }, entering: false, deferredAuth: false, background: [], floatingWindow: null, floatingOpening: false, fallback: false, trigger: null, countdown: null };

const streakState = { personal: { busy: false, dirty: false }, group: { busy: false, dirty: false } };
const THEMES = { blue: '#11213b', purple: '#24183b', red: '#351c29', dark: '#131722' };
function setTheme(theme) {
  const selected = typeof theme === 'string' && Object.hasOwn(THEMES, theme) ? theme : 'blue';
  document.documentElement.dataset.theme = selected;
  $('themeColor').content = THEMES[selected];
  document.querySelectorAll('[data-theme-choice]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.themeChoice === selected)));
  if (clockState.floatingWindow && !clockState.floatingWindow.closed) clockState.floatingWindow.document.documentElement.dataset.theme = selected;
  try { localStorage.setItem('hamdars.theme', selected); } catch {}
}
function loadTheme() {
  let saved;
  try { saved = localStorage.getItem('hamdars.theme'); } catch {}
  setTheme(saved);
}

function renderView() {
  const hash = window.location.hash;
  const groupSection = ['#membersSection', '#activitySection'].includes(hash);
  const selected = groupSection ? '#groupView' : ['#timerView', '#groupView'].includes(hash) ? hash : '#main';
  $('dashboardView').hidden = selected !== '#main';
  $('timerView').hidden = selected !== '#timerView';
  $('groupView').hidden = selected !== '#groupView';
  $('pageHeading').hidden = selected !== '#main';
  document.querySelectorAll('.rail-link').forEach(link => {
    const active = link.hash === selected;
    link.classList.toggle('selected', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  const title = selected === '#timerView' ? 'timerViewTitle' : selected === '#groupView' ? 'groupViewTitle' : 'greeting';
  $(title).focus({ preventScroll: true });
  if (groupSection) $(hash.slice(1)).scrollIntoView({ block: 'start' });
  else window.scrollTo({ top: 0, behavior: 'instant' });
}
function clockStudyLabel() {
  return state.busy ? 'در حال ثبت…' : currentMember()?.studying ? 'پایان مطالعه' : 'شروع مطالعه';
}
function clockStudyDisabled() { return !state.user || !state.dashboard || state.loading || state.busy; }
function renderFloatingClock(clock) {
  const floating = clockState.floatingWindow;
  if (!floating || floating.closed) return;
  const doc = floating.document;
  const { font, size, color, seconds } = clockState.settings;
  const style = doc.getElementById('floatingPanel').style;
  style.setProperty('--clock-font', CLOCK_FONTS[font].family);
  style.setProperty('--clock-weight', CLOCK_FONTS[font].weight);
  style.setProperty('--clock-color', color);
  style.setProperty('--floating-size', `${Math.min(seconds ? 11 : 17, (seconds ? 9 : 13) * size / 100)}cqi`);
  doc.getElementById('floatingClock').textContent = clock;
  doc.getElementById('floatingStatus').textContent = currentMember()?.studying ? 'در حال مطالعه' : 'آماده‌ی شروع';
  const button = doc.getElementById('floatingStudyButton');
  button.textContent = clockStudyLabel();
  button.disabled = clockStudyDisabled();
  doc.getElementById('floatingConnection').textContent = !state.user ? 'برای شروع، به برنامه برگرد و وارد شو.' : !state.connected ? 'اتصال قطع است؛ زمان مطالعه حفظ می‌شود.' : 'با تمرکز ادامه بده.';
}
function toggleFloatingClock() {
  if (clockState.floatingOpening) return;
  if (clockState.floatingWindow && !clockState.floatingWindow.closed) {
    clockState.floatingWindow.close();
    return;
  }
  return openFloatingClock();
}
async function openFloatingClock() {
  if (clockState.floatingWindow && !clockState.floatingWindow.closed) { clockState.floatingWindow.focus(); return; }
  if (clockState.floatingOpening) return;
  $('clockError').hidden = true;
  if (!window.documentPictureInPicture?.requestWindow) {
    $('clockError').textContent = window.isSecureContext ? 'این مرورگر از پنجرهٔ همیشه‌بالا پشتیبانی نمی‌کند. با نسخهٔ به‌روز Chrome یا Edge روی رایانه امتحان کن؛ تایمر تمام‌صفحه همچنان در دسترس است.' : 'برای پنجرهٔ شناور، برنامه را روی HTTPS یا localhost در مرورگر پشتیبانی‌شده باز کن.';
    $('clockError').hidden = false;
    return;
  }
  clockState.floatingOpening = true;
  $('clockFloatingButton').disabled = true;
  let floating;
  try {
    floating = await window.documentPictureInPicture.requestWindow({ width: 340, height: 230 });
    clockState.floatingWindow = floating;
    const doc = floating.document;
    doc.documentElement.lang = 'fa';
    doc.documentElement.dir = 'rtl';
    doc.documentElement.dataset.theme = document.documentElement.dataset.theme;
    doc.title = 'تایمر مطالعه — هم‌درس';
    const stylesheet = doc.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('/styles.css', window.location.href).href;
    doc.head.append(stylesheet);
    doc.body.className = 'floating-timer';
    doc.body.append($('floatingClockTemplate').content.cloneNode(true));
    const tick = floating.setInterval(renderClock, 1000);
    const poll = floating.setInterval(() => { if (state.user && !state.busy && !state.authBusy) syncDashboard(); }, 5000);
    floating.addEventListener('pagehide', () => {
      floating.clearInterval(tick);
      floating.clearInterval(poll);
      if (clockState.floatingWindow === floating) {
        clockState.floatingWindow = null;
        $('clockFloatingButton').setAttribute('aria-pressed', 'false');
      }
    }, { once: true });
    doc.getElementById('floatingStudyButton').addEventListener('click', async () => {
      const error = doc.getElementById('floatingError');
      error.hidden = true;
      await toggleStudy();
      if (!floating.closed && !$('errorBanner').hidden) { error.textContent = $('errorMessage').textContent; error.hidden = false; }
    });
    doc.getElementById('floatingReturnButton').addEventListener('click', () => { window.focus(); floating.close(); });
    $('clockFloatingButton').setAttribute('aria-pressed', 'true');
    renderClock();
  } catch {
    floating?.close();
    clockState.floatingWindow = null;
    $('clockFloatingButton').setAttribute('aria-pressed', 'false');
    $('clockError').textContent = 'پنجرهٔ شناور باز نشد. اجازهٔ تصویر‌در‌تصویر مرورگر را بررسی کن و دوباره دکمه را بزن.';
    $('clockError').hidden = false;
  } finally { clockState.floatingOpening = false; $('clockFloatingButton').disabled = false; }
}

function loadClockSettings() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem('hamdars.clock')); } catch {}
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    clockState.settings = {
      font: typeof saved.font === 'string' && Object.hasOwn(CLOCK_FONTS, saved.font) ? saved.font : 'vazir',
      size: Number.isFinite(saved.size) && saved.size >= 60 && saved.size <= 130 ? saved.size : 100,
      color: typeof saved.color === 'string' && /^#[a-f\d]{6}$/i.test(saved.color) ? saved.color : '#e8edf5',
      seconds: typeof saved.seconds === 'boolean' ? saved.seconds : true,
      digits: saved.digits === 'en' ? 'en' : 'fa',
    };
  }
  const settings = clockState.settings;
  $('clockFont').value = settings.font;
  $('clockSize').value = settings.size;
  $('clockColor').value = settings.color;
  $('clockSeconds').checked = settings.seconds;
  $('clockDigits').value = settings.digits;
  applyClockSettings();
}
function saveClockSettings() {
  clockState.settings = { font: $('clockFont').value, size: Number($('clockSize').value), color: $('clockColor').value, seconds: $('clockSeconds').checked, digits: $('clockDigits').value };
  applyClockSettings();
  try { localStorage.setItem('hamdars.clock', JSON.stringify(clockState.settings)); } catch {}
}
function applyClockSettings() {
  const { font, size, color, seconds } = clockState.settings;
  const selected = CLOCK_FONTS[font];
  for (const id of ['clockScreen', 'clockPreviewPanel']) {
    const style = $(id).style;
    style.setProperty('--clock-font', selected.family);
    style.setProperty('--clock-weight', selected.weight);
    style.setProperty('--clock-color', color);
    style.setProperty('--clock-size', `${(seconds ? 12 : 18) * size / 100}vw`);
    style.setProperty('--clock-preview-size', `${(seconds ? 9 : 13) * size / 100}cqi`);
  }
  $('clockSizeValue').textContent = `${faNumber.format(size)}٪`;
  $('clockColorValue').textContent = color.toUpperCase();
  $('clockColorControl').style.setProperty('--swatch-color', color);
  document.querySelectorAll('[data-clock-color]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.clockColor === color.toLowerCase())));
  renderClock();
}
function renderClock() {
  const { seconds, digits } = clockState.settings;
  const member = currentMember();
  const elapsed = member?.studying ? elapsedSeconds(member.startedAt, nowOnServer()) : 0;
  const time = formatClock(elapsed);
  const text = seconds ? time : time.slice(0, -3);
  const clock = digits === 'en' ? text.replace(/[۰-۹]/g, digit => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)) : text;
  $('clockPreview').textContent = clock;
  $('fullscreenClock').textContent = clock;
  $('timerStudyButton').textContent = clockStudyLabel();
  $('timerStudyButton').disabled = clockStudyDisabled();
  renderFloatingClock(clock);
}
async function enterClockFullscreen({ fallback = false } = {}) {
  if (clockState.entering || clockState.fallback || document.fullscreenElement === $('clockScreen')) return;
  clockState.trigger = document.activeElement;
  $('clockError').hidden = true;
  clockState.entering = true;
  $('clockFullscreenButton').disabled = true;
  try {
    renderClock();
    $('clockScreen').hidden = false;
    clockState.background = [...document.body.children].filter(node => node !== $('clockScreen')).map(node => ({ node, inert: node.inert }));
    for (const { node } of clockState.background) node.inert = true;
    if (!$('clockScreen').requestFullscreen) throw new Error('Unsupported');
    await $('clockScreen').requestFullscreen();
    $('clockScreen').focus();
  } catch {
    if (fallback) {
      clockState.fallback = true;
      $('clockScreen').classList.toggle('clock-fallback', true);
      $('clockScreen').focus();
    } else {
      $('clockScreen').hidden = true;
      $('clockError').textContent = 'تمام‌صفحه باز نشد. اجازهٔ تمام‌صفحه را بررسی کن یا از مرورگری که از آن پشتیبانی می‌کند استفاده کن.';
      $('clockError').hidden = false;
    }
  } finally {
    clockState.entering = false;
    $('clockFullscreenButton').disabled = false;
    if (document.fullscreenElement !== $('clockScreen')) handleClockFullscreenChange();
  }
}
function handleClockFullscreenChange() {
  if (document.fullscreenElement === $('clockScreen') || clockState.fallback) return;
  clockState.countdown?.cancel();
  $('clockScreen').hidden = true;
  $('clockScreen').classList.toggle('clock-fallback', false);
  for (const { node, inert } of clockState.background) node.inert = inert;
  clockState.background = [];
  (clockState.trigger || $('clockFullscreenButton')).focus();
  clockState.trigger = null;
  if (clockState.deferredAuth) { clockState.deferredAuth = false; openAuth(); }
}
async function handleClockKeydown(event) {
  if (event.key !== 'Escape') return;
  if (clockState.fallback) {
    clockState.fallback = false;
    handleClockFullscreenChange();
  } else if (document.fullscreenElement === $('clockScreen')) {
    try { await document.exitFullscreen(); } catch {}
  }
}
async function studyCountdown() {
  $('studyCountdown').textContent = clockState.settings.digits === 'en' ? '3' : '۳';
  $('studyCountdown').hidden = false;
  $('fullscreenClock').hidden = true;
  let timer;
  let cancelled = false;
  let finish;
  const countdown = { cancel() { cancelled = true; clearTimeout(timer); finish?.(false); } };
  clockState.countdown = countdown;
  try {
    await enterClockFullscreen({ fallback: true });
    if (cancelled || $('clockScreen').hidden) return false;
    return await new Promise(resolve => {
      finish = resolve;
      const deadline = performance.now() + 3000;
      const tick = () => {
        const remaining = deadline - performance.now();
        if (remaining <= 0) { resolve(true); return; }
        const seconds = Math.ceil(remaining / 1000);
        $('studyCountdown').textContent = clockState.settings.digits === 'en' ? String(seconds) : faNumber.format(seconds);
        timer = setTimeout(tick, remaining - (seconds - 1) * 1000);
      };
      tick();
    });
  } finally {
    clearTimeout(timer);
    if (clockState.countdown === countdown) clockState.countdown = null;
    $('studyCountdown').hidden = true;
    $('fullscreenClock').hidden = false;
  }
}

function elapsedSeconds(startedAt, now) {
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return 0;
  return Math.min(MAX_SESSION_SECONDS, Math.max(0, Math.floor((now - startedAt) / 1000)));
}
function formatClock(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60].map(n => faNumber.format(n).padStart(2, '۰')).join(':');
}
function durationParts(seconds) {
  const minutes = Math.floor(Math.max(0, Number(seconds) || 0) / 60);
  return { hours: Math.floor(minutes / 60), minutes: minutes % 60 };
}
function durationText(seconds) {
  const value = durationParts(seconds);
  return value.hours ? `${faNumber.format(value.hours)} ساعت${value.minutes ? ` و ${faNumber.format(value.minutes)} دقیقه` : ''}` : `${faNumber.format(value.minutes)} دقیقه`;
}
function durationNode(seconds) {
  const node = document.createElement('span');
  const { hours, minutes } = durationParts(seconds);
  if (hours) node.append(document.createTextNode(faNumber.format(hours)), element('span', 'duration-unit', 'ساعت'));
  if (!hours || minutes) node.append(document.createTextNode(faNumber.format(minutes)), element('span', 'duration-unit', 'دقیقه'));
  return node;
}
function setDuration(id, seconds) { $(id).replaceChildren(durationNode(seconds)); }
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function icon(name, className = 'icon') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
function nameOf(user) { return user.name || user.username || 'هم‌گروهی'; }
function initials(user) { return Array.from(nameOf(user).trim())[0] || '؟'; }
function nowOnServer() { return state.serverNow + (performance.now() - state.syncedAt); }
function currentMember() { return state.dashboard?.members.find(member => member.id === state.user?.id); }
function setConnected(connected) {
  state.connected = connected;
  $('connectionStatus').classList.toggle('offline', !connected);
  $('connectionText').textContent = connected ? 'متصل به هم‌درس' : 'ارتباط برقرار نیست';
}
function showError(message) { $('errorMessage').textContent = message; $('errorBanner').hidden = false; }
function clearError() { $('errorBanner').hidden = true; }
function toast(message) {
  clearTimeout(state.toastTimeout);
  $('toastText').textContent = message;
  $('toast').hidden = false;
  state.toastTimeout = setTimeout(() => { $('toast').hidden = true; }, 4200);
}
async function api(path, body) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(`/api/${path}`, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || (response.status === 429 ? 'کمی صبر کن و دوباره تلاش کن.' : 'انجام درخواست ممکن نشد. دوباره امتحان کن.'));
      error.status = response.status;
      throw error;
    }
    return data;
  } catch (error) {
    if (!error.status) throw new Error(error.name === 'AbortError' ? 'پاسخ سرور طول کشید. دوباره امتحان کن.' : 'ارتباط با سرور برقرار نشد. اینترنت و اتصال را بررسی کن.');
    throw error;
  } finally { clearTimeout(timeout); }
}
function renderIdentity() {
  const loggedIn = Boolean(state.user);
  $('headerLogin').hidden = loggedIn;
  $('accountMenu').hidden = !loggedIn;
  $('copyInviteButton').disabled = !state.dashboard;
  if (loggedIn) {
    $('headerName').textContent = nameOf(state.user);
    $('headerUsername').textContent = `@${state.user.username}`;
    $('headerAvatar').textContent = initials(state.user);
  } else {
    $('headerName').textContent = '';
    $('headerUsername').textContent = '';
    $('headerAvatar').textContent = '';
  }
  renderTimer(); renderStreaks();
}
function renderTimer() {
  renderClock();
  const member = currentMember();
  const running = Boolean(member?.studying);
  const seconds = running ? elapsedSeconds(member.startedAt, nowOnServer()) : 0;
  $('timer').textContent = formatClock(seconds);
  $('timer').setAttribute('aria-label', `زمان این نوبت: ${durationText(seconds)}`);
  $('focusCard').classList.toggle('running', running);
  $('timerStateText').textContent = running ? 'در حال مطالعه' : 'آماده‌ی شروع';
  const capped = running && seconds >= MAX_SESSION_SECONDS;
  $('timerMessage').textContent = capped ? 'سقف ۲۴ ساعت رسید.' : '';
  $('timerMessage').hidden = !capped;
  $('studyButtonText').textContent = state.busy ? 'در حال ثبت…' : running ? 'پایان مطالعه' : 'شروع مطالعه';
  $('studyIcon').firstElementChild.setAttribute('href', running ? '#i-stop' : '#i-play');
  $('studyButton').disabled = !state.user || !state.dashboard || state.loading || state.busy;
  $('studyButton').classList.toggle('busy', state.busy);
  $('studyButton').setAttribute('aria-busy', String(state.busy));
  if (running && seconds >= MAX_SESSION_SECONDS && !state.capRequested && !state.syncPromise && !state.busy) {
    state.capRequested = true;
    syncDashboard();
  }
}
function renderPersonal(data) {
  setDuration('personalToday', data.personal.todaySeconds);
  setDuration('personalWeek', data.personal.weekSeconds);
  setDuration('personalTotal', data.personal.totalSeconds);
  $('personalSessions').textContent = `${faNumber.format(data.personal.sessionCount)} نوبت`;
}
function renderStreaks() {
  const data = state.dashboard;
  const owner = Boolean(state.user && data?.group.ownerId === state.user.id);
  $('groupStreakForm').hidden = !owner;
  const leader = data?.members?.find(member => member.id === data.group.ownerId);
  $('groupStreakOwner').textContent = owner ? 'تو سرگروه هستی؛ هدف روزانهٔ هر عضو را تنظیم کن.' : leader ? `سرگروه: ${nameOf(leader)}؛ تنظیم هدف گروه با سرگروه است.` : 'تنظیم هدف گروه با سرگروه است.';
  for (const kind of ['personal', 'group']) {
    const prefix = `${kind}Streak`;
    const streak = state.user ? data?.streaks?.[kind] : null;
    const form = streakState[kind];
    const label = kind === 'personal' ? 'استریک شخصی' : 'استریک گروهی';
    const count = streak ? faNumber.format(streak.current) : '—';
    const detail = !streak ? 'برای دیدن استریک وارد شو.' : !streak.enabled ? 'هدف روزانه هنوز تعیین نشده؛ برای تنظیمات کلیک کن.' : `${count} روز متوالی؛ ${streak.todayComplete ? 'هدف امروز کامل شد.' : 'فرصت امروز باقی است.'}`;
    $(prefix + 'Count').textContent = count;
    $(prefix + 'Tooltip').textContent = `${label}؛ ${detail}`;
    $(prefix + 'Indicator').setAttribute('aria-label', `${label}؛ ${detail}`);
    $(prefix + 'Indicator').classList.toggle('inactive', !streak?.enabled);
    $(prefix + 'Indicator').classList.toggle('complete', Boolean(streak?.todayComplete));
    $(prefix + 'Fields').disabled = !state.user || !data || state.loading || form.busy || (kind === 'group' && !owner);
    $(prefix + 'Form').setAttribute('aria-busy', String(form.busy));
    $(prefix + 'Save').textContent = form.busy ? 'در حال ذخیره…' : kind === 'group' ? 'ذخیرهٔ هدف گروه' : 'ذخیرهٔ هدف';
    $(prefix + 'Current').textContent = streak ? faNumber.format(streak.current) : '—';
    $(prefix + 'Best').textContent = `بهترین رکورد: ${streak ? faNumber.format(streak.best) : '—'} روز`;
    $(prefix + 'Badge').textContent = streak?.todayComplete ? 'هدف امروز کامل شد' : streak?.enabled ? 'فرصت امروز باقی است' : 'هنوز فعال نشده';
    let goal = streak?.enabled ? `هدف روزانه${kind === 'group' ? 'ٔ هر عضو' : ''}: ${durationText(streak.goalMinutes * 60)}` : kind === 'group' ? 'سرگروه هدف روزانهٔ اعضا را تعیین می‌کند.' : 'هدفت را برای شروع استریک تعیین کن.';
    if (streak?.pendingGoalMinutes) goal += ` · از فردا: ${durationText(streak.pendingGoalMinutes * 60)}`;
    $(prefix + 'Goal').textContent = goal;
    const value = kind === 'personal' ? streak?.todaySeconds || 0 : streak?.completedMembers || 0;
    const max = kind === 'personal' ? (streak?.goalMinutes || 1) * 60 : streak?.totalMembers || 1;
    $(prefix + 'Progress').max = max;
    $(prefix + 'Progress').value = Math.min(value, max);
    $(prefix + 'Status').textContent = !streak?.enabled ? kind === 'group' ? 'هر عضو باید جداگانه به هدف گروه برسد.' : 'با رسیدن به هدف روزانه، یک روز به استریکت اضافه می‌شود.' : kind === 'group' ? `${faNumber.format(streak.completedMembers)} از ${faNumber.format(streak.totalMembers)} عضو به هدف امروز رسیده‌اند.` : `${durationText(streak.todaySeconds)} از ${durationText(streak.goalMinutes * 60)} هدف امروز${streak.todayComplete ? '؛ آفرین، امروز هم ادامه دادی.' : ''}`;
    if (!state.user) { form.dirty = false; $(prefix + 'Error').hidden = true; }
    if (!state.user || (!form.dirty && !form.busy)) $(prefix + 'Minutes').value = streak?.pendingGoalMinutes ?? streak?.goalMinutes ?? (kind === 'personal' ? 120 : 60);
  }
}
async function saveStreakGoal(event, kind) {
  event.preventDefault();
  if (!state.user || !state.dashboard || state.loading || streakState[kind].busy || (kind === 'group' && state.dashboard.group.ownerId !== state.user.id)) return;
  const prefix = `${kind}Streak`;
  const minutes = Number($(prefix + 'Minutes').value);
  const error = $(prefix + 'Error');
  error.hidden = true;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    error.textContent = 'هدف را به دقیقه، بین ۱ تا ۱۴۴۰ وارد کن.';
    error.hidden = false;
    $(prefix + 'Minutes').focus();
    return;
  }
  const generation = state.generation;
  streakState[kind].busy = true;
  renderStreaks();
  try {
    await api(`streak/${kind}`, { minutes });
    if (generation !== state.generation) return;
    streakState[kind].dirty = false;
    if (state.syncPromise) await state.syncPromise;
    await syncDashboard();
    if (generation === state.generation) toast('هدف ذخیره شد؛ اولین هدف از امروز و تغییرها از فردا اعمال می‌شوند.');
  } catch (failure) {
    if (generation !== state.generation) return;
    if (failure.status === 401) { resetAuth(); openAuth(); }
    else { error.textContent = failure.message; error.hidden = false; }
  } finally {
    streakState[kind].busy = false;
    renderStreaks();
  }
}
function renderPeriod() {
  const data = state.dashboard;
  const labels = { today: 'امروز', week: 'این هفته', total: 'همه‌ی زمان‌ها' };
  document.querySelectorAll('[data-period]').forEach(button => {
    const selected = button.dataset.period === state.period;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  });
  $('groupPeriodPanel').setAttribute('aria-labelledby', `period-${state.period}`);
  $('groupTotalLabel').textContent = `مطالعه‌ی گروه ${labels[state.period]}`;
  $('membersPeriod').textContent = `مطالعه‌ی ${labels[state.period]}`;
  if (!data) return;
  setDuration('groupTotal', data.stats[`${state.period}Seconds`]);
  renderMembers();
}
function renderMembers() {
  const data = state.dashboard;
  if (!data) return;
  const list = $('membersList');
  const scrollTop = list.scrollTop;
  const rows = [...data.members].sort((a, b) => Number(b.studying) - Number(a.studying) || (a.id === state.user.id ? -1 : b.id === state.user.id ? 1 : nameOf(a).localeCompare(nameOf(b), 'fa'))).map(member => {
    const row = element('div', 'member-row');
    const avatar = element('div', 'member-avatar');
    avatar.append(element('span', 'avatar', initials(member)), element('span', `member-presence${member.studying ? ' active' : ''}`));
    const info = element('div', 'member-info');
    const name = element('div', 'member-name');
    name.append(element('span', '', nameOf(member)));
    if (member.id === state.user.id) name.append(element('span', 'you-badge', 'تو'));
    const status = element('span', `member-status${member.studying ? ' active' : ''}`, member.studying ? 'در حال مطالعه' : 'در حال استراحت');
    info.append(name, status);
    const time = element('div', 'member-time');
    time.append(durationNode(member[`${state.period}Seconds`]));
    if (member.studying) {
      const live = element('small', '', formatClock(elapsedSeconds(member.startedAt, nowOnServer())));
      live.dir = 'ltr';
      live.dataset.memberTimer = String(member.id);
      time.append(live);
    }
    row.append(avatar, info, time);
    return row;
  });
  if (data.members.length === 1) {
    const hint = element('div', 'solo-note');
    hint.append(icon('spark'), element('span', '', 'اولین هم‌مسیر اینجایی. یک دوست دعوت کن و با هم ادامه بدهید.'));
    rows.push(hint);
  }
  list.replaceChildren(...rows);
  list.scrollTop = scrollTop;
}
function renderChart(data) {
  const total = data.daily.reduce((sum, day) => sum + day.seconds, 0);
  const max = Math.max(...data.daily.map(day => day.seconds), 1);
  setDuration('chartTotal', total);
  $('chartEmpty').hidden = total > 0;
  $('weeklyChart').setAttribute('aria-label', `مطالعه‌ی گروه در هفت روز گذشته: ${data.daily.map(day => `${day.label}: ${durationText(day.seconds)}`).join('، ')}`);
  $('chartBars').replaceChildren(...data.daily.map((day, index) => {
    const column = element('div', 'chart-column');
    const bar = element('div', 'chart-bar');
    bar.style.height = `${day.seconds ? Math.max(4, (day.seconds / max) * 87) : 0}%`;
    bar.dataset.zero = String(day.seconds === 0);
    bar.tabIndex = 0;
    bar.setAttribute('aria-label', `${day.label}: ${durationText(day.seconds)}`);
    bar.append(element('span', 'chart-value', durationText(day.seconds)));
    column.append(bar, element('span', 'chart-day', index === data.daily.length - 1 ? 'امروز' : day.label));
    return column;
  }));
}
function renderRanking(data) {
  const ranked = [...data.members].filter(member => member.todaySeconds > 0).sort((a, b) => b.todaySeconds - a.todaySeconds).slice(0, 5);
  if (!ranked.length) { $('rankingList').replaceChildren(element('div', 'compact-empty', 'اولین قدم را بردار؛ این جای توست.')); return; }
  $('rankingList').replaceChildren(...ranked.map((member, index) => {
    const row = element('div', 'rank-row');
    const name = element('span', 'rank-name', nameOf(member));
    if (member.id === state.user.id) name.append(element('span', 'you-badge', 'تو'));
    const track = element('span', 'rank-bar-track');
    const bar = element('span', 'rank-bar');
    bar.style.width = `${Math.max(3, member.todaySeconds / ranked[0].todaySeconds * 100)}%`;
    track.append(bar);
    const time = element('span', 'rank-time');
    time.append(durationNode(member.todaySeconds));
    row.append(element('span', 'rank-position', faNumber.format(index + 1)), name, track, time);
    return row;
  }));
}
function formatSessionDate(timestamp, timeZone) {
  return new Intl.DateTimeFormat('fa-IR', { timeZone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(timestamp);
}
function renderRecent(data) {
  const sessions = data.recent.filter(session => session.endedAt !== null).slice(0, 5);
  if (!sessions.length) { $('recentList').replaceChildren(element('div', 'compact-empty', 'مطالعه‌های تمام‌شده، اینجا ثبت می‌شوند.')); return; }
  $('recentList').replaceChildren(...sessions.map(session => {
    const row = element('div', 'recent-row');
    const check = element('span', 'recent-check'); check.append(icon('check'));
    const content = element('div', 'recent-content');
    content.append(element('strong', '', session.userId === state.user.id ? 'تو، یک قدم جلوتر رفتی' : `${session.name}، یک قدم جلوتر`), element('span', '', formatSessionDate(session.endedAt, data.timeZone)));
    const time = element('span', 'recent-duration'); time.append(durationNode(session.seconds));
    row.append(check, content, time);
    return row;
  }));
}
function renderDashboard(data) {
  $('groupName').textContent = data.group.name;
  $('activeCount').textContent = `${faNumber.format(data.stats.activeCount)} نفر`;
  $('memberCount').textContent = `${faNumber.format(data.members.length)} نفر`;
  $('membersBadge').textContent = faNumber.format(data.members.length);
  $('memberCaption').textContent = data.members.length === 1 ? 'یک دوست را دعوت کن' : 'یک گروه، یک مسیر';
  $('inviteHint').textContent = `کد گروه: ${data.group.inviteCode}`;
  $('copyInviteButton').disabled = false;
  $('todayDate').textContent = new Intl.DateTimeFormat('fa-IR', { timeZone: data.timeZone, weekday: 'long', month: 'long', day: 'numeric' }).format(data.now);
  renderPersonal(data); renderPeriod(); renderChart(data); renderRanking(data); renderRecent(data); renderTimer(); renderStreaks();
}
function guestEmptyStates() {
  for (const id of ['personalToday', 'personalWeek', 'personalTotal', 'personalSessions', 'groupTotal', 'activeCount', 'memberCount', 'membersBadge', 'chartTotal']) $(id).textContent = '—';
  $('groupName').textContent = 'گروه مطالعه‌ی تو';
  $('memberCaption').textContent = 'جای دوستانت اینجاست';
  $('inviteHint').textContent = 'با کد دعوت، مسیرتان یکی می‌شود.';
  $('chartBars').replaceChildren();
  $('chartEmpty').hidden = false;
  $('weeklyChart').setAttribute('aria-label', 'نمودار پس از اولین مطالعه نمایش داده می‌شود');
  const empty = element('div', 'empty-state');
  const symbol = element('span', 'empty-icon'); symbol.append(icon('users'));
  const cta = element('button', 'text-button', 'ساخت حساب ←'); cta.type = 'button'; cta.addEventListener('click', () => openAuth(cta));
  empty.append(symbol, element('h3', '', 'تمرکز، با همراهی بهتره'), element('p', '', 'گروهت را بساز یا به جمع دوستانت بپیوند.'), cta);
  $('membersList').replaceChildren(empty);
  $('rankingList').replaceChildren(element('div', 'compact-empty', 'اولین قدم را بردار؛ این جای توست.'));
  $('recentList').replaceChildren(element('div', 'compact-empty', 'مطالعه‌های تمام‌شده، اینجا ثبت می‌شوند.'));
}
function resetAuth() {
  state.generation++;
  state.user = null;
  state.dashboard = null;
  state.loading = false;
  state.busy = false;
  state.syncPromise = null;
  state.capRequested = false;
  guestEmptyStates(); renderIdentity();
}
async function syncDashboard() {
  if (!state.user) return false;
  if (state.syncPromise) return state.syncPromise;
  const generation = state.generation;
  const request = (async () => {
    try {
      const data = await api('dashboard');
      if (generation !== state.generation) return false;
      state.dashboard = data;
      state.user = data.user;
      state.serverNow = data.now;
      state.syncedAt = performance.now();
      state.loading = false;
      state.capRequested = false;
      setConnected(true); clearError(); renderIdentity(); renderDashboard(data);
      return true;
    } catch (error) {
      if (generation !== state.generation) return false;
      if (error.status === 401) { resetAuth(); showError('نشستت تمام شده. برای ادامه دوباره وارد شو.'); openAuth(); }
      else { setConnected(false); showError(error.message); }
      return false;
    } finally {
      if (generation === state.generation) { state.loading = false; state.syncPromise = null; renderTimer(); }
    }
  })();
  state.syncPromise = request;
  return request;
}
function openAuth(trigger) {
  if (clockState.entering || clockState.fallback || document.fullscreenElement === $('clockScreen')) { clockState.deferredAuth = true; return; }
  if ($('authDialog').open) return;
  state.authTrigger = trigger instanceof HTMLElement ? trigger : document.activeElement;
  $('authError').hidden = true;
  $('authDialog').showModal();
  requestAnimationFrame(() => $(state.mode === 'register' ? 'displayName' : 'username').focus());
}
function setAuthMode(mode) {
  state.mode = mode;
  const register = mode === 'register';
  document.querySelectorAll('[data-auth-mode]').forEach(button => { const selected = button.dataset.authMode === mode; button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1; });
  $('authForm').setAttribute('aria-labelledby', register ? 'registerTab' : 'loginTab');
  $('nameField').hidden = !register;
  $('displayName').disabled = !register;
  $('groupFields').hidden = !register;
  $('groupFields').disabled = !register;
  $('usernameHint').hidden = !register;
  $('password').minLength = register ? 8 : 1;
  $('password').autocomplete = register ? 'new-password' : 'current-password';
  $('password').placeholder = register ? 'حداقل ۸ کاراکتر' : 'رمز عبورت';
  $('authTitle').textContent = register ? 'به جمعِ متمرکزها خوش اومدی' : 'خوش برگشتی، هم‌مسیر';
  $('authDescription').textContent = register ? 'یک حساب بساز؛ ادامه‌ی مسیر را با هم می‌رویم.' : 'وارد شو؛ زمانِ یک شروع تازه رسیده.';
  $('authSubmitText').textContent = register ? 'بزن بریم، شروع کنیم' : 'ورود به فضای مطالعه';
  $('authError').hidden = true;
}
function setGroupMode(mode) {
  state.groupMode = mode;
  const create = mode === 'create';
  $('createGroupSwitch').setAttribute('aria-pressed', String(create));
  $('joinGroupSwitch').setAttribute('aria-pressed', String(!create));
  $('groupNameField').hidden = !create;
  $('groupNameInput').disabled = !create;
  $('groupNameInput').required = create;
  $('inviteCodeField').hidden = create;
  $('inviteCodeInput').disabled = create;
  $('inviteCodeInput').required = !create;
}
function setAuthBusy(busy) {
  state.authBusy = busy;
  $('authSubmit').disabled = busy;
  $('authSubmit').classList.toggle('busy', busy);
  $('authForm').setAttribute('aria-busy', String(busy));
  document.querySelectorAll('[data-auth-mode], .group-switch button').forEach(button => { button.disabled = busy; });
  $('authClose').disabled = busy;
  $('authSubmitText').textContent = busy ? 'یک لحظه، در حال اتصال…' : state.mode === 'register' ? 'بزن بریم، شروع کنیم' : 'ورود به فضای مطالعه';
}
async function submitAuth(event) {
  event.preventDefault();
  if (state.authBusy) return;
  const payload = { username: $('username').value.trim(), password: $('password').value };
  if (state.mode === 'register') {
    const name = $('displayName').value.trim();
    if (name) payload.name = name;
    if (state.groupMode === 'create') {
      payload.groupName = $('groupNameInput').value.trim();
      if (!payload.groupName) {
        $('authError').textContent = 'نام گروه را وارد کن.';
        $('authError').hidden = false;
        $('groupNameInput').focus();
        return;
      }
    } else {
      payload.inviteCode = $('inviteCodeInput').value.trim();
      if (!/^[a-f0-9]{8}$/i.test(payload.inviteCode)) {
        $('authError').textContent = 'کد دعوت باید ۸ کاراکتر انگلیسی از اعداد ۰ تا ۹ یا حروف A تا F باشد.';
        $('authError').hidden = false;
        $('inviteCodeInput').focus();
        return;
      }
    }
  }
  setAuthBusy(true);
  $('authError').hidden = true;
  try {
    const data = await api(state.mode, payload);
    state.generation++;
    state.user = data.user;
    state.dashboard = null;
    state.syncPromise = null;
    state.loading = true;
    $('password').value = '';
    $('authDialog').close();
    setConnected(true); clearError(); renderIdentity();
    await syncDashboard();
    if (state.user) toast('خوش اومدی؛ وقتِ یک شروع خوبه.');
  } catch (error) { $('authError').textContent = error.message; $('authError').hidden = false; }
  finally { setAuthBusy(false); }
}
async function toggleStudy() {
  if (!state.user || !state.dashboard || state.busy || state.loading) return;
  const running = Boolean(currentMember()?.studying);
  const generation = state.generation;
  state.busy = true; renderTimer();
  try {
    if (!running && (!await studyCountdown() || generation !== state.generation || !state.user)) return;
    await api(`study/${running ? 'stop' : 'start'}`, {});
    if (generation !== state.generation) return;
    if (state.syncPromise) await state.syncPromise;
    await syncDashboard();
    toast(running ? 'مطالعه‌ات ثبت شد. خسته نباشی، هم‌مسیر.' : 'شروع شد؛ این زمان برای توست.');
  } catch (error) {
    if (!running) { await handleClockKeydown({ key: 'Escape' }); handleClockFullscreenChange(); }
    if (error.status === 401) { resetAuth(); openAuth(); }
    showError(error.message);
    await syncDashboard();
  } finally { state.busy = false; renderTimer(); }
}
async function logout() {
  if (state.busy || state.authBusy) return;
  $('logoutButton').disabled = true;
  try { await api('logout', {}); resetAuth(); clearError(); setAuthMode('login'); openAuth(); toast('از حساب خارج شدی. تا شروع بعدی.'); }
  catch (error) { showError(error.message); }
  finally { $('logoutButton').disabled = false; }
}
async function copyInvite() {
  const code = state.dashboard?.group.inviteCode;
  if (!code) return;
  try {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('fallback');
      await navigator.clipboard.writeText(code);
    } catch {
      const input = element('textarea');
      input.value = code; input.readOnly = true;
      input.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0';
      document.body.append(input); input.select(); input.setSelectionRange(0, code.length);
      let copied;
      try { copied = document.execCommand('copy'); } finally { input.remove(); $('copyInviteButton').focus(); }
      if (!copied) throw new Error('copy failed');
    }
    toast('کد دعوت کپی شد؛ برای دوستت بفرست.');
  } catch { toast(`کپی نشد. کد دعوت گروه: ${code}`); }
}
async function initialize() {
  $('todayDate').textContent = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());
  state.loading = true; renderTimer();
  try {
    const data = await api('me');
    state.user = data.user;
    setConnected(true); clearError();
    if (state.user) { renderIdentity(); await syncDashboard(); }
    else { state.loading = false; renderIdentity(); openAuth(); }
  } catch (error) { state.loading = false; setConnected(false); showError(error.message); renderTimer(); openAuth(); }
}
function setupTabKeys(container, selector) {
  container.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...container.querySelectorAll(selector)];
    const index = tabs.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowLeft' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].click(); tabs[next].focus();
  });
}
document.addEventListener('DOMContentLoaded', () => {
  loadTheme();
  document.querySelectorAll('[data-theme-choice]').forEach(button => button.addEventListener('click', () => setTheme(button.dataset.themeChoice)));
  loadClockSettings();
  document.querySelectorAll('[data-clock-color]').forEach(button => button.addEventListener('click', () => { $('clockColor').value = button.dataset.clockColor; saveClockSettings(); }));
  for (const id of ['clockFont', 'clockSize', 'clockColor', 'clockSeconds', 'clockDigits']) $(id).addEventListener('input', saveClockSettings);
  renderView();
  window.addEventListener('hashchange', renderView);
  $('timerStudyButton').addEventListener('click', toggleStudy);
  $('clockFloatingButton').addEventListener('click', toggleFloatingClock);
  $('clockFullscreenButton').addEventListener('click', enterClockFullscreen);
  document.addEventListener('fullscreenchange', handleClockFullscreenChange);
  document.addEventListener('keydown', handleClockKeydown);
  document.querySelectorAll('[data-auth-open]').forEach(button => button.addEventListener('click', () => openAuth(button)));
  document.querySelectorAll('[data-auth-mode]').forEach(button => button.addEventListener('click', () => setAuthMode(button.dataset.authMode)));
  document.querySelectorAll('[data-period]').forEach(button => button.addEventListener('click', () => { state.period = button.dataset.period; renderPeriod(); }));
  $('authClose').addEventListener('click', () => $('authDialog').close());
  $('authDialog').addEventListener('cancel', event => { if (state.authBusy) event.preventDefault(); });
  $('authDialog').addEventListener('close', () => { if (state.authTrigger?.isConnected && !state.authTrigger.hidden) state.authTrigger.focus(); else (state.user ? $('studyButton') : $('headerLogin')).focus(); });
  $('authDialog').addEventListener('click', event => { if (event.target !== $('authDialog') || state.authBusy) return; const box = $('authDialog').getBoundingClientRect(); if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) $('authDialog').close(); });
  $('authForm').addEventListener('submit', submitAuth);
  for (const kind of ['personal', 'group']) {
    $(`${kind}StreakMinutes`).addEventListener('input', () => { streakState[kind].dirty = true; });
    $(`${kind}StreakForm`).addEventListener('submit', event => saveStreakGoal(event, kind));
  }
  $('createGroupSwitch').addEventListener('click', () => setGroupMode('create'));
  $('joinGroupSwitch').addEventListener('click', () => setGroupMode('join'));
  $('passwordToggle').addEventListener('click', () => { const reveal = $('password').type === 'password'; $('password').type = reveal ? 'text' : 'password'; $('passwordToggle').setAttribute('aria-label', reveal ? 'پنهان کردن رمز عبور' : 'نمایش رمز عبور'); $('passwordToggle').setAttribute('aria-pressed', String(reveal)); });
  $('studyButton').addEventListener('click', toggleStudy);
  $('logoutButton').addEventListener('click', logout);
  $('copyInviteButton').addEventListener('click', copyInvite);
  $('retryButton').addEventListener('click', () => state.user ? syncDashboard() : initialize());
  setupTabKeys(document.querySelector('.period-tabs'), '[role=tab]');
  setupTabKeys(document.querySelector('.auth-mode-tabs'), '[role=tab]');
  window.addEventListener('online', () => state.user ? syncDashboard() : initialize());
  window.addEventListener('offline', () => { setConnected(false); showError('اتصال قطع شده؛ زمان مطالعه حفظ می‌شود و با اتصال دوباره به‌روز خواهد شد.'); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { renderClock(); if (state.user) syncDashboard(); } });
  setInterval(() => { renderClock(); renderTimer(); for (const node of document.querySelectorAll('[data-member-timer]')) { const member = state.dashboard?.members.find(item => String(item.id) === node.dataset.memberTimer); if (member?.studying) node.textContent = formatClock(elapsedSeconds(member.startedAt, nowOnServer())); } }, 1000);
  setInterval(() => { if (state.user && !document.hidden && !clockState.floatingWindow && !state.busy && !state.authBusy) syncDashboard(); }, 5000);
  initialize();
});
