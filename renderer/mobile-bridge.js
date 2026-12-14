// TG-KID Hybrid Mobile Runtime (Android .apk & iOS .ipa)
// - No-op on Electron Desktop (where preload.js already exposes window.tg)
// - On Mobile: supports (1) Desktop Sync + Automatic Live OTA UI Updates and (2) Full Standalone Telegram WebSocket MTProto
(function () {
  if (window.tg && !window.__TGKID_FORCE_MOBILE__) return;

  const BUILTIN_CREDS = { apiId: 35407289, apiHash: '07f5a24887cfd2056572ea3141afbd68' };
  const APP_VERSION = window.__TGKID_BUNDLED_VERSION__ || '1.0.5';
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
    appIcon: 'logo',
  };
  try {
    localSettings = { ...localSettings, ...JSON.parse(localStorage.getItem('tgkid-m-settings') || '{}') };
  } catch { /* defaults */ }
  const saveLocalSettings = () => localStorage.setItem('tgkid-m-settings', JSON.stringify(localSettings));

  function applyMobileNativeIcon(key) {
    const k = key === 'icon' ? 'icon' : 'logo';
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tgkidIcon) {
        window.webkit.messageHandlers.tgkidIcon.postMessage(k);
      }
    } catch {}
    try {
      if (window.TGKidAndroidIcon && typeof window.TGKidAndroidIcon.setIcon === 'function') {
        window.TGKidAndroidIcon.setIcon(k);
      }
    } catch {}
  }

  window.__tgkidMobileNotify = {
    requestPermission: function () {
      try {
        if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tgkidNotify) {
          window.webkit.messageHandlers.tgkidNotify.postMessage({ action: 'request' });
        }
      } catch {}
      try {
        if (window.TGKidAndroidNotify && typeof window.TGKidAndroidNotify.requestPermission === 'function') {
          window.TGKidAndroidNotify.requestPermission();
        }
      } catch {}
    },
    show: function (opts) {
      const p = opts || {};
      const title = String(p.title || 'TG-KID');
      const body = String(p.body || 'New message');
      const chatId = String(p.chatId || '');
      const sound = !!p.sound;
      try {
        if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tgkidNotify) {
          window.webkit.messageHandlers.tgkidNotify.postMessage({ action: 'show', title, body, chatId, sound });
          return true;
        }
      } catch {}
      try {
        if (window.TGKidAndroidNotify && typeof window.TGKidAndroidNotify.show === 'function') {
          window.TGKidAndroidNotify.show(title, body, chatId, sound);
          return true;
        }
      } catch {}
      return false;
    },
    setBadge: function (count) {
      try {
        if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tgkidNotify) {
          window.webkit.messageHandlers.tgkidNotify.postMessage({ action: 'badge', count: Number(count) || 0 });
        }
      } catch {}
    },
  };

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

  // ---------- Standalone On-Device GramJS Engine ----------
  const mStoreKey = 'tgkid-m-accounts';
  let mStore = { activeId: null, accounts: [] };
  try {
    const parsed = JSON.parse(localStorage.getItem(mStoreKey) || 'null');
    if (parsed && Array.isArray(parsed.accounts)) mStore = parsed;
  } catch { /* empty */ }
  const saveMStore = () => localStorage.setItem(mStoreKey, JSON.stringify(mStore));

  const mSessions = new Map();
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
    if (!window.TGVendor) {
      throw new Error(window.__TG_VENDOR_ERR__ ? `Telegram engine error: ${window.__TG_VENDOR_ERR__}` : 'Standalone Telegram engine not loaded');
    }
    return window.TGVendor;
  }

  const errMsg = (e) => (e && (e.errorMessage || e.message)) || String(e || 'Error');

  function userName(u) {
    if (!u) return '';
    return [u.firstName, u.lastName].filter(Boolean).join(' ') || u.title || u.username || '';
  }

  const activeUsername = (x) =>
    (x && x.username) ||
    (x && Array.isArray(x.usernames) && ((x.usernames.find((u) => u.active) || x.usernames[0] || {}).username)) ||
    '';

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
        reactionCache: null,
        emojiDocs: new Map(),
        emojiMediaCache: new Map(),
        emojiPacksCache: null,
        emojiSetDocs: new Map(),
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

  async function resolveEntity(ctx, key) {
    const s = String(key || '');
    if (s === 'me') return ctx.client.getEntity('me');
    const cached = ctx.entities.get(s);
    if (cached && !cached.min) return cached;
    const { bigInt } = getVendor();
    try {
      const fresh = await ctx.client.getEntity(bigInt(s));
      if (fresh && !fresh.min) {
        ctx.entities.set(s, fresh);
        return fresh;
      }
      if (fresh) return fresh;
    } catch {}
    try {
      const freshStr = await ctx.client.getEntity(s);
      if (freshStr) {
        if (!freshStr.min) ctx.entities.set(s, freshStr);
        return freshStr;
      }
    } catch {}
    if (cached) return cached;
    throw new Error('Could not resolve peer ' + s);
  }

  function mapReactions(mr) {
    if (!mr || !Array.isArray(mr.results) || !mr.results.length) return undefined;
    return mr.results.map((r) => {
      const emo = r.reaction && r.reaction.emoticon;
      const docId = r.reaction && r.reaction.documentId ? String(r.reaction.documentId) : '';
      return {
        key: docId ? `doc:${docId}` : emo || '\u2B50',
        emoji: emo || '\u2B50',
        custom: !!docId,
        count: r.count || 0,
        mine: r.chosenOrder !== undefined && r.chosenOrder !== null,
      };
    });
  }

  function mapSentReaction(rc) {
    const { Api } = getVendor();
    if (!rc || (Api.ReactionEmpty && rc instanceof Api.ReactionEmpty)) return null;
    if (rc.emoticon) return { emoji: rc.emoticon, key: rc.emoticon, custom: false };
    if (rc.documentId) return { emoji: '\u2B50', key: 'doc:' + String(rc.documentId), custom: true };
    if (Api.ReactionPaid && rc instanceof Api.ReactionPaid) return { emoji: '\u2B50', key: 'paid', custom: false, paid: true };
    return null;
  }

  function registerStoryEntities(ctx, users, chats) {
    const { getPeerId } = getVendor();
    for (const u of users || []) {
      try {
        const pid = String(getPeerId(u));
        const cur = ctx.entities.get(pid);
        if (!cur || cur.min || !u.min) ctx.entities.set(pid, u);
        const nm = userName(u);
        if (nm) ctx.titles.set(pid, nm);
      } catch {}
    }
    for (const c of chats || []) {
      try {
        const pid = String(getPeerId(c));
        const cur = ctx.entities.get(pid);
        if (!cur || cur.min || !c.min) ctx.entities.set(pid, c);
        if (c.title) ctx.titles.set(pid, c.title);
      } catch {}
    }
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
      return { type, name, size: Number(String(d.size || 0)), mime: d.mimeType || '', duration, emoji, hasThumb: !!(d.thumbs && d.thumbs.length), spoiler };
    }
    return { type: 'other', spoiler };
  }

  function previewText(m) {
    if (!m) return '';
    if (m.text) return m.text;
    if (m.media && m.media.type) return `[${m.media.type}]`;
    return '';
  }

  function userStatusInfo(st) {
    const { Api } = getVendor();
    if (!st) return { kind: 'long' };
    if (Api.UserStatusOnline && st instanceof Api.UserStatusOnline) return { kind: 'online' };
    if (Api.UserStatusOffline && st instanceof Api.UserStatusOffline) return { kind: 'offline', at: (st.wasOnline || 0) * 1000 };
    if (Api.UserStatusRecently && st instanceof Api.UserStatusRecently) return { kind: 'recently' };
    if (Api.UserStatusLastWeek && st instanceof Api.UserStatusLastWeek) return { kind: 'week' };
    if (Api.UserStatusLastMonth && st instanceof Api.UserStatusLastMonth) return { kind: 'month' };
    return { kind: 'long' };
  }

  function serializeMobileMsg(ctx, chatId, m) {
    const { getPeerId } = getVendor();
    ctx.rawMsgs.set(`${chatId}:${m.id}`, m);
    let senderId = '';
    try { if (m.fromId) senderId = String(getPeerId(m.fromId)); } catch {}
    if (!senderId && m.sender && m.sender.id) {
      try { senderId = String(getPeerId(m.sender)); } catch {}
    }
    if (m.sender && senderId) {
      const cur = ctx.entities.get(senderId);
      if (!cur || cur.min || !m.sender.min) ctx.entities.set(senderId, m.sender);
      const snm = userName(m.sender);
      if (snm) ctx.titles.set(senderId, snm);
    }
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
      reactions: mapReactions(m.reactions),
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

  function registerEmojiDoc(ctx, doc) {
    const { Api } = getVendor();
    if (!doc || !(doc instanceof Api.Document)) return null;
    const id = String(doc.id);
    ctx.emojiDocs.set(id, doc);
    let alt = '\u2B50';
    let free = false;
    for (const a of doc.attributes || []) {
      if (a instanceof Api.DocumentAttributeCustomEmoji) {
        if (a.alt) alt = a.alt;
        free = !!a.free;
      } else if (a instanceof Api.DocumentAttributeSticker && a.alt && alt === '\u2B50') {
        alt = a.alt;
      }
    }
    return { id, alt, mime: doc.mimeType || '', free };
  }

  function serializeEmojiSet(ctx, rawSet, installedIds) {
    const set = rawSet && rawSet.set ? rawSet.set : rawSet;
    if (!set || !set.id) return null;
    let coverId = set.thumbDocumentId ? String(set.thumbDocumentId) : '';
    const covers = rawSet && Array.isArray(rawSet.covers) ? rawSet.covers : [];
    for (const d of covers) {
      const meta = registerEmojiDoc(ctx, d);
      if (meta && !coverId) coverId = meta.id;
    }
    return {
      id: String(set.id),
      accessHash: String(set.accessHash || '0'),
      title: set.title || 'Emoji Pack',
      shortName: set.shortName || '',
      count: set.count || 0,
      installed: !!(set.installedDate || (installedIds && installedIds.has(String(set.id)))),
      coverId,
    };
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
      } else if (upd instanceof Api.UpdateMessageReactions && upd.peer) {
        const cid = String(getPeerId(upd.peer));
        const list = mapReactions(upd.reactions) || [];
        if (ctx.vault[cid] && ctx.vault[cid].msgs[upd.msgId]) {
          ctx.vault[cid].msgs[upd.msgId].reactions = list;
          saveVault(ctx);
        }
        emit('tg:reactions', { accountId: ctx.id, chatId: cid, id: upd.msgId, reactions: list });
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
      live: true,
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

  function detectMime(b, fallback = 'image/jpeg') {
    if (b.length > 12 && b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
    if (b.length > 4 && b[0] === 0x89 && b[1] === 0x50) return 'image/png';
    if (b.length > 6 && b.slice(0, 3).toString('ascii') === 'GIF') return 'image/gif';
    return fallback;
  }

  async function downloadAsDataUrl(ctx, target, fallbackMime = 'image/jpeg', opts = {}) {
    const { Api, Buffer } = getVendor();
    let dlOpts = {};
    if (opts && opts.thumb) {
      const doc = target && target.media && target.media.document ? target.media.document : (target && target.document ? target.document : target);
      const thumbs = (doc && doc.thumbs ? doc.thumbs : []).filter((t) => !(t instanceof Api.PhotoPathSize));
      if (thumbs.length) dlOpts = { thumb: thumbs[thumbs.length - 1] };
    }
    const buf = await ctx.client.downloadMedia(target, dlOpts);
    if (!buf || !buf.length) throw new Error('Media unavailable');
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    const mime = detectMime(b, fallbackMime);
    return { url: `data:${mime};base64,${b.toString('base64')}`, mime, buf: b };
  }

  function saveBlobToPhone(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'tgkid-file';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function pickLocalFile() {
    return new Promise((resolve) => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.style.display = 'none';
      let settled = false;
      const done = (file) => {
        if (settled) return;
        settled = true;
        inp.remove();
        resolve(file || null);
      };
      inp.addEventListener('change', () => done(inp.files && inp.files[0]), { once: true });
      inp.addEventListener('cancel', () => done(null), { once: true });
      document.body.appendChild(inp);
      inp.click();
    });
  }

  const FALLBACK_REACTIONS = ['\uD83D\uDC4D', '\u2764\uFE0F', '\uD83D\uDD25', '\uD83C\uDF89', '\uD83D\uDE01', '\uD83D\uDE22', '\uD83D\uDC4E', '\uD83E\uDD14'];

  const standaloneHandlers = {
    'settings:get': async () => localSettings,
    'settings:set': async (patch) => {
      localSettings = { ...localSettings, ...(patch || {}) };
      saveLocalSettings();
      if (patch && patch.appIcon !== undefined) applyMobileNativeIcon(localSettings.appIcon);
      return localSettings;
    },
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
            if (res && res.token) {
              const b64url = Buffer.from(res.token).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
              const qr = await QRCode.toDataURL(`tg://login?token=${b64url}`, {
                margin: 2,
                width: 240,
                color: { dark: '#0b1119', light: '#ffffff' },
              });
              emit('auth:qr', { image: qr, expires: (res.expires || 0) * 1000 });
            }
            await new Promise((r) => setTimeout(r, 2500));
          } catch (e) {
            if (/SESSION_PASSWORD_NEEDED/i.test(errMsg(e))) {
              const pwd = await c.invoke(new Api.account.GetPassword());
              emit('auth:qr-password', { hint: pwd.hint || '' });
              return;
            }
            emit('auth:qr-error', { error: errMsg(e) });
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
        if (/SESSION_PASSWORD_NEEDED/i.test(errMsg(e))) {
          const pwd = await mLoginClient.invoke(new Api.account.GetPassword());
          return { ok: false, needPassword: true, hint: pwd.hint || '' };
        }
        return { ok: false, error: errMsg(e) };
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
    'accounts:toggle-live': async ({ accountId, live }) => {
      const acc = mStore.accounts.find((a) => a.id === String(accountId));
      if (!acc) return { ok: false, error: 'Account not found' };
      acc.live = !!live;
      saveMStore();
      if (live) await ensureMobileAccount(acc);
      else if (accountId !== mStore.activeId) {
        const c = mSessions.get(accountId);
        if (c && c.client) { try { await c.client.disconnect(); } catch {} }
        mSessions.delete(accountId);
      }
      return { ok: true, accounts: mStore.accounts.map((a) => ({ ...a, online: mSessions.has(a.id), unread: 0 })) };
    },
    'tg:chats': async () => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const [mainDialogs, archDialogs] = await Promise.all([
        ctx.client.getDialogs({ limit: 120, folder: 0 }),
        ctx.client.getDialogs({ limit: 80, folder: 1 }).catch(() => []),
      ]);
      const mapD = (d, arch) => {
        const id = String(d.id);
        const title = d.title || d.name || 'Chat';
        if (d.entity) {
          const cur = ctx.entities.get(id);
          if (!cur || cur.min || !d.entity.min) ctx.entities.set(id, d.entity);
        }
        ctx.titles.set(id, title);
        const lastMsg = d.message ? serializeMobileMsg(ctx, id, d.message) : null;
        const mu = d.dialog && d.dialog.notifySettings && d.dialog.notifySettings.muteUntil;
        const isBroadcast = !!(Api.Channel && d.entity instanceof Api.Channel && d.entity.broadcast);
        const isUser = !!d.isUser;
        const isGroup = !!d.isGroup;
        return {
          id,
          title,
          unread: d.unreadCount || 0,
          muted: !!(mu && mu > Date.now() / 1000),
          pinned: !!(d.pinned && !arch),
          archived: arch || (d.dialog && d.dialog.folderId === 1),
          restricted: !!(d.entity && d.entity.restricted),
          noforwards: !!(d.entity && d.entity.noforwards),
          date: (d.date || (d.message && d.message.date) || 0) * 1000,
          last: lastMsg ? previewText(lastMsg) : '',
          lastOut: !!(lastMsg && lastMsg.out),
          type: isUser ? 'user' : isGroup ? 'group' : 'channel',
          isUser,
          isGroup,
          isBroadcast,
          isContact: !!(Api.User && d.entity instanceof Api.User && d.entity.contact),
          isBot: !!(Api.User && d.entity instanceof Api.User && d.entity.bot),
          premium: !!(d.entity && d.entity.premium),
        };
      };
      const seen = new Set();
      const chats = [];
      for (const d of mainDialogs) { seen.add(String(d.id)); chats.push(mapD(d, false)); }
      for (const d of archDialogs) { if (!seen.has(String(d.id))) chats.push(mapD(d, true)); }
      saveVault(ctx);
      return { ok: true, chats };
    },
    'tg:folders': async () => {
      const { Api, getPeerId } = getVendor();
      const ctx = activeMCtx();
      if (!Api.messages || !Api.messages.GetDialogFilters) {
        return { ok: true, folders: [{ id: 'all', title: 'All', isDefault: true }] };
      }
      try {
        const res = await ctx.client.invoke(new Api.messages.GetDialogFilters());
        const raw = Array.isArray(res) ? res : ((res && res.filters) || []);
        const folders = [];
        const peerIdOf = (p) => {
          if (!p) return '';
          if (Api.InputPeerSelf && p instanceof Api.InputPeerSelf) return String(ctx.id);
          try { return String(getPeerId(p)); } catch { return ''; }
        };
        const titleOf = (t) => {
          if (!t) return 'Folder';
          if (typeof t === 'string') return t;
          if (typeof t.text === 'string') return t.text;
          return String(t);
        };
        for (const f of raw) {
          if (!f) continue;
          if ((Api.DialogFilterDefault && f instanceof Api.DialogFilterDefault) || f.className === 'DialogFilterDefault') {
            folders.push({ id: 'all', title: 'All', isDefault: true });
          } else if (
            (Api.DialogFilter && f instanceof Api.DialogFilter) ||
            (Api.DialogFilterChatlist && f instanceof Api.DialogFilterChatlist) ||
            f.className === 'DialogFilter' ||
            f.className === 'DialogFilterChatlist'
          ) {
            folders.push({
              id: String(f.id),
              title: titleOf(f.title),
              emoticon: f.emoticon || '',
              isDefault: false,
              contacts: !!f.contacts,
              nonContacts: !!f.nonContacts,
              groups: !!f.groups,
              broadcasts: !!f.broadcasts,
              bots: !!f.bots,
              excludeMuted: !!f.excludeMuted,
              excludeRead: !!f.excludeRead,
              excludeArchived: !!f.excludeArchived,
              pinnedPeers: (f.pinnedPeers || []).map(peerIdOf).filter(Boolean),
              includePeers: (f.includePeers || []).map(peerIdOf).filter(Boolean),
              excludePeers: (f.excludePeers || []).map(peerIdOf).filter(Boolean),
            });
          }
        }
        if (!folders.some((f) => f.isDefault)) folders.unshift({ id: 'all', title: 'All', isDefault: true });
        return { ok: true, folders };
      } catch (e) {
        return { ok: true, folders: [{ id: 'all', title: 'All', isDefault: true }], error: errMsg(e) };
      }
    },
    'tg:messages': async ({ chatId, limit = 40, offsetId = 0 }) => {
      const ctx = activeMCtx();
      const ent = await resolveEntity(ctx, chatId);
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
      const ent = await resolveEntity(ctx, chatId);
      const m = await ctx.client.sendMessage(ent, { message: text, replyTo: replyTo || undefined, silent: !!silent });
      const sm = serializeMobileMsg(ctx, String(chatId), m);
      saveVault(ctx);
      return { ok: true, message: sm };
    },
    'tg:send-file': async ({ chatId, caption, replyTo }) => {
      const { CustomFile } = getVendor();
      const ctx = activeMCtx();
      const file = await pickLocalFile();
      if (!file) return { ok: true, canceled: true };
      const buf = new Uint8Array(await file.arrayBuffer());
      const { Buffer } = getVendor();
      const cf = new CustomFile(file.name, file.size, '', Buffer.from(buf));
      const ent = await resolveEntity(ctx, chatId);
      const m = await ctx.client.sendFile(ent, {
        file: cf,
        caption: caption || undefined,
        replyTo: replyTo || undefined,
      });
      const sm = serializeMobileMsg(ctx, String(chatId), m);
      saveVault(ctx);
      return { ok: true, message: sm };
    },
    'tg:edit': async ({ chatId, id, text }) => {
      const ctx = activeMCtx();
      const ent = await resolveEntity(ctx, chatId);
      await ctx.client.editMessage(ent, { message: Number(id), text });
      return { ok: true };
    },
    'tg:delete': async ({ chatId, ids, revoke = true }) => {
      const ctx = activeMCtx();
      const ent = await resolveEntity(ctx, chatId);
      await ctx.client.deleteMessages(ent, ids, { revoke });
      return { ok: true };
    },
    'tg:forward': async ({ fromChatId, ids, toChatId }) => {
      const ctx = activeMCtx();
      const [toEnt, fromEnt] = await Promise.all([resolveEntity(ctx, toChatId), resolveEntity(ctx, fromChatId)]);
      await ctx.client.forwardMessages(toEnt, { messages: ids, fromPeer: fromEnt });
      return { ok: true };
    },
    'tg:mark-read': async ({ chatId }) => {
      const ctx = activeMCtx();
      await ctx.client.markAsRead(await resolveEntity(ctx, chatId));
      return { ok: true };
    },
    'tg:search': async ({ chatId, query }) => {
      const ctx = activeMCtx();
      const found = Array.from(await ctx.client.getMessages(await resolveEntity(ctx, chatId), { search: query, limit: 50 })).filter(Boolean);
      return { ok: true, messages: found.map((m) => serializeMobileMsg(ctx, String(chatId), m)) };
    },
    'tg:resolve': async ({ username }) => {
      const { getPeerId } = getVendor();
      const ctx = activeMCtx();
      const ent = await ctx.client.getEntity(String(username || '').replace(/^@/, ''));
      const id = String(getPeerId(ent));
      const title = userName(ent) || username;
      ctx.entities.set(id, ent);
      ctx.titles.set(id, title);
      const type = ent.className === 'User' ? 'user' : ent.broadcast ? 'channel' : 'group';
      return { ok: true, chat: { id, title, unread: 0, date: Date.now(), last: '', type, premium: !!ent.premium } };
    },
    'tg:pin-chat': async ({ chatId, pinned }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const peer = await ctx.client.getInputEntity(await resolveEntity(ctx, chatId));
      await ctx.client.invoke(new Api.messages.ToggleDialogPin({
        peer: new Api.InputDialogPeer({ peer }),
        pinned: !!pinned,
      }));
      return { ok: true };
    },
    'tg:archive-chat': async ({ chatId, archived }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const peer = await ctx.client.getInputEntity(await resolveEntity(ctx, chatId));
      await ctx.client.invoke(new Api.folders.EditPeerFolders({
        folderPeers: [new Api.InputFolderPeer({ peer, folderId: archived ? 1 : 0 })],
      }));
      return { ok: true, archived: !!archived };
    },
    'tg:avatar': async ({ id, chatId }) => {
      const keyId = String(id || chatId || '');
      if (!keyId) return { ok: false };
      const ctx = activeMCtx();
      const key = 'av:' + keyId;
      if (ctx.mediaUrls.has(key)) return { ok: true, url: ctx.mediaUrls.get(key) };
      const ent = ctx.entities.get(keyId);
      if (!ent) return { ok: false };
      const { Buffer } = getVendor();
      const buf = await ctx.client.downloadProfilePhoto(ent, { isBig: false });
      if (!buf || !buf.length) return { ok: false };
      const url = 'data:image/jpeg;base64,' + Buffer.from(buf).toString('base64');
      ctx.mediaUrls.set(key, url);
      return { ok: true, url };
    },
    'tg:photo': async ({ chatId, id, thumb }) => {
      const ctx = activeMCtx();
      const key = `${chatId}:${id}${thumb ? ':t' : ''}`;
      if (ctx.mediaUrls.has(key)) return { ok: true, url: ctx.mediaUrls.get(key) };
      let m = ctx.rawMsgs.get(`${chatId}:${id}`);
      if (!m) {
        const [fetched] = await ctx.client.getMessages(await resolveEntity(ctx, chatId), { ids: Number(id) });
        m = fetched;
      }
      if (!m) return { ok: false, error: 'Media not found' };
      const { url } = await downloadAsDataUrl(ctx, m, 'image/jpeg', { thumb: !!thumb });
      ctx.mediaUrls.set(key, url);
      return { ok: true, url };
    },
    'tg:audio': async ({ chatId, id }) => {
      const ctx = activeMCtx();
      const key = `aud:${chatId}:${id}`;
      if (ctx.mediaUrls.has(key)) return { ok: true, url: ctx.mediaUrls.get(key) };
      let m = ctx.rawMsgs.get(`${chatId}:${id}`);
      if (!m) {
        const [fetched] = await ctx.client.getMessages(await resolveEntity(ctx, chatId), { ids: Number(id) });
        m = fetched;
      }
      if (!m) return { ok: false, error: 'Audio not found' };
      const { url } = await downloadAsDataUrl(ctx, m, 'audio/ogg');
      ctx.mediaUrls.set(key, url);
      return { ok: true, url };
    },
    'tg:download': async ({ chatId, id }) => {
      const ctx = activeMCtx();
      let m = ctx.rawMsgs.get(`${chatId}:${id}`);
      if (!m) {
        const [fetched] = await ctx.client.getMessages(await resolveEntity(ctx, chatId), { ids: Number(id) });
        m = fetched;
      }
      if (!m || !m.media) return { ok: false, error: 'Media unavailable' };
      const media = serializeMobileMedia(m) || {};
      const { url, mime, buf } = await downloadAsDataUrl(ctx, m, media.mime || 'application/octet-stream');
      const ext = mime.includes('/') ? '.' + mime.split('/')[1].replace(/[^a-z0-9]/gi, '') : '';
      const name = media.name || `tgkid_${id}${ext}`;
      const blob = new Blob([buf], { type: mime });
      if (navigator.share && navigator.canShare) {
        try {
          const f = new File([blob], name, { type: mime });
          if (navigator.canShare({ files: [f] })) {
            await navigator.share({ files: [f] });
            return { ok: true, url };
          }
        } catch {}
      }
      saveBlobToPhone(blob, name);
      return { ok: true, url };
    },
    'tg:profile': async ({ chatId, userId } = {}) => {
      const { Api, getPeerId, QRCode, Buffer } = getVendor();
      const ctx = activeMCtx();
      const key = String(userId || chatId);
      const ent = await resolveEntity(ctx, key);
      let inputEnt = ent;
      try { inputEnt = await ctx.client.getInputEntity(ent); } catch {}
      const p = { id: key };
      if (ent instanceof Api.User) {
        let u = ent;
        let f = {};
        try {
          const res = await ctx.client.invoke(new Api.users.GetFullUser({ id: inputEnt }));
          u = (res.users || []).find((x) => String(x.id) === String(ent.id)) || ent;
          f = res.fullUser || {};
        } catch {}
        p.id = String(u.id);
        p.kind = u.bot ? 'bot' : 'user';
        p.title = userName(u) || 'Deleted Account';
        p.firstName = u.firstName || '';
        p.lastName = u.lastName || '';
        p.username = activeUsername(u);
        p.usernames = Array.isArray(u.usernames) ? u.usernames.map((x) => x.username).filter(Boolean) : [];
        p.phone = u.phone ? '+' + String(u.phone).replace(/^\+/, '') : '';
        p.premium = !!u.premium;
        p.verified = !!u.verified;
        p.scam = !!(u.scam || u.fake);
        p.isSelf = !!u.self;
        p.contact = !!u.contact;
        p.mutualContact = !!u.mutualContact;
        p.hasStories = Boolean(u.storiesMaxId && !u.storiesUnavailable);
        p.status = u.bot ? { kind: 'bot' } : userStatusInfo(u.status);
        p.about = f.about || '';
        if (f.botInfo && f.botInfo.description) p.botDescription = f.botInfo.description;
        p.commonChats = f.commonChatsCount || 0;
        p.blocked = !!f.blocked;
        p.phoneCalls = !!f.phoneCallsAvailable;
        if (f.birthday) p.birthday = { day: f.birthday.day, month: f.birthday.month, year: f.birthday.year || null };
        if (f.businessLocation && f.businessLocation.address) p.location = f.businessLocation.address;
        if (f.personalChannelId) p.personalChannelId = '-100' + String(f.personalChannelId);
        const mu = f.notifySettings && f.notifySettings.muteUntil;
        p.muted = !!(mu && mu > Date.now() / 1000);
      } else if (ent instanceof Api.Channel) {
        let ch = ent;
        let f = {};
        try {
          const res = await ctx.client.invoke(new Api.channels.GetFullChannel({ channel: inputEnt }));
          ch = (res.chats || []).find((x) => String(x.id) === String(ent.id)) || ent;
          f = res.fullChat || {};
        } catch {}
        p.id = String(getPeerId(ch));
        p.kind = ch.broadcast ? 'channel' : 'group';
        p.title = ch.title || 'Channel';
        p.username = activeUsername(ch);
        p.usernames = Array.isArray(ch.usernames) ? ch.usernames.map((x) => x.username).filter(Boolean) : [];
        p.verified = !!ch.verified;
        p.scam = !!(ch.scam || ch.fake);
        p.hasStories = Boolean(ch.storiesMaxId && !ch.storiesUnavailable);
        p.about = f.about || '';
        p.members = f.participantsCount || ch.participantsCount || 0;
        p.online = f.onlineCount || 0;
        p.admins = f.adminsCount || 0;
        p.inviteLink = (f.exportedInvite && f.exportedInvite.link) || '';
        if (ch.date) p.created = ch.date * 1000;
        const mu = f.notifySettings && f.notifySettings.muteUntil;
        p.muted = !!(mu && mu > Date.now() / 1000);
      } else if (ent instanceof Api.Chat) {
        let f = {};
        try {
          const res = await ctx.client.invoke(new Api.messages.GetFullChat({ chatId: ent.id }));
          f = res.fullChat || {};
        } catch {}
        p.id = String(getPeerId(ent));
        p.kind = 'group';
        p.title = ent.title || 'Group';
        p.about = f.about || '';
        p.members = (f.participants && Array.isArray(f.participants.participants) && f.participants.participants.length) || ent.participantsCount || 0;
        p.inviteLink = (f.exportedInvite && f.exportedInvite.link) || '';
        const mu = f.notifySettings && f.notifySettings.muteUntil;
        p.muted = !!(mu && mu > Date.now() / 1000);
      }
      const counterDefs = [
        ['photos', 'InputMessagesFilterPhotos'],
        ['videos', 'InputMessagesFilterVideo'],
        ['files', 'InputMessagesFilterDocument'],
        ['links', 'InputMessagesFilterUrl'],
        ['voice', 'InputMessagesFilterVoice'],
        ['music', 'InputMessagesFilterMusic'],
        ['gifs', 'InputMessagesFilterGif'],
      ].filter(([, cls]) => Api[cls]);
      const [photoUrl, counters, storiesCount] = await Promise.all([
        (async () => {
          try {
            const buf = await Promise.race([
              ctx.client.downloadProfilePhoto(ent, { isBig: true }),
              new Promise((resolve) => setTimeout(() => resolve(null), 6000)),
            ]);
            if (buf && buf.length) return 'data:image/jpeg;base64,' + Buffer.from(buf).toString('base64');
          } catch {}
          return null;
        })(),
        (async () => {
          if (p.isSelf || !counterDefs.length || !Api.messages.GetSearchCounters) return null;
          try {
            const res = await Promise.race([
              ctx.client.invoke(new Api.messages.GetSearchCounters({
                peer: inputEnt,
                filters: counterDefs.map(([, cls]) => new Api[cls]()),
              })),
              new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
            ]);
            if (!res) return null;
            const out = {};
            for (const c of res) {
              const def = counterDefs.find(([, cls]) => c.filter instanceof Api[cls]);
              if (def) out[def[0]] = c.count || 0;
            }
            return out;
          } catch { return null; }
        })(),
        (async () => {
          try {
            if (Api.stories && Api.stories.GetPinnedStories) {
              const r = await ctx.client.invoke(new Api.stories.GetPinnedStories({ peer: inputEnt, offsetId: 0, limit: 1 }));
              if (r && typeof r.count === 'number') return r.count;
              if (r && Array.isArray(r.stories)) return r.stories.length;
            }
          } catch {}
          return 0;
        })(),
      ]);
      if (photoUrl) p.photo = photoUrl;
      if (counters) p.counters = counters;
      p.storiesCount = storiesCount || 0;
      if (p.storiesCount > 0) p.hasStories = true;
      p.inDialogs = ctx.entities.has(p.id);
      if (QRCode && p.username) {
        try { p.qrImage = await QRCode.toDataURL('https://t.me/' + p.username, { margin: 2, width: 220 }); } catch {}
      }
      if (!ent.min || !ctx.entities.has(p.id)) ctx.entities.set(p.id, ent);
      ctx.titles.set(p.id, p.title);
      return { ok: true, profile: p };
    },
    'tg:update-profile': async ({ firstName, lastName, about }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      await ctx.client.invoke(new Api.account.UpdateProfile({
        firstName: firstName !== undefined ? String(firstName) : undefined,
        lastName: lastName !== undefined ? String(lastName) : undefined,
        about: about !== undefined ? String(about) : undefined,
      }));
      const me = await ctx.client.getMe();
      const acc = mStore.accounts.find((a) => a.id === ctx.id);
      if (acc && me) { acc.name = userName(me) || acc.name; acc.username = me.username || ''; saveMStore(); }
      return { ok: true, name: acc ? acc.name : userName(me) };
    },
    'tg:mute': async ({ chatId, mute }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const peer = await ctx.client.getInputEntity(await resolveEntity(ctx, chatId));
      await ctx.client.invoke(new Api.account.UpdateNotifySettings({
        peer: new Api.InputNotifyPeer({ peer }),
        settings: new Api.InputPeerNotifySettings({ muteUntil: mute ? 2147483647 : 0 }),
      }));
      return { ok: true, muted: !!mute };
    },
    'tg:block': async ({ chatId, block }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const id = await ctx.client.getInputEntity(await resolveEntity(ctx, chatId));
      await ctx.client.invoke(block ? new Api.contacts.Block({ id }) : new Api.contacts.Unblock({ id }));
      return { ok: true, blocked: !!block };
    },
    'tg:contact-add': async ({ userId, firstName, lastName, phone }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const id = await ctx.client.getInputEntity(await resolveEntity(ctx, userId));
      await ctx.client.invoke(new Api.contacts.AddContact({
        id,
        firstName: String(firstName || 'Contact').trim() || 'Contact',
        lastName: String(lastName || '').trim(),
        phone: String(phone || '').trim(),
        addPhonePrivacyException: false,
      }));
      return { ok: true };
    },
    'tg:contact-delete': async ({ userId }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const id = await ctx.client.getInputEntity(await resolveEntity(ctx, userId));
      await ctx.client.invoke(new Api.contacts.DeleteContacts({ id: [id] }));
      return { ok: true };
    },
    'tg:shared-media': async ({ chatId, kind, limit = 40 }) => {
      const { Api } = getVendor();
      const map = {
        photos: 'InputMessagesFilterPhotos',
        videos: 'InputMessagesFilterVideo',
        photoVideo: 'InputMessagesFilterPhotoVideo',
        files: 'InputMessagesFilterDocument',
        links: 'InputMessagesFilterUrl',
        voice: 'InputMessagesFilterVoice',
        music: 'InputMessagesFilterMusic',
        gifs: 'InputMessagesFilterGif',
      };
      const cls = map[kind];
      if (!cls || !Api[cls]) return { ok: false, error: 'Unsupported media filter' };
      const ctx = activeMCtx();
      const raw = Array.from(await ctx.client.getMessages(await resolveEntity(ctx, chatId), { limit, filter: new Api[cls]() })).filter(Boolean);
      return { ok: true, items: raw.map((m) => serializeMobileMsg(ctx, String(chatId), m)) };
    },
    'tg:common-chats': async ({ userId, limit = 40 }) => {
      const { Api, getPeerId, bigInt } = getVendor();
      const ctx = activeMCtx();
      const id = await ctx.client.getInputEntity(await resolveEntity(ctx, userId));
      const res = await ctx.client.invoke(new Api.messages.GetCommonChats({ userId: id, maxId: bigInt.zero, limit }));
      const chats = (res.chats || []).map((ch) => {
        const cid = String(getPeerId(ch));
        const title = ch.title || 'Group';
        ctx.entities.set(cid, ch);
        ctx.titles.set(cid, title);
        return { id: cid, title, members: ch.participantsCount || 0, type: ch.broadcast ? 'channel' : 'group' };
      });
      return { ok: true, chats };
    },
    'tg:content-settings-get': async () => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      if (!Api.account || !Api.account.GetContentSettings) return { ok: true, sensitiveEnabled: false, sensitiveCanChange: false };
      const res = await ctx.client.invoke(new Api.account.GetContentSettings());
      return { ok: true, sensitiveEnabled: !!(res && res.sensitiveEnabled), sensitiveCanChange: !!(res && res.sensitiveCanChange) };
    },
    'tg:content-settings-set': async ({ sensitiveEnabled }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      if (!Api.account || !Api.account.SetContentSettings) return { ok: false, error: 'Content settings API unavailable' };
      await ctx.client.invoke(new Api.account.SetContentSettings({ sensitiveEnabled: !!sensitiveEnabled }));
      return { ok: true, sensitiveEnabled: !!sensitiveEnabled };
    },
    'tg:global-privacy-get': async () => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      if (!Api.account || !Api.account.GetGlobalPrivacySettings) return { ok: true, keepArchivedUnmuted: false, archiveAndMuteNewNoncontactPeers: false };
      const res = await ctx.client.invoke(new Api.account.GetGlobalPrivacySettings());
      return {
        ok: true,
        keepArchivedUnmuted: !!(res && res.keepArchivedUnmuted),
        archiveAndMuteNewNoncontactPeers: !!(res && res.archiveAndMuteNewNoncontactPeers),
      };
    },
    'tg:global-privacy-set': async (patch) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      if (!Api.account || !Api.account.GetGlobalPrivacySettings || !Api.account.SetGlobalPrivacySettings) {
        return { ok: false, error: 'Global privacy settings unavailable' };
      }
      const cur = await ctx.client.invoke(new Api.account.GetGlobalPrivacySettings());
      const next = new Api.GlobalPrivacySettings({
        archiveAndMuteNewNoncontactPeers: patch && patch.archiveAndMuteNewNoncontactPeers !== undefined
          ? !!patch.archiveAndMuteNewNoncontactPeers
          : !!(cur && cur.archiveAndMuteNewNoncontactPeers),
        keepArchivedUnmuted: patch && patch.keepArchivedUnmuted !== undefined
          ? !!patch.keepArchivedUnmuted
          : !!(cur && cur.keepArchivedUnmuted),
        keepArchivedFolders: !!(cur && cur.keepArchivedFolders),
        hideReadMarks: !!(cur && cur.hideReadMarks),
        newNoncontactPeersRequirePremium: !!(cur && cur.newNoncontactPeersRequirePremium),
      });
      const saved = await ctx.client.invoke(new Api.account.SetGlobalPrivacySettings({ settings: next }));
      return {
        ok: true,
        keepArchivedUnmuted: !!(saved && saved.keepArchivedUnmuted),
        archiveAndMuteNewNoncontactPeers: !!(saved && saved.archiveAndMuteNewNoncontactPeers),
      };
    },
    'tg:reactions-available': async () => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      if (!ctx.reactionCache) {
        const res = await ctx.client.invoke(new Api.messages.GetAvailableReactions({ hash: 0 }));
        ctx.reactionCache = (res.reactions || []).filter((r) => !r.inactive).map((r) => ({ emoji: r.reaction, premium: !!r.premium }));
      }
      const base = ctx.reactionCache.length ? ctx.reactionCache : FALLBACK_REACTIONS.map((emoji) => ({ emoji, premium: false }));
      return { ok: true, isPremium: ctx.isPremium, reactions: ctx.isPremium ? base : base.filter((r) => !r.premium) };
    },
    'tg:react': async ({ chatId, id, key }) => {
      const { Api, bigInt } = getVendor();
      const ctx = activeMCtx();
      const ent = await resolveEntity(ctx, chatId);
      const [curMsg] = await ctx.client.getMessages(ent, { ids: Number(id) });
      const chosen = ((curMsg && curMsg.reactions && curMsg.reactions.results) || []).filter((r) => r.chosenOrder !== undefined && r.chosenOrder !== null);
      const keyOf = (r) => (r.reaction && r.reaction.documentId ? 'doc:' + String(r.reaction.documentId) : (r.reaction && r.reaction.emoticon) || '');
      let next = [];
      if (key) {
        const idx = chosen.findIndex((rc) => keyOf(rc) === key);
        if (idx >= 0) next = chosen.filter((_, i) => i !== idx).map((x) => x.reaction);
        else {
          const added = String(key).startsWith('doc:')
            ? new Api.ReactionCustomEmoji({ documentId: bigInt(String(key).slice(4)) })
            : new Api.ReactionEmoji({ emoticon: String(key) });
          next = ctx.isPremium ? [...chosen.slice(-2).map((x) => x.reaction), added] : [added];
        }
      }
      await ctx.client.invoke(new Api.messages.SendReaction({ peer: ent, msgId: Number(id), reaction: next }));
      const [m] = await ctx.client.getMessages(ent, { ids: Number(id) });
      const reactions = mapReactions(m && m.reactions) || [];
      return { ok: true, reactions };
    },
    'tg:emoji-packs': async () => {
      const { Api, bigInt } = getVendor();
      const ctx = activeMCtx();
      if (ctx.emojiPacksCache) return { ok: true, isPremium: ctx.isPremium, packs: ctx.emojiPacksCache };
      const [instRes, featRes] = await Promise.allSettled([
        ctx.client.invoke(new Api.messages.GetEmojiStickers({ hash: bigInt.zero })),
        ctx.client.invoke(new Api.messages.GetFeaturedEmojiStickers({ hash: bigInt.zero })),
      ]);
      const inst = instRes.status === 'fulfilled' && instRes.value && Array.isArray(instRes.value.sets) ? instRes.value.sets : [];
      const feat = featRes.status === 'fulfilled' && featRes.value && Array.isArray(featRes.value.sets) ? featRes.value.sets : [];
      const instIds = new Set(inst.map((s) => String(s.id)));
      const seen = new Set();
      const packs = [];
      for (const s of [...inst, ...feat]) {
        const p = serializeEmojiSet(ctx, s, instIds);
        if (p && !seen.has(p.id)) { seen.add(p.id); packs.push(p); }
      }
      ctx.emojiPacksCache = packs;
      return { ok: true, isPremium: ctx.isPremium, packs };
    },
    'tg:emoji-pack-items': async ({ id, accessHash }) => {
      const { Api, bigInt } = getVendor();
      const ctx = activeMCtx();
      const sid = String(id);
      if (ctx.emojiSetDocs.has(sid)) return { ok: true, items: ctx.emojiSetDocs.get(sid) };
      const res = await ctx.client.invoke(new Api.messages.GetStickerSet({
        stickerset: new Api.InputStickerSetID({ id: bigInt(sid), accessHash: bigInt(String(accessHash || '0')) }),
        hash: 0,
      }));
      const items = (res.documents || []).map((d) => registerEmojiDoc(ctx, d)).filter(Boolean);
      ctx.emojiSetDocs.set(sid, items);
      return { ok: true, items };
    },
    'tg:emoji-search-sets': async ({ query }) => {
      const { Api, bigInt } = getVendor();
      const ctx = activeMCtx();
      const q = String(query || '').trim();
      if (!q) return { ok: true, packs: [] };
      const res = await ctx.client.invoke(new Api.messages.SearchEmojiStickerSets({ excludeFeatured: false, q, hash: bigInt.zero }));
      return { ok: true, packs: (res.sets || []).map((s) => serializeEmojiSet(ctx, s, null)).filter(Boolean) };
    },
    'tg:emoji-install-pack': async ({ id, accessHash, uninstall }) => {
      const { Api, bigInt } = getVendor();
      const ctx = activeMCtx();
      const stickerset = new Api.InputStickerSetID({ id: bigInt(String(id)), accessHash: bigInt(String(accessHash || '0')) });
      await ctx.client.invoke(uninstall ? new Api.messages.UninstallStickerSet({ stickerset }) : new Api.messages.InstallStickerSet({ stickerset, archived: false }));
      ctx.emojiPacksCache = null;
      return { ok: true };
    },
    'tg:emoji-media': async ({ id }) => {
      const { Api, bigInt } = getVendor();
      const ctx = activeMCtx();
      const docId = String(id);
      if (ctx.emojiMediaCache.has(docId)) return { ok: true, ...ctx.emojiMediaCache.get(docId) };
      let doc = ctx.emojiDocs.get(docId);
      if (!doc) {
        const docs = await ctx.client.invoke(new Api.messages.GetCustomEmojiDocuments({ documentId: [bigInt(docId)] }));
        for (const d of docs || []) registerEmojiDoc(ctx, d);
        doc = ctx.emojiDocs.get(docId);
      }
      if (!doc) return { ok: false, error: 'Custom emoji not found' };
      const meta = registerEmojiDoc(ctx, doc) || { alt: '\u2B50' };
      let entry = null;
      if (doc.mimeType === 'image/webp' || doc.mimeType === 'image/png') {
        const { url } = await downloadAsDataUrl(ctx, doc, doc.mimeType);
        entry = { url, isVideo: false, alt: meta.alt };
      } else if (doc.mimeType === 'video/webm') {
        const { url } = await downloadAsDataUrl(ctx, doc, 'video/webm');
        entry = { url, isVideo: true, alt: meta.alt };
      } else {
        const thumbs = (doc.thumbs || []).filter((t) => !(t instanceof Api.PhotoPathSize));
        if (thumbs.length) {
          const buf = await ctx.client.downloadMedia(doc, { thumb: thumbs[thumbs.length - 1] });
          if (buf && buf.length) {
            const { Buffer } = getVendor();
            const b = Buffer.from(buf);
            entry = { url: `data:${detectMime(b)};base64,${b.toString('base64')}`, isVideo: false, alt: meta.alt };
          }
        }
      }
      if (!entry) return { ok: false, alt: meta.alt, error: 'Preview unavailable' };
      ctx.emojiMediaCache.set(docId, entry);
      return { ok: true, ...entry };
    },
    'tg:translate': async ({ chatId, id, ids, text, toLang }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const lang = toLang || localSettings.translateLang || 'en';
      const list = Array.isArray(ids) && ids.length ? ids : id ? [id] : [];
      if (list.length && chatId) {
        const res = await ctx.client.invoke(new Api.messages.TranslateText({ peer: await resolveEntity(ctx, chatId), id: list, toLang: lang }));
        const translations = {};
        (res.result || []).forEach((r, idx) => { if (r && r.text) translations[list[idx]] = r.text; });
        return { ok: true, translations, text: id ? (translations[id] || '') : '' };
      }
      const res = await ctx.client.invoke(new Api.messages.TranslateText({ text: [new Api.TextWithEntities({ text: String(text || ''), entities: [] })], toLang: lang }));
      const out = (res.result && res.result[0] && res.result[0].text) || '';
      return { ok: true, text: out, translations: {} };
    },
    'tg:transcribe': async ({ chatId, id }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const peer = await resolveEntity(ctx, chatId);
      let res = await ctx.client.invoke(new Api.messages.TranscribeAudio({ peer, msgId: Number(id) }));
      let tries = 0;
      while (res.pending && tries < 6) {
        await new Promise((r) => setTimeout(r, 2000));
        res = await ctx.client.invoke(new Api.messages.TranscribeAudio({ peer, msgId: Number(id) }));
        tries++;
      }
      return { ok: true, text: res.text || '', pending: !!res.pending };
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
    'archive:export': async ({ kind = 'all' } = {}) => {
      const { items } = await standaloneHandlers['archive:list']({ kind });
      const blob = new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' });
      saveBlobToPhone(blob, `tgkid-${kind}-vault.json`);
      return { ok: true, count: items.length };
    },
    'tg:stories-list': async () => {
      const { Api, getPeerId } = getVendor();
      const ctx = activeMCtx();
      if (!Api.stories || !Api.stories.GetAllStories) return { ok: true, peers: [] };
      const res = await ctx.client.invoke(new Api.stories.GetAllStories({ hidden: false }));
      registerStoryEntities(ctx, res.users, res.chats);
      const peers = [];
      for (const ps of res.peerStories || []) {
        const peerId = String(getPeerId(ps.peer));
        const ent = ctx.entities.get(peerId);
        const stories = (ps.stories || []).filter((s) => s instanceof Api.StoryItem);
        if (!stories.length) continue;
        if (!ctx.storiesByPeer.has(peerId)) ctx.storiesByPeer.set(peerId, new Map());
        stories.forEach((s) => ctx.storiesByPeer.get(peerId).set(s.id, s));
        const maxReadId = ps.maxReadId || 0;
        const isChannel = Api.Channel && ent instanceof Api.Channel;
        peers.push({
          id: peerId,
          title: (ent && (userName(ent) || ent.title)) || ctx.titles.get(peerId) || 'Story',
          type: isChannel ? (ent.broadcast ? 'channel' : 'group') : 'user',
          username: activeUsername(ent),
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
            edited: !!s.edited,
            closeFriends: !!s.closeFriends,
            noforwards: !!s.noforwards,
            sentReaction: mapSentReaction(s.sentReaction),
            hasViewers: !!(s.views && s.views.hasViewers),
            viewsCount: (s.views && s.views.viewsCount) || 0,
            forwardsCount: (s.views && s.views.forwardsCount) || 0,
            reactionsCount: (s.views && s.views.reactionsCount) || 0,
          })),
        });
      }
      peers.sort((a, b) => {
        if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
        const au = a.unreadCount > 0 ? 1 : 0;
        const bu = b.unreadCount > 0 ? 1 : 0;
        if (bu !== au) return bu - au;
        return b.latestDate - a.latestDate;
      });
      return { ok: true, peers, stealthMode: !!res.stealthMode };
    },
    'tg:stories-peer': async ({ peerId, pinned = false }) => {
      const { Api, getPeerId } = getVendor();
      const ctx = activeMCtx();
      const ent = await resolveEntity(ctx, peerId);
      const inputPeer = await ctx.client.getInputEntity(ent);
      const canonId = String(getPeerId(ent));
      if (!ctx.storiesByPeer.has(canonId)) ctx.storiesByPeer.set(canonId, new Map());
      let maxReadId = 0;
      let rawList = [];
      if (!pinned) {
        const res = await ctx.client.invoke(new Api.stories.GetPeerStories({ peer: inputPeer }));
        registerStoryEntities(ctx, res && res.users, res && res.chats);
        const ps = res && res.stories;
        maxReadId = (ps && ps.maxReadId) || 0;
        rawList = (ps && ps.stories) || [];
      }
      if (pinned || !rawList.length) {
        const resP = await ctx.client.invoke(new Api.stories.GetPinnedStories({ peer: inputPeer, offsetId: 0, limit: 40 }));
        registerStoryEntities(ctx, resP && resP.users, resP && resP.chats);
        rawList = (resP && resP.stories) || [];
      }
      const items = rawList.filter((s) => s instanceof Api.StoryItem).map((s) => {
        ctx.storiesByPeer.get(canonId).set(s.id, s);
        return {
          id: s.id,
          date: (s.date || 0) * 1000,
          caption: s.caption || '',
          pinned: !!s.pinned,
          out: !!s.out,
          edited: !!s.edited,
          closeFriends: !!s.closeFriends,
          noforwards: !!s.noforwards,
          sentReaction: mapSentReaction(s.sentReaction),
          hasViewers: !!(s.views && s.views.hasViewers),
          viewsCount: (s.views && s.views.viewsCount) || 0,
          forwardsCount: (s.views && s.views.forwardsCount) || 0,
          reactionsCount: (s.views && s.views.reactionsCount) || 0,
        };
      });
      items.sort((a, b) => a.date - b.date || a.id - b.id);
      const isChannel = Api.Channel && ent instanceof Api.Channel;
      return {
        ok: true,
        peer: {
          id: canonId,
          title: userName(ent) || ent.title || 'Story',
          type: isChannel ? (ent.broadcast ? 'channel' : 'group') : 'user',
          username: activeUsername(ent),
          isSelf: !!ent.self,
          premium: !!ent.premium,
        },
        maxReadId,
        stories: items,
        stealth: !localSettings.sendReadReceipts,
      };
    },
    'tg:story-media': async ({ peerId, storyId }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const raw = ctx.storiesByPeer.get(String(peerId)) && ctx.storiesByPeer.get(String(peerId)).get(Number(storyId));
      if (!raw || !raw.media) return { ok: false, error: 'Story media unavailable' };
      const isVid = raw.media instanceof Api.MessageMediaDocument && ((raw.media.document && raw.media.document.mimeType) || '').startsWith('video/');
      const { url } = await downloadAsDataUrl(ctx, raw.media, isVid ? 'video/mp4' : 'image/jpeg');
      return { ok: true, mediaType: isVid ? 'video' : 'photo', url };
    },
    'tg:story-read': async ({ peerId, maxId, force = false }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      if (!localSettings.sendReadReceipts && !force) return { ok: true, marked: false, stealth: true };
      const inputPeer = await ctx.client.getInputEntity(await resolveEntity(ctx, peerId));
      await ctx.client.invoke(new Api.stories.ReadStories({ peer: inputPeer, maxId: Number(maxId) }));
      return { ok: true, marked: true, stealth: false };
    },
    'tg:story-react': async ({ peerId, storyId, key }) => {
      const { Api, bigInt } = getVendor();
      const ctx = activeMCtx();
      const pid = String(peerId);
      const sid = Number(storyId);
      const ent = await resolveEntity(ctx, pid);
      let inputPeer = await ctx.client.getInputEntity(ent);
      const buildReaction = (k) => {
        if (!k) return new Api.ReactionEmpty();
        if (String(k).startsWith('doc:')) return new Api.ReactionCustomEmoji({ documentId: bigInt(String(k).slice(4)) });
        return new Api.ReactionEmoji({ emoticon: String(k) });
      };
      let reaction = buildReaction(key);
      const sendIt = (p, rx) => ctx.client.invoke(new Api.stories.SendReaction({
        peer: p,
        storyId: sid,
        reaction: rx,
        addToRecent: true,
      }));
      try {
        await sendIt(inputPeer, reaction);
      } catch (e) {
        const msg = errMsg(e);
        if (/REACTION_INVALID/i.test(msg) && key && !String(key).startsWith('doc:')) {
          const stripped = String(key).replace(/\uFE0F/g, '');
          if (stripped && stripped !== String(key)) {
            reaction = buildReaction(stripped);
            await sendIt(inputPeer, reaction);
          } else {
            throw e;
          }
        } else if (/PEER_ID_INVALID|USER_ID_INVALID|CHANNEL_INVALID/i.test(msg)) {
          const dialogs = await ctx.client.getDialogs({ limit: 100 }).catch(() => []);
          for (const d of dialogs) {
            if (d && d.entity && !d.entity.min) ctx.entities.set(String(d.id), d.entity);
          }
          const refreshed = ctx.entities.get(pid) || (await resolveEntity(ctx, pid));
          inputPeer = await ctx.client.getInputEntity(refreshed);
          await sendIt(inputPeer, reaction);
        } else {
          throw e;
        }
      }
      const raw = ctx.storiesByPeer.get(pid) && ctx.storiesByPeer.get(pid).get(sid);
      if (raw) raw.sentReaction = reaction;
      return { ok: true, sentReaction: mapSentReaction(reaction) };
    },
    'tg:story-views': async ({ peerId, storyId, offset = '', limit = 50, q = '', justContacts = false, reactionsFirst = true, forwardsFirst = false }) => {
      const { Api } = getVendor();
      const ctx = activeMCtx();
      const ent = peerId ? await resolveEntity(ctx, peerId) : await ctx.client.getMe();
      const inputPeer = await ctx.client.getInputEntity(ent);
      const args = { peer: inputPeer, id: Number(storyId), offset: String(offset || ''), limit: Number(limit) || 50, justContacts: !!justContacts, reactionsFirst: !!reactionsFirst, forwardsFirst: !!forwardsFirst };
      if (q && String(q).trim()) args.q = String(q).trim();
      const res = await ctx.client.invoke(new Api.stories.GetStoryViewsList(args));
      registerStoryEntities(ctx, res && res.users, res && res.chats);
      const items = (res.views || []).filter((v) => v instanceof Api.StoryView).map((v) => {
        const uid = String(v.userId);
        const u = ctx.entities.get(uid);
        return {
          kind: 'view',
          userId: uid,
          title: userName(u) || ctx.titles.get(uid) || `User ${uid}`,
          username: activeUsername(u),
          premium: !!(u && u.premium),
          date: (v.date || 0) * 1000,
          reaction: mapSentReaction(v.reaction),
        };
      });
      return { ok: true, count: res.count || items.length, viewsCount: res.viewsCount || 0, forwardsCount: res.forwardsCount || 0, reactionsCount: res.reactionsCount || 0, nextOffset: res.nextOffset || '', items };
    },
    'tg:clear-cache': async () => {
      const ctx = mSessions.get(mStore.activeId);
      if (ctx) { ctx.mediaUrls.clear(); ctx.emojiMediaCache.clear(); }
      return { ok: true };
    },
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
          return { ok: false, error: errMsg(e) };
        }
      }
    }

    if (standaloneHandlers[channel]) {
      try {
        return await standaloneHandlers[channel](data || {});
      } catch (e) {
        return { ok: false, error: errMsg(e) };
      }
    }
    return { ok: false, error: `Unsupported on standalone mobile: ${channel}` };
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
    downloadChatMedia: async () => ({ ok: false, error: 'Use single media download or Desktop Sync on mobile' }),
    downloadCancel: async () => ({ ok: true }),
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
    updateDownload: async () => ({ ok: false, error: 'Use Check + Install & Restart for mobile OTA updates' }),
    updatePickFile: async () => ({ ok: false, error: 'Not applicable on mobile' }),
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
