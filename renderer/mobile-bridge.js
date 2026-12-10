// TG-KID Hybrid Mobile Runtime (Android .apk & iOS .ipa)
// - No-op on Electron Desktop (where preload.js already exposes window.tg)
// - On Mobile: supports (1) Desktop Sync + Automatic Live OTA UI Updates and (2) Standalone On-Device Telegram WebSocket MTProto
(function () {
  if (window.tg && !window.__TGKID_FORCE_MOBILE__) return;

  const BUILTIN_CREDS = { apiId: 35407289, apiHash: '07f5a24887cfd2056572ea3141afbd68' };
  const APP_VERSION = window.__TGKID_BUNDLED_VERSION__ || '1.0.0';
  const CURRENT_HASH = window.__TGKID_ACTIVE_HASH__ || APP_VERSION;

  const listeners = new Map();
  const emit = (ch, data) => {
    const arr = listeners.get(ch);
    if (!arr) return;
    for (const fn of arr) {
      try { fn(data); } catch (e) { console.error('mobile event listener error', ch, e); }
    }
  };
  const on = (ch) => (cb) => {
    if (!listeners.has(ch)) listeners.set(ch, []);
    listeners.get(ch).push(cb);
  };

  // ---------- IndexedDB OTA Bundle Store ----------
  const OTA_DB = 'tgkid-ota-db';
  const OTA_STORE = 'bundles';
  function openOtaDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(OTA_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(OTA_STORE)) db.createObjectStore(OTA_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function saveOtaBundle(bundle) {
    const db = await openOtaDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(OTA_STORE, 'readwrite');
      tx.objectStore(OTA_STORE).put(bundle, 'active');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  // ---------- Pairing & Local Settings ----------
  function loadPair() {
    try { return JSON.parse(localStorage.getItem('tgkid-mobile-pair') || 'null'); } catch { return null; }
  }
  function savePair(p) {
    if (!p || !p.url) localStorage.removeItem('tgkid-mobile-pair');
    else localStorage.setItem('tgkid-mobile-pair', JSON.stringify({ url: String(p.url).replace(/\/+$/, ''), token: String(p.token || '').trim() }));
  }

  let localSettings = {
    sendReadReceipts: false,
    translateLang: 'en',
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
  };
  try {
    localSettings = { ...localSettings, ...JSON.parse(localStorage.getItem('tgkid-m-settings') || '{}') };
  } catch { /* defaults */ }
  const saveLocalSettings = () => localStorage.setItem('tgkid-m-settings', JSON.stringify(localSettings));

  // ---------- OTA Auto-Updater (Desktop Host + GitHub Release / Feed URL) ----------
  let pendingOtaBundle = null;
  let otaChecking = false;

  function resolveOtaUrlFromFeed(rawFeed) {
    const s = String(rawFeed || '').trim();
    if (!s) return '';
    try {
      const u = new URL(s);
      if (/^github\.com$/i.test(u.hostname)) {
        const m = /^\/([^/]+)\/([^/]+)/.exec(u.pathname);
        if (m) return `https://api.github.com/repos/${m[1]}/${m[2].replace(/\.git$/i, '')}/releases/latest`;
      }
      return u.toString();
    } catch { return ''; }
  }

  async function checkAndPullOta({ applyImmediately = false } = {}) {
    if (otaChecking) return null;
    otaChecking = true;
    try {
      const pair = loadPair();
      // 1) Check paired Desktop Host first (instant auto-update whenever Desktop updates!)
      if (pair && pair.url) {
        try {
          const mr = await fetch(`${pair.url}/mobile/manifest`, { cache: 'no-store' });
          if (mr.ok) {
            const manifest = await mr.json();
            if (manifest && manifest.ok && manifest.buildHash && manifest.buildHash !== CURRENT_HASH) {
              const br = await fetch(`${pair.url}/mobile/ota-bundle.json`, { cache: 'no-store' });
              if (br.ok) {
                const bundle = await br.json();
                if (bundle && bundle.ok && bundle.bodyHtml && bundle.rendererJs) {
                  await saveOtaBundle(bundle);
                  pendingOtaBundle = bundle;
                  if (applyImmediately) location.reload();
                  return { status: 'available', version: bundle.version, buildHash: bundle.buildHash, downloaded: true };
                }
              }
            }
          }
        } catch { /* desktop host offline */ }
      }

      // 2) Check Cloud / GitHub Releases OTA bundle (works even when PC is off)
      const feedUrl = resolveOtaUrlFromFeed(localSettings.updateFeedUrl);
      if (feedUrl) {
        const res = await fetch(feedUrl, { cache: 'no-store' });
        if (res.ok) {
          const j = await res.json();
          let bundleUrl = '';
          let remoteVer = '';
          if (j && j.tag_name && Array.isArray(j.assets)) {
            remoteVer = String(j.tag_name).replace(/^v/i, '');
            const asset = j.assets.find((a) => a && a.name === 'ota-bundle.json' && a.browser_download_url);
            if (asset) bundleUrl = asset.browser_download_url;
          } else if (j && j.bodyHtml && j.rendererJs) {
            if (j.buildHash && j.buildHash !== CURRENT_HASH) {
              await saveOtaBundle(j);
              pendingOtaBundle = j;
              if (applyImmediately) location.reload();
              return { status: 'available', version: j.version || APP_VERSION, buildHash: j.buildHash, downloaded: true };
            }
            return { status: 'up-to-date', version: j.version || APP_VERSION };
          } else if (j && j.otaBundleUrl) {
            bundleUrl = new URL(j.otaBundleUrl, feedUrl).toString();
            remoteVer = String(j.version || '').replace(/^v/i, '');
          }
          if (bundleUrl) {
            const br = await fetch(bundleUrl, { cache: 'no-store' });
            if (br.ok) {
              const bundle = await br.json();
              if (bundle && bundle.buildHash && bundle.buildHash !== CURRENT_HASH && bundle.bodyHtml && bundle.rendererJs) {
                await saveOtaBundle(bundle);
                pendingOtaBundle = bundle;
                if (applyImmediately) location.reload();
                return { status: 'available', version: bundle.version || remoteVer, buildHash: bundle.buildHash, downloaded: true };
              }
            }
          }
        }
      }
      return { status: 'up-to-date', version: APP_VERSION };
    } catch (e) {
      return { error: e.message || String(e) };
    } finally {
      otaChecking = false;
    }
  }

  // ---------- Desktop Sync Mode (RPC + SSE) ----------
  let sse = null;
  let desktopReachable = false;

  function connectDesktopSse() {
    if (sse) { try { sse.close(); } catch {} sse = null; }
    const pair = loadPair();
    if (!pair || !pair.url || !pair.token) return;
    try {
      const es = new EventSource(`${pair.url}/mobile/events?token=${encodeURIComponent(pair.token)}`);
      sse = es;
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.ch === 'mobile:hello' && msg.data && msg.data.buildHash && msg.data.buildHash !== CURRENT_HASH) {
            checkAndPullOta({ applyImmediately: true });
            return;
          }
          if (msg.ch) emit(msg.ch, msg.data);
        } catch { /* ignore */ }
      };
      es.onerror = () => { desktopReachable = false; };
    } catch { /* ignore */ }
  }

  async function rpcDesktop(channel, data, timeoutMs = 15000) {
    const pair = loadPair();
    if (!pair || !pair.url || !pair.token) throw new Error('NO_DESKTOP_PAIR');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${pair.url}/mobile/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-TGKID-Token': pair.token,
        },
        body: JSON.stringify({ channel, data: data || {} }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const errObj = await res.json().catch(() => ({}));
        throw new Error(errObj.error || `HTTP ${res.status}`);
      }
      desktopReachable = true;
      return await res.json();
    } finally {
      clearTimeout(t);
    }
  }

  // ---------- Standalone On-Device GramJS Engine (runs when PC is off) ----------
  const mStoreKey = 'tgkid-m-accounts';
  let mStore = { activeId: null, accounts: [] };
  try {
    const parsed = JSON.parse(localStorage.getItem(mStoreKey) || 'null');
    if (parsed && Array.isArray(parsed.accounts)) mStore = parsed;
  } catch { /* empty */ }
  const saveMStore = () => localStorage.setItem(mStoreKey, JSON.stringify(mStore));

  const mSessions = new Map(); // accId -> { id, client, entities, titles, msgs, vault }
  let mLoginClient = null;
  let mLoginPending = null;
  let mQrSeq = 0;

  function loadVault(accId) {
    try { return JSON.parse(localStorage.getItem(`tgkid-m-vault-${accId}`) || '{}'); } catch { return {}; }
  }
  function saveVault(ctx) {
    try { localStorage.setItem(`tgkid-m-vault-${ctx.id}`, JSON.stringify(ctx.vault)); } catch { /* quota */ }
  }

  function getVendor() {
    if (!window.TGVendor) throw new Error('Standalone Telegram engine not loaded');
    return window.TGVendor;
  }

  function userName(u) {
    if (!u) return '';
    return [u.firstName, u.lastName].filter(Boolean).join(' ') || u.title || u.username || '';
  }

  function getOrCreateMCtx(id) {
    if (!mSessions.has(id)) {
      mSessions.set(id, {
        id,
        client: null,
        connected: false,
        isPremium: false,
        entities: new Map(),
        titles: new Map(),
        rawMsgs: new Map(),
        mediaUrls: new Map(),
        storiesByPeer: new Map(),
        vault: loadVault(id),
      });
    }
    return mSessions.get(id);
  }

  async function makeBrowserClient(sessionStr = '') {
    const { TelegramClient, StringSession } = getVendor();
    const c = new TelegramClient(new StringSession(sessionStr), BUILTIN_CREDS.apiId, BUILTIN_CREDS.apiHash, {
      connectionRetries: 4,
      useWSS: true,
    });
    await c.connect();
    return c;
  }

  function serializeMobileMedia(m) {
    const { Api } = getVendor();
    const media = m && m.media;
    if (!media || media instanceof Api.MessageMediaEmpty || media instanceof Api.MessageMediaWebPage) return null;
    const spoiler = !!media.spoiler;
    if (media instanceof Api.MessageMediaPhoto) return { type: 'photo', hasThumb: true, spoiler };
    if (media instanceof Api.MessageMediaDocument && media.document) {
      const d = media.document;
      let type = 'file';
      let name = '';
      let duration = 0;
      let isSticker = false;
      let isAnimated = false;
      let emoji = '';
      for (const a of d.attributes || []) {
        if (a instanceof Api.DocumentAttributeFilename) name = a.fileName;
        else if (a instanceof Api.DocumentAttributeSticker) { isSticker = true; emoji = a.alt || ''; }
        else if (Api.DocumentAttributeAnimated && a instanceof Api.DocumentAttributeAnimated) isAnimated = true;
        else if (a instanceof Api.DocumentAttributeVideo) { type = 'video'; duration = Number(a.duration) || 0; }
        else if (a instanceof Api.DocumentAttributeAudio) { type = a.voice ? 'voice' : 'audio'; duration = Number(a.duration) || 0; }
      }
      if (isSticker) type = 'sticker';
      else if (isAnimated) type = 'gif';
      return { type, name, size: Number(String(d.size || 0)), mime: d.mimeType || '', duration, emoji, spoiler };
    }
    return { type: 'other', spoiler };
  }

  function serializeMobileMsg(ctx, chatId, m) {
    const { getPeerId } = getVendor();
    ctx.rawMsgs.set(`${chatId}:${m.id}`, m);
    let senderId = '';
    try { if (m.fromId) senderId = String(getPeerId(m.fromId)); } catch {}
    const senderEnt = senderId ? ctx.entities.get(senderId) : null;
    const msg = {
      id: m.id,
      text: m.message || '',
      date: (m.date || 0) * 1000,
      out: !!m.out,
      edited: !!m.editDate,
      senderId: senderId || undefined,
      sender: userName(senderEnt) || (senderId && ctx.titles.get(senderId)) || '',
      replyTo: m.replyTo && m.replyTo.replyToMsgId ? m.replyTo.replyToMsgId : null,
      media: serializeMobileMedia(m),
    };
    if (!ctx.vault[chatId]) ctx.vault[chatId] = { title: ctx.titles.get(chatId) || chatId, msgs: {} };
    const prevStored = ctx.vault[chatId].msgs[m.id];
    if (prevStored && prevStored.text && msg.text && prevStored.text !== msg.text) {
      msg.prev = [...(prevStored.prev || []), prevStored.text].slice(-5);
    } else if (prevStored && prevStored.prev) {
      msg.prev = prevStored.prev;
    }
    ctx.vault[chatId].msgs[m.id] = { ...(prevStored || {}), ...msg };
    return ctx.vault[chatId].msgs[m.id];
  }

  function attachMobileLive(ctx) {
    const { NewMessage, Raw, Api, getPeerId } = getVendor();
    ctx.client.addEventHandler((ev) => {
      const m = ev.message;
      if (!m) return;
      let chatId = '';
      try { chatId = String(getPeerId(m.peerId)); } catch { chatId = String(m.chatId || ''); }
      if (!chatId) return;
      const sm = serializeMobileMsg(ctx, chatId, m);
      saveVault(ctx);
      emit('tg:new-message', { accountId: ctx.id, chatId, chatTitle: ctx.titles.get(chatId) || chatId, message: sm, muted: false });
    }, new NewMessage({}));

    ctx.client.addEventHandler((upd) => {
      if (upd instanceof Api.UpdateDeleteChannelMessages) {
        const cid = '-100' + String(upd.channelId);
        const bucket = ctx.vault[cid];
        if (bucket) {
          const ids = [];
          for (const id of upd.messages || []) {
            if (bucket.msgs[id] && !bucket.msgs[id].deleted) {
              bucket.msgs[id].deleted = true;
              bucket.msgs[id].deletedAt = Date.now();
              ids.push(id);
            }
          }
          if (ids.length) { saveVault(ctx); emit('tg:deleted', { accountId: ctx.id, chatId: cid, ids }); }
        }
      } else if (upd instanceof Api.UpdateDeleteMessages) {
        for (const [cid, bucket] of Object.entries(ctx.vault)) {
          const ids = [];
          for (const id of upd.messages || []) {
            if (bucket.msgs[id] && !bucket.msgs[id].deleted) {
              bucket.msgs[id].deleted = true;
              bucket.msgs[id].deletedAt = Date.now();
              ids.push(id);
            }
          }
          if (ids.length) { saveVault(ctx); emit('tg:deleted', { accountId: ctx.id, chatId: cid, ids }); }
        }
      }
    }, new Raw({}));
  }

  async function ensureMobileAccount(acc) {
    const ctx = getOrCreateMCtx(acc.id);
    if (ctx.client && ctx.connected) return ctx;
    const c = await makeBrowserClient(acc.session);
    if (!(await c.checkAuthorization())) throw new Error('SESSION_EXPIRED');
    const me = await c.getMe();
    acc.name = userName(me) || acc.name;
    acc.username = me.username || '';
    acc.phone = me.phone || acc.phone || '';
    acc.premium = !!me.premium;
    acc.session = c.session.save();
    saveMStore();
    ctx.client = c;
    ctx.connected = true;
    ctx.isPremium = !!me.premium;
    attachMobileLive(ctx);
    return ctx;
  }

  async function registerMobileLogin(c) {
    const me = await c.getMe();
    const id = String(me.id);
    const session = c.session.save();
    const existing = mStore.accounts.find((a) => a.id === id);
    const entry = {
      id,
      session,
      name: userName(me) || 'Me',
      username: me.username || '',
      phone: me.phone || '',
      premium: !!me.premium,
      avatar: existing ? existing.avatar : null,
    };
    if (existing) Object.assign(existing, entry);
    else mStore.accounts.push(entry);
    mStore.activeId = id;
    saveMStore();
    const ctx = getOrCreateMCtx(id);
    ctx.client = c;
    ctx.connected = true;
    ctx.isPremium = !!me.premium;
    attachMobileLive(ctx);
    return {
      ok: true,
      me: { ...entry, online: true, unread: 0 },
      accounts: mStore.accounts.map((a) => ({ ...a, online: a.id === id, unread: 0 })),
      activeId: id,
    };
  }

  const activeMCtx = () => {
    const ctx = mSessions.get(mStore.activeId);
    if (!ctx || !ctx.client) throw new Error('Not signed in');
    return ctx;
  };

  async function downloadAsDataUrl(ctx, target, fallbackMime = 'image/jpeg') {
    const { Buffer } = getVendor();
    const buf = await ctx.client.downloadMedia(target, {});
    if (!buf || !buf.length) throw new Error('Media unavailable');
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    let mime = fallbackMime;
    if (b.length > 12 && b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP') mime = 'image/webp';
    else if (b.length > 4 && b[0] === 0x89 && b[1] === 0x50) mime = 'image/png';
    else if (b.length > 6 && b.slice(0, 3).toString('ascii') === 'GIF') mime = 'image/gif';
    return `data:${mime};base64,${b.toString('base64')}`;
  }

  // Standalone RPC table
  const standaloneHandlers = {
    'settings:get': async () => localSettings,
    'settings:set': async (patch) => { localSettings = { ...localSettings, ...(patch || {}) }; saveLocalSettings(); return localSettings; },
    'tg:stream-info': async () => ({ ok: false, baseUrl: '', token: '' }),
    'auth:default-creds': async () => ({ hasCreds: true, builtIn: true, ...BUILTIN_CREDS }),
    'auth:restore': async () => {
      for (const acc of mStore.accounts) {
        try {
          await ensureMobileAccount(acc);
          mStore.activeId = acc.id;
          saveMStore();
          return {
            state: 'ready',
            me: { ...acc, online: true, unread: 0 },
            accounts: mStore.accounts.map((a) => ({ ...a, online: a.id === acc.id, unread: 0 })),
            activeId: acc.id,
          };
        } catch { /* try next */ }
      }
      return { state: 'login', hasCreds: true, builtIn: true, ...BUILTIN_CREDS, accounts: [], activeId: null };
    },
    'auth:qr-start': async () => {
      const { Api, QRCode, Buffer } = getVendor();
      const seq = ++mQrSeq;
      if (mLoginClient) { try { await mLoginClient.disconnect(); } catch {} mLoginClient = null; }
      const c = await makeBrowserClient('');
      mLoginClient = c;
      (async () => {
        while (seq === mQrSeq && mLoginClient === c) {
          try {
            const res = await c.invoke(new Api.auth.ExportLoginToken({
              apiId: BUILTIN_CREDS.apiId,
              apiHash: BUILTIN_CREDS.apiHash,
              exceptIds: [],
            }));
            if (seq !== mQrSeq) return;
            if (res instanceof Api.auth.LoginTokenSuccess) {
              mLoginClient = null;
              const done = await registerMobileLogin(c);
              emit('auth:qr-done', done);
              return;
            }
            if (res instanceof Api.auth.LoginTokenMigrateTo) {
              await c._switchDC(res.dcId);
              const res2 = await c.invoke(new Api.auth.ImportLoginToken({ token: res.token }));
              if (res2 instanceof Api.auth.LoginTokenSuccess) {
                mLoginClient = null;
                const done = await registerMobileLogin(c);
                emit('auth:qr-done', done);
                return;
              }
            }
            if (res.token) {
              const b64url = Buffer.from(res.token).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
              const qr = await QRCode.toDataURL(`tg://login?token=${b64url}`, { margin: 1, width: 230 });
              emit('auth:qr', { qr, expires: (res.expires || 0) * 1000 });
            }
            await new Promise((r) => setTimeout(r, 2500));
          } catch (e) {
            if (/SESSION_PASSWORD_NEEDED/i.test(e.errorMessage || e.message || '')) {
              const pwd = await c.invoke(new Api.account.GetPassword());
              emit('auth:qr-password', { hint: pwd.hint || '' });
              return;
            }
            emit('auth:qr-error', { error: e.errorMessage || e.message || String(e) });
            return;
          }
        }
      })();
      return { ok: true };
    },
    'auth:qr-password': async ({ password }) => {
      const { Api, computeCheck } = getVendor();
      if (!mLoginClient) return { ok: false, error: 'QR session expired' };
      const pwd = await mLoginClient.invoke(new Api.account.GetPassword());
      const check = await computeCheck(pwd, password);
      await mLoginClient.invoke(new Api.auth.CheckPassword({ password: check }));
      const c = mLoginClient;
      mLoginClient = null;
      return await registerMobileLogin(c);
    },
    'auth:qr-cancel': async () => { mQrSeq++; if (mLoginClient) { try { await mLoginClient.disconnect(); } catch {} mLoginClient = null; } return { ok: true }; },
    'auth:send-code': async ({ phone }) => {
      const { Api } = getVendor();
      mQrSeq++;
      if (mLoginClient) { try { await mLoginClient.disconnect(); } catch {} }
      const c = await makeBrowserClient('');
      mLoginClient = c;
      const res = await c.invoke(new Api.auth.SendCode({
        phoneNumber: String(phone).trim(),
        apiId: BUILTIN_CREDS.apiId,
        apiHash: BUILTIN_CREDS.apiHash,
        settings: new Api.CodeSettings({}),
      }));
      mLoginPending = { phone: String(phone).trim(), phoneCodeHash: res.phoneCodeHash };
      return { ok: true };
    },
    'auth:sign-in': async ({ code }) => {
      const { Api } = getVendor();
      try {
        await mLoginClient.invoke(new Api.auth.SignIn({
          phoneNumber: mLoginPending.phone,
          phoneCodeHash: mLoginPending.phoneCodeHash,
          phoneCode: String(code).trim(),
        }));
        const c = mLoginClient;
        mLoginClient = null;
        return await registerMobileLogin(c);
      } catch (e) {
        if (/SESSION_PASSWORD_NEEDED/i.test(e.errorMessage || e.message || '')) {
          const pwd = await mLoginClient.invoke(new Api.account.GetPassword());
          return { ok: false, needPassword: true, hint: pwd.hint || '' };
        }
        return { ok: false, error: e.errorMessage || e.message || String(e) };
      }
    },
    'auth:password': async ({ password }) => {
      const { Api, computeCheck } = getVendor();
      const pwd = await mLoginClient.invoke(new Api.account.GetPassword());
      const check = await computeCheck(pwd, password);
      await mLoginClient.invoke(new Api.auth.CheckPassword({ password: check }));
      const c = mLoginClient;
      mLoginClient = null;
      return await registerMobileLogin(c);
    },
    'auth:logout': async ({ accountId } = {}) => {
      const target = accountId || mStore.activeId;
      mStore.accounts = mStore.accounts.filter((a) => a.id !== target);
      const ctx = mSessions.get(target);
      if (ctx && ctx.client) { try { await ctx.client.disconnect(); } catch {} }
      mSessions.delete(target);
      if (mStore.accounts.length) {
        const next = mStore.accounts[0];
        await ensureMobileAccount(next);
        mStore.activeId = next.id;
        saveMStore();
        return { ok: true, switched: true, me: { ...next, online: true }, accounts: mStore.accounts, activeId: next.id };
      }
      mStore.activeId = null;
      saveMStore();
      return { ok: true, empty: true, accounts: [], activeId: null, hasCreds: true, builtIn: true, ...BUILTIN_CREDS };
    },
    'accounts:list': async () => ({
      ok: true,
      accounts: mStore.accounts.map((a) => ({ ...a, online: mSessions.has(a.id), unread: 0 })),
      activeId: mStore.activeId,
      builtIn: true,
    }),
    'accounts:switch': async ({ accountId }) => {
      const acc = mStore.accounts.find((a) => a.id === String(accountId));
      if (!acc) return { ok: false, error: 'Account not found' };
      await ensureMobileAccount(acc);
      mStore.activeId = acc.id;
      saveMStore();
      return { ok: true, me: { ...acc, online: true }, accounts: mStore.accounts, activeId: acc.id };
    },
    'tg:chats': async () => {
      const ctx = activeMCtx();
      const [mainDialogs, archDialogs] = await Promise.all([
        ctx.client.getDialogs({ limit: 120, folder: 0 }),
        ctx.client.getDialogs({ limit: 80, folder: 1 }).catch(() => []),
      ]);
      const mapD = (d, arch) => {
        const id = String(d.id);
        const title = d.title || d.name || 'Chat';
        ctx.entities.set(id, d.entity);
        ctx.titles.set(id, title);
        const last = d.message ? serializeMobileMsg(ctx, id, d.message) : null;
        const mu = d.dialog && d.dialog.notifySettings && d.dialog.notifySettings.muteUntil;
        return {
          id,
          title,
          unread: d.unreadCount || 0,
          muted: !!(mu && mu > Date.now() / 1000),
          pinned: !!(d.pinned && !arch),
          archived: arch || (d.dialog && d.dialog.folderId === 1),
          type: d.isChannel ? (d.isGroup ? 'group' : 'channel') : d.isGroup ? 'group' : 'user',
          premium: !!(d.entity && d.entity.premium),
          last,
        };
      };
      const seen = new Set();
      const chats = [];
      for (const d of mainDialogs) { seen.add(String(d.id)); chats.push(mapD(d, false)); }
      for (const d of archDialogs) { if (!seen.has(String(d.id))) chats.push(mapD(d, true)); }
      saveVault(ctx);
      return { ok: true, chats };
    },
    'tg:folders': async () => ({ ok: true, folders: [{ id: 'all', title: 'All', isDefault: true }] }),
    'tg:messages': async ({ chatId, limit = 40, offsetId = 0 }) => {
      const ctx = activeMCtx();
      const ent = ctx.entities.get(String(chatId)) || chatId;
      const list = await ctx.client.getMessages(ent, { limit, ...(offsetId ? { offsetId } : {}) });
      const fetchedIds = new Set(list.map((x) => x.id));
      const msgs = list.map((m) => serializeMobileMsg(ctx, String(chatId), m)).reverse();
      if (!offsetId && ctx.vault[chatId]) {
        const min = msgs.length ? msgs[0].id : 0;
        for (const vm of Object.values(ctx.vault[chatId].msgs)) {
          if (vm.id >= min && !fetchedIds.has(vm.id)) {
            vm.deleted = true;
            vm.deletedAt = vm.deletedAt || Date.now();
            msgs.push(vm);
          }
        }
        msgs.sort((a, b) => a.id - b.id);
      }
      saveVault(ctx);
      return { ok: true, messages: msgs, hasMore: list.length >= limit };
    },
    'tg:history': async ({ chatId }) => {
      const ctx = activeMCtx();
      const bucket = ctx.vault[chatId];
      const msgs = bucket ? Object.values(bucket.msgs).sort((a, b) => a.id - b.id).slice(-50) : [];
      return { ok: true, messages: msgs };
    },
    'tg:send': async ({ chatId, text, replyTo, silent }) => {
      const ctx = activeMCtx();
      const m = await ctx.client.sendMessage(ctx.entities.get(String(chatId)) || chatId, {
        message: text,
        replyTo: replyTo || undefined,
        silent: !!silent,
      });
      const sm = serializeMobileMsg(ctx, String(chatId), m);
      saveVault(ctx);
      return { ok: true, message: sm };
    },
    'tg:edit': async ({ chatId, id, text }) => {
      const ctx = activeMCtx();
      await ctx.client.editMessage(ctx.entities.get(String(chatId)) || chatId, { message: Number(id), text });
      return { ok: true };
    },
    'tg:delete': async ({ chatId, ids, revoke = true }) => {
      const ctx = activeMCtx();
      await ctx.client.deleteMessages(ctx.entities.get(String(chatId)) || chatId, ids, { revoke });
      return { ok: true };
    },
    'tg:mark-read': async ({ chatId }) => {
      const ctx = activeMCtx();
      await ctx.client.markAsRead(ctx.entities.get(String(chatId)) || chatId);
      return { ok: true };
    },
    'tg:archive-chat': async ({ chatId, archived }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const peer = await ctx.client.getInputEntity(ctx.entities.get(String(chatId)) || chatId);
      await ctx.client.invoke(new Api.folders.EditPeerFolders({
        folderPeers: [new Api.InputFolderPeer({ peer, folderId: archived ? 1 : 0 })],
      }));
      return { ok: true, archived: !!archived };
    },
    'tg:avatar': async ({ id }) => {
      const ctx = activeMCtx();
      const key = 'av:' + id;
      if (ctx.mediaUrls.has(key)) return { ok: true, url: ctx.mediaUrls.get(key) };
      const ent = ctx.entities.get(String(id));
      if (!ent) return { ok: false };
      const { Buffer } = getVendor();
      const buf = await ctx.client.downloadProfilePhoto(ent, { isBig: false });
      if (!buf || !buf.length) return { ok: false };
      const url = 'data:image/jpeg;base64,' + Buffer.from(buf).toString('base64');
      ctx.mediaUrls.set(key, url);
      return { ok: true, url };
    },
    'tg:photo': async ({ chatId, id }) => {
      const ctx = activeMCtx();
      const key = `${chatId}:${id}`;
      if (ctx.mediaUrls.has(key)) return { ok: true, url: ctx.mediaUrls.get(key) };
      let m = ctx.rawMsgs.get(key);
      if (!m) {
        const [fetched] = await ctx.client.getMessages(ctx.entities.get(String(chatId)) || chatId, { ids: Number(id) });
        m = fetched;
      }
      if (!m) return { ok: false, error: 'Media not found' };
      const url = await downloadAsDataUrl(ctx, m);
      ctx.mediaUrls.set(key, url);
      return { ok: true, url };
    },
    'tg:audio': async ({ chatId, id }) => {
      const ctx = activeMCtx();
      const key = `aud:${chatId}:${id}`;
      if (ctx.mediaUrls.has(key)) return { ok: true, url: ctx.mediaUrls.get(key) };
      let m = ctx.rawMsgs.get(`${chatId}:${id}`);
      if (!m) {
        const [fetched] = await ctx.client.getMessages(ctx.entities.get(String(chatId)) || chatId, { ids: Number(id) });
        m = fetched;
      }
      if (!m) return { ok: false, error: 'Audio not found' };
      const url = await downloadAsDataUrl(ctx, m, 'audio/ogg');
      ctx.mediaUrls.set(key, url);
      return { ok: true, url };
    },
    'archive:list': async ({ kind }) => {
      const ctx = mSessions.get(mStore.activeId);
      if (!ctx) return { ok: true, items: [] };
      const items = [];
      for (const [chatId, bucket] of Object.entries(ctx.vault)) {
        for (const m of Object.values(bucket.msgs || {})) {
          const hit = kind === 'all' ? !!(m.deleted || (m.prev && m.prev.length))
            : kind === 'edited' ? !!(m.prev && m.prev.length) : !!m.deleted;
          if (hit) items.push({ ...m, chatId, chatTitle: bucket.title || chatId });
        }
      }
      items.sort((a, b) => (b.deletedAt || b.date) - (a.deletedAt || a.date));
      return { ok: true, items };
    },
    'tg:stories-list': async () => {
      const { Api, getPeerId } = getVendor();
      const ctx = activeMCtx();
      if (!Api.stories || !Api.stories.GetAllStories) return { ok: true, peers: [] };
      const res = await ctx.client.invoke(new Api.stories.GetAllStories({ hidden: false }));
      for (const u of res.users || []) { const pid = String(getPeerId(u)); ctx.entities.set(pid, u); ctx.titles.set(pid, userName(u)); }
      for (const c of res.chats || []) { const pid = String(getPeerId(c)); ctx.entities.set(pid, c); ctx.titles.set(pid, c.title || 'Chat'); }
      const peers = [];
      for (const ps of res.peerStories || []) {
        const peerId = String(getPeerId(ps.peer));
        const ent = ctx.entities.get(peerId);
        const stories = (ps.stories || []).filter((s) => s instanceof Api.StoryItem);
        if (!stories.length) continue;
        if (!ctx.storiesByPeer.has(peerId)) ctx.storiesByPeer.set(peerId, new Map());
        stories.forEach((s) => ctx.storiesByPeer.get(peerId).set(s.id, s));
        const maxReadId = ps.maxReadId || 0;
        peers.push({
          id: peerId,
          title: (ent && (userName(ent) || ent.title)) || ctx.titles.get(peerId) || 'Story',
          isSelf: !!(ent && ent.self),
          premium: !!(ent && ent.premium),
          maxReadId,
          totalCount: stories.length,
          unreadCount: stories.filter((s) => s.id > maxReadId).length,
          latestDate: Math.max(...stories.map((s) => (s.date || 0) * 1000)),
          stories: stories.map((s) => ({
            id: s.id,
            date: (s.date || 0) * 1000,
            caption: s.caption || '',
            out: !!s.out,
            hasViewers: !!(s.views && s.views.hasViewers),
            viewsCount: (s.views && s.views.viewsCount) || 0,
            reactionsCount: (s.views && s.views.reactionsCount) || 0,
          })),
        });
      }
      return { ok: true, peers };
    },
    'tg:stories-peer': async ({ peerId }) => {
      const { Api, getPeerId } = getVendor();
      const ctx = activeMCtx();
      const ent = ctx.entities.get(String(peerId)) || await ctx.client.getEntity(peerId);
      const inputPeer = await ctx.client.getInputEntity(ent);
      const res = await ctx.client.invoke(new Api.stories.GetPeerStories({ peer: inputPeer }));
      const ps = res && res.stories;
      const canonId = String(getPeerId(ent));
      if (!ctx.storiesByPeer.has(canonId)) ctx.storiesByPeer.set(canonId, new Map());
      const items = ((ps && ps.stories) || []).filter((s) => s instanceof Api.StoryItem).map((s) => {
        ctx.storiesByPeer.get(canonId).set(s.id, s);
        return {
          id: s.id,
          date: (s.date || 0) * 1000,
          caption: s.caption || '',
          out: !!s.out,
          hasViewers: !!(s.views && s.views.hasViewers),
          viewsCount: (s.views && s.views.viewsCount) || 0,
          reactionsCount: (s.views && s.views.reactionsCount) || 0,
        };
      });
      return {
        ok: true,
        peer: { id: canonId, title: userName(ent) || ent.title || 'Story', isSelf: !!ent.self, premium: !!ent.premium },
        maxReadId: (ps && ps.maxReadId) || 0,
        stories: items,
      };
    },
    'tg:story-media': async ({ peerId, storyId }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const raw = ctx.storiesByPeer.get(String(peerId)) && ctx.storiesByPeer.get(String(peerId)).get(Number(storyId));
      if (!raw || !raw.media) return { ok: false, error: 'Story media unavailable' };
      const isVid = raw.media instanceof Api.MessageMediaDocument && ((raw.media.document && raw.media.document.mimeType) || '').startsWith('video/');
      const url = await downloadAsDataUrl(ctx, raw.media, isVid ? 'video/mp4' : 'image/jpeg');
      return { ok: true, mediaType: isVid ? 'video' : 'photo', url };
    },
    'tg:story-views': async ({ peerId, storyId, offset = '', limit = 50, q = '', justContacts = false, reactionsFirst = true, forwardsFirst = false }) => {
      const { Api, getPeerId } = getVendor();
      const ctx = activeMCtx();
      const ent = peerId ? (ctx.entities.get(String(peerId)) || await ctx.client.getEntity(peerId)) : await ctx.client.getMe();
      const inputPeer = await ctx.client.getInputEntity(ent);
      const args = { peer: inputPeer, id: Number(storyId), offset: String(offset || ''), limit: Number(limit) || 50, justContacts: !!justContacts, reactionsFirst: !!reactionsFirst, forwardsFirst: !!forwardsFirst };
      if (q && String(q).trim()) args.q = String(q).trim();
      const res = await ctx.client.invoke(new Api.stories.GetStoryViewsList(args));
      for (const u of res.users || []) { const pid = String(getPeerId(u)); ctx.entities.set(pid, u); ctx.titles.set(pid, userName(u)); }
      const items = (res.views || []).filter((v) => v instanceof Api.StoryView).map((v) => {
        const uid = String(v.userId);
        const u = ctx.entities.get(uid);
        return {
          kind: 'view',
          userId: uid,
          title: userName(u) || ctx.titles.get(uid) || `User ${uid}`,
          username: (u && u.username) || '',
          premium: !!(u && u.premium),
          date: (v.date || 0) * 1000,
          reaction: v.reaction && v.reaction.emoticon ? { emoji: v.reaction.emoticon, key: v.reaction.emoticon } : null,
        };
      });
      return { ok: true, count: res.count || items.length, viewsCount: res.viewsCount || 0, forwardsCount: res.forwardsCount || 0, reactionsCount: res.reactionsCount || 0, nextOffset: res.nextOffset || '', items };
    },
    'tg:content-settings-get': async () => ({ ok: true, sensitiveEnabled: false, sensitiveCanChange: false }),
    'tg:global-privacy-get': async () => ({ ok: true, keepArchivedUnmuted: false, archiveAndMuteNewNoncontactPeers: false }),
    'tg:reactions-available': async () => ({ ok: true, reactions: ['\u2764\uFE0F', '\uD83D\uDD25', '\uD83D\uDC4D', '\uD83C\uDF89', '\uD83D\uDE02'].map((emoji) => ({ emoji, premium: false })) }),
    'update:info': async () => ({
      ok: true,
      version: APP_VERSION,
      packaged: true,
      installMode: loadPair() ? 'mobile-synced' : 'mobile-standalone',
      updateFeedUrl: localSettings.updateFeedUrl || '',
      autoCheckUpdates: !!localSettings.autoCheckUpdates,
      downloaded: pendingOtaBundle ? { path: 'ota://cached', version: pendingOtaBundle.version, size: JSON.stringify(pendingOtaBundle).length } : null,
    }),
    'update:check': async ({ feedUrl } = {}) => {
      if (feedUrl !== undefined) { localSettings.updateFeedUrl = String(feedUrl).trim(); saveLocalSettings(); }
      const res = await checkAndPullOta({ applyImmediately: false });
      if (res && res.error) return { ok: false, error: res.error };
      if (res && res.status === 'available') {
        return { ok: true, status: 'available', currentVersion: APP_VERSION, version: res.version || APP_VERSION, notes: 'Live OTA UI & feature update ready — tap Install & Restart to apply instantly without reinstalling.' };
      }
      return { ok: true, status: 'up-to-date', currentVersion: APP_VERSION, version: APP_VERSION };
    },
    'update:install': async () => { location.reload(); return { ok: true, relaunching: true }; },
  };

  async function dispatch(channel, data) {
    // Update & local window handlers always work locally on mobile
    if (channel.startsWith('win:')) return { ok: true, maximized: false };
    if (channel === 'open-external' && data && data.url) { window.open(data.url, '_blank'); return { ok: true }; }
    if (channel === 'update:info' || channel === 'update:check' || channel === 'update:install') {
      return standaloneHandlers[channel](data || {});
    }

    const pair = loadPair();
    if (pair && pair.url && pair.token) {
      try {
        return await rpcDesktop(channel, data, channel === 'auth:restore' ? 5000 : 18000);
      } catch (e) {
        if (channel !== 'auth:restore' && desktopReachable) {
          return { ok: false, error: e.message || String(e) };
        }
      }
    }

    if (standaloneHandlers[channel]) {
      try {
        return await standaloneHandlers[channel](data || {});
      } catch (e) {
        return { ok: false, error: e.errorMessage || e.message || String(e) };
      }
    }
    return { ok: false, error: `Unsupported in standalone mobile mode: ${channel} (connect to Desktop Sync for full access)` };
  }

  const call = (ch) => (data) => dispatch(ch, data);

  window.tg = {
    restore: call('auth:restore'),
    defaultCreds: call('auth:default-creds'),
    sendCode: call('auth:send-code'),
    signIn: call('auth:sign-in'),
    password: call('auth:password'),
    logout: call('auth:logout'),
    accountsList: call('accounts:list'),
    switchAccount: call('accounts:switch'),
    toggleAccountLive: call('accounts:toggle-live'),
    chats: call('tg:chats'),
    folders: call('tg:folders'),
    messages: call('tg:messages'),
    history: call('tg:history'),
    send: call('tg:send'),
    sendFile: call('tg:send-file'),
    edit: call('tg:edit'),
    remove: call('tg:delete'),
    forward: call('tg:forward'),
    markRead: call('tg:mark-read'),
    search: call('tg:search'),
    resolve: call('tg:resolve'),
    avatar: call('tg:avatar'),
    photo: call('tg:photo'),
    audio: call('tg:audio'),
    pinChat: call('tg:pin-chat'),
    archiveChat: call('tg:archive-chat'),
    profile: call('tg:profile'),
    mute: call('tg:mute'),
    block: call('tg:block'),
    addContact: call('tg:contact-add'),
    deleteContact: call('tg:contact-delete'),
    sharedMedia: call('tg:shared-media'),
    commonChats: call('tg:common-chats'),
    download: call('tg:download'),
    downloadChatMedia: call('tg:download-chat-media'),
    downloadCancel: call('tg:download-cancel'),
    onDownloadProgress: on('tg:download-progress'),
    contentSettingsGet: call('tg:content-settings-get'),
    contentSettingsSet: call('tg:content-settings-set'),
    archiveList: call('archive:list'),
    archiveExport: call('archive:export'),
    globalPrivacyGet: call('tg:global-privacy-get'),
    globalPrivacySet: call('tg:global-privacy-set'),
    storiesList: call('tg:stories-list'),
    storiesPeer: call('tg:stories-peer'),
    storyMedia: call('tg:story-media'),
    storyRead: call('tg:story-read'),
    storyReact: call('tg:story-react'),
    storyViews: call('tg:story-views'),
    qrStart: call('auth:qr-start'),
    qrPassword: call('auth:qr-password'),
    qrCancel: call('auth:qr-cancel'),
    reactionsAvailable: call('tg:reactions-available'),
    react: call('tg:react'),
    emojiPacks: call('tg:emoji-packs'),
    emojiPackItems: call('tg:emoji-pack-items'),
    emojiSearchSets: call('tg:emoji-search-sets'),
    emojiInstallPack: call('tg:emoji-install-pack'),
    emojiMedia: call('tg:emoji-media'),
    translate: call('tg:translate'),
    transcribe: call('tg:transcribe'),
    onQr: on('auth:qr'),
    onQrPassword: on('auth:qr-password'),
    onQrError: on('auth:qr-error'),
    onQrDone: on('auth:qr-done'),
    onReactions: on('tg:reactions'),
    onTranscribed: on('tg:transcribed'),
    onAccountsUpdated: on('accounts:updated'),
    getSettings: call('settings:get'),
    setSettings: call('settings:set'),
    streamInfo: call('tg:stream-info'),
    updateProfile: call('tg:update-profile'),
    clearCache: call('tg:clear-cache'),
    openExternal: call('open-external'),
    updateInfo: call('update:info'),
    updateCheck: call('update:check'),
    updateDownload: call('update:download'),
    updatePickFile: call('update:pick-file'),
    updateInstall: call('update:install'),
    onUpdateProgress: on('update:progress'),
    mobileSyncInfo: async () => ({ ok: false }),
    mobileSyncToggle: async () => ({ ok: false }),
    winMinimize: call('win:minimize'),
    winMaximize: call('win:maximize'),
    winClose: call('win:close'),
    winIsMaximized: call('win:is-maximized'),
    onWinMaximized: on('win:maximized'),
    onNewMessage: on('tg:new-message'),
    onFolderPeers: on('tg:folder-peers'),
    onDeleted: on('tg:deleted'),
    onEdited: on('tg:edited'),
  };

  // ---------- Wire Mobile UI Controls & Background OTA ----------
  function initMobileUi() {
    document.body.classList.add('is-mobile');
    const pairCard = document.getElementById('mobile-pair-card');
    if (pairCard) pairCard.classList.remove('hidden');
    const p = loadPair();
    const urlInput = document.getElementById('mpair-url');
    const tokInput = document.getElementById('mpair-token');
    const stBox = document.getElementById('mpair-status');
    if (urlInput && p && p.url) urlInput.value = p.url;
    if (tokInput && p && p.token) tokInput.value = p.token;
    if (stBox) {
      stBox.textContent = p && p.url
        ? `Paired with ${p.url} · Active OTA build: ${CURRENT_HASH}`
        : `Standalone Phone Mode · Active build: ${CURRENT_HASH}`;
    }

    const saveBtn = document.getElementById('mpair-save');
    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        const nextUrl = (urlInput ? urlInput.value : '').trim().replace(/\/+$/, '');
        const nextTok = (tokInput ? tokInput.value : '').trim();
        if (!nextUrl) return;
        savePair({ url: nextUrl, token: nextTok });
        if (stBox) stBox.textContent = `Connecting to ${nextUrl}...`;
        await checkAndPullOta({ applyImmediately: true });
        location.reload();
      });
    }
    const standBtn = document.getElementById('mpair-standalone');
    if (standBtn) {
      standBtn.addEventListener('click', () => {
        savePair(null);
        location.reload();
      });
    }

    connectDesktopSse();
    setTimeout(() => checkAndPullOta({ applyImmediately: true }), 2200);
    setInterval(() => checkAndPullOta({ applyImmediately: true }), 30000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) checkAndPullOta({ applyImmediately: true });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMobileUi, { once: true });
  } else {
    initMobileUi();
  }
})();
