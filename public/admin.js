'use strict';

const $ = id => document.getElementById(id);
const faNumber = new Intl.NumberFormat('fa-IR', { useGrouping: false });
const faDate = new Intl.DateTimeFormat('fa-IR', { year: 'numeric', month: 'short', day: 'numeric' });
const faDateTime = new Intl.DateTimeFormat('fa-IR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const THEMES = { blue: '#11213b', purple: '#24183b', red: '#351c29', dark: '#131722' };
const state = {
  authenticated: false,
  configured: false,
  username: null,
  tab: 'overview',
  overview: null,
  users: [],
  groups: [],
  sessions: [],
  passwordUserId: null,
  confirmAction: null,
  toastTimer: null,
  searchTimer: null,
};

function setTheme(theme) {
  const selected = typeof theme === 'string' && Object.hasOwn(THEMES, theme) ? theme : 'blue';
  document.documentElement.dataset.theme = selected;
  $('themeColor').content = THEMES[selected];
  document.querySelectorAll('[data-theme-choice]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.themeChoice === selected));
  });
  try { localStorage.setItem('hamdars.theme', selected); } catch {}
}

function loadTheme() {
  let saved;
  try { saved = localStorage.getItem('hamdars.theme'); } catch {}
  setTheme(saved);
}

function num(value) {
  return faNumber.format(Number(value) || 0);
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0 && minutes > 0) return `${num(hours)} ساعت و ${num(minutes)} دقیقه`;
  if (hours > 0) return `${num(hours)} ساعت`;
  if (minutes > 0) return `${num(minutes)} دقیقه`;
  return `${num(total)} ثانیه`;
}

function formatUptime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${num(days)} روز و ${num(hours)} ساعت`;
  if (hours > 0) return `${num(hours)} ساعت و ${num(minutes)} دقیقه`;
  return `${num(minutes)} دقیقه`;
}

function showToast(message) {
  clearTimeout(state.toastTimer);
  $('toastText').textContent = message;
  $('toast').hidden = false;
  state.toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3200);
}

function showGlobalError(message) {
  if (!message) {
    $('globalError').hidden = true;
    return;
  }
  $('globalErrorText').textContent = message;
  $('globalError').hidden = false;
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'className') node.className = value;
    else if (key === 'textContent') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'onclick') node.addEventListener('click', value);
    else node.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) node.append(child);
  }
  return node;
}

function icon(id) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

async function api(path, body) {
  const options = body === undefined
    ? { method: 'GET', credentials: 'same-origin' }
    : {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      };
  const response = await fetch(path, options);
  let data = {};
  try { data = await response.json(); } catch {}
  if (response.status === 401 && path !== '/api/admin/login' && path !== '/api/admin/me') {
    state.authenticated = false;
    state.username = null;
    renderAuth();
    throw new Error(data.error || 'نشست ادمین منقضی شده؛ دوباره وارد شو.');
  }
  if (!response.ok) throw new Error(data.error || 'خطا در ارتباط با سرور.');
  return data;
}

function renderAuth() {
  $('loginView').hidden = state.authenticated;
  $('panelView').hidden = !state.authenticated;
  $('logoutButton').hidden = !state.authenticated;
  $('notConfiguredBanner').hidden = state.configured;
  $('loginSubmit').disabled = !state.configured;
  $('adminUsernameLabel').textContent = state.username ? `خروج (${state.username})` : 'خروج';
}

function selectTab(tab) {
  state.tab = tab;
  document.querySelectorAll('[data-tab]').forEach(btn => {
    btn.setAttribute('aria-selected', String(btn.dataset.tab === tab));
  });
  for (const name of ['overview', 'users', 'groups', 'sessions']) {
    $(`tab-${name}`).hidden = name !== tab;
  }
}

function renderOverview() {
  const data = state.overview;
  if (!data) return;
  $('kpiUsers').textContent = num(data.totalUsers);
  $('kpiGroups').textContent = num(data.totalGroups);
  $('kpiActive').textContent = num(data.activeStudies);
  $('kpiAuthSessions').textContent = num(data.activeAuthSessions);
  $('kpiToday').textContent = formatDuration(data.todaySeconds);
  $('kpiWeek').textContent = formatDuration(data.weekSeconds);
  $('kpiTotal').textContent = formatDuration(data.totalSeconds);
  $('kpiSessions').textContent = num(data.totalSessions);

  $('usersTabCount').textContent = num(data.totalUsers);
  $('groupsTabCount').textContent = num(data.totalGroups);
  $('activeTabCount').textContent = num(data.activeStudies);

  $('chartTimeZone').textContent = data.timeZone;
  $('metaAdminUser').textContent = state.username || '—';
  $('metaNode').textContent = data.server?.nodeVersion || '—';
  $('metaUptime').textContent = formatUptime(data.server?.uptimeSeconds || 0);
  $('metaTz').textContent = data.timeZone;
  $('lastUpdated').textContent = `آخرین بروزرسانی: ${faDateTime.format(new Date(data.now))}`;

  const chart = $('adminChartBars');
  chart.replaceChildren();
  const max = Math.max(1, ...data.daily.map(d => d.seconds));
  for (const day of data.daily) {
    const minutes = Math.round(day.seconds / 60);
    const pct = day.seconds > 0 ? Math.max(6, Math.round((day.seconds / max) * 100)) : 2;
    const bar = el('div', { className: 'chart-bar', style: `height:${pct}%`, 'data-zero': day.seconds === 0 ? 'true' : null }, [
      el('span', { className: 'chart-val', textContent: minutes > 0 ? `${num(minutes)} د` : '۰' }),
    ]);
    chart.append(el('div', { className: 'chart-col' }, [
      bar,
      el('span', { className: 'chart-day', textContent: day.label }),
    ]));
  }
}

function emptyRow(colspan, text) {
  return el('tr', {}, [el('td', { className: 'empty-cell', colspan, textContent: text })]);
}

function renderUsers() {
  const body = $('usersTableBody');
  body.replaceChildren();
  $('usersResultInfo').textContent = `${num(state.users.length)} کاربر`;
  if (!state.users.length) {
    body.append(emptyRow(9, 'کاربری پیدا نشد.'));
    return;
  }
  for (const user of state.users) {
    const userCell = el('td', {}, [
      el('span', { className: 'cell-main', textContent: user.name }),
      el('span', { className: 'cell-sub', dir: 'ltr', textContent: `@${user.username} (#${user.id})` }),
    ]);
    const groupCell = el('td', {}, [
      el('span', { className: 'cell-main', textContent: user.groupName }),
      user.isOwner ? el('span', { className: 'badge owner', textContent: 'سرگروه' }) : null,
    ]);
    const statusCell = el('td', {}, [
      user.studying
        ? el('span', { className: 'badge active' }, [el('span', { className: 'dot live' }), 'در حال مطالعه'])
        : el('span', { className: 'badge idle', textContent: 'آفلاین' }),
    ]);
    const actions = el('div', { className: 'actions' }, [
      user.studying
        ? el('button', {
            type: 'button',
            className: 'act-btn warn',
            title: 'توقف مطالعه',
            onclick: () => confirmAction(`توقف مطالعهٔ «${user.name}»`, `جلسهٔ فعال ${user.username} متوقف شود؟`, () => stopStudy(user.id)),
          }, [icon('i-stop'), 'توقف'])
        : null,
      el('button', {
        type: 'button',
        className: 'act-btn',
        title: 'تغییر رمز عبور',
        onclick: () => openPasswordDialog(user),
      }, [icon('i-key'), 'رمز']),
      user.activeAuthSessions > 0
        ? el('button', {
            type: 'button',
            className: 'act-btn',
            title: 'بستن نشست‌های فعال',
            onclick: () => confirmAction('خروج از همه دستگاه‌ها', `تمام نشست‌های ورود «${user.name}» بسته شود؟`, () => revokeSessions(user.id)),
          }, [icon('i-signout-all'), 'خروج'])
        : null,
      el('button', {
        type: 'button',
        className: 'act-btn danger',
        title: 'حذف کاربر',
        onclick: () => confirmAction(
          'حذف کاربر',
          user.isOwner
            ? `«${user.name}» سرگروه «${user.groupName}» است. اگر عضو دیگری باشد سرگروهی منتقل می‌شود وگرنه کل گروه هم حذف می‌شود. ادامه می‌دهی؟`
            : `کاربر «${user.name}» (@${user.username}) و تمام جلساتش حذف شود؟`,
          () => deleteUser(user.id),
        ),
      }, [icon('i-trash'), 'حذف']),
    ]);

    body.append(el('tr', {}, [
      userCell,
      groupCell,
      statusCell,
      el('td', { textContent: formatDuration(user.todaySeconds) }),
      el('td', { textContent: formatDuration(user.totalSeconds) }),
      el('td', { textContent: num(user.sessionCount) }),
      el('td', { textContent: num(user.activeAuthSessions) }),
      el('td', { textContent: faDate.format(new Date(user.createdAt)) }),
      el('td', {}, [actions]),
    ]));
  }
}

function renderGroups() {
  const body = $('groupsTableBody');
  body.replaceChildren();
  $('groupsResultInfo').textContent = `${num(state.groups.length)} گروه`;
  if (!state.groups.length) {
    body.append(emptyRow(9, 'گروهی پیدا نشد.'));
    return;
  }
  for (const group of state.groups) {
    const inviteCell = el('td', {}, [
      el('span', { className: 'invite-code' }, [
        group.inviteCode,
        el('button', {
          type: 'button',
          className: 'icon-btn',
          title: 'کپی کد دعوت',
          'aria-label': 'کپی کد دعوت',
          onclick: async () => {
            try { await navigator.clipboard.writeText(group.inviteCode); showToast('کد دعوت کپی شد.'); }
            catch { showToast(`کد دعوت: ${group.inviteCode}`); }
          },
        }, [icon('i-copy')]),
      ]),
    ]);
    const ownerCell = el('td', {}, [
      el('span', { className: 'cell-main', textContent: group.ownerName || '—' }),
      group.ownerUsername ? el('span', { className: 'cell-sub', dir: 'ltr', textContent: `@${group.ownerUsername}` }) : null,
    ]);
    const actions = el('div', { className: 'actions' }, [
      el('button', {
        type: 'button',
        className: 'act-btn',
        title: 'ساخت کد دعوت جدید',
        onclick: () => confirmAction('تغییر کد دعوت', `کد دعوت گروه «${group.name}» عوض شود؟ کد قبلی از کار می‌افتد.`, () => rotateInvite(group.id)),
      }, [icon('i-refresh'), 'کد جدید']),
      el('button', {
        type: 'button',
        className: 'act-btn danger',
        title: 'حذف گروه و همه اعضا',
        onclick: () => confirmAction('حذف گروه', `گروه «${group.name}» همراه با تمام ${num(group.memberCount)} عضو و تاریخچهٔ مطالعه حذف می‌شود. مطمئنی؟`, () => deleteGroup(group.id)),
      }, [icon('i-trash'), 'حذف']),
    ]);
    body.append(el('tr', {}, [
      el('td', {}, [
        el('span', { className: 'cell-main', textContent: group.name }),
        el('span', { className: 'cell-sub', dir: 'ltr', textContent: `#${group.id}` }),
      ]),
      inviteCell,
      ownerCell,
      el('td', { textContent: num(group.memberCount) }),
      el('td', {}, [
        group.activeCount > 0
          ? el('span', { className: 'badge active' }, [el('span', { className: 'dot live' }), num(group.activeCount)])
          : el('span', { className: 'badge idle', textContent: '۰' }),
      ]),
      el('td', { textContent: formatDuration(group.todaySeconds) }),
      el('td', { textContent: formatDuration(group.totalSeconds) }),
      el('td', { textContent: faDate.format(new Date(group.createdAt)) }),
      el('td', {}, [actions]),
    ]));
  }
}

function renderSessions() {
  const body = $('sessionsTableBody');
  body.replaceChildren();
  if (!state.sessions.length) {
    body.append(emptyRow(7, 'جلسه مطالعه‌ای پیدا نشد.'));
    return;
  }
  for (const session of state.sessions) {
    const actions = el('div', { className: 'actions' }, [
      session.active
        ? el('button', {
            type: 'button',
            className: 'act-btn warn',
            onclick: () => confirmAction('توقف جلسه مطالعه', `جلسهٔ فعال «${session.userName}» متوقف شود؟`, () => stopStudy(session.userId)),
          }, [icon('i-stop'), 'توقف'])
        : null,
      el('button', {
        type: 'button',
        className: 'act-btn danger',
        onclick: () => confirmAction('حذف جلسه مطالعه', `جلسه شماره #${session.id} حذف شود؟`, () => deleteSession(session.id)),
      }, [icon('i-trash'), 'حذف']),
    ]);
    body.append(el('tr', {}, [
      el('td', { dir: 'ltr', textContent: `#${session.id}` }),
      el('td', {}, [
        el('span', { className: 'cell-main', textContent: session.userName }),
        el('span', { className: 'cell-sub', dir: 'ltr', textContent: `@${session.username}` }),
      ]),
      el('td', { textContent: session.groupName }),
      el('td', { textContent: faDateTime.format(new Date(session.startedAt)) }),
      el('td', { textContent: formatDuration(session.seconds) }),
      el('td', {}, [
        session.active
          ? el('span', { className: 'badge active' }, [el('span', { className: 'dot live' }), 'در حال مطالعه'])
          : el('span', { className: 'badge idle', textContent: 'پایان‌یافته' }),
      ]),
      el('td', {}, [actions]),
    ]));
  }
}

async function refreshAll() {
  if (!state.authenticated) return;
  showGlobalError('');
  const userQ = $('userSearch').value.trim();
  const groupQ = $('groupSearch').value.trim();
  const activeOnly = $('activeOnlyFilter').checked ? '1' : '0';
  const limit = $('sessionsLimit').value;
  $('refreshButton').disabled = true;
  try {
    const [overview, users, groups, sessions] = await Promise.all([
      api('/api/admin/overview'),
      api(`/api/admin/users?q=${encodeURIComponent(userQ)}`),
      api(`/api/admin/groups?q=${encodeURIComponent(groupQ)}`),
      api(`/api/admin/sessions?active=${activeOnly}&limit=${encodeURIComponent(limit)}`),
    ]);
    state.overview = overview;
    state.users = users.users;
    state.groups = groups.groups;
    state.sessions = sessions.sessions;
    renderOverview();
    renderUsers();
    renderGroups();
    renderSessions();
  } catch (error) {
    showGlobalError(error.message);
  } finally {
    $('refreshButton').disabled = false;
  }
}

function openPasswordDialog(user) {
  state.passwordUserId = user.id;
  $('passwordDialogTarget').textContent = `کاربر: ${user.name} (@${user.username})`;
  $('newUserPassword').value = '';
  $('passwordError').hidden = true;
  $('passwordDialog').showModal();
}

function confirmAction(title, message, action) {
  state.confirmAction = action;
  $('confirmTitle').textContent = title;
  $('confirmMessage').textContent = message;
  $('confirmDialog').showModal();
}

async function stopStudy(userId) {
  await api('/api/admin/study/stop', { userId });
  showToast('مطالعه متوقف شد.');
  await refreshAll();
}

async function revokeSessions(userId) {
  const result = await api('/api/admin/users/revoke-sessions', { userId });
  showToast(`${num(result.revoked)} نشست فعال بسته شد.`);
  await refreshAll();
}

async function deleteUser(userId) {
  const result = await api('/api/admin/users/delete', { userId });
  showToast(result.groupDeleted ? 'کاربر و گروه خالی حذف شدند.' : 'کاربر حذف شد.');
  await refreshAll();
}

async function deleteGroup(groupId) {
  await api('/api/admin/groups/delete', { groupId });
  showToast('گروه حذف شد.');
  await refreshAll();
}

async function rotateInvite(groupId) {
  const result = await api('/api/admin/groups/rotate-invite', { groupId });
  showToast(`کد دعوت جدید: ${result.inviteCode}`);
  await refreshAll();
}

async function deleteSession(sessionId) {
  await api('/api/admin/sessions/delete', { sessionId });
  showToast('جلسه حذف شد.');
  await refreshAll();
}

async function init() {
  loadTheme();
  document.querySelectorAll('[data-theme-choice]').forEach(btn => {
    btn.addEventListener('click', () => setTheme(btn.dataset.themeChoice));
  });
  document.querySelectorAll('[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => selectTab(btn.dataset.tab));
  });
  document.querySelectorAll('[data-close-dialog]').forEach(btn => {
    btn.addEventListener('click', () => $(btn.dataset.closeDialog).close());
  });
  $('passwordToggle').addEventListener('click', () => {
    const input = $('adminPass');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    $('passwordToggle').setAttribute('aria-pressed', String(!showing));
  });

  $('loginForm').addEventListener('submit', async event => {
    event.preventDefault();
    $('loginError').hidden = true;
    $('loginSubmit').disabled = true;
    try {
      const result = await api('/api/admin/login', {
        username: $('adminUser').value.trim(),
        password: $('adminPass').value,
      });
      state.authenticated = true;
      state.username = result.username;
      $('adminPass').value = '';
      renderAuth();
      await refreshAll();
      showToast('با موفقیت وارد پنل ادمین شدی.');
    } catch (error) {
      $('loginError').textContent = error.message;
      $('loginError').hidden = false;
    } finally {
      $('loginSubmit').disabled = !state.configured;
    }
  });

  $('logoutButton').addEventListener('click', async () => {
    try { await api('/api/admin/logout', {}); } catch {}
    state.authenticated = false;
    state.username = null;
    state.overview = null;
    renderAuth();
    showToast('از پنل ادمین خارج شدی.');
  });

  $('refreshButton').addEventListener('click', refreshAll);

  const scheduleRefresh = () => {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(refreshAll, 220);
  };
  $('userSearch').addEventListener('input', scheduleRefresh);
  $('groupSearch').addEventListener('input', scheduleRefresh);
  $('activeOnlyFilter').addEventListener('change', refreshAll);
  $('sessionsLimit').addEventListener('change', refreshAll);

  $('passwordForm').addEventListener('submit', async event => {
    event.preventDefault();
    $('passwordError').hidden = true;
    const password = $('newUserPassword').value;
    if (password.length < 8) {
      $('passwordError').textContent = 'رمز عبور باید حداقل ۸ کاراکتر باشد.';
      $('passwordError').hidden = false;
      return;
    }
    $('passwordSubmit').disabled = true;
    try {
      await api('/api/admin/users/reset-password', { userId: state.passwordUserId, password });
      $('passwordDialog').close();
      showToast('رمز عبور کاربر تغییر کرد.');
      await refreshAll();
    } catch (error) {
      $('passwordError').textContent = error.message;
      $('passwordError').hidden = false;
    } finally {
      $('passwordSubmit').disabled = false;
    }
  });

  $('confirmProceed').addEventListener('click', async () => {
    const action = state.confirmAction;
    state.confirmAction = null;
    $('confirmDialog').close();
    if (!action) return;
    try { await action(); }
    catch (error) { showGlobalError(error.message); }
  });

  try {
    const me = await api('/api/admin/me');
    state.configured = Boolean(me.configured);
    state.authenticated = Boolean(me.authenticated);
    state.username = me.username || null;
  } catch (error) {
    showGlobalError(error.message);
  }
  renderAuth();
  if (state.authenticated) await refreshAll();
}

init();
