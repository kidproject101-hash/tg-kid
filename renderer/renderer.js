const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
// Font Awesome Sharp Duotone Light icon helper
const ico = (name, extra = '') =>
  el('i', `fa-sharp-duotone fa-light fa-${name}` + (extra ? ' ' + extra : ''));

const state = {
  accounts: [], activeAccountId: null, switchingAccount: false,
  chats: [], active: null, msgs: [], minId: 0, hasMore: false,
  receipts: false, translateLang: 'en', autoTranslateChats: new Set(),
  translations: new Map(), // `${accId}:${chatId}:${msgId}` -> translated text
  folder: 'all', folders: [{ id: 'all', title: 'All', isDefault: true }], viewingArchived: false, modalMode: 'forward', replyTo: null, editing: null, me: null, forwardIds: [],
  pwMode: 'phone', // 'qr' | 'phone'
  availReactions: null,
  stories: [],
  lightboxTarget: null,
  downloadChat: null,
  downloading: false,
  stream: { baseUrl: '', token: '' },
  settings: {
    uiScale: 100,
    notifications: true,
    notifSound: false,
    streamVideos: true,
    autoplayGifs: true,
    autoplayStickers: true,
    reduceMotion: false,
    hideArchivedRow: false,
    updateFeedUrl: 'https://github.com/kidproject101-hash/tg-kid',
    autoCheckUpdates: true,
    accent: 'matcha',
    compactSidebar: false,
    bubbleShape: 'tail',
    density: 'cozy',
    wallpaper: 'dots',
  },
  settingsCat: 'all',
  update: {
    info: null,
    latest: null,
    downloaded: null,
    checking: false,
    downloading: false,
  },
  globalPrivacy: {
    keepArchivedUnmuted: false,
    archiveAndMuteNewNoncontactPeers: false,
  },
};

function fmtDuration(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

async function ensureStreamInfo() {
  if (state.stream.baseUrl) return state.stream;
  const r = await window.tg.streamInfo();
  if (r && r.ok && r.baseUrl) {
    state.stream = { baseUrl: r.baseUrl, token: r.token };
  }
  return state.stream;
}

function streamUrl(chatId, msgId, thumb = false) {
  if (!state.stream.baseUrl || !state.stream.token || !state.activeAccountId) return '';
  const u = new URL('/stream', state.stream.baseUrl);
  u.searchParams.set('token', state.stream.token);
  u.searchParams.set('acc', state.activeAccountId);
  u.searchParams.set('chat', String(chatId));
  u.searchParams.set('id', String(msgId));
  if (thumb) u.searchParams.set('thumb', '1');
  return u.toString();
}

// ---------- helpers ----------
const fmtTime = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
const dayKey = (ms) => new Date(ms).toDateString();
function dayLabel(ms) {
  const d = new Date(ms);
  const t = new Date();
  if (d.toDateString() === t.toDateString()) return 'Today';
  t.setDate(t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
function listTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtTime(ms);
  if (now - d < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
}
const colorClass = (id) => 'c' + (Math.abs(Number(String(id).slice(-6)) || 0) % 7);
const fmtSize = (n) => (!n ? '' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const MEDIA_LABEL = { photo: 'Photo', video: 'Video', voice: 'Voice message', audio: 'Audio', sticker: 'Sticker', file: 'File', other: 'Media' };
const MEDIA_ICON = { photo: 'image', video: 'video', voice: 'microphone', audio: 'music', sticker: 'note-sticky', gif: 'film', file: 'file-lines', other: 'file-lines' };
const stateMsg = (iconName, text, iconCls = '') => {
  const box = el('div', 'state-msg');
  box.append(ico(iconName, iconCls), el('span', '', text));
  return box;
};
const setChatSub = (iconName, text, iconCls = '') => {
  const sub = $('chat-sub');
  sub.textContent = '';
  sub.append(ico(iconName, iconCls), el('span', '', text));
};
const previewText = (m) =>
  m.text || (m.media ? '[' + (m.media.name || MEDIA_LABEL[m.media.type] || 'Media') + ']' : '');
const accChatKey = (chatId) => (state.activeAccountId || '0') + ':' + chatId;
const accMsgKey = (chatId, msgId) => (state.activeAccountId || '0') + ':' + chatId + ':' + msgId;

let toastTimer = null;
function toast(msg, kind = 'info') {
  const t = $('toast');
  t.className = kind === 'success' ? 'toast-success' : kind === 'error' ? 'toast-error' : 'toast-info';
  t.textContent = '';
  const iconName = kind === 'success' ? 'circle-check' : kind === 'error' ? 'triangle-exclamation' : 'circle-info';
  t.append(ico(iconName), el('span', '', msg));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), kind === 'error' ? 4200 : 3200);
}

function shakeInput(inputEl) {
  if (!inputEl) return;
  inputEl.classList.remove('shake');
  void inputEl.offsetWidth;
  inputEl.classList.add('shake');
  setTimeout(() => inputEl.classList.remove('shake'), 450);
}

function linkify(parent, text) {
  const re = /(https?:\/\/[^\s<>]+)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) parent.append(document.createTextNode(text.slice(last, m.index)));
    const a = el('a', '', m[0]);
    a.href = '#';
    const url = m[0];
    a.addEventListener('click', (e) => { e.preventDefault(); window.tg.openExternal(url); });
    parent.append(a);
    last = m.index + m[0].length;
  }
  if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function menuButton(iconName, label, fn, extraCls = '', iconCls = '') {
  const b = el('button', 'menu-item' + (extraCls ? ' ' + extraCls : ''));
  b.append(ico(iconName, iconCls), el('span', '', label));
  if (fn) b.addEventListener('click', () => { closePopups(); fn(); });
  else b.disabled = true;
  return b;
}

// concurrency-limited queue for avatars & inline photos
const queue = [];
let running = 0;
function enqueue(fn) {
  return new Promise((res) => {
    queue.push(() => fn().then(res, () => res(null)));
    pump();
  });
}
function pump() {
  while (running < 3 && queue.length) {
    running++;
    queue.shift()().finally(() => { running--; pump(); });
  }
}

const avatarCache = new Map(); // `${accId}:${chatId}` -> Promise<url>
const avatarResolved = new Map(); // `${accId}:${chatId}` -> string url (sync render)
const msgCache = new Map(); // `${accId}:${chatId}` -> { messages, minId, hasMore }
function getAvatar(chatId) {
  const key = accChatKey(chatId);
  if (avatarResolved.has(key)) return Promise.resolve(avatarResolved.get(key));
  if (!avatarCache.has(key)) {
    const reqAcc = state.activeAccountId;
    avatarCache.set(key, enqueue(async () => {
      if (state.activeAccountId !== reqAcc) return null;
      const r = await window.tg.avatar({ chatId });
      const url = r.ok ? r.url : null;
      if (url) avatarResolved.set(key, url);
      return url;
    }));
  }
  return avatarCache.get(key);
}
function makeAvatar(chat, small) {
  const key = accChatKey(chat.id);
  const cached = avatarResolved.get(key);
  const a = el('div', 'avatar ' + colorClass(chat.id) + (small ? ' sm' : ''), cached ? '' : (chat.title[0] || '?').toUpperCase());
  if (cached) {
    const img = el('img');
    img.decoding = 'async';
    img.src = cached;
    a.append(img);
    return a;
  }
  getAvatar(chat.id).then((url) => {
    if (!url || a.querySelector('img')) return;
    a.textContent = '';
    const img = el('img');
    img.decoding = 'async';
    img.src = url;
    a.append(img);
  });
  return a;
}

function makeAccountAvatar(acc, small) {
  const a = el('div', 'avatar ' + colorClass(acc.id) + (small ? ' sm' : ''), ((acc.name || '?')[0] || '?').toUpperCase());
  if (acc.avatar) {
    a.textContent = '';
    const img = el('img');
    img.src = acc.avatar;
    a.append(img);
  }
  return a;
}

function show(screen, loadingMsg) {
  if (loadingMsg) $('loading-text').textContent = loadingMsg;
  for (const id of ['login', 'main', 'loading']) $(id).classList.toggle('hidden', id !== screen);
  if (screen === 'main') $('main').style.display = 'flex';
}
function closePopups() {
  for (const id of ['menu', 'ctx', 'chat-ctx', 'acc-ctx', 'send-ctx', 'emoji-panel', 'profile-more']) {
    const node = $(id);
    if (node) node.classList.add('hidden');
  }
  const eb = $('emoji-btn');
  if (eb) eb.classList.remove('open');
}
document.addEventListener('click', (e) => {
  const path = e.composedPath ? e.composedPath() : [];
  const inPopup = path.some((n) => n && n.classList && (n.classList.contains('popup') || n.id === 'menu-btn' || n.id === 'emoji-btn'));
  if (!inPopup && !e.target.closest('.popup') && !e.target.closest('#menu-btn') && !e.target.closest('#emoji-btn')) {
    closePopups();
  }
});

// ---------- theme ----------
function setTheme(t) {
  document.body.classList.remove('dark', 'light');
  document.body.classList.add(t);
  localStorage.setItem('tgkid-theme', t);
  if ($('tb-mode-pill')) $('tb-mode-pill').textContent = t === 'dark' ? 'Velvet Dusk' : 'Soft Cloud';
  const icoCls = `fa-sharp-duotone fa-light fa-${t === 'dark' ? 'sun' : 'moon'}`;
  if ($('tb-theme-ico')) $('tb-theme-ico').className = icoCls;
  if ($('side-theme-ico')) $('side-theme-ico').className = icoCls;
  if (typeof syncSettingsThemeBtn === 'function') syncSettingsThemeBtn();
}
setTheme(localStorage.getItem('tgkid-theme') || 'dark');
$('theme-btn').addEventListener('click', () => {
  setTheme(document.body.classList.contains('dark') ? 'light' : 'dark');
  closePopups();
});
if ($('tb-theme-btn')) {
  $('tb-theme-btn').addEventListener('click', () => {
    setTheme(document.body.classList.contains('dark') ? 'light' : 'dark');
  });
}
if ($('side-theme-btn')) {
  $('side-theme-btn').addEventListener('click', () => {
    setTheme(document.body.classList.contains('dark') ? 'light' : 'dark');
  });
}
function syncWinMaxIcon(maximized) {
  const icoEl = $('win-max-ico');
  const btnEl = $('win-max');
  if (icoEl) {
    icoEl.className = `fa-sharp-duotone fa-light fa-${maximized ? 'window-restore' : 'window-maximize'}`;
  }
  if (btnEl) {
    const label = maximized ? 'Restore' : 'Maximize';
    btnEl.title = label;
    btnEl.setAttribute('aria-label', label);
  }
}
if ($('win-min')) $('win-min').addEventListener('click', () => window.tg.winMinimize());
if ($('win-max')) {
  $('win-max').addEventListener('click', async () => {
    const r = await window.tg.winMaximize();
    if (r) syncWinMaxIcon(!!r.maximized);
  });
}
if ($('win-close')) $('win-close').addEventListener('click', () => window.tg.winClose());
window.tg.onWinMaximized((max) => syncWinMaxIcon(!!max));

// ---------- multi-account rail & manager ----------
function syncAccountsState(accounts, activeId) {
  if (Array.isArray(accounts)) state.accounts = accounts;
  if (activeId !== undefined) state.activeAccountId = activeId;
  renderAccountRail();
  renderSettingsAccounts();
  $('manage-acc-label').textContent = `Manage accounts (${state.accounts.length})`;
  if (!$('accounts-modal').classList.contains('hidden')) renderAccountsModal();
}

function renderSettingsAccounts() {
  const list = $('set-accounts-list');
  if (!list) return;
  list.textContent = '';
  for (const acc of state.accounts) {
    const isCurrent = acc.id === state.activeAccountId;
    const row = el('button', 'set-acc-row' + (isCurrent ? ' active' : ''));
    row.type = 'button';
    const meta = el('div', 'set-acc-meta grow');
    const sub = [acc.username ? '@' + acc.username : '', acc.phone ? '+' + String(acc.phone).replace(/^\+/, '') : '']
      .filter(Boolean).join(' \u00B7 ');
    meta.append(
      el('div', 'set-acc-name', acc.name || 'Account'),
      el('div', 'muted small', sub || (isCurrent ? 'Active session' : 'Tap to switch'))
    );
    const right = el('div', 'set-acc-right');
    if (acc.unread > 0 && !isCurrent) {
      right.append(el('span', 'badge', String(acc.unread)));
    }
    right.append(el('span', 'set-acc-pill' + (isCurrent ? ' active' : ''), isCurrent ? 'Active' : 'Switch'));
    row.append(makeAccountAvatar(acc, false), meta, right);
    row.addEventListener('click', () => {
      if (isCurrent) return;
      $('settings-modal').classList.add('hidden');
      switchToAccount(acc.id);
    });
    list.append(row);
  }
}

function renderAccountRail() {
  const box = $('rail-list');
  box.textContent = '';
  for (const acc of state.accounts) {
    const isCurrent = acc.id === state.activeAccountId;
    const item = el('div', 'rail-item' + (isCurrent ? ' active' : ''));
    const sub = acc.username ? '@' + acc.username : (acc.phone ? '+' + acc.phone : '');
    item.title = `${acc.name}${sub ? ' (' + sub + ')' : ''}${isCurrent ? ' \u2014 Active' : acc.online ? ' \u2014 Live in background' : ' \u2014 Click to switch'}`;
    item.append(makeAccountAvatar(acc, false));

    const dot = el('span', 'acc-dot' + (acc.online || isCurrent ? ' live' : ''));
    item.append(dot);

    if (acc.premium) {
      const ps = el('span', 'acc-prem');
      ps.append(ico('star'));
      item.append(ps);
    }
    if (acc.unread > 0 && !isCurrent) {
      item.append(el('span', 'acc-unread', acc.unread > 99 ? '99+' : String(acc.unread)));
    }

    item.addEventListener('click', () => {
      if (!isCurrent) switchToAccount(acc.id);
    });
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showAccountCtx(e, acc);
    });
    box.append(item);
  }

  const countBadge = $('rail-count');
  countBadge.textContent = String(state.accounts.length);
  countBadge.classList.toggle('hidden', state.accounts.length <= 1);
}

function showAccountCtx(e, acc) {
  closePopups();
  const isCurrent = acc.id === state.activeAccountId;
  const menu = $('acc-ctx');
  menu.textContent = '';

  const head = el('div', 'muted small');
  head.style.padding = '4px 10px 6px';
  head.style.borderBottom = '1px solid var(--line)';
  head.style.marginBottom = '4px';
  head.style.display = 'flex';
  head.style.alignItems = 'center';
  head.style.gap = '6px';
  head.append(ico('circle-user'), el('span', '', acc.name + (acc.username ? ' (@' + acc.username + ')' : '')));
  menu.append(head);

  if (!isCurrent) {
    menu.append(menuButton('arrow-right-arrow-left', 'Switch to this account', () => switchToAccount(acc.id)));
    menu.append(
      menuButton(
        acc.online ? 'power-off' : 'bolt',
        acc.online ? 'Put background connection to sleep' : 'Keep live in background (archive deletes)',
        () => toggleBackgroundLive(acc.id)
      )
    );
  }
  menu.append(menuButton('user-plus', 'Add another account', () => openAddAccount()));
  menu.append(menuButton('right-from-bracket', 'Log out & remove account', () => removeAccount(acc), 'danger'));

  menu.classList.remove('hidden');
  menu.style.left = Math.min(e.clientX + 6, window.innerWidth - 270) + 'px';
  menu.style.top = Math.max(10, Math.min(e.clientY, window.innerHeight - 190)) + 'px';
}

async function switchToAccount(accountId) {
  if (state.switchingAccount || accountId === state.activeAccountId) return;
  state.switchingAccount = true;
  closePopups();
  $('accounts-modal').classList.add('hidden');
  toast('Switching account...');
  const r = await window.tg.switchAccount({ accountId });
  state.switchingAccount = false;
  if (!r.ok) {
    if (r.accounts) syncAccountsState(r.accounts, state.activeAccountId);
    return toast('Switch failed: ' + r.error);
  }
  resetChatPaneForSwitch();
  await enterMain(r.me, r.accounts, r.activeId);
  toast('Switched to ' + (r.me.name || 'account'));
}

async function toggleBackgroundLive(accountId) {
  const r = await window.tg.toggleAccountLive({ accountId });
  if (!r.ok) return toast(r.error);
  syncAccountsState(r.accounts, r.activeId);
}

async function removeAccount(acc) {
  const label = acc.name + (acc.username ? ' (@' + acc.username + ')' : '');
  if (!confirm(`Log out and remove "${label}"?\nThis also deletes the locally saved chat archive for this account.`)) return;
  closePopups();
  const r = await window.tg.logout({ accountId: acc.id });
  if (!r.ok) return toast('Logout failed: ' + (r.error || 'Unknown error'));
  if (r.empty) {
    state.accounts = [];
    state.activeAccountId = null;
    state.chats = [];
    resetChatPaneForSwitch();
    if (r.hasCreds) {
      $('apiId').value = r.apiId || '';
      $('apiHash').value = r.apiHash || '';
      $('api-panel').classList.add('hidden');
    }
    openLoginScreen(false);
    return;
  }
  if (r.switched && r.me) {
    resetChatPaneForSwitch();
    await enterMain(r.me, r.accounts, r.activeId);
    toast('Removed ' + acc.name + ' \u2014 switched to ' + r.me.name);
  } else {
    syncAccountsState(r.accounts, r.activeId);
    toast('Removed ' + acc.name);
  }
}

function resetChatPaneForSwitch() {
  state.active = null;
  state.chats = [];
  state.msgs = [];
  state.stories = [];
  state.folder = 'all';
  state.folders = [{ id: 'all', title: 'All', isDefault: true }];
  state.viewingArchived = false;
  state.availReactions = null;
  msgCache.clear();
  emojiState.packs = null;
  emojiState.packItems.clear();
  clearComposer();
  cancelBanner();
  closeResults();
  if (typeof closeStoryViewer === 'function') closeStoryViewer();
  if (typeof renderFolderTabs === 'function') renderFolderTabs();
  $('archived-bar').classList.add('hidden');
  $('folder-tabs').classList.remove('hidden');
  $('stories-strip').classList.add('hidden');
  $('stories-rail').textContent = '';
  $('profile-modal').classList.add('hidden');
  $('chat').classList.add('hidden');
  $('empty').classList.remove('hidden');
  $('chat-list').textContent = '';
}

function openAccountsModal() {
  closePopups();
  $('acc-search').value = '';
  $('accounts-modal').classList.remove('hidden');
  renderAccountsModal();
  $('acc-search').focus();
}

function renderAccountsModal() {
  $('acc-total').textContent = String(state.accounts.length);
  const q = $('acc-search').value.trim().toLowerCase();
  const list = $('acc-manager-list');
  list.textContent = '';

  const filtered = state.accounts.filter((a) =>
    !q ||
    (a.name || '').toLowerCase().includes(q) ||
    (a.username || '').toLowerCase().includes(q) ||
    (a.phone || '').toLowerCase().includes(q)
  );

  if (!filtered.length) {
    list.append(stateMsg('magnifying-glass', 'No matching accounts found.'));
    return;
  }

  for (const acc of filtered) {
    const isCurrent = acc.id === state.activeAccountId;
    const card = el('div', 'acc-card' + (isCurrent ? ' current' : ''));
    card.append(makeAccountAvatar(acc, true));

    const meta = el('div', 'acc-meta');
    const nameLine = el('div', 'acc-name-line');
    nameLine.append(el('span', 'title', acc.name));
    if (acc.premium) {
      const pp = el('span', 'prem-pill');
      pp.append(ico('star'), el('span', '', 'PREMIUM'));
      nameLine.append(pp);
    }
    if (acc.unread > 0) nameLine.append(el('span', 'badge', String(acc.unread)));

    const subLine = el('div', 'acc-sub-line');
    if (acc.username) {
      const us = el('span', '');
      us.append(ico('at'), document.createTextNode(' ' + acc.username));
      subLine.append(us);
    }
    if (acc.phone) {
      const ph = el('span', '');
      ph.append(ico('phone'), document.createTextNode(' +' + String(acc.phone).replace(/^\+/, '')));
      subLine.append(ph);
    }

    const chip = el('span', 'status-chip' + (isCurrent ? ' active' : acc.online ? ' live' : ''));
    chip.append(
      ico(isCurrent ? 'circle-check' : acc.online ? 'bolt' : 'power-off'),
      el('span', '', isCurrent ? 'Active now' : acc.online ? 'Live in background' : 'Saved (idle)')
    );
    subLine.append(chip);
    meta.append(nameLine, subLine);

    const actions = el('div', 'acc-actions');
    if (!isCurrent) {
      const swBtn = el('button', 'ghost small-btn');
      swBtn.append(ico('arrow-right-arrow-left'), el('span', '', 'Switch'));
      swBtn.addEventListener('click', () => switchToAccount(acc.id));
      actions.append(swBtn);

      const liveBtn = el('button', 'icon small-icon');
      liveBtn.append(ico(acc.online ? 'power-off' : 'bolt'));
      liveBtn.title = acc.online ? 'Put background connection to sleep' : 'Connect in background to catch deleted messages';
      liveBtn.addEventListener('click', () => toggleBackgroundLive(acc.id));
      actions.append(liveBtn);
    }
    const delBtn = el('button', 'icon small-icon danger');
    delBtn.append(ico('trash-can'));
    delBtn.title = 'Log out & remove this account';
    delBtn.addEventListener('click', () => removeAccount(acc));
    actions.append(delBtn);

    card.append(meta, actions);
    list.append(card);
  }
}

$('rail-add').addEventListener('click', () => openAddAccount());
$('add-acc-btn').addEventListener('click', () => openAddAccount());
$('acc-modal-add').addEventListener('click', () => {
  $('accounts-modal').classList.add('hidden');
  openAddAccount();
});
$('rail-manage').addEventListener('click', openAccountsModal);
$('manage-acc-btn').addEventListener('click', openAccountsModal);
$('acc-search').addEventListener('input', renderAccountsModal);
$('acc-modal-close').addEventListener('click', () => $('accounts-modal').classList.add('hidden'));

window.tg.onAccountsUpdated(({ accounts, activeId }) => {
  syncAccountsState(accounts, activeId);
});

// ---------- login / add account (QR default without typing API ID / Hash + Phone fallback) ----------
function setError(msg) {
  const box = $('login-error');
  box.textContent = '';
  if (msg) box.append(ico('circle-exclamation', 'danger'), el('span', '', msg));
}

function setQrLoadingText(text, anim = true) {
  const box = $('qr-loading');
  box.textContent = '';
  box.append(ico('qrcode', 'qr-wait-ico' + (anim ? ' fa-fade' : '')), el('div', '', text));
}

function step(name) {
  for (const s of ['step-qr', 'step-phone', 'step-code', 'step-password']) {
    $(s).classList.toggle('hidden', s !== name);
  }
  const adding = state.accounts.length > 0;
  $('login-title').textContent = adding ? 'Add Account' : 'TG-KID';
  $('login-cancel').classList.toggle('hidden', !adding);
  const subs = {
    'step-qr': adding ? 'Scan QR Code with the new Telegram account' : 'Log in to Telegram by QR Code',
    'step-phone': 'Enter phone number for the account',
    'step-code': 'Enter the code sent to Telegram',
    'step-password': 'Enter Two-Step Verification password',
  };
  $('login-sub').textContent = subs[name] || 'Sign in to Telegram';
  setError('');
}

async function openAddAccount() {
  closePopups();
  $('phone').value = '';
  $('code').value = '';
  $('password').value = '';
  const d = await window.tg.defaultCreds();
  if (d && d.hasCreds) {
    $('apiId').value = d.apiId || '';
    $('apiHash').value = d.apiHash || '';
    $('api-panel').classList.add('hidden');
  }
  openLoginScreen(true);
}

function openLoginScreen() {
  show('login');
  startQrLogin();
}

$('login-cancel').addEventListener('click', async () => {
  await window.tg.qrCancel();
  if (state.accounts.length > 0) show('main');
});

async function startQrLogin() {
  step('step-qr');
  $('qr-img').classList.add('hidden');
  $('qr-loading').classList.remove('hidden');
  setQrLoadingText('Generating QR code...', true);
  $('qr-retry').classList.add('hidden');
  const r = await window.tg.qrStart({
    apiId: $('apiId').value.trim(),
    apiHash: $('apiHash').value.trim(),
  });
  if (!r.ok) {
    setQrLoadingText('QR unavailable', false);
    $('qr-retry').classList.remove('hidden');
    if (r.needCreds) $('api-panel').classList.remove('hidden');
    setError(r.error);
  }
}

window.tg.onQr(({ image }) => {
  $('qr-img').src = image;
  $('qr-img').classList.remove('hidden');
  $('qr-loading').classList.add('hidden');
  $('qr-retry').classList.add('hidden');
});

function showPasswordStep(mode, hint) {
  state.pwMode = mode;
  setPwSubmitBusy(false);
  $('password').value = '';
  $('password').type = 'password';
  $('pw-eye-ico').className = 'fa-sharp-duotone fa-light fa-eye';
  const hintBox = $('pw-hint');
  hintBox.textContent = '';
  if (hint) {
    hintBox.append(ico('circle-info'), el('span', '', 'Telegram password hint: ' + hint));
    hintBox.classList.remove('hidden');
  } else {
    hintBox.classList.add('hidden');
  }
  step('step-password');
  $('password').focus();
}

$('pw-eye').addEventListener('click', () => {
  const inp = $('password');
  const reveal = inp.type === 'password';
  inp.type = reveal ? 'text' : 'password';
  $('pw-eye-ico').className = 'fa-sharp-duotone fa-light ' + (reveal ? 'fa-eye-slash' : 'fa-eye');
  inp.focus();
});

function setPwSubmitBusy(busy) {
  const btn = $('pw-submit');
  btn.disabled = busy;
  btn.textContent = '';
  if (busy) {
    btn.append(ico('spinner', 'fa-spin'), el('span', '', 'Verifying...'));
  } else {
    btn.append(ico('lock'), el('span', '', 'Confirm'));
  }
}

window.tg.onQrPassword(({ hint } = {}) => {
  showPasswordStep('qr', hint);
  toast('QR code scanned! Enter your 2FA password to finish login.', 'info');
});

window.tg.onQrError(({ error }) => {
  setPwSubmitBusy(false);
  setError(error);
  toast(error || 'QR login failed', 'error');
  if (!$('step-qr').classList.contains('hidden')) {
    $('qr-retry').classList.remove('hidden');
  }
});

window.tg.onQrDone(({ me, accounts, activeId }) => {
  setPwSubmitBusy(false);
  toast('Login successful! Welcome, ' + ((me && me.name) || 'to TG-KID'), 'success');
  resetChatPaneForSwitch();
  enterMain(me, accounts, activeId);
});

$('qr-retry').addEventListener('click', startQrLogin);
$('to-phone').addEventListener('click', async () => {
  await window.tg.qrCancel();
  step('step-phone');
  $('phone').focus();
});
$('to-qr').addEventListener('click', startQrLogin);
$('code-back').addEventListener('click', () => step('step-phone'));
$('pw-back').addEventListener('click', async () => {
  setPwSubmitBusy(false);
  await window.tg.qrCancel();
  startQrLogin();
});

$('api-toggle').addEventListener('click', () => $('api-panel').classList.toggle('hidden'));
$('api-apply').addEventListener('click', () => {
  if (!$('step-qr').classList.contains('hidden')) startQrLogin();
  else toast('Custom API credentials set', 'success');
});
$('get-api').addEventListener('click', (e) => {
  e.preventDefault();
  window.tg.openExternal('https://my.telegram.org/apps');
});

$('step-phone').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('');
  const btn = e.target.querySelector('button.primary');
  btn.disabled = true;
  btn.textContent = '';
  btn.append(ico('spinner', 'fa-spin'), el('span', '', 'Sending code...'));
  const r = await window.tg.sendCode({
    apiId: $('apiId').value.trim(),
    apiHash: $('apiHash').value.trim(),
    phone: $('phone').value,
  });
  btn.disabled = false;
  btn.textContent = '';
  btn.append(ico('paper-plane'), el('span', '', 'Send code'));
  if (r.ok) {
    step('step-code');
    $('code').focus();
    toast('Verification code sent to your Telegram app', 'info');
  } else {
    setError(r.error);
    shakeInput($('phone'));
    toast(r.error || 'Failed to send verification code', 'error');
  }
});

$('step-code').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('');
  const btn = e.target.querySelector('button.primary');
  btn.disabled = true;
  btn.textContent = '';
  btn.append(ico('spinner', 'fa-spin'), el('span', '', 'Signing in...'));
  const r = await window.tg.signIn({ code: $('code').value });
  btn.disabled = false;
  btn.textContent = '';
  btn.append(ico('check'), el('span', '', 'Sign in'));
  if (r.ok) {
    toast('Login successful! Welcome, ' + ((r.me && r.me.name) || 'to TG-KID'), 'success');
    resetChatPaneForSwitch();
    return enterMain(r.me, r.accounts, r.activeId);
  }
  if (r.needPassword) {
    showPasswordStep('phone', r.hint);
    toast('Code verified! Enter your 2FA password to finish login.', 'info');
    return;
  }
  setError(r.error);
  shakeInput($('code'));
  $('code').select();
  toast(r.error || 'Invalid verification code', 'error');
});

$('step-password').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('');
  const pw = $('password').value;
  setPwSubmitBusy(true);
  let r;
  try {
    r = await window.tg.password({ password: pw });
  } catch (err) {
    r = { ok: false, error: err.message || String(err) };
  } finally {
    setPwSubmitBusy(false);
  }
  if (r && r.ok) {
    toast('Login successful! Welcome, ' + ((r.me && r.me.name) || 'to TG-KID'), 'success');
    resetChatPaneForSwitch();
    enterMain(r.me, r.accounts, r.activeId);
    return;
  }
  const msg = (r && r.error) || 'Incorrect 2FA password. Please try again.';
  setError(msg);
  toast(msg, 'error');
  if (r && r.expired) {
    startQrLogin();
    return;
  }
  shakeInput($('password'));
  $('password').select();
  $('password').focus();
});

// ---------- main / chat list & folders ----------
async function enterMain(me, accounts, activeId) {
  state.me = me;
  state.availReactions = null;
  if (accounts) syncAccountsState(accounts, activeId || (me && me.id));
  $('me-name').textContent = me.name || 'Me';
  $('me-sub').textContent = me.username ? '@' + me.username : (me.phone ? '+' + me.phone : '');
  $('me-premium').classList.toggle('hidden', !me.premium);
  $('attach').title = me.premium
    ? 'Send file / photo (Telegram Premium: up to 4 GB)'
    : 'Send file / photo (up to 2 GB)';
  $('prem-status').textContent = me.premium
    ? 'Telegram Premium is ACTIVE on this account \u2014 all Premium features unlocked!'
    : 'Standard account detected on this profile. Voice-to-Text, 4 GB uploads & 3x reactions require Telegram Premium.';
  updateStealthUI();
  show('main');
  await ensureStreamInfo();
  loadContentSettings();
  loadGlobalPrivacySettings();
  await Promise.all([loadChats(), loadFolders()]);
  loadStories();
  if (state.settings.notifications && window.__tgkidMobileNotify) {
    window.__tgkidMobileNotify.requestPermission();
  }
}

function chatMatchesFolder(c, f) {
  if (!f || f.isDefault || f.id === 'all') return !c.archived;
  if (Array.isArray(f.excludePeers) && f.excludePeers.includes(c.id)) return false;
  const explicitlyIncluded =
    (Array.isArray(f.pinnedPeers) && f.pinnedPeers.includes(c.id)) ||
    (Array.isArray(f.includePeers) && f.includePeers.includes(c.id));
  if (f.excludeArchived && c.archived) return false;
  if (explicitlyIncluded) return true;
  if (c.archived && !f.excludeArchived) {
    // By default Telegram folders skip archived unless explicitly included or non-excluded
  }
  if (f.excludeRead && !(c.unread > 0)) return false;
  if (f.excludeMuted && c.muted) return false;
  if (f.contacts && c.isUser && c.isContact && !c.isBot) return true;
  if (f.nonContacts && c.isUser && !c.isContact && !c.isBot) return true;
  if (f.groups && c.isGroup) return true;
  if (f.broadcasts && c.isBroadcast) return true;
  if (f.bots && c.isBot) return true;
  return false;
}

async function loadFolders() {
  const reqAcc = state.activeAccountId;
  const r = await window.tg.folders();
  if (state.activeAccountId !== reqAcc) return;
  const list = (r && r.ok && Array.isArray(r.folders) && r.folders.length)
    ? r.folders
    : [{ id: 'all', title: 'All', isDefault: true }];
  state.folders = list;
  if (!state.folders.some((f) => f.id === state.folder)) state.folder = state.folders[0].id;
  renderFolderTabs();
  renderChats();
}

function renderFolderTabs() {
  const wrap = $('folder-tabs');
  if (!wrap) return;
  wrap.textContent = '';
  for (const f of state.folders) {
    const btn = el('button', 'ftab' + (state.folder === f.id ? ' active' : ''));
    btn.type = 'button';
    btn.dataset.folder = f.id;
    if (f.isDefault) {
      btn.append(ico('comments'));
    } else if (f.emoticon) {
      btn.append(el('span', 'ftab-emo', f.emoticon));
    } else {
      btn.append(ico('folder'));
    }
    btn.append(el('span', '', f.title || 'Folder'));
    if (!f.isDefault && state.chats.length) {
      const unreadChats = state.chats.filter((c) => chatMatchesFolder(c, f) && c.unread > 0).length;
      if (unreadChats > 0) btn.append(el('span', 'ftab-badge', String(unreadChats)));
    }
    btn.addEventListener('click', () => {
      state.folder = f.id;
      wrap.querySelectorAll('.ftab').forEach((b) => b.classList.toggle('active', b === btn));
      renderChats();
    });
    wrap.append(btn);
  }
}

async function loadChats() {
  const reqAcc = state.activeAccountId;
  const r = await window.tg.chats();
  if (state.activeAccountId !== reqAcc) return;
  if (!r.ok) return toast('Failed to load chats: ' + r.error);
  state.chats = r.chats;
  sortChats();
  renderFolderTabs();
  renderChats();
}

const sortChats = () =>
  state.chats.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.date - a.date);

function setViewingArchived(open) {
  state.viewingArchived = !!open;
  if (open && state.settings.hideArchivedRow) {
    state.settings.hideArchivedRow = false;
    window.tg.setSettings({ hideArchivedRow: false });
  }
  $('archived-bar').classList.toggle('hidden', !state.viewingArchived);
  $('folder-tabs').classList.toggle('hidden', state.viewingArchived);
  $('stories-strip').classList.toggle('hidden', state.viewingArchived || !state.stories.length);
  renderChats();
}

async function setArchivedRowHidden(hidden) {
  state.settings.hideArchivedRow = !!hidden;
  await window.tg.setSettings({ hideArchivedRow: !!hidden });
  renderChats();
  toast(
    hidden
      ? 'Archived chats hidden from list (scroll up at top or use Menu > Archived Chats to reveal)'
      : 'Archived chats revealed'
  );
}

function showArchivedFolderCtx(e) {
  closePopups();
  const menu = $('chat-ctx');
  menu.textContent = '';
  menu.append(
    menuButton('folder-open', 'Open Archived Chats', () => setViewingArchived(true)),
    menuButton('eye-slash', 'Hide from chat list', () => setArchivedRowHidden(true))
  );
  menu.classList.remove('hidden');
  menu.style.left = Math.min(e.clientX, window.innerWidth - 245) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - 100) + 'px';
}

function makeArchivedFolderRow(archivedChats) {
  const li = el('li', 'archived-folder-row');
  const av = el('div', 'avatar arch-folder-ico');
  av.append(ico('box-archive'));

  const info = el('div', 'info');
  const r1 = el('div', 'row');
  const tw = el('div', 'title-wrap');
  tw.append(el('span', 'title', 'Archived chats'));
  const latest = archivedChats[0];
  r1.append(tw, el('span', 'muted small', latest ? listTime(latest.date) : ''));

  const r2 = el('div', 'row');
  const previewNames = archivedChats.map((x) => x.title).join(', ');
  const lastEl = el('span', 'last');
  lastEl.append(el('span', '', previewNames));
  r2.append(lastEl);

  const unreadCount = archivedChats.filter((x) => x.unread > 0).length;
  const right = el('span', 'right-meta');
  if (unreadCount > 0) {
    right.append(el('span', 'badge arch-unread', String(unreadCount)));
  } else {
    right.append(el('span', 'badge arch-muted', String(archivedChats.length)));
  }
  r2.append(right);

  info.append(r1, r2);
  li.append(av, info);
  li.addEventListener('click', () => setViewingArchived(true));
  li.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showArchivedFolderCtx(e);
  });
  return li;
}

async function toggleArchiveChat(c, archived) {
  const prev = !!c.archived;
  if (prev === !!archived) return;
  c.archived = !!archived;
  if (archived && state.settings.hideArchivedRow) {
    state.settings.hideArchivedRow = false;
    window.tg.setSettings({ hideArchivedRow: false });
  }
  sortChats();
  renderChats();
  toast(
    archived ? `Moved "${c.title}" to Archived chats` : `Moved "${c.title}" back to main chats`,
    'success'
  );
  const r = await window.tg.archiveChat({ chatId: c.id, archived: !!archived });
  if (!r.ok) {
    c.archived = prev;
    sortChats();
    renderChats();
    toast('Failed to update archived folder: ' + r.error, 'error');
  }
}

function renderChats() {
  const q = $('search').value.toLowerCase().replace(/^@/, '');
  const ul = $('chat-list');
  ul.textContent = '';

  const archivedAll = state.chats.filter((c) => c.archived);
  if (state.viewingArchived) {
    $('archived-bar-count').textContent = `${archivedAll.length} ${archivedAll.length === 1 ? 'chat' : 'chats'}`;
  }

  const activeFolder = state.folders.find((f) => f.id === state.folder) || state.folders[0];
  let filtered = state.chats.filter((c) => {
    if (state.viewingArchived) {
      if (!c.archived) return false;
    } else if (!chatMatchesFolder(c, activeFolder)) {
      return false;
    }
    if (!c.title.toLowerCase().includes(q)) return false;
    return true;
  });

  if (!state.viewingArchived && activeFolder && !activeFolder.isDefault && Array.isArray(activeFolder.pinnedPeers) && activeFolder.pinnedPeers.length) {
    const pinIdx = new Map(activeFolder.pinnedPeers.map((id, i) => [id, i]));
    filtered = [...filtered].sort((a, b) => {
      const ai = pinIdx.has(a.id) ? pinIdx.get(a.id) : 1e9;
      const bi = pinIdx.has(b.id) ? pinIdx.get(b.id) : 1e9;
      if (ai !== bi) return ai - bi;
      return b.date - a.date;
    });
  }

  const frag = document.createDocumentFragment();
  if (!state.viewingArchived && !q && (!activeFolder || activeFolder.isDefault) && archivedAll.length > 0 && !state.settings.hideArchivedRow) {
    frag.append(makeArchivedFolderRow(archivedAll));
  }

  if (!filtered.length) {
    ul.append(frag);
    if (state.viewingArchived) {
      ul.append(stateMsg('box-archive', q ? 'No archived chats match your search' : 'No archived chats yet. Click "Add chat" above or right-click any chat to archive it.'));
    } else {
      ul.append(stateMsg(q ? 'magnifying-glass' : 'folder-open', q ? 'No chats match your search' : 'No chats in this folder'));
    }
    return;
  }
  if (state.chats.length && window.__tgkidMobileNotify && typeof window.__tgkidMobileNotify.setBadge === 'function') {
    const unreadChats = state.chats.filter((x) => !x.archived && x.unread > 0).length;
    window.__tgkidMobileNotify.setBadge(unreadChats);
  }
  const storyMap = new Map(state.stories.map((p) => [p.id, p]));
  for (const c of filtered) {
    const li = el('li', state.active && c.id === state.active.id ? 'active' : '');
    li.dataset.chatId = c.id;
    const info = el('div', 'info');
    const r1 = el('div', 'row');
    const tw = el('div', 'title-wrap');
    if (c.type === 'channel') tw.append(ico('bullhorn', 'chat-type-ico'));
    else if (c.type === 'group') tw.append(ico('users', 'chat-type-ico'));
    tw.append(el('span', 'title', c.title));
    if (c.premium) {
      const ps = el('span', 'prem-star');
      ps.append(ico('star'));
      tw.append(ps);
    }
    if (c.restricted) {
      tw.append(el('span', 'age-pill', '18+'));
    }
    r1.append(tw, el('span', 'muted small', listTime(c.date)));

    const r2 = el('div', 'row');
    const lastEl = el('span', 'last');
    if (c.lastOut && c.last) lastEl.append(ico('check', 'out-check-ico'));
    lastEl.append(el('span', '', (c.lastOut && c.last ? 'You: ' : '') + c.last));
    r2.append(lastEl);
    const right = el('span', 'right-meta');
    if (c.muted) right.append(ico('volume-xmark', 'muted mute-ico'));
    if (c.pinned && !c.unread) right.append(ico('thumbtack', 'muted pin-ico'));
    if (c.unread) right.append(el('span', 'badge' + (c.muted ? ' muted-badge' : ''), String(c.unread)));
    r2.append(right);
    info.append(r1, r2);
    const av = makeAvatar(c);
    const sp = storyMap.get(c.id);
    if (sp) {
      av.classList.add('has-story');
      if (sp.unreadCount > 0) av.classList.add('has-unread-story');
      av.title = 'Click to view story';
      av.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openStoryViewer({ peerId: c.id });
      });
    }
    li.append(av, info);
    li.addEventListener('click', () => openChat(c));
    li.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        toggleArchiveChat(c, !c.archived);
      }
    });
    li.addEventListener('contextmenu', (e) => { e.preventDefault(); showChatCtx(e, c); });
    frag.append(li);
  }
  ul.append(frag);
}

function updateActiveChatRow(chatId) {
  const ul = $('chat-list');
  const prev = ul.querySelector('li.active');
  if (prev) prev.classList.remove('active');
  if (!chatId) return;
  for (const li of ul.children) {
    if (li.dataset && li.dataset.chatId === chatId) {
      li.classList.add('active');
      break;
    }
  }
}

// Folder tabs are populated dynamically by renderFolderTabs() from the active account's Telegram folders.

function showChatCtx(e, c) {
  closePopups();
  const menu = $('chat-ctx');
  menu.textContent = '';
  menu.append(
    menuButton('circle-user', 'View profile', () => openProfile({ chatId: c.id, seed: c })),
    menuButton('download', 'Download chat media', () => openDownloadModal(c)),
    menuButton('box-archive', c.archived ? 'Unarchive' : 'Archive', () => toggleArchiveChat(c, !c.archived)),
    menuButton(c.muted ? 'volume-high' : 'volume-xmark', c.muted ? 'Unmute notifications' : 'Mute notifications', async () => {
      const r = await window.tg.mute({ chatId: c.id, mute: !c.muted });
      if (!r.ok) return toast(r.error, 'error');
      c.muted = !!r.muted;
      renderChats();
      toast(c.muted ? `Muted "${c.title}"` : `Unmuted "${c.title}"`, 'success');
    }),
    menuButton('thumbtack', c.pinned ? 'Unpin chat' : 'Pin chat', async () => {
      const r = await window.tg.pinChat({ chatId: c.id, pinned: !c.pinned });
      if (!r.ok) return toast(r.error);
      c.pinned = !c.pinned;
      sortChats();
      renderChats();
    }),
    menuButton('check-double', 'Mark as read', async () => {
      const r = await window.tg.markRead({ chatId: c.id });
      if (r.ok) { c.unread = 0; renderChats(); toast('Marked as read'); } else toast(r.error);
    })
  );
  menu.classList.remove('hidden');
  menu.style.left = Math.min(e.clientX, window.innerWidth - 245) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - 235) + 'px';
}

// Pull-up / scroll up at top of chat list reveals hidden Archived chats row
$('chat-list').addEventListener('wheel', (e) => {
  if (!state.viewingArchived && state.settings.hideArchivedRow && e.deltaY < -20 && $('chat-list').scrollTop === 0) {
    if (state.chats.some((c) => c.archived)) setArchivedRowHidden(false);
  }
}, { passive: true });

if ($('archived-back')) {
  $('archived-back').addEventListener('click', () => setViewingArchived(false));
}
if ($('archived-add-btn')) {
  $('archived-add-btn').addEventListener('click', () => openArchiveChatPicker());
}

let searchRaf = 0;
$('search').addEventListener('input', () => {
  if (searchRaf) cancelAnimationFrame(searchRaf);
  searchRaf = requestAnimationFrame(() => { searchRaf = 0; renderChats(); });
});

const enableWheelHScroll = (node) => {
  if (!node) return;
  node.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      node.scrollLeft += e.deltaY;
    }
  }, { passive: false });
};
enableWheelHScroll($('folder-tabs'));
enableWheelHScroll($('stories-rail'));
$('search').addEventListener('keydown', async (e) => {
  const v = $('search').value.trim();
  if (e.key !== 'Enter' || !v.startsWith('@') || v.length < 4) return;
  const r = await window.tg.resolve({ username: v });
  if (!r.ok) return toast('Not found: ' + r.error);
  let c = state.chats.find((x) => x.id === r.chat.id);
  if (!c) { c = r.chat; state.chats.unshift(c); }
  $('search').value = '';
  renderChats();
  openChat(c);
});

// ---------- messages, reactions, translation & voice-to-text ----------
function renderReactionRow(container, chatId, m) {
  let row = container.querySelector('.reactions');
  const list = m.reactions || [];
  if (!list.length) {
    if (row) row.remove();
    return;
  }
  if (!row) {
    row = el('div', 'reactions');
    const meta = container.querySelector('.meta');
    if (meta) container.insertBefore(row, meta); else container.append(row);
  }
  row.textContent = '';
  for (const r of list) {
    const p = el('button', 'rx-pill' + (r.mine ? ' mine' : ''));
    if (r.custom && r.key && r.key.startsWith('doc:')) {
      const ce = makeInlineCustomEmoji(r.key.slice(4), r.emoji || '\u2B50');
      p.append(ce);
    } else {
      p.append(el('span', '', r.emoji));
    }
    p.append(el('span', 'rc', String(r.count)));
    p.title = r.mine ? 'Click to remove your reaction' : 'Click to react';
    if (!m.deleted && r.key) {
      p.addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleReaction(chatId, m, r.key);
      });
    }
    row.append(p);
  }
}

async function toggleReaction(chatId, m, key) {
  const r = await window.tg.react({ chatId, id: m.id, key });
  if (!r.ok) return toast('Reaction failed: ' + r.error);
  m.reactions = r.reactions;
  updateBubbleReactions(m.id, r.reactions);
}

function updateBubbleReactions(msgId, reactions) {
  const target = state.msgs.find((x) => x.id === msgId);
  if (target) target.reactions = reactions;
  const node = $('messages').querySelector('[data-id="' + msgId + '"]');
  if (node && state.active) renderReactionRow(node, state.active.id, { id: msgId, reactions });
}

function makeTranscribeBox(text) {
  const tb = el('div', 'transcribe-box');
  const head = el('div', 'trans-head');
  head.append(ico('microphone-lines', 'ico-prem'), el('span', '', 'Voice-to-Text'));
  tb.append(head, el('div', '', text));
  return tb;
}

function makeTranslateBox(lang, text) {
  const tr = el('div', 'trans');
  const head = el('div', 'trans-head');
  head.append(ico('language', 'ico-prem'), el('span', '', 'Translated (' + lang + ')'));
  tr.append(head, el('div', '', text));
  return tr;
}

function messageEl(m, chat, readonly) {
  const d = el('div', 'msg' + (m.out ? ' out' : '') + (m.deleted ? ' deleted' : ''));
  d.dataset.id = m.id;
  if (m.deleted) {
    const tag = el('div', 'tag');
    tag.append(ico('trash-can'), el('span', '', 'Deleted' + (m.deletedAt ? ' at ' + new Date(m.deletedAt).toLocaleString() : '')));
    d.append(tag);
  }
  if (!m.out && m.sender && chat && chat.type !== 'user') {
    const fr = el('div', 'from' + (m.senderId ? ' clickable' : ''), m.sender);
    if (m.senderId) {
      fr.title = 'View profile';
      fr.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openProfile({ userId: m.senderId, seed: { id: m.senderId, title: m.sender, type: 'user' } });
      });
    }
    d.append(fr);
  }
  if (m.fwd) {
    const fw = el('div', 'fwd');
    fw.append(ico('share'), el('span', '', 'Forwarded from ' + m.fwd));
    d.append(fw);
  }
  if (m.reply) {
    const rp = el('div', 'reply');
    const rn = el('div', 'rn');
    rn.append(ico('reply'), el('span', '', m.reply.sender || 'Reply'));
    rp.append(rn, el('div', 'rt', m.reply.text));
    rp.addEventListener('click', () => scrollToMessage(m.replyTo));
    d.append(rp);
  }
  if (m.media) {
    const t = m.media.type;
    if (t === 'photo') {
      if (!m.deleted && chat && state.settings.streamVideos && state.stream.baseUrl) {
        const url = streamUrl(chat.id, m.id);
        const wrap = buildPhotoWrap(chat.id, m, url);
        d.append(wrap);
      } else {
        const holder = el('div', 'ph');
        holder.append(ico(m.deleted ? 'image' : 'spinner', m.deleted ? '' : 'fa-spin'), el('span', '', m.deleted ? 'Photo (deleted)' : 'Loading photo...'));
        d.append(holder);
        if (!m.deleted && chat) loadPhoto(chat.id, m, holder);
      }
    } else if (t === 'sticker' && !m.deleted && chat) {
      const wrap = el('div', 'sticker-wrap' + (m.media.spoiler ? ' is-spoiler' : ''));
      const mime = (m.media.mime || '').toLowerCase();
      const fname = (m.media.name || '').toLowerCase();
      const isWebm = mime.includes('webm') || fname.endsWith('.webm');
      const isTgs = mime.includes('tgsticker') || fname.endsWith('.tgs');
      const makeFallback = () => {
        const fb = el('div', 'sticker-fallback');
        fb.append(
          el('span', 'sticker-fallback-emoji', m.media.emoji || '\u2728'),
          el('span', 'sticker-fallback-label', 'Sticker')
        );
        return fb;
      };
      let mediaNode;
      if (!state.stream.baseUrl) {
        const makeStickerImg = (url) => {
          const img = el('img', 'sticker-media');
          img.decoding = 'async';
          img.alt = m.media.emoji || 'Sticker';
          img.src = url;
          img.addEventListener('error', () => img.replaceWith(makeFallback()), { once: true });
          return img;
        };
        const key = accMsgKey(chat.id, m.id) + ':stk';
        const reqAcc = state.activeAccountId;
        if (photoCache.has(key)) {
          mediaNode = makeStickerImg(photoCache.get(key));
        } else {
          mediaNode = makeFallback();
          enqueue(async () => {
            if (state.activeAccountId !== reqAcc) return;
            const r = await window.tg.photo({ chatId: chat.id, id: m.id, thumb: isTgs || isWebm });
            if (r && r.ok && r.url) {
              photoCache.set(key, r.url);
              mediaNode.replaceWith(makeStickerImg(r.url));
            }
          });
        }
      } else if (isWebm) {
        const vid = document.createElement('video');
        vid.className = 'sticker-media';
        vid.src = streamUrl(chat.id, m.id);
        vid.loop = true;
        vid.muted = true;
        vid.playsInline = true;
        vid.autoplay = !!state.settings.autoplayStickers;
        if (!state.settings.autoplayStickers) {
          vid.addEventListener('click', () => (vid.paused ? vid.play() : vid.pause()));
        }
        vid.addEventListener('error', () => {
          const thumbImg = el('img', 'sticker-media');
          thumbImg.decoding = 'async';
          thumbImg.alt = m.media.emoji || 'Sticker';
          thumbImg.src = streamUrl(chat.id, m.id, true);
          thumbImg.addEventListener('error', () => thumbImg.replaceWith(makeFallback()), { once: true });
          vid.replaceWith(thumbImg);
        }, { once: true });
        mediaNode = vid;
      } else {
        const img = el('img', 'sticker-media');
        img.decoding = 'async';
        img.loading = 'lazy';
        img.src = streamUrl(chat.id, m.id, isTgs);
        img.alt = m.media.emoji || 'Sticker';
        img.dataset.retriedThumb = isTgs ? '1' : '0';
        img.addEventListener('error', () => {
          if (img.dataset.retriedThumb !== '1') {
            img.dataset.retriedThumb = '1';
            img.src = streamUrl(chat.id, m.id, true);
          } else {
            img.replaceWith(makeFallback());
          }
        });
        mediaNode = img;
      }
      const dlBtn = el('button', 'photo-dl-btn');
      dlBtn.type = 'button';
      dlBtn.title = 'Save sticker';
      dlBtn.append(ico('download'));
      dlBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        downloadSingleMedia(chat.id, m.id);
      });
      wrap.append(mediaNode, dlBtn);
      if (m.media.spoiler) {
        const veil = el('div', 'spoiler-veil');
        veil.append(ico('eye-slash'), el('span', '', '18+ / Spoiler'));
        veil.addEventListener('click', (ev) => { ev.stopPropagation(); wrap.classList.remove('is-spoiler'); });
        wrap.append(veil);
      }
      d.append(wrap);
    } else if (t === 'gif' && !m.deleted && chat && state.stream.baseUrl) {
      const wrap = el('div', 'gif-wrap' + (m.media.spoiler ? ' is-spoiler' : ''));
      const vid = document.createElement('video');
      vid.className = 'gif-media';
      vid.src = streamUrl(chat.id, m.id);
      vid.loop = true;
      vid.muted = true;
      vid.playsInline = true;
      vid.autoplay = !!state.settings.autoplayGifs;
      vid.addEventListener('click', () => {
        if (wrap.classList.contains('is-spoiler')) return wrap.classList.remove('is-spoiler');
        if (vid.paused) vid.play(); else vid.pause();
      });
      const badge = el('span', 'gif-badge', 'GIF');
      const dlBtn = el('button', 'photo-dl-btn');
      dlBtn.type = 'button';
      dlBtn.title = 'Save GIF';
      dlBtn.append(ico('download'));
      dlBtn.addEventListener('click', (ev) => { ev.stopPropagation(); downloadSingleMedia(chat.id, m.id); });
      wrap.append(vid, badge, dlBtn);
      if (m.media.spoiler) {
        const veil = el('div', 'spoiler-veil');
        veil.append(ico('eye-slash'), el('span', '', '18+ / Spoiler · Click to play'));
        veil.addEventListener('click', (ev) => { ev.stopPropagation(); wrap.classList.remove('is-spoiler'); vid.play().catch(() => {}); });
        wrap.append(veil);
      }
      d.append(wrap);
    } else if (t === 'video' && !m.deleted && chat && state.settings.streamVideos && state.stream.baseUrl) {
      const card = el('div', 'vid-card' + (m.media.spoiler ? ' is-spoiler' : ''));
      if (m.media.hasThumb) {
        const th = el('img', 'vid-thumb');
        th.decoding = 'async';
        th.src = streamUrl(chat.id, m.id, true);
        th.addEventListener('error', () => th.remove());
        card.append(th);
      }
      const topOverlay = el('div', 'vid-top-pill');
      const dlMini = el('button', 'vid-mini-dl');
      dlMini.type = 'button';
      dlMini.title = 'Download video';
      dlMini.append(ico('arrow-down'));
      dlMini.addEventListener('click', (ev) => {
        ev.stopPropagation();
        downloadSingleMedia(chat.id, m.id);
      });
      const infoCol = el('div', 'vid-meta-col');
      infoCol.append(
        el('div', '', fmtDuration(m.media.duration)),
        el('div', '', fmtSize(m.media.size) || 'Video')
      );
      topOverlay.append(dlMini, infoCol);

      const playCenter = el('button', 'vid-play-center');
      playCenter.type = 'button';
      playCenter.title = 'Stream video inline';
      playCenter.append(ico('play'));

      const trMini = el('button', 'tr-btn vid-tr-pill');
      trMini.type = 'button';
      trMini.title = 'Voice-to-Text (Telegram Premium)';
      trMini.append(ico('microphone-lines'), el('span', '', 'Text'));
      trMini.addEventListener('click', (ev) => {
        ev.stopPropagation();
        transcribeMessage(chat.id, m, trMini);
      });

      const startStream = () => {
        if (card.classList.contains('is-spoiler')) {
          card.classList.remove('is-spoiler');
          return;
        }
        const vid = document.createElement('video');
        vid.className = 'vid-player';
        vid.src = streamUrl(chat.id, m.id);
        vid.controls = true;
        vid.autoplay = true;
        vid.playsInline = true;
        vid.preload = 'metadata';
        card.textContent = '';
        card.classList.add('playing');
        card.append(vid);
      };
      playCenter.addEventListener('click', (ev) => { ev.stopPropagation(); startStream(); });
      card.addEventListener('click', () => {
        if (!card.classList.contains('playing')) startStream();
      });

      card.append(topOverlay, playCenter, trMini);
      if (m.media.spoiler) {
        const veil = el('div', 'spoiler-veil');
        veil.append(ico('eye-slash'), el('span', '', '18+ / Spoiler · Click to reveal'));
        veil.addEventListener('click', (ev) => { ev.stopPropagation(); card.classList.remove('is-spoiler'); });
        card.append(veil);
      }
      d.append(card);
    } else {
      const wrap = el('div', 'file-wrap');
      const f = el('div', 'file');
      const fi = el('div', 'fi');
      fi.append(ico(MEDIA_ICON[t] || 'file-lines'));
      const meta = el('div', 'grow');
      meta.append(
        el('div', 'fn', m.media.name || MEDIA_LABEL[t] || 'Media'),
        el('div', 'muted small', [MEDIA_LABEL[t], fmtSize(m.media.size)].filter(Boolean).join(' \u00B7 ') +
          (!m.deleted ? ' \u00B7 save'
            : (t === 'voice' || t === 'audio') ? (m.media.cached ? ' \u00B7 saved locally' : ' \u00B7 not saved') : ''))
      );
      f.append(fi, meta);

      // Deleted voice/audio stays playable when it was cached locally before deletion
      const keptAudio = m.deleted && (t === 'voice' || t === 'audio') && m.media.cached;
      if ((!m.deleted || keptAudio) && chat) {
        const actions = el('div', 'media-actions');
        if (m.media.spoiler) {
          f.classList.add('media-spoiler-card');
          f.title = '18+ / Spoiler media - click to reveal';
          f.addEventListener('click', (ev) => {
            if (f.classList.contains('media-spoiler-card')) {
              ev.stopPropagation();
              f.classList.remove('media-spoiler-card');
            }
          }, true);
        }
        if ((t === 'voice' || t === 'audio') && (!m.media.size || m.media.size < 25 * 1048576)) {
          const playBtn = el('button', 'play-btn');
          playBtn.append(ico('play'));
          playBtn.title = 'Play audio inline';
          playBtn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            playBtn.disabled = true;
            playBtn.textContent = '';
            playBtn.append(ico('spinner', 'fa-spin'));
            const r = await window.tg.audio({ chatId: chat.id, id: m.id });
            if (!r.ok) {
              playBtn.disabled = false;
              playBtn.textContent = '';
              playBtn.append(ico('play'));
              return toast(r.error);
            }
            const aud = document.createElement('audio');
            aud.controls = true;
            aud.autoplay = true;
            aud.src = r.url;
            playBtn.remove();
            wrap.append(aud);
          });
          actions.append(playBtn);
        }
        if (!m.deleted && (t === 'voice' || t === 'video')) {
          const trBtn = el('button', 'tr-btn');
          trBtn.append(ico('microphone-lines'), el('span', '', 'Text'));
          trBtn.title = 'Voice-to-Text (Telegram Premium)';
          trBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            transcribeMessage(chat.id, m, trBtn);
          });
          actions.append(trBtn);
        }
        if (t !== 'other') {
          const dlBtn = el('button', 'play-btn');
          dlBtn.append(ico('download'));
          dlBtn.title = 'Save file';
          dlBtn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            toast('Downloading...');
            const r = await window.tg.download({ chatId: chat.id, id: m.id });
            if (!r.ok) toast('Download failed: ' + r.error, 'error'); else if (!r.canceled) toast('Saved', 'success');
          });
          actions.append(dlBtn);
        }
        if (actions.childNodes.length) f.append(actions);
        if (t !== 'other') {
          f.addEventListener('click', async () => {
            toast('Downloading...');
            const r = await window.tg.download({ chatId: chat.id, id: m.id });
            if (!r.ok) toast('Download failed: ' + r.error); else if (!r.canceled) toast('Saved');
          });
        }
      }
      wrap.append(f);
      d.append(wrap);
    }
  }
  if (m.text) {
    const b = el('div', 'body');
    renderRichMessageBody(b, m);
    d.append(b);
  }
  if (m.transcription) d.append(makeTranscribeBox(m.transcription));
  const tKey = chat ? accMsgKey(chat.id, m.id) : '';
  if (tKey && state.translations.has(tKey)) {
    d.append(makeTranslateBox(state.translateLang, state.translations.get(tKey)));
  }
  (m.prev || []).forEach((p) => {
    const pr = el('div', 'prev');
    pr.append(ico('clock-rotate-left'), el('span', '', 'Edited, was: ' + p));
    d.append(pr);
  });

  const meta = el('div', 'meta');
  if (m.edited || (m.prev && m.prev.length)) {
    meta.append(ico('pen'), el('span', '', 'edited'));
  }
  meta.append(el('span', '', fmtTime(m.date)));
  if (m.out) meta.append(ico('check'));
  d.append(meta);

  if (chat && m.reactions && m.reactions.length) renderReactionRow(d, chat.id, m);
  if (!readonly) {
    d.addEventListener('contextmenu', (e) => { e.preventDefault(); showCtx(e, m); });
    if (!m.deleted) {
      d.addEventListener('dblclick', (e) => {
        if (e.target.closest('a, button, img, audio, video, .reply')) return;
        startReply(m);
      });
    }
  }
  return d;
}

async function transcribeMessage(chatId, m, btnEl) {
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '';
    btnEl.append(ico('spinner', 'fa-spin'));
  }
  toast('Transcribing audio...');
  const r = await window.tg.transcribe({ chatId, id: m.id });
  if (btnEl) {
    btnEl.disabled = false;
    btnEl.textContent = '';
    btnEl.append(ico('microphone-lines'), el('span', '', 'Text'));
  }
  if (!r.ok) return toast(r.error);
  const txt = r.text || (r.pending ? 'Transcription still processing...' : '(No speech detected)');
  m.transcription = txt;
  setBubbleTranscription(m.id, txt);
}

function setBubbleTranscription(msgId, text) {
  const target = state.msgs.find((x) => x.id === msgId);
  if (target) target.transcription = text;
  const node = $('messages').querySelector('[data-id="' + msgId + '"]');
  if (!node) return;
  const fresh = makeTranscribeBox(text);
  const old = node.querySelector('.transcribe-box');
  if (old) old.replaceWith(fresh);
  else {
    const meta = node.querySelector('.meta');
    if (meta) node.insertBefore(fresh, meta); else node.append(fresh);
  }
}

async function translateSingle(chatId, m) {
  if (!m.text) return toast('No text to translate');
  toast('Translating...');
  const reqAcc = state.activeAccountId;
  const r = await window.tg.translate({
    chatId,
    id: m.deleted ? undefined : m.id,
    text: m.text,
    toLang: state.translateLang,
  });
  if (state.activeAccountId !== reqAcc) return;
  if (!r.ok) return toast('Translate failed: ' + r.error);
  if (!r.text) return toast('Empty translation');
  state.translations.set(accMsgKey(chatId, m.id), r.text);
  renderMessages(state.msgs, true);
}

async function autoTranslateVisible() {
  const c = state.active;
  const ck = c ? accChatKey(c.id) : '';
  if (!c || !state.autoTranslateChats.has(ck)) return;
  const targets = state.msgs.filter((m) => m.text && !m.deleted && !state.translations.has(accMsgKey(c.id, m.id)));
  if (!targets.length) return;
  const ids = targets.slice(-30).map((m) => m.id);
  const reqAcc = state.activeAccountId;
  const r = await window.tg.translate({ chatId: c.id, ids, toLang: state.translateLang });
  if (state.activeAccountId !== reqAcc) return;
  if (!r.ok) return toast('Auto-translate error: ' + r.error);
  let changed = false;
  for (const [id, text] of Object.entries(r.translations || {})) {
    if (text) {
      state.translations.set(accMsgKey(c.id, id), text);
      changed = true;
    }
  }
  if (changed && state.active && state.active.id === c.id) renderMessages(state.msgs, true);
}

const photoCache = new Map();
async function downloadSingleMedia(chatId, msgId) {
  toast('Saving media...');
  const r = await window.tg.download({ chatId, id: msgId });
  if (!r.ok) toast('Download failed: ' + r.error, 'error');
  else if (!r.canceled) toast('Saved to disk', 'success');
}

function buildPhotoWrap(chatId, m, url) {
  const wrap = el('div', 'photo-wrap' + (m.media && m.media.spoiler ? ' is-spoiler' : ''));
  const img = el('img', 'photo');
  img.decoding = 'async';
  img.src = url;
  img.addEventListener('click', () => {
    if (wrap.classList.contains('is-spoiler')) {
      wrap.classList.remove('is-spoiler');
      return;
    }
    state.lightboxTarget = { chatId, id: m.id };
    $('lightbox-img').src = url;
    $('lightbox').classList.remove('hidden');
  });
  const dlBtn = el('button', 'photo-dl-btn');
  dlBtn.type = 'button';
  dlBtn.title = 'Save photo';
  dlBtn.append(ico('download'));
  dlBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    downloadSingleMedia(chatId, m.id);
  });
  wrap.append(img, dlBtn);
  if (m.media && m.media.spoiler) {
    const veil = el('div', 'spoiler-veil');
    veil.append(ico('eye-slash'), el('span', '', '18+ / Spoiler · Click to view'));
    veil.addEventListener('click', (ev) => {
      ev.stopPropagation();
      wrap.classList.remove('is-spoiler');
    });
    wrap.append(veil);
  }
  return wrap;
}

function loadPhoto(chatId, m, holder) {
  const key = accMsgKey(chatId, m.id);
  const reqAcc = state.activeAccountId;
  const set = (url) => holder.replaceWith(buildPhotoWrap(chatId, m, url));
  if (photoCache.has(key)) return set(photoCache.get(key));
  enqueue(async () => {
    if (state.activeAccountId !== reqAcc) return;
    const r = await window.tg.photo({ chatId, id: m.id });
    if (r.ok) {
      photoCache.set(key, r.url);
      set(r.url);
    } else {
      holder.textContent = '';
      holder.append(ico('image'), el('span', '', 'Photo unavailable'));
    }
  });
}
$('lightbox').addEventListener('click', () => {
  state.lightboxTarget = null;
  $('lightbox').classList.add('hidden');
});
if ($('lightbox-close')) {
  $('lightbox-close').addEventListener('click', (e) => {
    e.stopPropagation();
    state.lightboxTarget = null;
    $('lightbox').classList.add('hidden');
  });
}
if ($('lightbox-download')) {
  $('lightbox-download').addEventListener('click', async (e) => {
    e.stopPropagation();
    if (state.lightboxTarget) {
      await downloadSingleMedia(state.lightboxTarget.chatId, state.lightboxTarget.id);
    } else if ($('lightbox-img').src) {
      const a = document.createElement('a');
      a.href = $('lightbox-img').src;
      a.download = 'tgkid-photo.jpg';
      a.click();
    }
  });
}

function dayDivider(ms) {
  const d = el('div', 'day');
  d.append(ico('calendar-day'), el('span', '', dayLabel(ms)));
  return d;
}

function renderMessages(list, keepScroll) {
  const box = $('messages');
  const prevHeight = box.scrollHeight;
  const prevTop = box.scrollTop;
  state.msgs = list;
  if (state.active) {
    msgCache.set(accChatKey(state.active.id), {
      messages: list,
      minId: state.minId,
      hasMore: state.hasMore,
    });
  }
  box.textContent = '';
  const frag = document.createDocumentFragment();
  if (state.hasMore) {
    const more = el('button', 'ghost');
    more.append(ico('clock-rotate-left'), el('span', '', 'Load older messages'));
    more.style.alignSelf = 'center';
    more.addEventListener('click', loadOlder);
    frag.append(more);
  }
  let lastDay = '';
  for (const m of list) {
    const k = dayKey(m.date);
    if (k !== lastDay) { frag.append(dayDivider(m.date)); lastDay = k; }
    frag.append(messageEl(m, state.active));
  }
  box.append(frag);
  box.scrollTop = keepScroll ? box.scrollHeight - prevHeight + prevTop : box.scrollHeight;
}

function appendMessage(m) {
  if (state.msgs.some((x) => x.id === m.id)) return;
  const box = $('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  const prev = state.msgs[state.msgs.length - 1];
  if (!prev || dayKey(prev.date) !== dayKey(m.date)) box.append(dayDivider(m.date));
  state.msgs.push(m);
  box.append(messageEl(m, state.active));
  if (nearBottom || m.out) box.scrollTop = box.scrollHeight;
  if (state.active && state.autoTranslateChats.has(accChatKey(state.active.id)) && m.text) {
    autoTranslateVisible();
  }
}

function replaceMessage(m) {
  const i = state.msgs.findIndex((x) => x.id === m.id);
  if (i < 0) return;
  state.msgs[i] = { ...state.msgs[i], ...m };
  renderMessages(state.msgs, true);
}

function scrollToMessage(id) {
  const n = $('messages').querySelector('[data-id="' + id + '"]');
  if (!n) return toast('Message is not loaded');
  n.scrollIntoView({ block: 'center' });
  n.classList.add('flash');
  setTimeout(() => n.classList.remove('flash'), 1300);
}

async function loadOlder() {
  const c = state.active;
  const reqAcc = state.activeAccountId;
  const r = await window.tg.messages({ chatId: c.id, limit: 60, offsetId: state.minId });
  if (state.activeAccountId !== reqAcc || !state.active || state.active.id !== c.id || !r.ok) return;
  if (r.minId) state.minId = r.minId;
  state.hasMore = r.hasMore;
  renderMessages(r.messages, true);
  if (state.autoTranslateChats.has(accChatKey(c.id))) autoTranslateVisible();
}

function closeActiveChat() {
  if (!state.active) return;
  state.active = null;
  document.body.classList.remove('mobile-chat-open');
  state.msgs = [];
  state.minId = 0;
  state.hasMore = false;
  cancelBanner();
  closeResults();
  closePopups();
  $('search-bar').classList.add('hidden');
  $('translate-bar').classList.add('hidden');
  $('chat').classList.add('hidden');
  $('empty').classList.remove('hidden');
  updateActiveChatRow(null);
}

if ($('chat-back-btn')) {
  $('chat-back-btn').addEventListener('click', closeActiveChat);
}

function syncTranslateBar() {
  const on = !!(state.active && state.autoTranslateChats.has(accChatKey(state.active.id)));
  $('translate-bar').classList.toggle('hidden', !on);
  $('translate-chat-btn').classList.toggle('active-toggle', on);
  $('translate-lang').value = state.translateLang;
}

async function openChat(c) {
  const reqAcc = state.activeAccountId;
  const key = accChatKey(c.id);
  state.active = c;
  document.body.classList.add('mobile-chat-open');
  if (!state.stream.baseUrl) await ensureStreamInfo();
  if (state.receipts && c.unread) {
    c.unread = 0; // otherwise stealth read keeps it unread on Telegram
    renderChats();
  } else {
    updateActiveChatRow(c.id);
  }
  cancelBanner();
  closeResults();
  $('search-bar').classList.add('hidden');
  $('empty').classList.add('hidden');
  $('chat').classList.remove('hidden');
  $('chat-title').textContent = c.title;
  $('chat-premium').classList.toggle('hidden', !c.premium);
  setChatSub(
    c.type === 'user' ? 'user' : c.type === 'channel' ? 'bullhorn' : 'users',
    (c.type === 'user' ? 'private chat' : c.type === 'channel' ? 'channel' : 'group') +
      (c.premium ? ' \u00B7 Telegram Premium' : '')
  );
  syncTranslateBar();
  const slot = $('chat-avatar-slot');
  slot.textContent = '';
  slot.append(makeAvatar(c, true));

  const box = $('messages');
  const cached = msgCache.get(key);
  if (cached && cached.messages && cached.messages.length) {
    state.minId = cached.minId;
    state.hasMore = cached.hasMore;
    renderMessages(cached.messages, false);
  } else {
    box.textContent = '';
    box.append(stateMsg('spinner', 'Loading messages...', 'fa-spin'));
  }
  $('input').focus();

  const r = await window.tg.messages({ chatId: c.id, limit: 60 });
  if (state.activeAccountId !== reqAcc || !state.active || state.active.id !== c.id) return;
  if (!r.ok) {
    if (!cached) {
      box.textContent = '';
      box.append(stateMsg('triangle-exclamation', 'Error: ' + r.error, 'danger'));
    }
    return;
  }
  state.minId = r.minId;
  state.hasMore = r.hasMore;
  renderMessages(r.messages, !!cached);
  if (state.autoTranslateChats.has(key)) autoTranslateVisible();
}

// ---------- chat auto-translate controls ----------
function setTranslateLang(lang) {
  state.translateLang = lang;
  $('translate-lang').value = lang;
  $('prem-lang').value = lang;
  window.tg.setSettings({ translateLang: lang });
}

$('translate-chat-btn').addEventListener('click', () => {
  const c = state.active;
  if (!c) return;
  const ck = accChatKey(c.id);
  if (state.autoTranslateChats.has(ck)) state.autoTranslateChats.delete(ck);
  else state.autoTranslateChats.add(ck);
  syncTranslateBar();
  if (state.autoTranslateChats.has(ck)) autoTranslateVisible();
});
$('translate-off').addEventListener('click', () => {
  if (!state.active) return;
  state.autoTranslateChats.delete(accChatKey(state.active.id));
  syncTranslateBar();
});
$('translate-lang').addEventListener('change', (e) => {
  setTranslateLang(e.target.value);
  state.translations.clear();
  renderMessages(state.msgs, true);
  autoTranslateVisible();
});
$('translate-now').addEventListener('click', autoTranslateVisible);

// ---------- message context menu (with reaction strip + Sharp Duotone Light icons) ----------
async function ensureReactions() {
  if (state.availReactions) return state.availReactions;
  const r = await window.tg.reactionsAvailable();
  state.availReactions = (r && r.reactions) || [];
  return state.availReactions;
}

async function showCtx(e, m) {
  closePopups();
  const c = state.active;
  const menu = $('ctx');
  menu.textContent = '';

  if (!m.deleted) {
    const strip = el('div', 'rx-strip');
    const quick = ['\uD83D\uDC4D', '\u2764\uFE0F', '\uD83D\uDD25', '\uD83C\uDF89', '\uD83D\uDE01', '\uD83D\uDE22', '\uD83E\uDD14'];
    const addRxBtn = (emoji, isPrem) => {
      const b = el('button', 'rx-btn' + (isPrem ? ' prem' : ''), emoji);
      if (isPrem) {
        const badge = el('span', 'rx-prem-badge');
        badge.append(ico('star', 'ico-prem'));
        b.append(badge);
      }
      b.title = isPrem ? emoji + ' (Premium reaction)' : emoji;
      b.addEventListener('click', () => {
        closePopups();
        toggleReaction(c.id, m, emoji);
      });
      strip.append(b);
    };
    quick.forEach((em) => addRxBtn(em, false));
    const moreBtn = el('button', 'rx-btn');
    moreBtn.append(ico('chevron-down'));
    moreBtn.style.fontSize = '14px';
    moreBtn.title = 'More reactions';
    moreBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const all = await ensureReactions();
      strip.textContent = '';
      if (state.me && state.me.premium) {
        const recentCustom = loadRecentEmojis().filter((x) => x && x.custom && x.id).slice(0, 8);
        for (const rc of recentCustom) {
          const cb = el('button', 'rx-btn prem');
          cb.title = (rc.alt || '') + ' (Custom Emoji reaction)';
          const badge = el('span', 'rx-prem-badge');
          badge.append(ico('star', 'ico-prem'));
          cb.append(makeInlineCustomEmoji(rc.id, rc.alt || '\u2B50'), badge);
          cb.addEventListener('click', () => {
            closePopups();
            toggleReaction(c.id, m, 'doc:' + rc.id);
          });
          strip.append(cb);
        }
      }
      all.forEach((rx) => addRxBtn(rx.emoji, rx.premium));
    });
    strip.append(moreBtn);
    menu.append(strip);
  }

  let count = 0;
  const add = (iconName, label, fn, extraCls = '', iconCls = '') => {
    count++;
    menu.append(menuButton(iconName, label, fn, extraCls, iconCls));
  };

  if (!m.deleted) add('reply', 'Reply', () => startReply(m));
  if (!m.out && m.senderId && c && c.type !== 'user') {
    add('circle-user', 'View sender profile', () =>
      openProfile({ userId: m.senderId, seed: { id: m.senderId, title: m.sender, type: 'user' } })
    );
  }
  if (m.text) {
    const tKey = accMsgKey(c.id, m.id);
    if (state.translations.has(tKey)) {
      add('eye-slash', 'Hide translation', () => { state.translations.delete(tKey); renderMessages(state.msgs, true); });
      add('copy', 'Copy translation', () => { navigator.clipboard.writeText(state.translations.get(tKey)); toast('Copied translation'); });
    } else {
      add('language', 'Translate (' + state.translateLang + ')', () => translateSingle(c.id, m), '', 'ico-prem');
    }
    add('copy', 'Copy text', () => { navigator.clipboard.writeText(m.text); toast('Copied'); });
  }
  if (!m.deleted && m.media && (m.media.type === 'voice' || m.media.type === 'video')) {
    add('microphone-lines', 'Transcribe Voice-to-Text', () => transcribeMessage(c.id, m), '', 'ico-prem');
  }
  if (m.transcription) {
    add('copy', 'Copy transcription', () => { navigator.clipboard.writeText(m.transcription); toast('Copied transcription'); });
  }
  if (!m.deleted && m.media && m.media.type !== 'other') {
    add('download', 'Save media', () => downloadSingleMedia(c.id, m.id));
  }
  if (!m.deleted && m.out && m.text && !m.media) add('pen', 'Edit', () => startEdit(m));
  if (!m.deleted) add('share', 'Forward', () => openForward([m.id]));
  if (!m.deleted) add('trash-can', 'Delete for me', () => doDelete(m, false), 'danger');
  if (!m.deleted && m.out) add('trash-can', 'Delete for everyone', () => doDelete(m, true), 'danger');
  if (m.deleted) add('clock-rotate-left', 'Deleted by sender (kept locally)', null);

  menu.classList.remove('hidden');
  menu.style.left = Math.min(e.clientX, window.innerWidth - 285) + 'px';
  menu.style.top = Math.max(10, Math.min(e.clientY, window.innerHeight - (count * 38 + 85))) + 'px';
}

async function doDelete(m, revoke) {
  if (!confirm(revoke ? 'Delete this message for everyone?' : 'Delete this message?')) return;
  const r = await window.tg.remove({ chatId: state.active.id, ids: [m.id], revoke });
  if (!r.ok) return toast('Delete failed: ' + r.error);
  state.msgs = state.msgs.filter((x) => x.id !== m.id);
  renderMessages(state.msgs, true);
}

// ---------- reply / edit banner ----------
function showBanner(iconName, title, text) {
  $('banner-ico').className = `fa-sharp-duotone fa-light fa-${iconName} banner-ico`;
  $('banner-title').textContent = title;
  $('banner-text').textContent = text;
  $('banner').classList.remove('hidden');
  $('input').focus();
}
function cancelBanner() {
  if (state.editing) clearComposer();
  state.replyTo = null;
  state.editing = null;
  $('banner').classList.add('hidden');
}
function startReply(m) {
  state.editing = null;
  state.replyTo = m;
  showBanner('reply', 'Reply to ' + (m.sender || 'message'), previewText(m));
}
function startEdit(m) {
  state.replyTo = null;
  state.editing = m;
  setComposerContent(m.text, m.customEmojis);
  showBanner('pen', 'Edit message', m.text);
}
$('banner-close').addEventListener('click', cancelBanner);

// ---------- Custom Emoji Media Loader & Rich Message Body ----------
const ceQueue = [];
let ceRunning = 0;
function enqueueCe(fn) {
  return new Promise((res) => {
    ceQueue.push(() => fn().then(res, () => res(null)));
    pumpCe();
  });
}
function pumpCe() {
  while (ceRunning < 6 && ceQueue.length) {
    ceRunning++;
    ceQueue.shift()().finally(() => { ceRunning--; pumpCe(); });
  }
}

const customEmojiCache = new Map(); // `${accId}:${docId}` -> Promise<{ url, isVideo, alt } | null>
function getCustomEmojiMedia(docId) {
  const key = (state.activeAccountId || '0') + ':' + docId;
  if (!customEmojiCache.has(key)) {
    const reqAcc = state.activeAccountId;
    customEmojiCache.set(key, enqueueCe(async () => {
      if (state.activeAccountId !== reqAcc) return null;
      const r = await window.tg.emojiMedia({ id: String(docId) });
      return r && r.ok ? { url: r.url, isVideo: !!r.isVideo, alt: r.alt || '\u2B50' } : null;
    }));
  }
  return customEmojiCache.get(key);
}

function populateEmojiVisual(holder, media, fallbackAlt) {
  if (!media || !media.url) {
    holder.textContent = fallbackAlt || '\u2B50';
    return;
  }
  holder.textContent = '';
  if (media.isVideo) {
    const v = document.createElement('video');
    v.src = media.url;
    v.autoplay = true;
    v.loop = true;
    v.muted = true;
    v.playsInline = true;
    v.addEventListener('error', () => { holder.textContent = fallbackAlt || media.alt || '\u2B50'; });
    holder.append(v);
  } else {
    const img = document.createElement('img');
    img.src = media.url;
    img.alt = fallbackAlt || media.alt || '';
    img.addEventListener('error', () => { holder.textContent = fallbackAlt || media.alt || '\u2B50'; });
    holder.append(img);
  }
}

function makeInlineCustomEmoji(docId, alt) {
  const span = el('span', 'ce-inline', alt || '\u2B50');
  span.contentEditable = 'false';
  span.dataset.docId = String(docId);
  span.dataset.alt = alt || '\u2B50';
  getCustomEmojiMedia(docId).then((media) => {
    if (media) {
      if (media.alt && (!alt || alt === '\u2B50')) span.dataset.alt = media.alt;
      populateEmojiVisual(span, media, span.dataset.alt);
    }
  });
  return span;
}

function isJumboEmojiMessage(text, customEmojis) {
  const clean = (text || '').trim();
  if (!clean || clean.length > 14) return false;
  if (/[a-zA-Z0-9\u00C0-\u024F\u1780-\u17FF]/.test(clean)) return false;
  if (customEmojis && customEmojis.length > 0 && customEmojis.length <= 3) {
    let covered = 0;
    customEmojis.forEach((c) => { covered += c.length; });
    if (covered >= clean.replace(/\s+/g, '').length) return true;
  }
  const chars = Array.from(clean.replace(/\s+/g, ''));
  return chars.length >= 1 && chars.length <= 3 && /^[\p{Extended_Pictographic}\uFE0F\u200D]+$/u.test(clean.replace(/\s+/g, ''));
}

function renderTextSegment(container, text, spoilers) {
  if (!spoilers || !spoilers.length) {
    linkify(container, text);
    return;
  }
  let pos = 0;
  for (const sp of spoilers) {
    if (sp.start < pos || sp.end > text.length || sp.end <= sp.start) continue;
    if (sp.start > pos) linkify(container, text.slice(pos, sp.start));
    const span = el('span', 'text-spoiler', text.slice(sp.start, sp.end));
    span.title = 'Click to reveal spoiler';
    span.addEventListener('click', (ev) => {
      ev.stopPropagation();
      span.classList.toggle('revealed');
    });
    container.append(span);
    pos = sp.end;
  }
  if (pos < text.length) linkify(container, text.slice(pos));
}

function renderRichMessageBody(container, m) {
  const text = m.text || '';
  const list = Array.isArray(m.customEmojis) ? [...m.customEmojis].sort((a, b) => a.offset - b.offset) : [];
  const rawSpoilers = Array.isArray(m.spoilers)
    ? m.spoilers
        .map((s) => ({ start: Number(s.offset) || 0, end: (Number(s.offset) || 0) + (Number(s.length) || 0) }))
        .filter((s) => s.end > s.start)
        .sort((a, b) => a.start - b.start)
    : [];
  if (isJumboEmojiMessage(text, list)) container.classList.add('jumbo');
  if (!list.length) {
    renderTextSegment(container, text, rawSpoilers);
    return;
  }
  let pos = 0;
  for (const ce of list) {
    const start = Number(ce.offset) || 0;
    const end = start + (Number(ce.length) || 0);
    if (start < pos || end > text.length || end <= start) continue;
    if (start > pos) {
      const subSpoilers = rawSpoilers
        .filter((s) => s.end > pos && s.start < start)
        .map((s) => ({ start: Math.max(0, s.start - pos), end: Math.min(start - pos, s.end - pos) }));
      renderTextSegment(container, text.slice(pos, start), subSpoilers);
    }
    const alt = text.slice(start, end) || '\u2B50';
    container.append(makeInlineCustomEmoji(ce.id, alt));
    pos = end;
  }
  if (pos < text.length) {
    const tailSpoilers = rawSpoilers
      .filter((s) => s.end > pos)
      .map((s) => ({ start: Math.max(0, s.start - pos), end: Math.min(text.length - pos, s.end - pos) }));
    renderTextSegment(container, text.slice(pos), tailSpoilers);
  }
}

// ---------- Rich Contenteditable Composer (supports inline Telegram Premium Emojis!) ----------
const input = $('input');
let savedRange = null;

function recordSelection() {
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && input.contains(sel.anchorNode)) {
    savedRange = sel.getRangeAt(0).cloneRange();
  }
}

function normalizeComposerEmpty() {
  if (!input.querySelector('.ce-inline') && input.textContent.replace(/\u200B/g, '') === '') {
    input.textContent = '';
  }
}

function clearComposer() {
  input.textContent = '';
  savedRange = null;
}

function placeCaretAfter(node) {
  const sel = window.getSelection();
  const r = document.createRange();
  r.setStartAfter(node);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
  savedRange = r.cloneRange();
}

function insertNodeInComposer(node) {
  input.focus();
  const sel = window.getSelection();
  let range = null;
  if (savedRange && input.contains(savedRange.startContainer)) {
    range = savedRange.cloneRange();
  } else if (sel && sel.rangeCount > 0 && input.contains(sel.anchorNode)) {
    range = sel.getRangeAt(0).cloneRange();
  } else {
    range = document.createRange();
    range.selectNodeContents(input);
    range.collapse(false);
  }
  range.deleteContents();
  range.insertNode(node);
  if (node.nodeType === Node.ELEMENT_NODE && (!node.nextSibling || node.nextSibling.nodeType !== Node.TEXT_NODE)) {
    const zw = document.createTextNode('\u200B');
    node.after(zw);
    placeCaretAfter(zw);
  } else {
    placeCaretAfter(node);
  }
  input.scrollTop = input.scrollHeight;
}

function insertTextInComposer(str) {
  insertNodeInComposer(document.createTextNode(str));
}

function insertCustomEmojiInComposer(item) {
  const ce = makeInlineCustomEmoji(item.id, item.alt || '\u2B50');
  insertNodeInComposer(ce);
  pushRecentEmoji({ custom: true, id: String(item.id), alt: item.alt || '\u2B50' });
}

function setComposerContent(text, customEmojis) {
  clearComposer();
  const str = text || '';
  const list = Array.isArray(customEmojis) ? [...customEmojis].sort((a, b) => a.offset - b.offset) : [];
  let pos = 0;
  for (const ce of list) {
    const start = Number(ce.offset) || 0;
    const end = start + (Number(ce.length) || 0);
    if (start < pos || end > str.length || end <= start) continue;
    if (start > pos) input.append(document.createTextNode(str.slice(pos, start)));
    input.append(makeInlineCustomEmoji(ce.id, str.slice(start, end) || '\u2B50'));
    pos = end;
  }
  if (pos < str.length) input.append(document.createTextNode(str.slice(pos)));
  input.focus();
  const range = document.createRange();
  range.selectNodeContents(input);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  savedRange = range.cloneRange();
}

function extractComposerPayload() {
  let text = '';
  const customEmojis = [];
  const walk = (node, idx) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.nodeValue.replace(/\u200B/g, '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.classList.contains('ce-inline') && node.dataset.docId) {
      const alt = node.dataset.alt || '\u2B50';
      const offset = text.length;
      text += alt;
      customEmojis.push({ offset, length: alt.length, id: node.dataset.docId });
      return;
    }
    if (node.tagName === 'BR') {
      text += '\n';
      return;
    }
    const isBlock = node !== input && (node.tagName === 'DIV' || node.tagName === 'P');
    if (isBlock && idx > 0 && !text.endsWith('\n')) text += '\n';
    Array.from(node.childNodes).forEach((ch, i) => walk(ch, i));
  };
  Array.from(input.childNodes).forEach((ch, i) => walk(ch, i));

  let lead = 0;
  while (lead < text.length && /\s/.test(text[lead])) {
    if (customEmojis.some((ce) => lead >= ce.offset && lead < ce.offset + ce.length)) break;
    lead++;
  }
  let end = text.length;
  while (end > lead && /\s/.test(text[end - 1])) {
    if (customEmojis.some((ce) => (end - 1) >= ce.offset && (end - 1) < ce.offset + ce.length)) break;
    end--;
  }
  const finalText = text.slice(lead, end);
  const shifted = customEmojis
    .map((ce) => ({ offset: ce.offset - lead, length: ce.length, id: ce.id }))
    .filter((ce) => ce.offset >= 0 && ce.offset + ce.length <= finalText.length);
  return { text: finalText, customEmojis: shifted };
}

input.addEventListener('keyup', recordSelection);
input.addEventListener('mouseup', recordSelection);
input.addEventListener('focus', recordSelection);
input.addEventListener('input', () => {
  normalizeComposerEmpty();
  recordSelection();
});
input.addEventListener('paste', (e) => {
  e.preventDefault();
  const plain = (e.clipboardData || window.clipboardData).getData('text/plain');
  if (plain) insertTextInComposer(plain);
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    sendNow(true);
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendNow(false);
    return;
  }
  if (e.key === 'ArrowUp' && !e.altKey && !e.ctrlKey && !e.metaKey && !input.textContent.trim() && !state.editing) {
    const lastEditable = [...state.msgs].reverse().find((m) => m.out && m.text && !m.media && !m.deleted);
    if (lastEditable) {
      e.preventDefault();
      startEdit(lastEditable);
      return;
    }
  }
  if (e.key === 'Escape') {
    if (!$('emoji-panel').classList.contains('hidden')) closePopups();
    else cancelBanner();
  }
});

$('send').addEventListener('click', (e) => sendNow(e.altKey || e.ctrlKey));
$('send').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  closePopups();
  const pop = $('send-ctx');
  const rect = $('send').getBoundingClientRect();
  pop.style.left = Math.max(10, rect.right - 235) + 'px';
  pop.style.top = Math.max(10, rect.top - 52) + 'px';
  pop.classList.remove('hidden');
});
$('send-silent').addEventListener('click', () => {
  closePopups();
  sendNow(true);
});

function afterSend(msg) {
  appendMessage(msg);
  const c = state.active;
  c.last = previewText(msg);
  c.lastOut = true;
  c.date = msg.date;
  sortChats();
  renderChats();
}

async function sendNow(silent) {
  const c = state.active;
  const { text, customEmojis } = extractComposerPayload();
  if (!c || !text) return;
  if (state.editing) {
    const m = state.editing;
    const r = await window.tg.edit({ chatId: c.id, id: m.id, text, customEmojis });
    if (!r.ok) return toast('Edit failed: ' + r.error, 'error');
    cancelBanner();
    clearComposer();
    replaceMessage(r.message);
    return;
  }
  const replyTo = state.replyTo ? state.replyTo.id : undefined;
  clearComposer();
  cancelBanner();
  const r = await window.tg.send({ chatId: c.id, text, customEmojis, replyTo, silent: !!silent });
  if (!r.ok) {
    setComposerContent(text, customEmojis);
    return toast('Send failed: ' + r.error, 'error');
  }
  if (silent) toast('Sent silently');
  afterSend(r.message);
}

$('attach').addEventListener('click', async () => {
  const c = state.active;
  if (!c) return;
  const replyTo = state.replyTo ? state.replyTo.id : undefined;
  const { text: caption, customEmojis } = extractComposerPayload();
  toast('Choose a file...');
  const r = await window.tg.sendFile({ chatId: c.id, caption, customEmojis, replyTo });
  if (!r.ok) return toast('Send failed: ' + r.error, 'error');
  if (r.canceled) return;
  clearComposer();
  cancelBanner();
  afterSend(r.message);
});

// ---------- Original Telegram-Style Tabbed Emoji & Premium Custom Emoji Picker ----------
const STD_EMOJI_CATEGORIES = [
  ['Smileys & Emotion', Array.from('\uD83D\uDE00\uD83D\uDE03\uD83D\uDE04\uD83D\uDE01\uD83D\uDE06\uD83D\uDE05\uD83D\uDE02\uD83E\uDD23\uD83D\uDE0A\uD83D\uDE07\uD83D\uDE42\uD83D\uDE43\uD83D\uDE09\uD83D\uDE0C\uD83D\uDE0D\uD83E\uDD70\uD83D\uDE18\uD83D\uDE17\uD83D\uDE0B\uD83D\uDE1B\uD83D\uDE1C\uD83E\uDD2A\uD83E\uDD28\uD83E\uDDD0\uD83D\uDE0E\uD83E\uDD29\uD83E\uDD73\uD83D\uDE0F\uD83D\uDE12\uD83D\uDE14\uD83D\uDE22\uD83D\uDE2D\uD83D\uDE24\uD83D\uDE21\uD83E\uDD2C\uD83E\uDD2F\uD83D\uDE31\uD83E\uDD7A\uD83E\uDD14\uD83E\uDEE1\uD83D\uDE34\uD83E\uDD2E')],
  ['Gestures & People', Array.from('\uD83D\uDC4D\uD83D\uDC4E\uD83D\uDC4C\uD83E\uDD0C\u270C\uFE0F\uD83E\uDD1E\uD83E\uDEF6\uD83D\uDC4F\uD83D\uDE4C\uD83E\uDD1D\uD83D\uDE4F\uD83D\uDCAA\uD83D\uDC4B\uD83E\uDD19\uD83D\uDC40\uD83E\uDD26\uD83E\uDD37\uD83D\uDC83\uD83D\uDD7A')],
  ['Hearts & Symbols', Array.from('\u2764\uFE0F\uD83E\uDDE1\uD83D\uDC9B\uD83D\uDC9A\uD83D\uDC99\uD83D\uDC9C\uD83D\uDDA4\uD83E\uDD0D\uD83D\uDC94\uD83D\uDC96\uD83D\uDD25\u2728\u2B50\uD83C\uDF1F\uD83D\uDCA5\uD83D\uDCAF\u2705\u274C\u26A1\uD83C\uDF89\uD83C\uDF8A\uD83C\uDF81\uD83C\uDFC6\uD83D\uDC8E')],
  ['Nature, Food & Objects', Array.from('\uD83D\uDC36\uD83D\uDC31\uD83E\uDD8A\uD83D\uDC3B\uD83E\uDD81\uD83D\uDC38\uD83C\uDF39\uD83C\uDF38\uD83C\uDF55\uD83C\uDF54\uD83C\uDF5F\uD83C\uDF63\uD83C\uDF70\u2615\uD83C\uDF7B\uD83E\uDD42\uD83D\uDE80\u2708\uFE0F\uD83D\uDCB8\uD83D\uDD14\uD83C\uDFB5\uD83D\uDCF1\uD83D\uDCBB\uD83D\uDCA9')],
];

const STD_EMOJI_ICONS = {
  'Smileys & Emotion': 'face-smile',
  'Gestures & People': 'hand',
  'Hearts & Symbols': 'heart',
  'Nature, Food & Objects': 'leaf',
};

const emojiState = {
  tab: 'std', // 'recent' | 'std' | packId
  packs: null,
  loadingPacks: false,
  packItems: new Map(), // packId -> items[]
  searchTimer: null,
};

function loadRecentEmojis() {
  try {
    return JSON.parse(localStorage.getItem('tgkid-recent-emojis') || '[]');
  } catch { return []; }
}
function pushRecentEmoji(entry) {
  const cur = loadRecentEmojis().filter((x) =>
    entry.custom ? !(x.custom && x.id === entry.id) : !(!x.custom && x.emoji === entry.emoji)
  );
  cur.unshift(entry);
  localStorage.setItem('tgkid-recent-emojis', JSON.stringify(cur.slice(0, 32)));
}

// Lazy observer for Custom Emoji grid cells inside #ep-body
const epObserver = new IntersectionObserver((entries) => {
  for (const ent of entries) {
    if (!ent.isIntersecting) continue;
    const cell = ent.target;
    epObserver.unobserve(cell);
    const docId = cell.dataset.docId;
    if (docId) {
      getCustomEmojiMedia(docId).then((media) => {
        if (media) populateEmojiVisual(cell, media, cell.dataset.alt || '\u2B50');
      });
    }
  }
}, { root: null, rootMargin: '80px' });

function makeStdEmojiCell(em) {
  const b = el('button', 'ep-cell', em);
  b.type = 'button';
  b.addEventListener('mousedown', (ev) => ev.preventDefault());
  b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    insertTextInComposer(em);
    pushRecentEmoji({ custom: false, emoji: em });
  });
  return b;
}

function makeCustomEmojiCell(item) {
  const b = el('button', 'ep-cell', item.alt || '\u2B50');
  b.type = 'button';
  b.dataset.docId = String(item.id);
  b.dataset.alt = item.alt || '\u2B50';
  b.title = (item.alt || 'Custom Emoji') + (state.me && !state.me.premium && !item.free ? ' (Telegram Premium)' : '');
  b.addEventListener('mousedown', (ev) => ev.preventDefault());
  b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    insertCustomEmojiInComposer(item);
  });
  epObserver.observe(b);
  return b;
}

const epRibbon = $('ep-ribbon');
epRibbon.addEventListener('wheel', (e) => {
  if (e.deltaY !== 0) {
    e.preventDefault();
    epRibbon.scrollLeft += e.deltaY;
  }
}, { passive: false });

function renderEmojiRibbon() {
  epRibbon.textContent = '';
  const mkTab = (id, title, contentNode) => {
    const b = el('button', 'ep-tab' + (emojiState.tab === id ? ' active' : ''));
    b.type = 'button';
    b.title = title;
    b.append(contentNode);
    b.addEventListener('mousedown', (ev) => ev.preventDefault());
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      emojiState.tab = id;
      $('ep-search').value = '';
      renderEmojiRibbon();
      renderEmojiBody();
    });
    epRibbon.append(b);
    return b;
  };

  mkTab('recent', 'Recent emojis', ico('clock-rotate-left'));
  mkTab('std', 'Standard emojis', ico('face-smile'));

  for (const p of emojiState.packs || []) {
    const holder = el('span', '');
    holder.append(ico('star', 'ico-prem'));
    const tabBtn = mkTab(p.id, p.title + (p.installed ? '' : ' (Featured)'), holder);
    if (p.coverId) {
      getCustomEmojiMedia(p.coverId).then((media) => {
        if (media) populateEmojiVisual(tabBtn, media, '\u2B50');
      });
    } else {
      // Load first emoji of pack lazily if coverId was omitted
      ensurePackItems(p).then((items) => {
        if (items && items[0]) {
          p.coverId = items[0].id;
          getCustomEmojiMedia(p.coverId).then((media) => {
            if (media) populateEmojiVisual(tabBtn, media, items[0].alt || '\u2B50');
          });
        }
      });
    }
  }
}

async function ensurePackItems(pack) {
  if (emojiState.packItems.has(pack.id)) return emojiState.packItems.get(pack.id);
  const r = await window.tg.emojiPackItems({ id: pack.id, accessHash: pack.accessHash });
  const items = (r && r.ok && r.items) || [];
  emojiState.packItems.set(pack.id, items);
  return items;
}

function makePackHeader(pack, showInstall = true) {
  const head = el('div', 'ep-pack-head');
  const left = el('div', 'ep-pack-title');
  left.append(ico('star', 'ico-prem'), el('span', 't', pack.title));
  if (pack.count) left.append(el('span', 'muted small', `(${pack.count})`));
  head.append(left);

  if (showInstall && pack.accessHash) {
    const btn = el('button', 'ep-add-btn' + (pack.installed ? ' installed' : ''));
    btn.type = 'button';
    btn.append(ico(pack.installed ? 'check' : 'plus'), el('span', '', pack.installed ? 'Added' : 'Add'));
    btn.addEventListener('mousedown', (ev) => ev.preventDefault());
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      btn.disabled = true;
      const uninstall = !!pack.installed;
      const r = await window.tg.emojiInstallPack({ id: pack.id, accessHash: pack.accessHash, uninstall });
      btn.disabled = false;
      if (!r.ok) return toast(r.error, 'error');
      pack.installed = !uninstall;
      toast(pack.installed ? `Added "${pack.title}"` : `Removed "${pack.title}"`, 'success');
      renderEmojiBody();
    });
    head.append(btn);
  }
  return head;
}

async function renderEmojiBody() {
  const body = $('ep-body');
  const q = $('ep-search').value.trim();
  body.textContent = '';

  if (q) {
    // Search matching local packs + online Telegram Premium Custom Emoji sets!
    const searching = el('div', 'ep-empty');
    searching.append(ico('spinner', 'fa-spin'), el('span', '', 'Searching Telegram Premium Emoji packs...'));
    body.append(searching);
    const r = await window.tg.emojiSearchSets({ query: q });
    if ($('ep-search').value.trim() !== q) return;
    body.textContent = '';
    const foundPacks = (r && r.ok && r.packs) || [];
    if (!foundPacks.length) {
      const empty = el('div', 'ep-empty');
      empty.append(ico('magnifying-glass'), el('span', '', 'No Premium Emoji packs found for "' + q + '".'));
      body.append(empty);
      return;
    }
    for (const p of foundPacks.slice(0, 6)) {
      body.append(makePackHeader(p, true));
      const grid = el('div', 'ep-grid');
      body.append(grid);
      ensurePackItems(p).then((items) => {
        items.slice(0, 40).forEach((it) => grid.append(makeCustomEmojiCell(it)));
      });
    }
    return;
  }

  if (emojiState.tab === 'recent') {
    const rec = loadRecentEmojis();
    if (!rec.length) {
      const empty = el('div', 'ep-empty');
      empty.append(ico('clock-rotate-left'), el('span', '', 'Recently used emojis & Telegram Premium emojis will appear here.'));
      body.append(empty);
      return;
    }
    const head = el('div', 'ep-pack-head');
    const title = el('div', 'ep-pack-title');
    title.append(ico('clock-rotate-left'), el('span', 't', 'Recently Used'));
    head.append(title);
    body.append(head);
    const grid = el('div', 'ep-grid');
    for (const item of rec) {
      if (item.custom && item.id) grid.append(makeCustomEmojiCell(item));
      else if (item.emoji) grid.append(makeStdEmojiCell(item.emoji));
    }
    body.append(grid);
    return;
  }

  if (emojiState.tab === 'std') {
    // Show Featured / Installed Premium Packs quick preview at top if available + standard categories
    for (const [catName, list] of STD_EMOJI_CATEGORIES) {
      const head = el('div', 'ep-pack-head');
      const title = el('div', 'ep-pack-title');
      title.append(ico(STD_EMOJI_ICONS[catName] || 'face-smile'), el('span', 't', catName));
      head.append(title);
      const grid = el('div', 'ep-grid');
      list.forEach((em) => grid.append(makeStdEmojiCell(em)));
      body.append(head, grid);
    }
    return;
  }

  // Selected Telegram Premium Custom Emoji pack
  const pack = (emojiState.packs || []).find((x) => x.id === emojiState.tab);
  if (!pack) {
    emojiState.tab = 'std';
    return renderEmojiBody();
  }
  body.append(makePackHeader(pack, true));
  const loading = el('div', 'ep-empty');
  loading.append(ico('spinner', 'fa-spin'), el('span', '', 'Loading Premium emojis...'));
  body.append(loading);
  const items = await ensurePackItems(pack);
  if (emojiState.tab !== pack.id) return;
  loading.remove();
  if (!items.length) {
    const empty = el('div', 'ep-empty');
    empty.append(ico('face-smile'), el('span', '', 'This pack has no custom emojis.'));
    body.append(empty);
    return;
  }
  const grid = el('div', 'ep-grid');
  items.forEach((it) => grid.append(makeCustomEmojiCell(it)));
  body.append(grid);
}

async function openOrToggleEmojiPanel() {
  const panel = $('emoji-panel');
  const btn = $('emoji-btn');
  const opening = panel.classList.contains('hidden');
  if (!opening) {
    panel.classList.add('hidden');
    btn.classList.remove('open');
    return;
  }
  recordSelection();
  closePopups();
  panel.classList.remove('hidden');
  btn.classList.add('open');
  renderEmojiRibbon();
  renderEmojiBody();

  if (!emojiState.packs && !emojiState.loadingPacks) {
    emojiState.loadingPacks = true;
    const reqAcc = state.activeAccountId;
    const r = await window.tg.emojiPacks({});
    emojiState.loadingPacks = false;
    if (state.activeAccountId !== reqAcc) return;
    if (r && r.ok) {
      emojiState.packs = r.packs || [];
      // Default to first installed/featured Premium pack on Premium accounts if user hasn't picked a tab yet
      if (state.me && state.me.premium && emojiState.packs.length && emojiState.tab === 'std') {
        emojiState.tab = emojiState.packs[0].id;
      }
      if (!panel.classList.contains('hidden')) {
        renderEmojiRibbon();
        renderEmojiBody();
      }
    }
  }
}

$('emoji-btn').addEventListener('mousedown', (ev) => ev.preventDefault());
$('emoji-btn').addEventListener('click', (ev) => {
  ev.stopPropagation();
  openOrToggleEmojiPanel();
});

$('ep-search').addEventListener('input', () => {
  clearTimeout(emojiState.searchTimer);
  emojiState.searchTimer = setTimeout(renderEmojiBody, 320);
});

// ---------- forward & archive chat picker ----------
function setPickerTitle(iconName, label) {
  const t = $('modal-title');
  t.textContent = '';
  t.append(ico(iconName), el('span', '', label));
}
function openForward(ids) {
  state.modalMode = 'forward';
  state.forwardIds = ids;
  setPickerTitle('share', 'Forward to...');
  $('modal-search').value = '';
  renderForwardList();
  $('modal').classList.remove('hidden');
}
function openArchiveChatPicker() {
  state.modalMode = 'archive-pick';
  setPickerTitle('box-archive', 'Add chat to Archived');
  $('modal-search').value = '';
  renderForwardList();
  $('modal').classList.remove('hidden');
}
function renderForwardList() {
  const q = $('modal-search').value.toLowerCase();
  const ul = $('modal-list');
  ul.textContent = '';
  const items = state.chats.filter((c) => {
    if (!c.title.toLowerCase().includes(q)) return false;
    if (state.modalMode === 'archive-pick' && c.archived) return false;
    return true;
  });
  if (!items.length) {
    ul.append(stateMsg('magnifying-glass', state.modalMode === 'archive-pick' ? 'No unarchived chats found' : 'No matching chats'));
    return;
  }
  for (const c of items) {
    const li = el('li');
    li.append(makeAvatar(c, true), el('span', 'title', c.title));
    li.addEventListener('click', async () => {
      $('modal').classList.add('hidden');
      if (state.modalMode === 'archive-pick') {
        await toggleArchiveChat(c, true);
      } else {
        const r = await window.tg.forward({ fromChatId: state.active.id, ids: state.forwardIds, toChatId: c.id });
        toast(r.ok ? 'Forwarded to ' + c.title : 'Forward failed: ' + r.error);
      }
    });
    ul.append(li);
  }
}
$('modal-search').addEventListener('input', renderForwardList);
$('modal-close').addEventListener('click', () => $('modal').classList.add('hidden'));

// ---------- in-chat search ----------
function closeResults() {
  $('results').classList.add('hidden');
  $('results').textContent = '';
  $('chat-search').value = '';
}
$('search-btn').addEventListener('click', () => {
  const bar = $('search-bar');
  bar.classList.toggle('hidden');
  if (bar.classList.contains('hidden')) closeResults(); else $('chat-search').focus();
});
$('search-close').addEventListener('click', () => { $('search-bar').classList.add('hidden'); closeResults(); });
$('chat-search').addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  const q = $('chat-search').value.trim();
  if (!q) return closeResults();
  const res = $('results');
  res.textContent = '';
  res.append(stateMsg('spinner', 'Searching...', 'fa-spin'));
  res.classList.remove('hidden');
  const r = await window.tg.search({ chatId: state.active.id, query: q });
  res.textContent = '';
  if (!r.ok) {
    res.append(stateMsg('triangle-exclamation', 'Error: ' + r.error, 'danger'));
    return;
  }
  if (!r.messages.length) {
    res.append(stateMsg('magnifying-glass', 'No messages found'));
    return;
  }
  r.messages.forEach((m) => {
    const n = messageEl(m, state.active, true);
    n.addEventListener('click', () => { closeResults(); $('search-bar').classList.add('hidden'); scrollToMessage(m.id); });
    res.append(n);
  });
});

$('read-btn').addEventListener('click', async () => {
  const c = state.active;
  const r = await window.tg.markRead({ chatId: c.id });
  if (r.ok) { c.unread = 0; renderChats(); toast('Marked as read (sender can see this)'); } else toast(r.error);
});

// ---------- live events (filtered to activeAccountId) ----------
window.tg.onNewMessage(({ accountId, chatId, message }) => {
  if (accountId && accountId !== state.activeAccountId) return;
  const c = state.chats.find((x) => x.id === chatId);
  if (c) {
    c.last = previewText(message);
    c.lastOut = message.out;
    c.date = message.date;
    const isActive = state.active && state.active.id === chatId;
    if (!message.out && (!isActive || !state.receipts)) c.unread++;
    // Telegram rule: unmuted archived chats pop back to main chat list on new message; muted stay tucked inside Archived Chats
    if (c.archived && !message.out && !c.muted && !state.globalPrivacy.keepArchivedUnmuted) {
      c.archived = false;
      window.tg.archiveChat({ chatId: c.id, archived: false }).catch(() => {});
    }
    sortChats();
    renderChats();
    if (isActive && state.receipts && !message.out) window.tg.markRead({ chatId });
  } else {
    loadChats();
  }
  if (state.active && state.active.id === chatId) appendMessage(message);
  else msgCache.delete(accChatKey(chatId));

  const mutedOrTucked = c && (c.muted || c.archived);
  if (!message.out && !mutedOrTucked && (document.hidden || !state.active || state.active.id !== chatId)) {
    if (state.settings.notifications) {
      const title = c ? c.title : (message.sender || 'New message');
      const body = previewText(message) || 'New message';
      if (window.__tgkidMobileNotify && window.__tgkidMobileNotify.show({ title, body, chatId, sound: !!state.settings.notifSound })) {
        // Delivered via native iOS UNUserNotificationCenter / Android NotificationManager
      } else if (typeof Notification !== 'undefined') {
        const showNotif = () => {
          const n = new Notification(title, { body, silent: !state.settings.notifSound });
          if (c) n.onclick = () => openChat(c);
        };
        if (Notification.permission === 'granted') showNotif();
        else if (Notification.permission !== 'denied') {
          Notification.requestPermission().then((p) => { if (p === 'granted') showNotif(); });
        }
      }
    }
    if (state.settings.notifSound) playNotifChime();
  }
});

window.__tgkidOpenChat = (chatId) => {
  const id = String(chatId || '');
  if (!id) return;
  const c = state.chats.find((x) => x.id === id);
  if (c) openChat(c);
};

function playNotifChime() {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ac.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ac.currentTime + 0.08);
    gain.gain.setValueAtTime(0.06, ac.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start();
    osc.stop(ac.currentTime + 0.17);
  } catch { /* ignore */ }
}

window.tg.onFolderPeers(({ accountId, updates }) => {
  if (accountId && accountId !== state.activeAccountId) return;
  let changed = false;
  for (const u of updates || []) {
    const c = state.chats.find((x) => x.id === u.chatId);
    if (c && c.archived !== !!u.archived) {
      c.archived = !!u.archived;
      changed = true;
    }
  }
  if (changed) {
    sortChats();
    renderFolderTabs();
    renderChats();
  }
});

window.tg.onEdited(({ accountId, chatId, message }) => {
  if (accountId && accountId !== state.activeAccountId) return;
  if (state.active && state.active.id === chatId) replaceMessage(message);
  else msgCache.delete(accChatKey(chatId));
});

window.tg.onReactions(({ accountId, chatId, id, reactions }) => {
  if (accountId && accountId !== state.activeAccountId) return;
  if (state.active && state.active.id === chatId) updateBubbleReactions(id, reactions);
});

window.tg.onTranscribed(({ accountId, chatId, id, text, pending }) => {
  if (accountId && accountId !== state.activeAccountId) return;
  if (state.active && state.active.id === chatId && text) {
    setBubbleTranscription(id, pending ? text + ' ...' : text);
  }
});

window.tg.onDeleted(async ({ accountId, chatIds }) => {
  if (accountId && accountId !== state.activeAccountId) return;
  for (const cid of chatIds || []) {
    if (!state.active || state.active.id !== cid) msgCache.delete(accChatKey(cid));
  }
  if (!state.active || !chatIds.includes(state.active.id)) return;
  const r = await window.tg.history({ chatId: state.active.id, minId: state.minId });
  if (r.ok) renderMessages(r.messages, true);
});

// ---------- menu & Premium modal ----------
$('menu-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('menu').classList.toggle('hidden');
});
$('premium-btn').addEventListener('click', () => {
  closePopups();
  $('prem-lang').value = state.translateLang;
  $('premium-modal').classList.remove('hidden');
});
$('prem-lang').addEventListener('change', (e) => setTranslateLang(e.target.value));
$('prem-close').addEventListener('click', () => $('premium-modal').classList.add('hidden'));

function updateStealthUI() {
  const pill = $('stealth-pill');
  if (!pill) return;
  const on = !state.receipts;
  pill.classList.toggle('on', on);
  pill.classList.toggle('off', !on);
  pill.title = on
    ? 'Stealth Mode ON: chats & stories stay unseen (click to allow read receipts)'
    : 'Read Receipts ON: senders see when you read (click for Stealth Mode)';
  const lbl = pill.querySelector('span');
  if (lbl) lbl.textContent = on ? 'Stealth' : 'Read On';
}

function setReceiptsEnabled(enabled) {
  state.receipts = !!enabled;
  $('receipts').checked = state.receipts;
  window.tg.setSettings({ sendReadReceipts: state.receipts });
  updateStealthUI();
  toast(state.receipts ? 'Read receipts ON: senders will see "read"' : 'Stealth Mode ON: chats & stories stay unseen');
}

async function loadContentSettings() {
  const tog = $('sensitive-toggle');
  const setTog = $('set-sensitive');
  const r = await window.tg.contentSettingsGet();
  if (r && r.ok) {
    if (tog) {
      tog.checked = !!r.sensitiveEnabled;
      tog.disabled = !r.sensitiveCanChange && !r.sensitiveEnabled;
      if (!r.sensitiveCanChange) {
        $('sensitive-row').title = 'Locked by Telegram for this account/region (enable via Telegram Web/Desktop)';
      }
    }
    if (setTog) {
      setTog.checked = !!r.sensitiveEnabled;
      setTog.disabled = !r.sensitiveCanChange && !r.sensitiveEnabled;
    }
  }
}

async function setSensitiveEnabled(nextVal) {
  const r = await window.tg.contentSettingsSet({ sensitiveEnabled: !!nextVal });
  if (!r.ok) {
    if ($('sensitive-toggle')) $('sensitive-toggle').checked = !nextVal;
    if ($('set-sensitive')) $('set-sensitive').checked = !nextVal;
    return toast('Could not change 18+ content setting: ' + r.error, 'error');
  }
  if ($('sensitive-toggle')) $('sensitive-toggle').checked = !!nextVal;
  if ($('set-sensitive')) $('set-sensitive').checked = !!nextVal;
  toast(nextVal ? '18+ / sensitive content enabled' : '18+ / sensitive content filtered', 'success');
  loadChats();
  if (state.active) openChat(state.active);
}

if ($('sensitive-toggle')) {
  $('sensitive-toggle').addEventListener('change', (e) => setSensitiveEnabled(e.target.checked));
}

// ---------- All Settings Modal ----------
function applyAppearance(s) {
  const accent = ['sakura', 'periwinkle', 'matcha', 'lavender'].includes(s.accent) ? s.accent : 'matcha';
  const bubbles = s.bubbleShape === 'card' ? 'card' : 'tail';
  const density = s.density === 'compact' ? 'compact' : 'cozy';
  const wallpaper = ['dots', 'clouds', 'minimal'].includes(s.wallpaper) ? s.wallpaper : 'dots';

  document.body.dataset.accent = accent;
  document.body.dataset.bubbles = bubbles;
  document.body.dataset.density = density;
  document.body.dataset.wallpaper = wallpaper;
  document.body.classList.toggle('compact-sidebar', !!s.compactSidebar);

  for (const sw of document.querySelectorAll('#tb-swatches .tb-swatch')) {
    sw.classList.toggle('active', sw.dataset.accent === accent);
  }
  for (const ap of document.querySelectorAll('#set-accent-pills .accent-pill')) {
    ap.classList.toggle('active', ap.dataset.accent === accent);
  }
  if ($('set-compact-sidebar')) $('set-compact-sidebar').checked = !!s.compactSidebar;
  if ($('set-bubble-shape')) $('set-bubble-shape').value = bubbles;
  if ($('set-density')) $('set-density').value = density;
  if ($('set-wallpaper')) $('set-wallpaper').value = wallpaper;
}

function applyClientSettings(s) {
  state.settings = { ...state.settings, ...s };
  applyAppearance(state.settings);
  document.body.classList.toggle('reduce-motion', !!state.settings.reduceMotion);
  if ($('set-notifs')) $('set-notifs').checked = !!state.settings.notifications;
  if ($('set-notif-sound')) $('set-notif-sound').checked = !!state.settings.notifSound;
  if ($('set-receipts')) $('set-receipts').checked = !!state.receipts;
  if ($('set-stream-videos')) $('set-stream-videos').checked = !!state.settings.streamVideos;
  if ($('set-autoplay-gifs')) $('set-autoplay-gifs').checked = !!state.settings.autoplayGifs;
  if ($('set-autoplay-stickers')) $('set-autoplay-stickers').checked = !!state.settings.autoplayStickers;
  if ($('set-reduce-motion')) $('set-reduce-motion').checked = !!state.settings.reduceMotion;
  if ($('set-auto-updates')) $('set-auto-updates').checked = !!state.settings.autoCheckUpdates;
  if ($('set-update-url') && document.activeElement !== $('set-update-url') && state.settings.updateFeedUrl !== undefined) {
    $('set-update-url').value = state.settings.updateFeedUrl || '';
  }
  if ($('set-lang')) $('set-lang').value = state.translateLang;
  if ($('set-scale')) {
    const sc = Number(state.settings.uiScale) || 100;
    $('set-scale').value = String(sc);
    $('set-scale-val').textContent = sc + '%';
  }
  syncSettingsThemeBtn();
}

function syncSettingsThemeBtn() {
  const btn = $('set-theme-toggle');
  if (!btn) return;
  const dark = document.body.classList.contains('dark');
  btn.textContent = '';
  btn.append(ico(dark ? 'moon' : 'sun'), el('span', '', dark ? 'Velvet Dusk (Dark)' : 'Soft Cloud (Light)'));
}

async function loadGlobalPrivacySettings() {
  const r = await window.tg.globalPrivacyGet();
  if (r && r.ok) {
    state.globalPrivacy = {
      keepArchivedUnmuted: !!r.keepArchivedUnmuted,
      archiveAndMuteNewNoncontactPeers: !!r.archiveAndMuteNewNoncontactPeers,
    };
    if ($('set-keep-archived')) $('set-keep-archived').checked = state.globalPrivacy.keepArchivedUnmuted;
    if ($('set-archive-noncontacts')) $('set-archive-noncontacts').checked = state.globalPrivacy.archiveAndMuteNewNoncontactPeers;
  }
}

async function updateGlobalPrivacy(patch) {
  const r = await window.tg.globalPrivacySet(patch);
  if (!r || !r.ok) {
    loadGlobalPrivacySettings();
    return toast('Could not update Telegram privacy setting: ' + ((r && r.error) || 'Error'), 'error');
  }
  state.globalPrivacy = {
    keepArchivedUnmuted: !!r.keepArchivedUnmuted,
    archiveAndMuteNewNoncontactPeers: !!r.archiveAndMuteNewNoncontactPeers,
  };
  toast('Telegram privacy setting saved', 'success');
}

if ($('set-keep-archived')) {
  $('set-keep-archived').addEventListener('change', (e) => updateGlobalPrivacy({ keepArchivedUnmuted: e.target.checked }));
}
if ($('set-archive-noncontacts')) {
  $('set-archive-noncontacts').addEventListener('change', (e) => updateGlobalPrivacy({ archiveAndMuteNewNoncontactPeers: e.target.checked }));
}

function setSettingsCategory(cat = 'all') {
  state.settingsCat = cat || 'all';
  for (const btn of document.querySelectorAll('#settings-nav .set-nav-btn')) {
    btn.classList.toggle('active', btn.dataset.cat === state.settingsCat);
  }
  filterSettingsView();
  if ($('settings-scroll')) $('settings-scroll').scrollTop = 0;
}

function filterSettingsView() {
  const q = $('settings-search') ? $('settings-search').value.trim().toLowerCase() : '';
  const cat = state.settingsCat || 'all';
  const prof = document.querySelector('#settings-scroll .set-profile-card');
  if (prof) {
    prof.classList.toggle('hidden', !!q || (cat !== 'all' && cat !== 'account'));
  }
  document.querySelectorAll('#settings-scroll .set-group').forEach((g) => {
    if (q) {
      const hay = ((g.dataset.search || '') + ' ' + g.textContent).toLowerCase();
      g.classList.toggle('hidden', !hay.includes(q));
    } else {
      g.classList.toggle('hidden', cat !== 'all' && g.dataset.cat !== cat);
    }
  });
}

async function openSettingsModal() {
  closePopups();
  $('settings-search').value = '';
  setSettingsCategory('all');
  applyClientSettings(state.settings);
  if ($('sensitive-toggle') && $('set-sensitive')) {
    $('set-sensitive').checked = $('sensitive-toggle').checked;
    $('set-sensitive').disabled = $('sensitive-toggle').disabled;
  }
  if (state.me) {
    $('set-me-name').textContent = state.me.name || 'My Account';
    $('set-me-sub').textContent = [state.me.phone ? '+' + state.me.phone : '', state.me.username ? '@' + state.me.username : '']
      .filter(Boolean).join(' \u00B7 ');
    const slot = $('set-avatar-slot');
    slot.textContent = '';
    slot.append(makeAccountAvatar(state.me, false));
  }
  $('settings-modal').classList.remove('hidden');
  renderSettingsAccounts();
  refreshUpdateInfo();
  refreshMobileSyncUI();
  loadContentSettings();
  loadGlobalPrivacySettings();
  const pr = await window.tg.profile({ userId: 'me' });
  if (pr && pr.ok && pr.profile) {
    $('set-first').value = pr.profile.firstName || '';
    $('set-last').value = pr.profile.lastName || '';
    $('set-about').value = pr.profile.about || '';
  }
}

if ($('settings-btn')) $('settings-btn').addEventListener('click', openSettingsModal);
if ($('settings-quick-btn')) $('settings-quick-btn').addEventListener('click', openSettingsModal);
if ($('settings-close')) $('settings-close').addEventListener('click', () => $('settings-modal').classList.add('hidden'));
if ($('settings-modal')) {
  $('settings-modal').addEventListener('click', (e) => {
    if (e.target === $('settings-modal')) $('settings-modal').classList.add('hidden');
  });
}
if ($('settings-search')) {
  $('settings-search').addEventListener('input', filterSettingsView);
}
if ($('settings-nav')) {
  $('settings-nav').addEventListener('click', (e) => {
    const btn = e.target.closest('.set-nav-btn');
    if (!btn || !btn.dataset.cat) return;
    if ($('settings-search')) $('settings-search').value = '';
    setSettingsCategory(btn.dataset.cat);
  });
}
async function setAccentPreset(accent) {
  const saved = await window.tg.setSettings({ accent });
  applyClientSettings(saved);
}
if ($('tb-swatches')) {
  $('tb-swatches').addEventListener('click', (e) => {
    const sw = e.target.closest('.tb-swatch');
    if (sw && sw.dataset.accent) setAccentPreset(sw.dataset.accent);
  });
}
if ($('set-accent-pills')) {
  $('set-accent-pills').addEventListener('click', (e) => {
    const pill = e.target.closest('.accent-pill');
    if (pill && pill.dataset.accent) setAccentPreset(pill.dataset.accent);
  });
}
if ($('set-bubble-shape')) {
  $('set-bubble-shape').addEventListener('change', async (e) => {
    const saved = await window.tg.setSettings({ bubbleShape: e.target.value });
    applyClientSettings(saved);
  });
}
if ($('set-density')) {
  $('set-density').addEventListener('change', async (e) => {
    const saved = await window.tg.setSettings({ density: e.target.value });
    applyClientSettings(saved);
  });
}
if ($('set-wallpaper')) {
  $('set-wallpaper').addEventListener('change', async (e) => {
    const saved = await window.tg.setSettings({ wallpaper: e.target.value });
    applyClientSettings(saved);
  });
}
if ($('set-open-qr')) {
  $('set-open-qr').addEventListener('click', () => {
    $('settings-modal').classList.add('hidden');
    openProfile({ userId: 'me', seed: { id: (state.me && state.me.id) || 'me', title: (state.me && state.me.name) || 'My Profile', avatar: state.me && state.me.avatar, type: 'user' } });
  });
}
if ($('set-save-profile')) {
  $('set-save-profile').addEventListener('click', async () => {
    const firstName = $('set-first').value.trim();
    const lastName = $('set-last').value.trim();
    const about = $('set-about').value.trim();
    if (!firstName) return toast('First name cannot be empty', 'error');
    const r = await window.tg.updateProfile({ firstName, lastName, about });
    if (!r.ok) return toast('Failed to update profile: ' + r.error, 'error');
    if (state.me) state.me.name = r.name;
    $('me-name').textContent = r.name;
    $('set-me-name').textContent = r.name;
    toast('Profile updated', 'success');
  });
}
if ($('set-add-account')) {
  $('set-add-account').addEventListener('click', () => {
    $('settings-modal').classList.add('hidden');
    openAddAccount();
  });
}
if ($('set-manage-accounts')) {
  $('set-manage-accounts').addEventListener('click', () => {
    $('settings-modal').classList.add('hidden');
    openAccountsModal();
  });
}

const bindSettingCheck = (id, key, reloadChat = false) => {
  const node = $(id);
  if (!node) return;
  node.addEventListener('change', async (e) => {
    const val = !!e.target.checked;
    const saved = await window.tg.setSettings({ [key]: val });
    applyClientSettings(saved);
    if (reloadChat && state.active) renderMessages(state.msgs, true);
  });
};
bindSettingCheck('set-notifs', 'notifications');
if ($('set-notifs')) {
  $('set-notifs').addEventListener('change', (e) => {
    if (e.target.checked && window.__tgkidMobileNotify) {
      window.__tgkidMobileNotify.requestPermission();
    }
  });
}
bindSettingCheck('set-notif-sound', 'notifSound');
bindSettingCheck('set-stream-videos', 'streamVideos', true);
bindSettingCheck('set-autoplay-gifs', 'autoplayGifs', true);
bindSettingCheck('set-autoplay-stickers', 'autoplayStickers', true);
bindSettingCheck('set-reduce-motion', 'reduceMotion');
bindSettingCheck('set-compact-sidebar', 'compactSidebar');

if ($('set-receipts')) $('set-receipts').addEventListener('change', (e) => setReceiptsEnabled(e.target.checked));
if ($('set-sensitive')) $('set-sensitive').addEventListener('change', (e) => setSensitiveEnabled(e.target.checked));
if ($('set-theme-toggle')) {
  $('set-theme-toggle').addEventListener('click', () => {
    setTheme(document.body.classList.contains('dark') ? 'light' : 'dark');
    syncSettingsThemeBtn();
  });
}
if ($('set-scale')) {
  $('set-scale').addEventListener('input', (e) => {
    $('set-scale-val').textContent = e.target.value + '%';
  });
  $('set-scale').addEventListener('change', async (e) => {
    const saved = await window.tg.setSettings({ uiScale: Number(e.target.value) || 100 });
    applyClientSettings(saved);
  });
}
if ($('set-lang')) {
  $('set-lang').addEventListener('change', (e) => setTranslateLang(e.target.value));
}
if ($('set-open-archived')) {
  $('set-open-archived').addEventListener('click', () => {
    $('settings-modal').classList.add('hidden');
    setViewingArchived(true);
  });
}
if ($('set-open-vault')) {
  $('set-open-vault').addEventListener('click', () => {
    $('settings-modal').classList.add('hidden');
    openVaultModal('deleted');
  });
}
if ($('set-refresh-stories')) {
  $('set-refresh-stories').addEventListener('click', () => {
    $('settings-modal').classList.add('hidden');
    toast('Refreshing stories...');
    loadStories();
  });
}
if ($('set-open-premium')) {
  $('set-open-premium').addEventListener('click', () => {
    $('settings-modal').classList.add('hidden');
    $('prem-lang').value = state.translateLang;
    $('premium-modal').classList.remove('hidden');
  });
}
if ($('set-open-shortcuts')) {
  $('set-open-shortcuts').addEventListener('click', () => {
    $('settings-modal').classList.add('hidden');
    openShortcutsModal();
  });
}
if ($('set-clear-cache')) {
  $('set-clear-cache').addEventListener('click', async () => {
    photoCache.clear();
    avatarCache.clear();
    avatarResolved.clear();
    await window.tg.clearCache();
    toast('Media & thumbnail cache cleared', 'success');
  });
}
if ($('set-export-all')) {
  $('set-export-all').addEventListener('click', () => exportArchive('all'));
}

// ---------- In-App Updater (no uninstall required) ----------
function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  return (v / (1024 * 1024)).toFixed(1) + ' MB';
}

function setUpdateStatus(text, tone = '') {
  const box = $('upd-status-box');
  if (!box) return;
  box.textContent = text;
  box.className = 'upd-status-box small' + (tone === 'ok' ? ' ok' : tone === 'err' ? ' err' : ' muted');
}

function syncUpdateButtons() {
  const dlBtn = $('upd-download-btn');
  const instBtn = $('upd-install-btn');
  if (!dlBtn || !instBtn) return;
  const lat = state.update.latest;
  const dl = state.update.downloaded;
  const readyToInstall = !!(dl && dl.path && (!lat || !lat.version || dl.version === lat.version || dl.version === 'local'));
  dlBtn.classList.toggle('hidden', !(lat && lat.status === 'available' && !readyToInstall));
  dlBtn.disabled = !!state.update.downloading;
  instBtn.classList.toggle('hidden', !readyToInstall);
  if (readyToInstall && dl) {
    instBtn.title = `Upgrade in place using ${dl.path}`;
  }
}

async function refreshUpdateInfo() {
  const info = await window.tg.updateInfo();
  if (!info || !info.ok) return null;
  state.update.info = info;
  if (info.downloaded) state.update.downloaded = info.downloaded;
  if ($('upd-current-ver')) $('upd-current-ver').textContent = 'v' + info.version;
  if ($('upd-install-mode')) {
    const modeLabel = info.installMode === 'portable' ? 'Portable EXE' : info.installMode === 'installed' ? 'Installed' : 'Dev Mode';
    $('upd-install-mode').textContent = modeLabel;
  }
  if ($('menu-update-badge') && !(state.update.latest && state.update.latest.status === 'available')) {
    $('menu-update-badge').textContent = 'v' + info.version;
    $('menu-update-badge').classList.remove('accent');
  }
  if ($('set-update-url') && !$('set-update-url').value && info.updateFeedUrl) {
    $('set-update-url').value = info.updateFeedUrl;
  }
  if ($('set-auto-updates')) $('set-auto-updates').checked = !!info.autoCheckUpdates;
  syncUpdateButtons();
  return info;
}

async function checkForUpdates({ quiet = false } = {}) {
  if (state.update.checking) return;
  state.update.checking = true;
  if ($('upd-check-btn')) $('upd-check-btn').disabled = true;
  try {
    const urlInput = $('set-update-url') ? $('set-update-url').value.trim() : (state.settings.updateFeedUrl || '');
    if ($('set-update-url') && urlInput !== (state.settings.updateFeedUrl || '')) {
      const saved = await window.tg.setSettings({ updateFeedUrl: urlInput });
      applyClientSettings(saved);
    }
    if (!quiet) setUpdateStatus('Checking for updates...');
    const r = await window.tg.updateCheck({ feedUrl: urlInput });
    if (!r || !r.ok) {
      if (!quiet) setUpdateStatus('Update check failed: ' + ((r && r.error) || 'Error'), 'err');
      return;
    }
    state.update.latest = r;
    if (r.status === 'no-feed') {
      if (!quiet) setUpdateStatus(r.message);
    } else if (r.status === 'available') {
      const msg = `New update available: v${r.version} (current v${r.currentVersion})${r.size ? ' · ' + fmtBytes(r.size) : ''}${r.notes ? '\n\n' + r.notes.slice(0, 400) : ''}`;
      setUpdateStatus(msg, 'ok');
      if ($('menu-update-badge')) {
        $('menu-update-badge').textContent = 'v' + r.version + ' NEW';
        $('menu-update-badge').classList.add('accent');
      }
      if (quiet) toast(`Update v${r.version} available — open Menu > App Updates to install`, 'success');
    } else {
      setUpdateStatus(`You are up to date (v${r.currentVersion}).`, 'ok');
    }
    syncUpdateButtons();
  } finally {
    state.update.checking = false;
    if ($('upd-check-btn')) $('upd-check-btn').disabled = false;
  }
}

async function downloadAvailableUpdate() {
  const lat = state.update.latest;
  if (!lat || !lat.downloadUrl || state.update.downloading) return;
  state.update.downloading = true;
  syncUpdateButtons();
  $('upd-progress-wrap').classList.remove('hidden');
  $('upd-bar').style.width = '0%';
  $('upd-progress-text').textContent = 'Starting download...';
  setUpdateStatus(`Downloading TG-KID v${lat.version}...`);
  try {
    const r = await window.tg.updateDownload({
      url: lat.downloadUrl,
      fileName: lat.fileName,
      version: lat.version,
      sha512: lat.sha512,
      sha256: lat.sha256,
    });
    if (!r || !r.ok) {
      $('upd-progress-wrap').classList.add('hidden');
      setUpdateStatus('Download failed: ' + ((r && r.error) || 'Error'), 'err');
      return toast('Update download failed: ' + ((r && r.error) || 'Error'), 'error');
    }
    state.update.downloaded = r;
    $('upd-bar').style.width = '100%';
    $('upd-progress-text').textContent = `Downloaded ${fmtBytes(r.size)} — ready to install`;
    setUpdateStatus(`Update v${r.version} is ready (${fmtBytes(r.size)}). Click "Install & Restart" to upgrade without uninstalling.`, 'ok');
    toast(`Update v${r.version} ready to install`, 'success');
  } finally {
    state.update.downloading = false;
    syncUpdateButtons();
  }
}

async function applyDownloadedUpdate() {
  const dl = state.update.downloaded;
  if (!dl || !dl.path) return;
  setUpdateStatus('Applying update in place and restarting TG-KID...', 'ok');
  if ($('upd-install-btn')) $('upd-install-btn').disabled = true;
  const r = await window.tg.updateInstall({ filePath: dl.path, silent: true });
  if (!r || !r.ok) {
    if ($('upd-install-btn')) $('upd-install-btn').disabled = false;
    setUpdateStatus('Install failed: ' + ((r && r.error) || 'Error'), 'err');
    return toast('Could not launch update: ' + ((r && r.error) || 'Error'), 'error');
  }
  toast('Updating TG-KID and restarting...', 'success');
}

window.tg.onUpdateProgress((p) => {
  if (!p) return;
  const pct = Number(p.percent) || 0;
  if ($('upd-bar')) $('upd-bar').style.width = pct + '%';
  if ($('upd-progress-text')) {
    $('upd-progress-text').textContent = p.total
      ? `${pct}% (${fmtBytes(p.downloaded)} / ${fmtBytes(p.total)})`
      : `Downloaded ${fmtBytes(p.downloaded)}`;
  }
});

bindSettingCheck('set-auto-updates', 'autoCheckUpdates');
if ($('set-update-url')) {
  $('set-update-url').addEventListener('change', async (e) => {
    const saved = await window.tg.setSettings({ updateFeedUrl: e.target.value.trim() });
    applyClientSettings(saved);
  });
}
if ($('upd-check-btn')) $('upd-check-btn').addEventListener('click', () => checkForUpdates({ quiet: false }));
if ($('upd-download-btn')) $('upd-download-btn').addEventListener('click', downloadAvailableUpdate);
if ($('upd-install-btn')) $('upd-install-btn').addEventListener('click', applyDownloadedUpdate);
if ($('upd-pick-file-btn')) {
  $('upd-pick-file-btn').addEventListener('click', async () => {
    const r = await window.tg.updatePickFile();
    if (!r || r.canceled) return;
    if (!r.ok) return toast(r.error || 'Could not select update file', 'error');
    state.update.downloaded = r;
    setUpdateStatus(`Selected update file: ${r.name} (${fmtBytes(r.size)}). Click "Install & Restart" to upgrade without uninstalling.`, 'ok');
    syncUpdateButtons();
  });
}
if ($('menu-update-btn')) {
  $('menu-update-btn').addEventListener('click', async () => {
    await openSettingsModal();
    setSettingsCategory('updates');
    const info = await refreshUpdateInfo();
    refreshMobileSyncUI();
    if (info && info.updateFeedUrl) checkForUpdates({ quiet: false });
  });
}

async function refreshMobileSyncUI() {
  if (!window.tg.mobileSyncInfo) return;
  const r = await window.tg.mobileSyncInfo();
  if (!r || !r.ok) return;
  if ($('msync-enable')) $('msync-enable').checked = !!r.enabled;
  if ($('msync-details')) $('msync-details').classList.toggle('hidden', !r.enabled);
  if ($('msync-url')) $('msync-url').value = r.primaryUrl || '';
  if ($('msync-token')) $('msync-token').value = r.token || '';
  if ($('msync-qr')) {
    if (r.qrDataUrl) {
      $('msync-qr').src = r.qrDataUrl;
      $('msync-qr').classList.remove('hidden');
    } else {
      $('msync-qr').classList.add('hidden');
    }
  }
  if ($('msync-meta')) {
    $('msync-meta').textContent = `Live OTA Build: ${r.buildHash || ''} · Paired active mobile streams: ${r.connectedClients || 0}`;
  }
}

if ($('msync-enable')) {
  $('msync-enable').addEventListener('change', async (e) => {
    const r = await window.tg.mobileSyncToggle({ enabled: e.target.checked });
    if (!r || !r.ok) {
      e.target.checked = !e.target.checked;
      return toast('Mobile Sync failed: ' + ((r && r.error) || 'Error'), 'error');
    }
    await refreshMobileSyncUI();
    toast(r.enabled ? `Mobile Sync & OTA live at ${r.primaryUrl}` : 'Mobile Sync disabled', 'success');
  });
}
if ($('msync-copy-url')) {
  $('msync-copy-url').addEventListener('click', () => {
    if ($('msync-url') && $('msync-url').value) {
      navigator.clipboard.writeText($('msync-url').value).then(() => toast('Desktop Sync URL copied', 'success')).catch(() => {});
    }
  });
}
if ($('msync-rotate')) {
  $('msync-rotate').addEventListener('click', async () => {
    const r = await window.tg.mobileSyncToggle({ rotateToken: true });
    if (r && r.ok) {
      await refreshMobileSyncUI();
      toast('Mobile Sync pairing token rotated', 'success');
    }
  });
}

function openDownloadModal(chat) {
  const target = chat || state.active;
  if (!target) return toast('Select a chat first');
  closePopups();
  state.downloadChat = target;
  state.downloading = false;
  $('dl-chat-name').textContent = `Chat: ${target.title}`;
  $('dl-progress-wrap').classList.add('hidden');
  $('dl-bar').style.width = '0%';
  $('dl-status').textContent = '';
  $('dl-start').disabled = false;
  $('dl-cancel').classList.add('hidden');
  $('download-modal').classList.remove('hidden');
}

if ($('chat-download-btn')) {
  $('chat-download-btn').addEventListener('click', () => openDownloadModal(state.active));
}
if ($('dl-close')) {
  $('dl-close').addEventListener('click', () => {
    if (state.downloading) window.tg.downloadCancel();
    $('download-modal').classList.add('hidden');
  });
}
if ($('dl-cancel')) {
  $('dl-cancel').addEventListener('click', async () => {
    await window.tg.downloadCancel();
    $('dl-status').textContent = 'Stopping...';
  });
}
if ($('dl-start')) {
  $('dl-start').addEventListener('click', async () => {
    const c = state.downloadChat;
    if (!c || state.downloading) return;
    state.downloading = true;
    $('dl-start').disabled = true;
    $('dl-cancel').classList.remove('hidden');
    $('dl-progress-wrap').classList.remove('hidden');
    $('dl-bar').style.width = '0%';
    $('dl-status').textContent = 'Scanning chat media...';
    const r = await window.tg.downloadChatMedia({
      chatId: c.id,
      kind: $('dl-kind').value,
      limit: Number($('dl-limit').value) || 100,
    });
    state.downloading = false;
    $('dl-start').disabled = false;
    $('dl-cancel').classList.add('hidden');
    if (!r.ok) {
      $('dl-status').textContent = 'Error: ' + r.error;
      return toast('Download failed: ' + r.error, 'error');
    }
    if (r.canceled && !r.done) {
      $('dl-progress-wrap').classList.add('hidden');
      return;
    }
    if (!r.total) {
      $('dl-status').textContent = 'No matching media found in recent messages.';
      return toast('No matching media found');
    }
    $('dl-bar').style.width = '100%';
    const summary = `Saved ${r.saved}, skipped ${r.skipped}${r.failed ? `, failed ${r.failed}` : ''} (${r.done}/${r.total})`;
    $('dl-status').textContent = summary + (r.lastError ? ` · Last error: ${r.lastError}` : '');
    toast(summary, r.failed && !r.saved ? 'error' : 'success');
  });
}
window.tg.onDownloadProgress(({ accountId, chatId, done, total, saved, skipped, failed, name }) => {
  if (accountId && accountId !== state.activeAccountId) return;
  if (!state.downloadChat || state.downloadChat.id !== chatId) return;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  $('dl-bar').style.width = pct + '%';
  $('dl-status').textContent = `${done}/${total} (${pct}%) · Saved ${saved}, skipped ${skipped}${failed ? `, failed ${failed}` : ''} · ${name}`;
});

$('receipts').addEventListener('change', (e) => setReceiptsEnabled(e.target.checked));
if ($('stealth-pill')) {
  $('stealth-pill').addEventListener('click', () => setReceiptsEnabled(!state.receipts));
}
$('refresh').addEventListener('click', () => { closePopups(); loadChats(); loadFolders(); loadStories(); });
$('logout').addEventListener('click', () => {
  closePopups();
  const cur = state.accounts.find((a) => a.id === state.activeAccountId) || state.me;
  if (cur) removeAccount(cur);
});

// ---------- deleted & edited log ----------
const arch = { kind: 'deleted', items: [] };

async function loadArchive() {
  const r = await window.tg.archiveList({ kind: arch.kind });
  arch.items = r.ok ? r.items : [];
  renderArchive();
}

function renderArchive() {
  const q = $('archive-search').value.toLowerCase();
  const list = $('archive-list');
  list.textContent = '';
  const items = arch.items.filter((m) =>
    !q || (m.text || '').toLowerCase().includes(q) || (m.chatTitle || '').toLowerCase().includes(q) || (m.sender || '').toLowerCase().includes(q)
  );
  $('archive-count').textContent = items.length + (arch.kind === 'deleted' ? ' deleted' : ' edited') + ' message(s) on this account';
  if (!items.length) {
    const emptyText = arch.kind === 'deleted'
      ? 'No deleted messages saved on this account yet. Messages are captured as you open chats or while the account is live in the background.'
      : 'No edited messages saved on this account yet.';
    list.append(stateMsg('clock-rotate-left', emptyText));
    return;
  }
  for (const m of items) {
    const d = el('div', 'arch-item ' + arch.kind);
    const ah = el('div', 'ah');
    ah.append(
      ico(arch.kind === 'edited' ? 'pen' : 'trash-can', arch.kind === 'deleted' ? 'danger' : ''),
      el('span', 'grow', m.chatTitle + (m.sender ? ' \u00B7 ' + m.sender : ''))
    );
    const at = el('div', 'at');
    if (m.media && m.media.type) at.append(ico(MEDIA_ICON[m.media.type] || 'file-lines'));
    at.append(el('span', '', previewText(m)));
    d.append(ah, at);
    (arch.kind === 'edited' ? m.prev || [] : []).forEach((p) => {
      const pv = el('div', 'prev');
      pv.append(ico('clock-rotate-left'), el('span', '', 'Earlier: ' + p));
      d.append(pv);
    });
    const am = el('div', 'am');
    am.append(
      ico('clock'),
      el('span', '', 'Sent ' + new Date(m.date).toLocaleString() + (m.deleted && m.deletedAt ? ' \u00B7 Deleted ' + new Date(m.deletedAt).toLocaleString() : ''))
    );
    d.append(am);
    d.addEventListener('click', async () => {
      const c = state.chats.find((x) => x.id === m.chatId);
      if (!c) return toast('Chat is not in your chat list');
      $('archive').classList.add('hidden');
      await openChat(c);
      scrollToMessage(m.id);
    });
    list.append(d);
  }
}

function setArchiveTab(kind) {
  arch.kind = kind;
  $('tab-deleted').classList.toggle('active', kind === 'deleted');
  $('tab-edited').classList.toggle('active', kind === 'edited');
  loadArchive();
}

function openVaultModal(tab = 'deleted') {
  closePopups();
  $('archive-search').value = '';
  $('archive').classList.remove('hidden');
  setArchiveTab(tab);
}

if ($('menu-archived-btn')) {
  $('menu-archived-btn').addEventListener('click', () => {
    closePopups();
    setViewingArchived(true);
  });
}
$('archive-btn').addEventListener('click', () => openVaultModal('deleted'));
if ($('vault-quick-btn')) $('vault-quick-btn').addEventListener('click', () => openVaultModal('deleted'));
$('tab-deleted').addEventListener('click', () => setArchiveTab('deleted'));
$('tab-edited').addEventListener('click', () => setArchiveTab('edited'));
$('archive-search').addEventListener('input', renderArchive);
$('archive-close').addEventListener('click', () => $('archive').classList.add('hidden'));
async function exportArchive(kind) {
  const r = await window.tg.archiveExport({ kind });
  if (!r.ok) toast('Export failed: ' + r.error);
  else if (!r.canceled) toast('Exported ' + r.count + ' message(s)');
}
$('archive-export').addEventListener('click', () => exportArchive(arch.kind));
$('archive-export-all').addEventListener('click', () => exportArchive('all'));
window.tg.onDeleted(({ accountId }) => {
  if (accountId && accountId !== state.activeAccountId) return;
  if (!$('archive').classList.contains('hidden')) loadArchive();
});

// ---------- Stories Strip & In-App Story Viewer (View + React) ----------
const STORY_QUICK_REACTIONS = ['\u2764\uFE0F', '\uD83D\uDD25', '\uD83D\uDC4D', '\uD83C\uDF89', '\uD83D\uDE02', '\uD83D\uDE2E', '\uD83D\uDE22', '\uD83D\uDE4F'];
const storyViewer = {
  peer: null,
  stories: [],
  maxReadId: 0,
  index: 0,
  reqSeq: 0,
  photoTimer: null,
  expandedReactions: false,
  viewersFilter: 'reactions',
  viewersQuery: '',
  viewersNextOffset: '',
  viewersReqSeq: 0,
  viewersSearchTimer: null,
};

async function loadStories() {
  const reqAcc = state.activeAccountId;
  const r = await window.tg.storiesList();
  if (state.activeAccountId !== reqAcc) return;
  if (!r || !r.ok) {
    state.stories = [];
    renderStoriesStrip();
    return;
  }
  state.stories = r.peers || [];
  renderStoriesStrip();
  renderChats();
}

function renderStoriesStrip() {
  const strip = $('stories-strip');
  const rail = $('stories-rail');
  if (!strip || !rail) return;
  rail.textContent = '';
  if (!state.stories.length) {
    strip.classList.add('hidden');
    return;
  }
  strip.classList.toggle('hidden', state.viewingArchived);
  const unreadPeers = state.stories.filter((p) => p.unreadCount > 0).length;
  $('stories-count').textContent = unreadPeers
    ? `${unreadPeers} new`
    : `${state.stories.length} active`;

  for (const p of state.stories) {
    const card = el('button', 'story-card' + (p.unreadCount > 0 ? ' unread' : ' seen'));
    card.type = 'button';
    card.title = `${p.title} (${p.totalCount} ${p.totalCount === 1 ? 'story' : 'stories'})`;
    const ring = el('div', 'story-ring');
    const av = makeAvatar({ id: p.id, title: p.title }, true);
    ring.append(av);
    if (p.totalCount > 1) ring.append(el('span', 'story-badge', String(p.totalCount)));
    const name = el('span', 'story-name', p.isSelf ? 'Your Story' : p.title);
    card.append(ring, name);
    card.addEventListener('click', () => openStoryViewer({ peerId: p.id }));
    rail.append(card);
  }
}

if ($('stories-refresh-btn')) {
  $('stories-refresh-btn').addEventListener('click', () => {
    toast('Refreshing stories...');
    loadStories();
  });
}

function clearStoryTimer() {
  if (storyViewer.photoTimer) {
    clearTimeout(storyViewer.photoTimer);
    storyViewer.photoTimer = null;
  }
}

function closeStoryViewer() {
  clearStoryTimer();
  storyViewer.reqSeq++;
  storyViewer.viewersReqSeq++;
  closeStoryViewers(false);
  const modal = $('story-viewer');
  if (modal) modal.classList.add('hidden');
  const stage = $('sv-stage');
  if (stage) stage.textContent = '';
}

async function openStoryViewer({ peerId, pinned = false }) {
  closePopups();
  clearStoryTimer();
  const seq = ++storyViewer.reqSeq;
  const reqAcc = state.activeAccountId;
  const modal = $('story-viewer');
  modal.classList.remove('hidden');

  storyViewer.peer = { id: String(peerId), title: 'Loading...' };
  storyViewer.stories = [];
  storyViewer.index = 0;
  storyViewer.expandedReactions = false;

  $('sv-title').textContent = 'Loading stories...';
  $('sv-sub').textContent = '';
  $('sv-prem').classList.add('hidden');
  $('sv-mark-seen').classList.add('hidden');
  $('sv-viewers-btn').classList.add('hidden');
  closeStoryViewers(false);
  $('sv-caption').classList.add('hidden');
  $('sv-meta').textContent = '';
  $('sv-progress').textContent = '';
  $('sv-react-bar').textContent = '';
  $('sv-avatar-slot').textContent = '';
  $('sv-stage').textContent = '';
  $('sv-stage').append(stateMsg('spinner', 'Loading stories...', 'fa-spin'));

  const r = await window.tg.storiesPeer({ peerId, pinned });
  if (seq !== storyViewer.reqSeq || state.activeAccountId !== reqAcc || modal.classList.contains('hidden')) return;
  if (!r || !r.ok || !r.stories || !r.stories.length) {
    $('sv-title').textContent = (r && r.peer && r.peer.title) || 'Stories';
    $('sv-stage').textContent = '';
    $('sv-stage').append(stateMsg('circle-play', (r && !r.ok) ? r.error : 'No active or pinned stories available'));
    return;
  }

  storyViewer.peer = r.peer;
  storyViewer.stories = r.stories;
  storyViewer.maxReadId = r.maxReadId || 0;
  const firstUnread = r.stories.findIndex((s) => s.id > storyViewer.maxReadId);
  storyViewer.index = firstUnread >= 0 ? firstUnread : 0;

  $('sv-avatar-slot').textContent = '';
  $('sv-avatar-slot').append(makeAvatar(r.peer, true));
  $('sv-title').textContent = r.peer.isSelf ? 'My Stories' : r.peer.title;
  $('sv-prem').classList.toggle('hidden', !r.peer.premium);

  showStoryAt(storyViewer.index);
}

function renderStoryProgress() {
  const bar = $('sv-progress');
  bar.textContent = '';
  storyViewer.stories.forEach((_, idx) => {
    const seg = el('div', 'sv-seg' + (idx < storyViewer.index ? ' done' : idx === storyViewer.index ? ' active' : ''));
    seg.addEventListener('click', () => showStoryAt(idx));
    bar.append(seg);
  });
}

async function renderStoryReactBar(story) {
  const bar = $('sv-react-bar');
  bar.textContent = '';
  if (storyViewer.peer && storyViewer.peer.isSelf) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const activeKey = story.sentReaction && story.sentReaction.key;

  const mkBtn = (emoji, key, isPrem = false, customId = '') => {
    const b = el('button', 'sv-react-btn' + (activeKey === key ? ' active' : '') + (isPrem ? ' prem' : ''));
    b.type = 'button';
    if (customId) {
      b.append(makeInlineCustomEmoji(customId, emoji || '\u2B50'));
    } else {
      b.textContent = emoji;
    }
    b.title = activeKey === key ? 'Remove reaction' : `React with ${emoji}`;
    b.addEventListener('click', () => reactToStory(story, activeKey === key ? '' : key, emoji));
    return b;
  };

  if (!storyViewer.expandedReactions) {
    for (const em of STORY_QUICK_REACTIONS) {
      bar.append(mkBtn(em, em));
    }
    if (story.sentReaction && !STORY_QUICK_REACTIONS.includes(story.sentReaction.key)) {
      const sr = story.sentReaction;
      bar.append(mkBtn(sr.emoji, sr.key, sr.custom, sr.custom && sr.key.startsWith('doc:') ? sr.key.slice(4) : ''));
    }
    const more = el('button', 'sv-react-more');
    more.type = 'button';
    more.title = 'More reactions';
    more.append(ico('plus'));
    more.addEventListener('click', async () => {
      storyViewer.expandedReactions = true;
      await renderStoryReactBar(story);
    });
    bar.append(more);
  } else {
    const all = await ensureReactions();
    const listWrap = el('div', 'sv-react-expanded');
    if (state.me && state.me.premium) {
      const recentCustom = loadRecentEmojis().filter((x) => x && x.custom && x.id).slice(0, 8);
      for (const rc of recentCustom) {
        listWrap.append(mkBtn(rc.alt || '\u2B50', 'doc:' + rc.id, true, rc.id));
      }
    }
    for (const rx of all.slice(0, 24)) {
      listWrap.append(mkBtn(rx.emoji, rx.emoji, rx.premium));
    }
    const collapse = el('button', 'sv-react-more');
    collapse.type = 'button';
    collapse.title = 'Compact reactions';
    collapse.append(ico('chevron-up'));
    collapse.addEventListener('click', () => {
      storyViewer.expandedReactions = false;
      renderStoryReactBar(story);
    });
    bar.append(listWrap, collapse);
  }
}

async function reactToStory(story, key, labelEmoji) {
  const peer = storyViewer.peer;
  if (!peer) return;
  const r = await window.tg.storyReact({ peerId: peer.id, storyId: story.id, key });
  if (!r.ok) return toast('Story reaction failed: ' + r.error, 'error');
  story.sentReaction = r.sentReaction;
  renderStoryReactBar(story);
  renderStoryMeta(story);
  toast(key ? `Reacted ${labelEmoji || key} to story` : 'Removed story reaction', 'success');
}

function canSeeStoryViewers(story, peer = storyViewer.peer) {
  return !!(story && ((peer && peer.isSelf) || story.out || story.hasViewers));
}

function renderStoryViewersButton(story) {
  const btn = $('sv-viewers-btn');
  const avs = $('sv-viewers-avs');
  const lbl = $('sv-viewers-label');
  if (!btn || !avs || !lbl) return;
  avs.textContent = '';
  if (!canSeeStoryViewers(story)) {
    btn.classList.add('hidden');
    return;
  }
  btn.classList.remove('hidden');
  const recent = Array.isArray(story.recentViewers) ? story.recentViewers.slice(0, 3) : [];
  for (const rv of recent) {
    avs.append(makeAvatar({ id: rv.id, title: rv.title || '?' }, true));
  }
  const n = story.viewsCount || 0;
  lbl.textContent = n > 0 ? `${n.toLocaleString()} ${n === 1 ? 'viewer' : 'viewers'}` : 'No views yet';
}

function closeStoryViewers(resume = true) {
  if (storyViewer.viewersSearchTimer) {
    clearTimeout(storyViewer.viewersSearchTimer);
    storyViewer.viewersSearchTimer = null;
  }
  const panel = $('sv-viewers-panel');
  if (panel) panel.classList.add('hidden');
  if (!resume || $('story-viewer').classList.contains('hidden')) return;
  const seq = storyViewer.reqSeq;
  const vid = $('sv-stage').querySelector('video');
  if (vid) {
    if (vid.paused) vid.play().catch(() => {});
    return;
  }
  if ($('sv-stage').querySelector('img')) {
    clearStoryTimer();
    storyViewer.photoTimer = setTimeout(() => {
      if (seq === storyViewer.reqSeq) showStoryAt(storyViewer.index + 1);
    }, 7000);
  }
}

function updateViewerFilterChips() {
  const wrap = $('sv-v-filters');
  if (!wrap) return;
  for (const chip of wrap.querySelectorAll('.sv-v-chip')) {
    chip.classList.toggle('active', chip.dataset.filter === storyViewer.viewersFilter);
  }
}

function openStoryViewers() {
  const story = storyViewer.stories[storyViewer.index];
  if (!canSeeStoryViewers(story)) return;
  clearStoryTimer();
  const vid = $('sv-stage').querySelector('video');
  if (vid && !vid.paused) vid.pause();

  storyViewer.viewersFilter = 'reactions';
  storyViewer.viewersQuery = '';
  storyViewer.viewersNextOffset = '';
  if ($('sv-v-search')) $('sv-v-search').value = '';
  updateViewerFilterChips();
  $('sv-viewers-panel').classList.remove('hidden');
  loadStoryViewers(false);
}

async function loadStoryViewers(append = false) {
  const panel = $('sv-viewers-panel');
  const story = storyViewer.stories[storyViewer.index];
  const peer = storyViewer.peer;
  if (!panel || panel.classList.contains('hidden') || !story || !peer) return;

  const vSeq = ++storyViewer.viewersReqSeq;
  const reqAcc = state.activeAccountId;
  const list = $('sv-v-list');
  const moreBtn = $('sv-v-more');
  if (!append) {
    list.textContent = '';
    list.append(stateMsg('spinner', 'Loading viewers...', 'fa-spin'));
    moreBtn.classList.add('hidden');
  } else {
    moreBtn.disabled = true;
    moreBtn.textContent = 'Loading...';
  }

  const f = storyViewer.viewersFilter;
  const r = await window.tg.storyViews({
    peerId: peer.id,
    storyId: story.id,
    offset: append ? storyViewer.viewersNextOffset : '',
    limit: 50,
    q: storyViewer.viewersQuery,
    justContacts: f === 'contacts',
    reactionsFirst: f === 'reactions' || f === 'contacts',
    forwardsFirst: f === 'forwards',
  });
  if (vSeq !== storyViewer.viewersReqSeq || state.activeAccountId !== reqAcc || panel.classList.contains('hidden')) return;

  moreBtn.disabled = false;
  moreBtn.textContent = 'Load more viewers';
  if (!r || !r.ok) {
    if (!append) {
      list.textContent = '';
      list.append(stateMsg('eye-slash', (r && r.error) || 'Viewer list unavailable'));
    } else {
      toast((r && r.error) || 'Failed to load more viewers', 'error');
    }
    return;
  }

  story.viewsCount = Math.max(story.viewsCount || 0, r.viewsCount || 0);
  story.forwardsCount = r.forwardsCount || 0;
  story.reactionsCount = r.reactionsCount || 0;
  renderStoryMeta(story);
  renderStoryViewersButton(story);

  const sumParts = [
    `${(r.viewsCount || 0).toLocaleString()} views`,
    `${(r.reactionsCount || 0).toLocaleString()} reactions`,
  ];
  if (r.forwardsCount > 0) sumParts.push(`${r.forwardsCount.toLocaleString()} forwards`);
  $('sv-v-summary').textContent = sumParts.join(' \u00B7 ');

  storyViewer.viewersNextOffset = r.nextOffset || '';
  moreBtn.classList.toggle('hidden', !storyViewer.viewersNextOffset);

  if (!append) list.textContent = '';
  const items = r.items || [];
  if (!append && !items.length) {
    if (storyViewer.viewersQuery) {
      list.append(stateMsg('magnifying-glass', 'No matching viewers'));
    } else if (f === 'contacts') {
      list.append(stateMsg('address-book', 'No contacts viewed this story yet'));
    } else if (f === 'forwards') {
      list.append(stateMsg('share', 'No public forwards or reposts yet'));
    } else if (!story.hasViewers && (r.viewsCount > 0 || story.viewsCount > 0)) {
      list.append(stateMsg('clock-rotate-left', 'Detailed viewer list expired or unavailable (Telegram retains full viewer history for 24h on free accounts)'));
    } else {
      list.append(stateMsg('eye-slash', 'No viewers recorded yet'));
    }
    return;
  }

  for (const item of items) {
    const row = el('button', 'sv-v-row');
    row.type = 'button';
    const targetId = item.userId || item.peerId || '';
    row.append(makeAvatar({ id: targetId, title: item.title }, true));

    const info = el('div', 'sv-v-info');
    const nameRow = el('div', 'sv-v-name');
    nameRow.append(el('span', '', item.title || 'Viewer'));
    if (item.premium) nameRow.append(makePremBadge());
    if (item.kind === 'repost') nameRow.append(el('span', 'badge', 'Repost'));
    else if (item.kind === 'forward') nameRow.append(el('span', 'badge', 'Forward'));

    const subParts = [];
    if (item.username) subParts.push('@' + item.username);
    if (item.date) subParts.push(new Date(item.date).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
    if (item.snippet) subParts.push(item.snippet);
    const sub = el('div', 'sv-v-sub', subParts.join(' \u00B7 ') || 'Viewed');
    info.append(nameRow, sub);
    row.append(info);

    if (item.reaction) {
      const rx = el('div', 'sv-v-react');
      if (item.reaction.custom && item.reaction.key && item.reaction.key.startsWith('doc:')) {
        rx.append(makeInlineCustomEmoji(item.reaction.key.slice(4), item.reaction.emoji || '\u2B50'));
      } else {
        rx.textContent = item.reaction.emoji;
      }
      row.append(rx);
    }

    if (targetId) {
      row.addEventListener('click', () => {
        closeStoryViewer();
        openProfile(item.userId
          ? { userId: item.userId, seed: { id: item.userId, title: item.title } }
          : { chatId: item.peerId, seed: { id: item.peerId, title: item.title } });
      });
    }
    list.append(row);
  }
}

function renderStoryMeta(story) {
  const parts = [];
  if (story.viewsCount > 0) parts.push(`${story.viewsCount.toLocaleString()} views`);
  if (story.forwardsCount > 0) parts.push(`${story.forwardsCount.toLocaleString()} forwards`);
  if (story.reactionsCount > 0) parts.push(`${story.reactionsCount.toLocaleString()} reactions`);
  if (story.sentReaction) parts.push(`Your reaction: ${story.sentReaction.emoji}`);
  if (story.pinned) parts.push('Pinned post');
  if (story.closeFriends) parts.push('Close Friends');
  $('sv-meta').textContent = parts.join(' \u00B7 ');
}

async function showStoryAt(idx) {
  clearStoryTimer();
  const stories = storyViewer.stories;
  if (!stories.length) return;
  if (idx < 0) idx = 0;
  if (idx >= stories.length) {
    // Advance to next peer in Stories strip if available
    const curPeerIdx = state.stories.findIndex((p) => p.id === (storyViewer.peer && storyViewer.peer.id));
    if (curPeerIdx >= 0 && curPeerIdx + 1 < state.stories.length) {
      return openStoryViewer({ peerId: state.stories[curPeerIdx + 1].id });
    }
    return closeStoryViewer();
  }
  storyViewer.index = idx;
  storyViewer.expandedReactions = false;
  storyViewer.viewersReqSeq++;
  closeStoryViewers(false);
  const seq = ++storyViewer.reqSeq;
  const reqAcc = state.activeAccountId;
  const story = stories[idx];
  const peer = storyViewer.peer;

  renderStoryProgress();
  $('sv-sub').textContent = `${idx + 1} / ${stories.length} \u00B7 ${new Date(story.date).toLocaleString()}` + (story.edited ? ' (edited)' : '');
  $('sv-prev').disabled = idx === 0;
  if (story.caption) {
    $('sv-caption').textContent = story.caption;
    $('sv-caption').classList.remove('hidden');
  } else {
    $('sv-caption').classList.add('hidden');
  }
  renderStoryMeta(story);
  renderStoryViewersButton(story);
  renderStoryReactBar(story);

  const stage = $('sv-stage');
  stage.textContent = '';
  stage.append(stateMsg('spinner', 'Loading story...', 'fa-spin'));

  // Stealth-aware story read receipt
  const seenBtn = $('sv-mark-seen');
  if (state.receipts) {
    seenBtn.classList.add('hidden');
    window.tg.storyRead({ peerId: peer.id, maxId: story.id }).then(() => {
      if (story.id > storyViewer.maxReadId) storyViewer.maxReadId = story.id;
      const sp = state.stories.find((p) => p.id === peer.id);
      if (sp && sp.unreadCount > 0) {
        sp.unreadCount = Math.max(0, sp.stories.filter((x) => x.id > storyViewer.maxReadId).length);
        renderStoriesStrip();
        renderChats();
      }
    });
  } else {
    seenBtn.classList.toggle('hidden', story.id <= storyViewer.maxReadId || peer.isSelf);
    seenBtn.onclick = async () => {
      const rr = await window.tg.storyRead({ peerId: peer.id, maxId: story.id, force: true });
      if (!rr.ok) return toast(rr.error, 'error');
      storyViewer.maxReadId = Math.max(storyViewer.maxReadId, story.id);
      seenBtn.classList.add('hidden');
      const sp = state.stories.find((p) => p.id === peer.id);
      if (sp) {
        sp.unreadCount = Math.max(0, sp.stories.filter((x) => x.id > storyViewer.maxReadId).length);
        renderStoriesStrip();
        renderChats();
      }
      toast('Story marked as seen', 'success');
    };
  }

  const mr = await window.tg.storyMedia({ peerId: peer.id, storyId: story.id });
  if (seq !== storyViewer.reqSeq || state.activeAccountId !== reqAcc || $('story-viewer').classList.contains('hidden')) return;
  // Prefetch next story in background for instant stepping
  if (idx + 1 < stories.length) {
    window.tg.storyMedia({ peerId: peer.id, storyId: stories[idx + 1].id }).catch(() => {});
  }
  stage.textContent = '';
  if (!mr || !mr.ok) {
    stage.append(stateMsg('triangle-exclamation', (mr && mr.error) || 'Story unavailable', 'danger'));
    return;
  }
  if (mr.mediaType === 'video') {
    const vid = document.createElement('video');
    vid.src = mr.url;
    vid.controls = true;
    vid.autoplay = true;
    vid.playsInline = true;
    vid.className = 'sv-media';
    vid.addEventListener('ended', () => {
      if (seq === storyViewer.reqSeq) showStoryAt(storyViewer.index + 1);
    });
    stage.append(vid);
  } else {
    const img = el('img', 'sv-media');
    img.src = mr.url;
    stage.append(img);
    storyViewer.photoTimer = setTimeout(() => {
      if (seq === storyViewer.reqSeq) showStoryAt(storyViewer.index + 1);
    }, 7000);
  }
}

$('sv-prev').addEventListener('click', () => showStoryAt(storyViewer.index - 1));
$('sv-next').addEventListener('click', () => showStoryAt(storyViewer.index + 1));
$('sv-stage').addEventListener('click', (e) => {
  if (e.target.closest('video, button')) return;
  const rect = $('sv-stage').getBoundingClientRect();
  if (e.clientX - rect.left < rect.width * 0.3) showStoryAt(storyViewer.index - 1);
  else showStoryAt(storyViewer.index + 1);
});
$('sv-close').addEventListener('click', closeStoryViewer);
$('story-viewer').addEventListener('click', (e) => {
  if (e.target === $('story-viewer')) closeStoryViewer();
});
$('sv-viewers-btn').addEventListener('click', openStoryViewers);
$('sv-v-close').addEventListener('click', () => closeStoryViewers(true));
$('sv-v-refresh').addEventListener('click', () => loadStoryViewers(false));
$('sv-v-more').addEventListener('click', () => loadStoryViewers(true));
$('sv-v-filters').addEventListener('click', (e) => {
  const chip = e.target.closest('.sv-v-chip');
  if (!chip || !chip.dataset.filter) return;
  storyViewer.viewersFilter = chip.dataset.filter;
  updateViewerFilterChips();
  loadStoryViewers(false);
});
$('sv-v-search').addEventListener('input', (e) => {
  const val = e.target.value.trim();
  if (storyViewer.viewersSearchTimer) clearTimeout(storyViewer.viewersSearchTimer);
  storyViewer.viewersSearchTimer = setTimeout(() => {
    storyViewer.viewersQuery = val;
    loadStoryViewers(false);
  }, 240);
});

// ---------- Telegram-style Profile / User & Chat Details Modal ----------
let profileReqSeq = 0;
let activeProfile = null;

function formatPhoneDisplay(phone) {
  if (!phone) return '';
  const digits = String(phone).replace(/[^\d]/g, '');
  if (!digits) return phone;
  const raw = '+' + digits;
  let m = /^\+855(\d{2})(\d{3})(\d{3,4})$/.exec(raw);
  if (m) return `+855 ${m[1]} ${m[2]} ${m[3]}`;
  m = /^\+(84|66)(\d{2})(\d{3})(\d{3,4})$/.exec(raw);
  if (m) return `+${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
  m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(raw);
  if (m) return `+1 (${m[1]}) ${m[2]}-${m[3]}`;
  m = /^\+(86)(\d{3})(\d{4})(\d{4})$/.exec(raw);
  if (m) return `+${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
  if (digits.length > 7) {
    const ccLen = digits.length >= 11 ? 3 : 2;
    const cc = digits.slice(0, ccLen);
    const rest = digits.slice(ccLen).replace(/(\d{3})(?=\d)/g, '$1 ');
    return `+${cc} ${rest}`;
  }
  return raw;
}

function formatProfileStatus(p) {
  if (p.kind === 'bot') return { text: 'bot', online: false, approx: false };
  if (p.kind === 'channel') {
    const n = Number(p.members) || 0;
    return { text: n ? `${n.toLocaleString()} ${n === 1 ? 'subscriber' : 'subscribers'}` : 'channel', online: false, approx: false };
  }
  if (p.kind === 'group') {
    const n = Number(p.members) || 0;
    const on = Number(p.online) || 0;
    let text = n ? `${n.toLocaleString()} ${n === 1 ? 'member' : 'members'}` : 'group';
    if (on > 0) text += `, ${on.toLocaleString()} online`;
    return { text, online: false, approx: false };
  }
  const st = p.status || {};
  if (st.kind === 'online') return { text: 'online', online: true, approx: false };
  if (st.kind === 'offline' && st.at) {
    const d = new Date(st.at);
    const now = new Date();
    const yest = new Date();
    yest.setDate(now.getDate() - 1);
    const hm = fmtTime(st.at);
    if (d.toDateString() === now.toDateString()) return { text: 'last seen today at ' + hm, online: false, approx: false };
    if (d.toDateString() === yest.toDateString()) return { text: 'last seen yesterday at ' + hm, online: false, approx: false };
    return { text: 'last seen ' + d.toLocaleDateString() + ' at ' + hm, online: false, approx: false };
  }
  if (st.kind === 'recently') return { text: 'last seen recently', online: false, approx: true };
  if (st.kind === 'week') return { text: 'last seen within a week', online: false, approx: true };
  if (st.kind === 'month') return { text: 'last seen within a month', online: false, approx: true };
  return { text: 'last seen a long time ago', online: false, approx: false };
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function formatBirthday(b) {
  if (!b || !b.day || !b.month) return '';
  const m = MONTH_NAMES[(b.month - 1) % 12] || '';
  return b.year ? `${b.day} ${m} ${b.year}` : `${b.day} ${m}`;
}

function closeProfileSubview() {
  $('profile-subview').classList.add('hidden');
  $('profile-subview').textContent = '';
  $('profile-back').classList.add('hidden');
  $('profile-sub-title').classList.add('hidden');
  $('profile-body').classList.remove('hidden');
}

function showProfileSubview(titleText) {
  closePopups();
  $('profile-body').classList.add('hidden');
  $('profile-subview').textContent = '';
  $('profile-subview').classList.remove('hidden');
  $('profile-back').classList.remove('hidden');
  const st = $('profile-sub-title');
  st.textContent = titleText;
  st.classList.remove('hidden');
  return $('profile-subview');
}

function closeProfileModal() {
  closePopups();
  profileReqSeq++;
  $('profile-modal').classList.add('hidden');
  closeProfileSubview();
}

function ensureChatFromProfile(p) {
  let c = state.chats.find((x) => x.id === p.id);
  if (!c) {
    c = {
      id: p.id,
      title: p.title || 'Chat',
      unread: 0,
      date: Date.now(),
      last: '',
      lastOut: false,
      pinned: false,
      premium: !!p.premium,
      type: p.kind === 'channel' ? 'channel' : p.kind === 'group' ? 'group' : 'user',
    };
    state.chats.unshift(c);
    renderChats();
  }
  return c;
}

function copyText(val, label) {
  navigator.clipboard.writeText(String(val));
  toast(label || 'Copied to clipboard', 'success');
}

function openProfileQrSubview(p) {
  const box = showProfileSubview('@' + p.username);
  const wrap = el('div', 'pf-qr-wrap');
  if (p.qrImage) {
    const img = el('img');
    img.src = p.qrImage;
    img.alt = '@' + p.username;
    wrap.append(img);
  }
  wrap.append(
    el('div', 'pf-name', p.title),
    el('div', 'pf-val accent', 'https://t.me/' + p.username)
  );
  const copyBtn = el('button', 'primary small-primary');
  copyBtn.append(ico('copy'), el('span', '', 'Copy profile link'));
  copyBtn.addEventListener('click', () => copyText('https://t.me/' + p.username, 'Copied profile link'));
  wrap.append(copyBtn);
  box.append(wrap);
}

async function openSharedMediaSubview(p, kind, label) {
  const box = showProfileSubview(label);
  const loader = el('div', 'pf-loading');
  loader.append(ico('spinner', 'fa-spin'), el('div', '', 'Loading ' + label.toLowerCase() + '...'));
  box.append(loader);

  const reqAcc = state.activeAccountId;
  const r = await window.tg.sharedMedia({ chatId: p.id, kind, limit: 45 });
  if (state.activeAccountId !== reqAcc || $('profile-subview').classList.contains('hidden')) return;
  box.textContent = '';
  if (!r.ok) {
    box.append(stateMsg('triangle-exclamation', 'Failed to load: ' + r.error, 'danger'));
    return;
  }
  const items = r.items || [];
  if (!items.length) {
    box.append(stateMsg('folder-open', 'No items found'));
    return;
  }

  if (kind === 'photos') {
    const grid = el('div', 'pf-photo-grid');
    for (const m of items) {
      const cell = el('div', 'pf-photo-cell');
      cell.append(ico('image'));
      grid.append(cell);
      const cacheKey = accMsgKey(p.id, m.id);
      const showThumb = (url) => {
        cell.textContent = '';
        const img = el('img');
        img.src = url;
        cell.append(img);
        cell.addEventListener('click', () => {
          $('lightbox-img').src = url;
          $('lightbox').classList.remove('hidden');
        });
      };
      if (photoCache.has(cacheKey)) showThumb(photoCache.get(cacheKey));
      else {
        enqueue(async () => {
          if (state.activeAccountId !== reqAcc) return;
          const pr = await window.tg.photo({ chatId: p.id, id: m.id });
          if (pr.ok) {
            photoCache.set(cacheKey, pr.url);
            showThumb(pr.url);
          }
        });
      }
    }
    box.append(grid);
    return;
  }

  const list = el('div', 'pf-sub-list');
  for (const m of items) {
    const row = el('div', 'pf-sub-item' + (kind !== 'voice' && kind !== 'music' && kind !== 'links' ? ' clickable' : ''));
    const top = el('div', 'pf-sub-top');
    const title =
      (m.media && m.media.name) ||
      (kind === 'voice' ? 'Voice message' : kind === 'links' ? (m.sender || 'Shared link') : MEDIA_LABEL[m.media && m.media.type] || 'Item');
    const titleWrap = el('div', 'pf-sub-title', title + (m.media && m.media.size ? ' \u00B7 ' + fmtSize(m.media.size) : ''));
    top.append(titleWrap, el('span', 'pf-sub-date', new Date(m.date).toLocaleDateString()));
    row.append(top);

    if (m.text) {
      const txt = el('div', 'pf-val');
      linkify(txt, m.text);
      row.append(txt);
    }

    if (kind === 'voice' || kind === 'music') {
      const playBtn = el('button', 'ghost');
      playBtn.style.marginTop = '4px';
      playBtn.style.alignSelf = 'flex-start';
      playBtn.append(ico('play'), el('span', '', 'Play'));
      playBtn.addEventListener('click', async () => {
        playBtn.disabled = true;
        playBtn.textContent = '';
        playBtn.append(ico('spinner', 'fa-spin'), el('span', '', 'Loading...'));
        const ar = await window.tg.audio({ chatId: p.id, id: m.id });
        if (!ar.ok) {
          playBtn.disabled = false;
          playBtn.textContent = '';
          playBtn.append(ico('play'), el('span', '', 'Play'));
          return toast(ar.error, 'error');
        }
        const aud = document.createElement('audio');
        aud.controls = true;
        aud.autoplay = true;
        aud.src = ar.url;
        playBtn.replaceWith(aud);
      });
      row.append(playBtn);
    } else if (kind !== 'links') {
      row.title = 'Click to save file';
      row.addEventListener('click', async () => {
        toast('Downloading...');
        const dr = await window.tg.download({ chatId: p.id, id: m.id });
        if (!dr.ok) toast('Download failed: ' + dr.error, 'error');
        else if (!dr.canceled) toast('Saved', 'success');
      });
    }
    list.append(row);
  }
  box.append(list);
}

async function openCommonChatsSubview(p) {
  const box = showProfileSubview('Groups in common');
  const loader = el('div', 'pf-loading');
  loader.append(ico('spinner', 'fa-spin'), el('div', '', 'Loading common groups...'));
  box.append(loader);
  const r = await window.tg.commonChats({ userId: p.id, limit: 40 });
  if ($('profile-subview').classList.contains('hidden')) return;
  box.textContent = '';
  if (!r.ok) {
    box.append(stateMsg('triangle-exclamation', 'Failed to load: ' + r.error, 'danger'));
    return;
  }
  const chats = r.chats || [];
  if (!chats.length) {
    box.append(stateMsg('users', 'No groups in common'));
    return;
  }
  const list = el('div', 'pf-sub-list');
  for (const g of chats) {
    const row = el('div', 'pf-sub-item clickable');
    const top = el('div', 'pf-sub-top');
    top.append(
      el('div', 'pf-sub-title', g.title),
      el('span', 'pf-sub-date', g.members ? g.members.toLocaleString() + ' members' : g.type)
    );
    row.append(top);
    row.addEventListener('click', () => {
      const target = ensureChatFromProfile({ id: g.id, title: g.title, kind: g.type });
      closeProfileModal();
      openChat(target);
    });
    list.append(row);
  }
  box.append(list);
}

function shareProfileInfo(p) {
  const parts = [p.title];
  if (p.username) parts.push('https://t.me/' + p.username);
  if (p.phone) parts.push(formatPhoneDisplay(p.phone));
  if (p.inviteLink && !p.username) parts.push(p.inviteLink);
  copyText(parts.filter(Boolean).join('\n'), 'Copied contact details to clipboard');
}

async function toggleProfileMute(p, btnEl) {
  const next = !p.muted;
  if (btnEl) btnEl.disabled = true;
  const r = await window.tg.mute({ chatId: p.id, mute: next });
  if (btnEl) btnEl.disabled = false;
  if (!r.ok) return toast('Mute failed: ' + r.error, 'error');
  p.muted = next;
  if (activeProfile && activeProfile.id === p.id) renderProfileCard(p);
  toast(next ? 'Notifications muted' : 'Notifications unmuted', 'success');
}

async function toggleProfileBlock(p) {
  const next = !p.blocked;
  if (next && !confirm(`Block ${p.title}?`)) return;
  const r = await window.tg.block({ chatId: p.id, block: next });
  if (!r.ok) return toast('Action failed: ' + r.error, 'error');
  p.blocked = next;
  if (activeProfile && activeProfile.id === p.id) renderProfileCard(p);
  toast(next ? 'Blocked ' + p.title : 'Unblocked ' + p.title, 'success');
}

async function handleAddContact(p) {
  const r = await window.tg.addContact({
    userId: p.id,
    firstName: p.firstName || p.title || 'Contact',
    lastName: p.lastName || '',
    phone: p.phone || '',
  });
  if (!r.ok) return toast('Could not add contact: ' + r.error, 'error');
  p.contact = true;
  if (activeProfile && activeProfile.id === p.id) renderProfileCard(p);
  toast('Added ' + p.title + ' to contacts', 'success');
}

async function handleDeleteContact(p) {
  if (!confirm(`Remove ${p.title} from your contacts?`)) return;
  const r = await window.tg.deleteContact({ userId: p.id });
  if (!r.ok) return toast('Could not remove contact: ' + r.error, 'error');
  p.contact = false;
  if (activeProfile && activeProfile.id === p.id) renderProfileCard(p);
  toast('Removed from contacts', 'success');
}

function showProfileMoreMenu(anchorBtn, p) {
  closePopups();
  const menu = $('profile-more');
  menu.textContent = '';
  if (p.username) {
    menu.append(
      menuButton('link', 'Copy profile link', () => copyText('https://t.me/' + p.username, 'Copied link')),
      menuButton('arrow-up-right-from-square', 'Open in browser', () => window.tg.openExternal('https://t.me/' + p.username))
    );
  }
  if (p.phone) {
    menu.append(menuButton('phone', 'Copy phone number', () => copyText(p.phone, 'Copied phone number')));
  }
  menu.append(menuButton('hashtag', 'Copy Telegram ID (' + p.id + ')', () => copyText(p.id, 'Copied ID')));
  if (p.kind === 'user' && !p.isSelf) {
    if (p.contact) menu.append(menuButton('user-minus', 'Remove from contacts', () => handleDeleteContact(p)));
    else menu.append(menuButton('user-plus', 'Add to contacts', () => handleAddContact(p)));
  }
  menu.append(menuButton('share', p.kind === 'user' ? 'Share this contact' : 'Share info', () => shareProfileInfo(p)));
  if ((p.kind === 'user' || p.kind === 'bot') && !p.isSelf) {
    menu.append(menuButton('ban', p.blocked ? 'Unblock user' : 'Block user', () => toggleProfileBlock(p), 'danger'));
  }

  menu.classList.remove('hidden');
  const rect = anchorBtn.getBoundingClientRect();
  menu.style.left = Math.max(10, Math.min(rect.right - 240, window.innerWidth - 255)) + 'px';
  menu.style.top = Math.min(rect.bottom + 6, window.innerHeight - 240) + 'px';
}

function makeProfileField(valNodeOrText, labelText, onClick, accentVal = false, iconName = '') {
  const row = el('div', 'pf-field' + (onClick ? ' clickable' : ''));
  if (iconName) row.append(ico(iconName, 'pf-field-ico'));
  const main = el('div', 'pf-field-main');
  const val = typeof valNodeOrText === 'string'
    ? el('div', 'pf-val' + (accentVal ? ' accent' : ''), valNodeOrText)
    : valNodeOrText;
  main.append(val, el('div', 'pf-lbl', labelText));
  row.append(main);
  if (onClick) row.addEventListener('click', onClick);
  return row;
}

function renderProfileCard(p) {
  activeProfile = p;
  const body = $('profile-body');
  body.textContent = '';

  const st = formatProfileStatus(p);
  if (state.active && state.active.id === p.id) {
    setChatSub(
      p.kind === 'channel' ? 'bullhorn' : p.kind === 'group' ? 'users' : 'user',
      st.text + (p.premium ? ' \u00B7 Telegram Premium' : '')
    );
  }

  // ---- 1. Hero Section ----
  const hero = el('div', 'pf-hero');
  const ring = el('div', 'pf-avatar-ring' + (p.hasStories || st.online ? ' has-ring' : ''));
  const av = el('div', 'pf-avatar ' + colorClass(p.id), ((p.title || '?')[0] || '?').toUpperCase());

  const applyPhoto = (url) => {
    if (!url) return;
    av.textContent = '';
    av.classList.add('zoomable');
    const img = el('img');
    img.src = url;
    av.append(img);
    av.onclick = () => {
      if (p.hasStories) {
        openStoryViewer({ peerId: p.id });
      } else {
        $('lightbox-img').src = url;
        $('lightbox').classList.remove('hidden');
      }
    };
  };
  if (p.hasStories) {
    ring.title = 'Click to view story';
    ring.style.cursor = 'pointer';
    ring.addEventListener('click', () => openStoryViewer({ peerId: p.id }));
  }
  if (p.photo) applyPhoto(p.photo);
  else getAvatar(p.id).then((url) => { if (url && !av.querySelector('img')) applyPhoto(url); });

  ring.append(av);
  hero.append(ring);

  const nameRow = el('div', 'pf-name-row');
  nameRow.append(el('span', 'pf-name', p.title || 'Unknown'));
  if (p.verified) {
    const vb = el('span', 'pf-verified');
    vb.title = 'Verified';
    vb.append(ico('circle-check'));
    nameRow.append(vb);
  }
  if (p.premium) {
    const ps = el('span', 'prem-star');
    ps.title = 'Telegram Premium';
    ps.append(ico('star'));
    nameRow.append(ps);
  }
  if (p.scam) nameRow.append(el('span', 'pf-scam', 'SCAM'));
  hero.append(nameRow);

  const statusRow = el('div', 'pf-status-row');
  statusRow.append(el('span', st.online ? 'pf-status-online' : '', st.text));
  if (st.approx) {
    const whenBtn = el('button', 'pf-when-pill');
    whenBtn.type = 'button';
    whenBtn.title = 'Why exact last seen time is hidden';
    whenBtn.append(ico('circle-question'), el('span', '', 'when?'));
    whenBtn.addEventListener('click', () => {
      toast('Exact last seen time is hidden by privacy settings (Telegram Premium lets you view it if you share yours).');
    });
    statusRow.append(whenBtn);
  }
  hero.append(statusRow);

  // Quick 4-button action grid (Message | Mute/Unmute | Call/Search | More)
  const qGrid = el('div', 'pf-quick-grid');
  const makeQuickBtn = (iconName, label, fn) => {
    const b = el('button', 'pf-qbtn');
    b.type = 'button';
    b.append(ico(iconName), el('span', '', label));
    b.addEventListener('click', (ev) => { ev.stopPropagation(); fn(b); });
    return b;
  };

  qGrid.append(
    makeQuickBtn('comment', 'Message', () => {
      const chat = ensureChatFromProfile(p);
      closeProfileModal();
      if (!state.active || state.active.id !== chat.id) openChat(chat);
      else $('input').focus();
    })
  );
  if (!p.isSelf) {
    qGrid.append(
      makeQuickBtn(p.muted ? 'bell-slash' : 'bell', p.muted ? 'Unmute' : 'Mute', (btn) => toggleProfileMute(p, btn))
    );
  }
  if (p.kind === 'user' || p.kind === 'bot') {
    qGrid.append(
      makeQuickBtn('phone', 'Call', () => {
        if (p.phone) {
          copyText(p.phone, 'Copied ' + formatPhoneDisplay(p.phone) + ' (voice calls require native Telegram app)');
        } else if (!p.phoneCalls) {
          toast('This user restricts incoming Telegram voice calls');
        } else {
          toast('Voice calls require the native Telegram app');
        }
      })
    );
  } else {
    qGrid.append(
      makeQuickBtn('magnifying-glass', 'Search', async () => {
        const chat = ensureChatFromProfile(p);
        closeProfileModal();
        if (!state.active || state.active.id !== chat.id) await openChat(chat);
        $('search-bar').classList.remove('hidden');
        $('chat-search').focus();
      })
    );
  }
  qGrid.append(
    makeQuickBtn('ellipsis', 'More', (btn) => showProfileMoreMenu(btn, p))
  );
  hero.append(qGrid);
  body.append(hero);

  // ---- 2. Details Section (Phone, Bio, Username + QR, Business hours, Location, Birthday, Add to Contacts) ----
  const infoSec = el('div', 'pf-section');
  let infoCount = 0;

  if (p.phone) {
    infoCount++;
    infoSec.append(
      makeProfileField(formatPhoneDisplay(p.phone), 'Mobile', () => copyText(p.phone, 'Copied phone number'), false, 'phone')
    );
  }

  const bioText = p.about || p.botDescription || '';
  if (bioText) {
    infoCount++;
    const bioVal = el('div', 'pf-val');
    linkify(bioVal, bioText);
    const bioLabel = p.kind === 'user' ? 'Bio' : 'Info';
    infoSec.append(
      makeProfileField(bioVal, bioLabel, (ev) => {
        if (ev.target && ev.target.tagName === 'A') return;
        copyText(bioText, 'Copied ' + bioLabel.toLowerCase());
      }, false, 'circle-info')
    );
  }

  if (p.username) {
    infoCount++;
    const extra = (p.usernames || []).filter((u) => u && u !== p.username);
    const unameLabel = extra.length
      ? 'Username \u00B7 also ' + extra.map((u) => '@' + u).join(', ')
      : 'Username';
    const uRow = makeProfileField('@' + p.username, unameLabel, () => copyText('@' + p.username, 'Copied @' + p.username), true, 'at');
    const qrBtn = el('button', 'pf-side-btn');
    qrBtn.type = 'button';
    qrBtn.title = 'Show QR code for @' + p.username;
    qrBtn.append(ico('qrcode'));
    qrBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openProfileQrSubview(p);
    });
    uRow.append(qrBtn);
    infoSec.append(uRow);
  } else if (p.inviteLink) {
    infoCount++;
    infoSec.append(
      makeProfileField(p.inviteLink, 'Invite link', () => copyText(p.inviteLink, 'Copied invite link'), true, 'link')
    );
  }

  if (p.businessHours) {
    infoCount++;
    const bh = p.businessHours;
    const bhRow = el('div', 'pf-field clickable');
    bhRow.append(ico('clock', 'pf-field-ico'));
    const bhMain = el('div', 'pf-field-main');
    const head = el('div', 'pf-hours-head');
    const openState = el('span', 'pf-open-state ' + (bh.openNow ? 'open' : 'closed'), bh.openNow ? 'Open' : 'Closed');
    const todayIdx = (new Date().getDay() + 6) % 7;
    const summaryText = bh.always
      ? 'open 24 hours'
      : ((bh.days && bh.days[todayIdx] && bh.days[todayIdx].text) || 'schedule');
    const sumEl = el('span', 'pf-hours-summary');
    const chev = ico('chevron-down');
    sumEl.append(el('span', '', summaryText), chev);
    head.append(openState, sumEl);

    const daysBox = el('div', 'pf-hours-days hidden');
    for (const d of bh.days || []) {
      const dr = el('div', 'pf-hours-day');
      dr.append(el('span', '', d.day), el('span', '', d.text));
      daysBox.append(dr);
    }
    if (bh.timezone) {
      const tz = el('div', 'muted small', 'Timezone: ' + bh.timezone);
      tz.style.marginTop = '3px';
      daysBox.append(tz);
    }
    bhMain.append(head, el('div', 'pf-lbl', 'Business hours'), daysBox);
    bhRow.append(bhMain);
    bhRow.addEventListener('click', () => {
      const open = daysBox.classList.toggle('hidden');
      chev.className = 'fa-sharp-duotone fa-light ' + (open ? 'fa-chevron-down' : 'fa-chevron-up');
    });
    infoSec.append(bhRow);
  }

  if (p.location) {
    infoCount++;
    infoSec.append(
      makeProfileField(p.location, 'Location', () => copyText(p.location, 'Copied address'), false, 'location-dot')
    );
  }

  if (p.birthday) {
    const bStr = formatBirthday(p.birthday);
    if (bStr) {
      infoCount++;
      infoSec.append(makeProfileField(bStr, 'Birthday', () => copyText(bStr, 'Copied birthday'), false, 'cake-candles'));
    }
  }

  if (p.personalChannelId) {
    infoCount++;
    infoSec.append(
      makeProfileField('Open linked personal channel', 'Personal channel', () => {
        openProfile({ chatId: p.personalChannelId });
      }, true, 'bullhorn')
    );
  }

  if (p.kind === 'user' && !p.isSelf && !p.contact) {
    infoCount++;
    const addContactBtn = el('button', 'pf-inline-action');
    addContactBtn.type = 'button';
    addContactBtn.append(ico('user-plus'), el('span', '', 'ADD TO CONTACTS'));
    addContactBtn.addEventListener('click', () => handleAddContact(p));
    infoSec.append(addContactBtn);
  }

  if (infoCount > 0) {
    body.append(el('div', 'pf-sep'), infoSec);
  }

  // ---- 3. Shared Media & Counters Section ----
  const cSec = el('div', 'pf-section');
  let cCount = 0;
  const addCounterRow = (iconName, count, singular, plural, onClick) => {
    if (!count || count <= 0) return;
    cCount++;
    const label = `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
    const btn = el('button', 'pf-row-btn');
    btn.type = 'button';
    btn.append(ico(iconName), el('span', '', label));
    if (onClick) btn.addEventListener('click', onClick);
    cSec.append(btn);
  };

  addCounterRow('circle-play', p.storiesCount, 'story post', 'story posts', () => {
    openStoryViewer({ peerId: p.id, pinned: true });
  });
  if (p.isSelf && !p.storiesCount) {
    cCount++;
    const myStoriesBtn = el('button', 'pf-row-btn');
    myStoriesBtn.type = 'button';
    myStoriesBtn.append(ico('circle-play'), el('span', '', 'My Stories & Archive (Viewers)'));
    myStoriesBtn.addEventListener('click', () => openStoryViewer({ peerId: p.id, pinned: false }));
    cSec.append(myStoriesBtn);
  }
  const cnt = p.counters || {};
  addCounterRow('image', cnt.photos, 'photo', 'photos', () => openSharedMediaSubview(p, 'photos', 'Shared photos'));
  addCounterRow('video', cnt.videos, 'video', 'videos', () => openSharedMediaSubview(p, 'videos', 'Shared videos'));
  addCounterRow('file-lines', cnt.files, 'file', 'files', () => openSharedMediaSubview(p, 'files', 'Shared files'));
  addCounterRow('link', cnt.links, 'shared link', 'shared links', () => openSharedMediaSubview(p, 'links', 'Shared links'));
  addCounterRow('microphone', cnt.voice, 'voice message', 'voice messages', () => openSharedMediaSubview(p, 'voice', 'Voice messages'));
  addCounterRow('music', cnt.music, 'audio file', 'audio files', () => openSharedMediaSubview(p, 'music', 'Audio files'));
  addCounterRow('film', cnt.gifs, 'GIF', 'GIFs', () => openSharedMediaSubview(p, 'gifs', 'Shared GIFs'));
  addCounterRow('users', p.commonChats, 'group in common', 'groups in common', () => openCommonChatsSubview(p));

  if (cCount > 0) {
    body.append(el('div', 'pf-sep'), cSec);
  }

  // ---- 4. Footer Actions Section (Share contact, Remove contact, Block user) ----
  const fSec = el('div', 'pf-section');
  let fCount = 0;
  const addFooterBtn = (iconName, label, fn, danger = false) => {
    fCount++;
    const btn = el('button', 'pf-row-btn' + (danger ? ' danger' : ''));
    btn.type = 'button';
    btn.append(ico(iconName), el('span', '', label));
    btn.addEventListener('click', fn);
    fSec.append(btn);
  };

  addFooterBtn('share', p.kind === 'user' ? 'Share this contact' : 'Share link & info', () => shareProfileInfo(p));
  if (p.kind === 'user' && p.contact && !p.isSelf) {
    addFooterBtn('user-minus', 'Delete contact', () => handleDeleteContact(p));
  }
  if ((p.kind === 'user' || p.kind === 'bot') && !p.isSelf) {
    addFooterBtn('ban', p.blocked ? 'Unblock user' : 'Block user', () => toggleProfileBlock(p), true);
  }

  if (fCount > 0) {
    body.append(el('div', 'pf-sep'), fSec);
  }
}

async function openProfile({ chatId, userId, seed } = {}) {
  const targetKey = String(userId || chatId || '');
  if (!targetKey) return;
  closePopups();
  closeProfileSubview();
  const seq = ++profileReqSeq;
  const reqAcc = state.activeAccountId;

  const modal = $('profile-modal');
  const body = $('profile-body');
  modal.classList.remove('hidden');

  // Show instant skeleton / seed header while full details load
  body.textContent = '';
  if (seed && seed.title) {
    const hero = el('div', 'pf-hero');
    const ring = el('div', 'pf-avatar-ring');
    const av = el('div', 'pf-avatar ' + colorClass(seed.id || targetKey), ((seed.title || '?')[0] || '?').toUpperCase());
    if (seed.avatar) {
      av.textContent = '';
      const img = el('img');
      img.src = seed.avatar;
      av.append(img);
    } else if (seed.id) {
      getAvatar(seed.id).then((url) => {
        if (!url || av.querySelector('img')) return;
        av.textContent = '';
        const img = el('img');
        img.src = url;
        av.append(img);
      });
    }
    ring.append(av);
    const stRow = el('div', 'pf-status-row');
    stRow.append(ico('spinner', 'fa-spin'), el('span', '', 'Loading profile details...'));
    hero.append(
      ring,
      el('div', 'pf-name-row', seed.title),
      stRow
    );
    body.append(hero);
  } else {
    const loader = el('div', 'pf-loading');
    loader.append(ico('spinner', 'fa-spin'), el('div', '', 'Loading profile...'));
    body.append(loader);
  }

  const r = await window.tg.profile({ chatId, userId });
  if (seq !== profileReqSeq || state.activeAccountId !== reqAcc || modal.classList.contains('hidden')) return;
  if (!r.ok) {
    body.textContent = '';
    const errBox = el('div', 'pf-loading');
    errBox.append(ico('triangle-exclamation'), el('div', '', 'Could not load profile: ' + r.error));
    body.append(errBox);
    return;
  }
  renderProfileCard(r.profile);
}

$('chat-head-peer').addEventListener('click', () => {
  if (state.active) openProfile({ chatId: state.active.id, seed: state.active });
});
$('profile-btn').addEventListener('click', () => {
  if (state.active) openProfile({ chatId: state.active.id, seed: state.active });
});
$('profile-close').addEventListener('click', closeProfileModal);
$('profile-back').addEventListener('click', closeProfileSubview);
$('profile-modal').addEventListener('click', (e) => {
  if (e.target === $('profile-modal')) closeProfileModal();
});

const meRowEl = document.querySelector('#menu .me-row');
if (meRowEl) {
  meRowEl.classList.add('clickable');
  meRowEl.title = 'View your own profile';
  meRowEl.addEventListener('click', () => {
    openProfile({
      userId: 'me',
      seed: {
        id: (state.me && state.me.id) || 'me',
        title: (state.me && state.me.name) || 'My Profile',
        avatar: state.me && state.me.avatar,
        type: 'user',
      },
    });
  });
}

function openShortcutsModal() {
  closePopups();
  $('shortcuts-modal').classList.remove('hidden');
}
if ($('shortcuts-btn')) $('shortcuts-btn').addEventListener('click', openShortcutsModal);
if ($('shortcuts-close')) $('shortcuts-close').addEventListener('click', () => $('shortcuts-modal').classList.add('hidden'));
if ($('shortcuts-modal')) {
  $('shortcuts-modal').addEventListener('click', (e) => {
    if (e.target === $('shortcuts-modal')) $('shortcuts-modal').classList.add('hidden');
  });
}

function stepChatSelection(delta) {
  const rows = [...$('chat-list').querySelectorAll('li[data-chat-id]')];
  if (!rows.length) return;
  let idx = state.active ? rows.findIndex((r) => r.dataset.chatId === state.active.id) : -1;
  idx = idx < 0 ? (delta > 0 ? 0 : rows.length - 1) : (idx + delta + rows.length) % rows.length;
  const target = state.chats.find((c) => c.id === rows[idx].dataset.chatId);
  if (target) {
    openChat(target);
    rows[idx].scrollIntoView({ block: 'nearest' });
  }
}

// Mouse Back / Forward side buttons
document.addEventListener('mouseup', (e) => {
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault();
  if (!$('story-viewer').classList.contains('hidden')) {
    if ($('sv-viewers-panel') && !$('sv-viewers-panel').classList.contains('hidden')) {
      if (e.button === 3) closeStoryViewers(true);
      return;
    }
    showStoryAt(storyViewer.index + (e.button === 3 ? -1 : 1));
    return;
  }
  if (e.button === 3) {
    if (!$('lightbox').classList.contains('hidden')) return $('lightbox').classList.add('hidden');
    if (!$('profile-modal').classList.contains('hidden')) {
      if (!$('profile-subview').classList.contains('hidden')) closeProfileSubview();
      else closeProfileModal();
      return;
    }
    if (!$('archive').classList.contains('hidden')) return $('archive').classList.add('hidden');
    if (!$('settings-modal').classList.contains('hidden')) return $('settings-modal').classList.add('hidden');
    if (!$('download-modal').classList.contains('hidden')) return $('download-modal').classList.add('hidden');
    if (state.active) { closeActiveChat(); return; }
    if (state.viewingArchived) setViewingArchived(false);
  }
});

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const typing = !!(e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable));

  if (!$('story-viewer').classList.contains('hidden')) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if ($('sv-viewers-panel') && !$('sv-viewers-panel').classList.contains('hidden')) {
        closeStoryViewers(true);
      } else {
        closeStoryViewer();
      }
      return;
    }
    if (!$('sv-viewers-panel').classList.contains('hidden')) return;
    if (e.key === 'ArrowLeft' || (!typing && (e.key === 'a' || e.key === 'A'))) { e.preventDefault(); showStoryAt(storyViewer.index - 1); return; }
    if (e.key === 'ArrowRight' || (!typing && (e.key === 'd' || e.key === 'D'))) { e.preventDefault(); showStoryAt(storyViewer.index + 1); return; }
    if (e.key === ' ' && !$('sv-stage').querySelector('video')) { e.preventDefault(); showStoryAt(storyViewer.index + 1); return; }
    if (!typing && (e.key === 'v' || e.key === 'V')) {
      const vb = $('sv-viewers-btn');
      if (vb && !vb.classList.contains('hidden')) { e.preventDefault(); openStoryViewers(); }
      return;
    }
    if (!typing && /^[1-8]$/.test(e.key)) {
      const story = storyViewer.stories[storyViewer.index];
      const em = STORY_QUICK_REACTIONS[Number(e.key) - 1];
      if (story && em) {
        const activeKey = story.sentReaction && story.sentReaction.key;
        reactToStory(story, activeKey === em ? '' : em, em);
      }
      return;
    }
    if (!typing && (e.key === 'm' || e.key === 'M')) {
      const seenBtn = $('sv-mark-seen');
      if (seenBtn && !seenBtn.classList.contains('hidden')) seenBtn.click();
      return;
    }
  }

  if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    $('search').focus();
    $('search').select();
    return;
  }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if (state.active) {
      $('search-bar').classList.remove('hidden');
      $('chat-search').focus();
      $('chat-search').select();
    } else {
      $('search').focus();
    }
    return;
  }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'e' && state.active) {
    e.preventDefault();
    openOrToggleEmojiPanel();
    return;
  }
  if (mod && !e.shiftKey && e.key === ',') {
    e.preventDefault();
    if ($('settings-modal').classList.contains('hidden')) openSettingsModal();
    else $('settings-modal').classList.add('hidden');
    return;
  }
  if ((mod && e.key === '/') || (!typing && e.key === '?')) {
    e.preventDefault();
    if ($('shortcuts-modal').classList.contains('hidden')) openShortcutsModal();
    else $('shortcuts-modal').classList.add('hidden');
    return;
  }
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    stepChatSelection(e.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  if (mod && !e.shiftKey && /^[1-9]$/.test(e.key)) {
    e.preventDefault();
    if (state.viewingArchived) setViewingArchived(false);
    const tabs = document.querySelectorAll('#folder-tabs .ftab');
    const target = tabs[Number(e.key) - 1];
    if (target) target.click();
    return;
  }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    setViewingArchived(!state.viewingArchived);
    return;
  }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'v') {
    e.preventDefault();
    openVaultModal('deleted');
    return;
  }
  if (mod && e.shiftKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    setReceiptsEnabled(!state.receipts);
    return;
  }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'p' && state.active) {
    e.preventDefault();
    openProfile({ chatId: state.active.id, seed: state.active });
    return;
  }
  if (mod && e.shiftKey && e.key.toLowerCase() === 't' && state.active) {
    e.preventDefault();
    $('translate-chat-btn').click();
    return;
  }

  if (e.key !== 'Escape') return;
  if (!$('lightbox').classList.contains('hidden')) { $('lightbox').classList.add('hidden'); return; }
  if (!$('shortcuts-modal').classList.contains('hidden')) { $('shortcuts-modal').classList.add('hidden'); return; }
  if (!$('profile-more').classList.contains('hidden') || !$('ctx').classList.contains('hidden') ||
      !$('chat-ctx').classList.contains('hidden') || !$('emoji-panel').classList.contains('hidden') ||
      !$('menu').classList.contains('hidden')) {
    closePopups();
    return;
  }
  if (!$('profile-modal').classList.contains('hidden')) {
    if (!$('profile-subview').classList.contains('hidden')) closeProfileSubview();
    else closeProfileModal();
    return;
  }
  for (const id of ['archive', 'accounts-modal', 'modal', 'premium-modal', 'download-modal', 'settings-modal']) {
    if (!$(id).classList.contains('hidden')) { $(id).classList.add('hidden'); return; }
  }
  if (!$('search-bar').classList.contains('hidden')) {
    $('search-bar').classList.add('hidden');
    closeResults();
    return;
  }
  if (state.replyTo || state.editing) { cancelBanner(); return; }
  if (state.active) { closeActiveChat(); return; }
  if (state.viewingArchived) { setViewingArchived(false); }
});

// ---------- boot ----------
(async () => {
  const s = await window.tg.getSettings();
  state.receipts = !!s.sendReadReceipts;
  state.translateLang = s.translateLang || 'en';
  $('receipts').checked = state.receipts;
  updateStealthUI();
  applyClientSettings(s);
  await ensureStreamInfo();
  window.tg.winIsMaximized().then((wr) => {
    if (wr) syncWinMaxIcon(!!wr.maximized);
  }).catch(() => {});
  refreshUpdateInfo().then((info) => {
    if (info && info.autoCheckUpdates && info.updateFeedUrl) {
      setTimeout(() => checkForUpdates({ quiet: true }), 3500);
    }
  });
  $('translate-lang').value = state.translateLang;
  $('prem-lang').value = state.translateLang;

  const r = await window.tg.restore();
  if (r.accounts) syncAccountsState(r.accounts, r.activeId);
  if (r.state === 'ready') return enterMain(r.me, r.accounts, r.activeId);
  if (r.hasCreds) {
    $('apiId').value = r.apiId || '';
    $('apiHash').value = r.apiHash || '';
    $('api-panel').classList.add('hidden');
  } else {
    $('api-panel').classList.remove('hidden');
  }
  openLoginScreen();
})();
