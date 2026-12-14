const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog, nativeImage } = require('electron');
const ipcRegistry = new Map();
const origIpcHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => {
  ipcRegistry.set(channel, fn);
  return origIpcHandle(channel, fn);
};
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage, Raw } = require('telegram/events');
const { getPeerId } = require('telegram/Utils');
const { CustomFile } = require('telegram/client/uploads');
const { computeCheck } = require('telegram/Password');
const bigInt = require('big-integer');

let QRCode = null;
try { QRCode = require('qrcode'); } catch { /* installed by npm install */ }

const MAX_LIVE_CLIENTS = 10; // concurrent connected accounts pool (unlimited stored accounts)

let win = null;

// ---------- multi-account state ----------
// accountStore = { activeId: string | null, accounts: Array<{ id, apiId, apiHash, session, name, username, phone, premium, avatar, addedAt }> }
let accountStore = { activeId: null, accounts: [] };
let legacyStore = null; // migrated on first restore if tgkid-store.bin exists
const sessions = new Map(); // accountId -> AccountContext

// Separate pending login state (so adding a new account never disconnects existing accounts)
let loginClient = null;
let loginCreds = null;
let loginPending = null; // { phone, phoneCodeHash }
let qrSeq = 0;

// ---------- secure file helpers ----------
const userFile = (name) => path.join(app.getPath('userData'), name);
const historyFile = (accId) => userFile(`tgkid-history-${accId}.bin`);

function writeSecure(file, obj) {
  const json = JSON.stringify(obj);
  const buf = safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(json)
    : Buffer.from(json, 'utf8');
  fs.writeFileSync(file, buf);
}

function readSecure(file) {
  try {
    const buf = fs.readFileSync(file);
    const json = safeStorage.isEncryptionAvailable()
      ? safeStorage.decryptString(buf)
      : buf.toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

const clearFile = (f) => { try { fs.unlinkSync(userFile(f)); } catch { /* ignore */ } };
const saveAccounts = () => writeSecure(userFile('tgkid-accounts.bin'), accountStore);

function loadAccounts() {
  const loaded = readSecure(userFile('tgkid-accounts.bin'));
  if (loaded && Array.isArray(loaded.accounts)) {
    accountStore = { activeId: loaded.activeId || null, accounts: loaded.accounts };
    return;
  }
  // Migrate single-account store if present
  const old = readSecure(userFile('tgkid-store.bin'));
  if (old && old.session && old.apiId && old.apiHash) {
    legacyStore = old;
  }
}

// ---------- settings (read receipts OFF by default) ----------
let settings = {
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
  mobileSyncEnabled: false,
  mobileSyncPort: 47820,
  mobileSyncToken: '',
};
function applyUiScale() {
  if (!win || win.isDestroyed()) return;
  const z = Math.min(1.3, Math.max(0.8, (Number(settings.uiScale) || 100) / 100));
  try { win.webContents.setZoomFactor(z); } catch { /* ignore */ }
}
function loadSettings() {
  try {
    settings = { ...settings, ...JSON.parse(fs.readFileSync(userFile('tgkid-settings.json'), 'utf8')) };
  } catch { /* defaults */ }
  if (!settings.mobileSyncToken) {
    settings.mobileSyncToken = crypto.randomBytes(16).toString('hex');
    try { saveSettings(); } catch { /* ignore */ }
  }
}
function saveSettings() {
  fs.writeFileSync(userFile('tgkid-settings.json'), JSON.stringify(settings));
}

// ---------- UI event sender (Desktop + paired iOS/Android SSE clients) ----------
const mobileSseClients = new Set();
const sendUI = (ch, d) => {
  if (win && !win.isDestroyed()) win.webContents.send(ch, d);
  if (mobileSseClients.size) {
    const payload = `data: ${JSON.stringify({ ch, data: d })}\n\n`;
    for (const res of mobileSseClients) {
      try { res.write(payload); } catch { mobileSseClients.delete(res); }
    }
  }
};

function publicAccount(acc) {
  const ctx = sessions.get(acc.id);
  return {
    id: acc.id,
    name: acc.name || 'Account',
    username: acc.username || '',
    phone: acc.phone || '',
    premium: !!acc.premium,
    avatar: acc.avatar || null,
    online: !!(ctx && ctx.client && ctx.connected),
    unread: ctx ? ctx.unreadTotal || 0 : 0,
  };
}

function publicAccounts() {
  return accountStore.accounts.map(publicAccount);
}

function sendAccountsUpdate() {
  sendUI('accounts:updated', {
    accounts: publicAccounts(),
    activeId: accountStore.activeId,
  });
}

// ---------- per-account context & encrypted history ----------
function getOrCreateCtx(accId) {
  let ctx = sessions.get(accId);
  if (!ctx) {
    ctx = {
      id: accId,
      client: null,
      connected: false,
      isPremium: false,
      entities: new Map(),
      titles: new Map(),
      avatarCache: new Map(),
      photoCache: new Map(),
      rawMsgCache: new Map(), // `${chatId}:${id}` -> Api.Message
      thumbCache: new Map(), // `${chatId}:${id}` -> { mime, buf }
      emojiDocs: new Map(), // docId -> Api.Document
      emojiSetDocs: new Map(), // setId -> Array<{ id, alt, mime, free }>
      emojiMediaCache: new Map(), // docId -> { url, isVideo, alt }
      emojiPacksCache: null,
      reactionCache: null,
      storyMediaCache: new Map(), // `${peerId}:${storyId}` -> { mediaType, url }
      storiesByPeer: new Map(), // peerId -> Map(storyId -> Api.StoryItem)
      channelPts: new Map(), // chatId -> number (per-channel pts)
      diffSyncing: new Set(), // chatId currently syncing GetChannelDifference
      precachedChats: new Set(), // chatIds already pre-warmed this session
      syncTimer: null,
      syncCursor: 0,
      activeChatId: null,
      history: null,
      saveTimer: null,
      unreadTotal: 0,
      lastUsed: Date.now(),
      handlersAttached: false,
    };
    sessions.set(accId, ctx);
  }
  if (!ctx.history) {
    ctx.history = readSecure(historyFile(accId)) || {};
  }
  return ctx;
}

function activeCtx() {
  if (!accountStore.activeId) return null;
  return sessions.get(accountStore.activeId) || null;
}

function flushHistory(ctx) {
  if (!ctx) return;
  if (ctx.saveTimer) { clearTimeout(ctx.saveTimer); ctx.saveTimer = null; }
  if (ctx.history) {
    try { writeSecure(historyFile(ctx.id), ctx.history); } catch (e) { console.error('save history', e); }
  }
}

function flushAllHistories() {
  for (const ctx of sessions.values()) {
    if (ctx.saveTimer) flushHistory(ctx);
  }
}

function scheduleSave(ctx) {
  if (!ctx.saveTimer) ctx.saveTimer = setTimeout(() => flushHistory(ctx), 2000);
}

function upsert(ctx, chatId, msg) {
  if (!ctx.history) ctx.history = {};
  if (!ctx.history[chatId]) ctx.history[chatId] = { title: ctx.titles.get(chatId) || '', msgs: {} };
  const chat = ctx.history[chatId];
  if (ctx.titles.get(chatId)) chat.title = ctx.titles.get(chatId);
  const old = chat.msgs[msg.id];
  if (old) {
    msg.deleted = old.deleted;
    msg.deletedAt = old.deletedAt;
    if (!msg.sender && old.sender) msg.sender = old.sender;
    if (!msg.senderId && old.senderId) msg.senderId = old.senderId;
    if (!msg.transcription && old.transcription) msg.transcription = old.transcription;
    if (!msg.reactions && old.reactions) msg.reactions = old.reactions;
    if (!msg.customEmojis && old.customEmojis) msg.customEmojis = old.customEmojis;
    if (msg.media && old.media && old.media.cached) msg.media.cached = true;
    msg.prev = old.prev || [];
    if (old.text && old.text !== msg.text && !msg.prev.includes(old.text)) msg.prev.push(old.text);
    if (!msg.prev.length) delete msg.prev;
  }
  chat.msgs[msg.id] = msg;
  scheduleSave(ctx);
}

function reconcile(ctx, chatId, fetched, isLatest = false) {
  const chat = ctx.history && ctx.history[chatId];
  if (!chat) return;
  if (!fetched.length && !isLatest) return;
  const ids = new Set(fetched.map((m) => m.id));
  const min = fetched.length ? Math.min(...ids) : 0;
  const max = fetched.length ? Math.max(...ids) : Infinity;
  let changed = false;
  for (const m of Object.values(chat.msgs)) {
    const inWindow = isLatest ? m.id >= min : (m.id >= min && m.id <= max);
    if (!m.deleted && inWindow && !ids.has(m.id)) {
      m.deleted = true;
      m.deletedAt = Date.now();
      changed = true;
    }
  }
  if (changed) {
    scheduleSave(ctx);
    if (ctx.id === accountStore.activeId) {
      sendUI('tg:deleted', { accountId: ctx.id, chatIds: [chatId] });
    }
  }
}

function markDeleted(ctx, chatIdOrNull, ids) {
  if (!ctx.history) return;
  const touched = new Set();
  for (const [chatId, chat] of Object.entries(ctx.history)) {
    const isChannel = chatId.startsWith('-100');
    if (chatIdOrNull ? chatId !== chatIdOrNull : isChannel) continue;
    for (const id of ids) {
      const m = chat.msgs[id];
      if (m && !m.deleted) {
        m.deleted = true;
        m.deletedAt = Date.now();
        touched.add(chatId);
      }
    }
  }
  if (touched.size) {
    scheduleSave(ctx);
    if (ctx.id === accountStore.activeId) {
      sendUI('tg:deleted', { accountId: ctx.id, chatIds: [...touched] });
    }
  }
}

const MEDIA_LABEL = {
  photo: 'Photo', video: 'Video', voice: 'Voice message', audio: 'Audio',
  sticker: 'Sticker', file: 'File', other: 'Media',
};
function preview(m) {
  if (m.text) return m.text;
  if (m.media) return '[' + (m.media.name || MEDIA_LABEL[m.media.type] || 'Media') + ']';
  return '';
}

function view(ctx, chatId, minId) {
  const chat = ctx.history && ctx.history[chatId];
  if (!chat) return [];
  return Object.values(chat.msgs)
    .filter((m) => m.id >= minId || m.deleted)
    .sort((a, b) => a.date - b.date || a.id - b.id)
    .map((m) => {
      if (!m.replyTo) return m;
      const r = chat.msgs[m.replyTo];
      return { ...m, reply: r ? { sender: r.sender, text: preview(r) } : { sender: '', text: 'Message' } };
    });
}

// ---------- telegram helpers ----------
async function makeClient(apiId, apiHash, session = '') {
  const c = new TelegramClient(new StringSession(session), Number(apiId), apiHash, {
    connectionRetries: 5,
  });
  await c.connect();
  return c;
}

function userName(u) {
  if (!u) return '';
  return [u.firstName, u.lastName].filter(Boolean).join(' ') || u.title || u.username || '';
}

function mapReactions(mr) {
  if (!mr || !mr.results || !mr.results.length) return undefined;
  return mr.results.map((r) => {
    const emo = r.reaction && r.reaction.emoticon;
    const docId = r.reaction && r.reaction.documentId ? String(r.reaction.documentId) : '';
    return {
      emoji: emo || '\u2B50',
      key: emo || (docId ? 'doc:' + docId : ''),
      custom: !!docId,
      count: r.count,
      mine: r.chosenOrder !== undefined && r.chosenOrder !== null,
    };
  });
}

function mediaInfo(m) {
  const media = m.media;
  if (!media || media instanceof Api.MessageMediaEmpty || media instanceof Api.MessageMediaWebPage) return null;
  const spoiler = !!media.spoiler;
  if (media instanceof Api.MessageMediaPhoto) {
    const out = { type: 'photo', hasThumb: true };
    if (spoiler) out.spoiler = true;
    return out;
  }
  if (media instanceof Api.MessageMediaDocument && media.document && media.document.attributes) {
    const d = media.document;
    let type = 'file';
    let name = '';
    let duration = 0;
    let w = 0;
    let h = 0;
    let isAnimated = false;
    let isSticker = false;
    let stickerEmoji = '';
    for (const a of d.attributes) {
      if (a instanceof Api.DocumentAttributeFilename) name = a.fileName;
      else if (a instanceof Api.DocumentAttributeSticker) {
        isSticker = true;
        if (a.alt) stickerEmoji = a.alt;
      } else if (Api.DocumentAttributeAnimated && a instanceof Api.DocumentAttributeAnimated) isAnimated = true;
      else if (a instanceof Api.DocumentAttributeVideo) {
        type = 'video';
        duration = Number(a.duration) || 0;
        w = Number(a.w) || 0;
        h = Number(a.h) || 0;
      } else if (a instanceof Api.DocumentAttributeAudio) {
        type = a.voice ? 'voice' : 'audio';
        duration = Number(a.duration) || 0;
      } else if (a instanceof Api.DocumentAttributeImageSize) {
        w = w || Number(a.w) || 0;
        h = h || Number(a.h) || 0;
      }
    }
    if (isSticker) type = 'sticker';
    else if (isAnimated && (type === 'video' || (d.mimeType || '').startsWith('video/') || d.mimeType === 'image/gif')) type = 'gif';
    const out = {
      type,
      name,
      size: Number(String(d.size)) || 0,
      mime: d.mimeType || '',
      hasThumb: !!(d.thumbs && d.thumbs.length),
    };
    if (duration) out.duration = duration;
    if (w && h) { out.w = w; out.h = h; }
    if (isSticker && stickerEmoji) out.emoji = stickerEmoji;
    if (spoiler) out.spoiler = true;
    return out;
  }
  const out = { type: 'other' };
  if (spoiler) out.spoiler = true;
  return out;
}

function serializeMessage(m) {
  let text = m.message || '';
  const media = mediaInfo(m);
  if (!text && !media && m.action) text = '[Service message]';
  const out = {
    id: m.id,
    text,
    date: (m.date || 0) * 1000,
    out: !!m.out,
    sender: m.out ? 'You' : userName(m.sender),
  };
  if (media) out.media = media;
  if (m.replyTo && m.replyTo.replyToMsgId) out.replyTo = m.replyTo.replyToMsgId;
  if (m.fwdFrom) out.fwd = m.fwdFrom.fromName || 'Forwarded message';
  if (m.editDate) out.edited = true;
  if (!m.out && m.senderId) out.senderId = String(m.senderId);
  if (Array.isArray(m.entities) && m.entities.length) {
    const ce = [];
    const sp = [];
    for (const e of m.entities) {
      if (e instanceof Api.MessageEntityCustomEmoji && e.documentId) {
        ce.push({ offset: e.offset, length: e.length, id: String(e.documentId) });
      } else if (Api.MessageEntitySpoiler && e instanceof Api.MessageEntitySpoiler) {
        sp.push({ offset: e.offset, length: e.length });
      }
    }
    if (ce.length) out.customEmojis = ce;
    if (sp.length) out.spoilers = sp;
  }
  const rx = mapReactions(m.reactions);
  if (rx) out.reactions = rx;
  return out;
}

// ---------- voice message local cache (keeps voice playable after it is deleted) ----------
// Voice messages are downloaded in the background as soon as they are seen and stored
// encrypted on disk, so they can still be played after the sender deletes them.
const AUDIO_CACHE_MAX = 25 * 1024 * 1024; // per-file cap (bytes)
const AUDIO_CONCURRENCY = 2;
const audioQueue = [];
const audioQueued = new Set();
let audioActive = 0;

const safeName = (s) => String(s).replace(/[^0-9A-Za-z_-]/g, '_');
const mediaDir = (accId) => userFile(path.join('tgkid-media', safeName(accId)));
const audioCacheFile = (accId, chatId, id) =>
  path.join(mediaDir(accId), `${safeName(chatId)}_${safeName(id)}.bin`);
const audioMime = (m) => (m && m.media && m.media.document && m.media.document.mimeType) || 'audio/ogg';

function writeAudioCache(accId, chatId, id, mime, buf) {
  try {
    fs.mkdirSync(mediaDir(accId), { recursive: true });
    writeSecure(audioCacheFile(accId, chatId, id), { mime, data: buf.toString('base64') });
    return true;
  } catch (e) {
    console.error('voice cache write', e);
    return false;
  }
}

function readAudioCache(accId, chatId, id) {
  const file = audioCacheFile(accId, chatId, id);
  if (!fs.existsSync(file)) return null;
  const r = readSecure(file);
  return r && r.data ? r : null;
}

function removeAudioCache(accId, chatId, ids) {
  for (const id of ids || []) {
    try { fs.unlinkSync(audioCacheFile(accId, chatId, id)); } catch { /* ignore */ }
  }
}

function markAudioCached(ctx, chatId, id) {
  const stored = ctx.history && ctx.history[chatId] && ctx.history[chatId].msgs[id];
  if (stored && stored.media && !stored.media.cached) {
    stored.media.cached = true;
    scheduleSave(ctx);
  }
}

async function cacheAudioNow(ctx, chatId, m) {
  if (!ctx.client || !ctx.connected) return;
  if (fs.existsSync(audioCacheFile(ctx.id, chatId, m.id))) { markAudioCached(ctx, chatId, m.id); return; }
  const buf = await ctx.client.downloadMedia(m, {});
  if (!Buffer.isBuffer(buf) || !buf.length) return;
  if (writeAudioCache(ctx.id, chatId, m.id, audioMime(m), buf)) markAudioCached(ctx, chatId, m.id);
}

function pumpAudioQueue() {
  while (audioActive < AUDIO_CONCURRENCY && audioQueue.length) {
    const job = audioQueue.shift();
    audioActive++;
    cacheAudioNow(job.ctx, job.chatId, job.m)
      .catch((e) => console.error('voice cache', errMsg(e)))
      .finally(() => {
        audioActive--;
        audioQueued.delete(job.key);
        pumpAudioQueue();
      });
  }
}

// priority = true for live (new) messages so they are saved before they can be deleted
function queueVoiceCache(ctx, chatId, m, priority = false) {
  try {
    if (!ctx || !ctx.client || !m || !m.media) return;
    const info = mediaInfo(m);
    if (!info || info.type !== 'voice' || (info.size && info.size > AUDIO_CACHE_MAX)) return;
    chatId = String(chatId);
    const key = `${ctx.id}|${chatId}|${m.id}`;
    if (audioQueued.has(key)) return;
    if (fs.existsSync(audioCacheFile(ctx.id, chatId, m.id))) { markAudioCached(ctx, chatId, m.id); return; }
    audioQueued.add(key);
    const job = { ctx, chatId, m, key };
    if (priority) audioQueue.unshift(job);
    else audioQueue.push(job);
    pumpAudioQueue();
  } catch (e) {
    console.error('queue voice cache', e);
  }
}

function stopChannelSyncLoop(ctx) {
  if (!ctx) return;
  if (ctx.syncTimer) {
    clearInterval(ctx.syncTimer);
    ctx.syncTimer = null;
  }
}

async function seedChannelPts(ctx, chatId) {
  try {
    if (!ctx.client || !ctx.connected || !String(chatId).startsWith('-100')) return;
    const ent = await resolveProfileEntity(ctx, String(chatId));
    if (!(ent instanceof Api.Channel)) return;
    const res = await ctx.client.invoke(new Api.channels.GetFullChannel({ channel: ent }));
    const pts = res && res.fullChat && res.fullChat.pts;
    if (pts) ctx.channelPts.set(String(chatId), pts);
  } catch { /* ignore */ }
}

async function syncChannelDiff(ctx, chatId) {
  chatId = String(chatId || '');
  if (!ctx || !ctx.client || !ctx.connected || !chatId.startsWith('-100')) return;
  if (ctx.diffSyncing.has(chatId)) return;
  ctx.diffSyncing.add(chatId);
  try {
    const ent = await resolveProfileEntity(ctx, chatId);
    if (!(ent instanceof Api.Channel)) return;
    const pts = ctx.channelPts.get(chatId);
    if (!pts || pts <= 0) {
      await seedChannelPts(ctx, chatId);
      const raw = Array.from(await ctx.client.getMessages(ent, { limit: 40 })).filter(Boolean);
      raw.forEach((m) => cacheRawMessage(ctx, chatId, m));
      const fetched = raw.map(serializeMessage);
      fetched.forEach((m) => upsert(ctx, chatId, m));
      reconcile(ctx, chatId, fetched, true);
      return;
    }

    const inputChannel = await ctx.client.getInputEntity(ent);
    const res = await ctx.client.invoke(new Api.updates.GetChannelDifference({
      force: false,
      channel: inputChannel,
      filter: new Api.ChannelMessagesFilterEmpty(),
      pts,
      limit: 100,
    }));

    if (Api.updates.ChannelDifferenceEmpty && res instanceof Api.updates.ChannelDifferenceEmpty) {
      if (res.pts) ctx.channelPts.set(chatId, res.pts);
      return;
    }

    if (Api.updates.ChannelDifference && res instanceof Api.updates.ChannelDifference) {
      registerStoryEntities(ctx, res.users, res.chats);
      for (const m of res.newMessages || []) {
        if (!(m instanceof Api.Message)) continue;
        cacheRawMessage(ctx, chatId, m);
        const msg = serializeMessage(m);
        const existed = !!(ctx.history && ctx.history[chatId] && ctx.history[chatId].msgs[msg.id]);
        upsert(ctx, chatId, msg);
        queueVoiceCache(ctx, chatId, m, true);
        if (!existed && ctx.id === accountStore.activeId) {
          sendUI('tg:new-message', { accountId: ctx.id, chatId, message: msg });
        }
      }
      for (const u of res.otherUpdates || []) {
        if (u instanceof Api.UpdateDeleteChannelMessages) {
          markDeleted(ctx, chatId, u.messages);
        } else if (u instanceof Api.UpdateEditChannelMessage && u.message instanceof Api.Message) {
          const msg = serializeMessage(u.message);
          upsert(ctx, chatId, msg);
          if (ctx.id === accountStore.activeId) {
            sendUI('tg:edited', { accountId: ctx.id, chatId, message: msg });
          }
        }
      }
      if (res.pts) ctx.channelPts.set(chatId, res.pts);
      return;
    }

    if (Api.updates.ChannelDifferenceTooLong && res instanceof Api.updates.ChannelDifferenceTooLong) {
      registerStoryEntities(ctx, res.users, res.chats);
      if (res.dialog && res.dialog.pts) ctx.channelPts.set(chatId, res.dialog.pts);
      const raw = Array.from(await ctx.client.getMessages(ent, { limit: 60 })).filter(Boolean);
      raw.forEach((m) => cacheRawMessage(ctx, chatId, m));
      const fetched = raw.map(serializeMessage);
      fetched.forEach((m) => upsert(ctx, chatId, m));
      reconcile(ctx, chatId, fetched, true);
    }
  } catch { /* ignore transient sync errors */ }
  finally {
    ctx.diffSyncing.delete(chatId);
  }
}

function startChannelSyncLoop(ctx) {
  stopChannelSyncLoop(ctx);
  ctx.syncTimer = setInterval(async () => {
    if (!ctx.client || !ctx.connected) return;
    if (ctx.activeChatId && ctx.activeChatId.startsWith('-100')) {
      await syncChannelDiff(ctx, ctx.activeChatId);
    }
    const keys = [...ctx.channelPts.keys()].filter((k) => k !== ctx.activeChatId);
    if (keys.length) {
      const k = keys[ctx.syncCursor % keys.length];
      ctx.syncCursor = (ctx.syncCursor + 1) % keys.length;
      await syncChannelDiff(ctx, k);
    }
  }, 20000);
}

async function precacheRecentChannels(ctx, chats) {
  const targets = (chats || [])
    .filter((c) => c && c.id && c.id.startsWith('-100') && !ctx.precachedChats.has(c.id))
    .slice(0, 12);
  for (const c of targets) {
    if (!ctx.client || !ctx.connected) break;
    ctx.precachedChats.add(c.id);
    const existingCount = ctx.history && ctx.history[c.id] ? Object.keys(ctx.history[c.id].msgs).length : 0;
    if (existingCount >= 15) continue;
    try {
      const ent = entityOf(ctx, c.id);
      const raw = Array.from(await ctx.client.getMessages(ent, { limit: 30 })).filter(Boolean);
      raw.forEach((m) => cacheRawMessage(ctx, c.id, m));
      const fetched = raw.map(serializeMessage);
      fetched.forEach((m) => upsert(ctx, c.id, m));
      reconcile(ctx, c.id, fetched, true);
    } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 1200));
  }
}

function attachLiveHandlers(ctx) {
  if (!ctx.client || ctx.handlersAttached) return;
  ctx.handlersAttached = true;
  startChannelSyncLoop(ctx);

  ctx.client.addEventHandler((event) => {
    const m = event.message;
    if (!m) return;
    let chatId = '';
    try { chatId = m.peerId ? String(getPeerId(m.peerId)) : String(m.chatId); } catch { chatId = String(m.chatId); }
    if (!chatId || chatId === 'undefined') return;
    if (event.chat && event.chat.title) ctx.titles.set(chatId, event.chat.title);
    if (event.originalUpdate && event.originalUpdate.pts && chatId.startsWith('-100')) {
      ctx.channelPts.set(chatId, event.originalUpdate.pts);
    }
    cacheRawMessage(ctx, chatId, m);
    if (m.sender && m.senderId && !ctx.entities.has(String(m.senderId))) {
      ctx.entities.set(String(m.senderId), m.sender);
    }
    const msg = serializeMessage(m);
    upsert(ctx, chatId, msg);
    queueVoiceCache(ctx, chatId, m, true);
    if (ctx.id === accountStore.activeId) {
      sendUI('tg:new-message', { accountId: ctx.id, chatId, message: msg });
    } else if (!msg.out) {
      ctx.unreadTotal = (ctx.unreadTotal || 0) + 1;
      sendAccountsUpdate();
    }
  }, new NewMessage({}));

  ctx.client.addEventHandler(
    (update) => {
      if (update instanceof Api.UpdateDeleteMessages) markDeleted(ctx, null, update.messages);
      else if (update instanceof Api.UpdateDeleteChannelMessages) {
        const cid = '-100' + String(update.channelId);
        if (update.pts) ctx.channelPts.set(cid, update.pts);
        markDeleted(ctx, cid, update.messages);
      }
      else if (Api.UpdateChannelTooLong && update instanceof Api.UpdateChannelTooLong) {
        const cid = '-100' + String(update.channelId);
        if (update.pts) ctx.channelPts.set(cid, update.pts);
        syncChannelDiff(ctx, cid);
      }
      else if (update instanceof Api.UpdateMessageReactions) {
        try {
          const chatId = String(getPeerId(update.peer));
          const stored = ctx.history && ctx.history[chatId] && ctx.history[chatId].msgs[update.msgId];
          const reactions = mapReactions(update.reactions) || [];
          if (stored) { stored.reactions = reactions; scheduleSave(ctx); }
          if (ctx.id === accountStore.activeId) {
            sendUI('tg:reactions', { accountId: ctx.id, chatId, id: update.msgId, reactions });
          }
        } catch (e) { console.error('reaction event', e); }
      }
      else if (Api.UpdateTranscribedAudio && update instanceof Api.UpdateTranscribedAudio) {
        try {
          const chatId = String(getPeerId(update.peer));
          const stored = ctx.history && ctx.history[chatId] && ctx.history[chatId].msgs[update.msgId];
          if (stored && update.text) {
            stored.transcription = update.text;
            scheduleSave(ctx);
          }
          if (ctx.id === accountStore.activeId) {
            sendUI('tg:transcribed', {
              accountId: ctx.id, chatId, id: update.msgId, text: update.text || '', pending: !!update.pending,
            });
          }
        } catch (e) { console.error('transcribe event', e); }
      }
      else if (Api.UpdateFolderPeers && update instanceof Api.UpdateFolderPeers) {
        try {
          const updates = [];
          for (const fp of update.folderPeers || []) {
            const chatId = String(getPeerId(fp.peer));
            updates.push({ chatId, archived: fp.folderId === 1 });
          }
          if (updates.length && ctx.id === accountStore.activeId) {
            sendUI('tg:folder-peers', { accountId: ctx.id, updates });
          }
        } catch (e) { console.error('folder peers event', e); }
      }
      else if (
        (update instanceof Api.UpdateEditMessage || update instanceof Api.UpdateEditChannelMessage) &&
        update.message instanceof Api.Message
      ) {
        try {
          const chatId = String(getPeerId(update.message.peerId));
          if (update.pts && chatId.startsWith('-100')) ctx.channelPts.set(chatId, update.pts);
          const msg = serializeMessage(update.message);
          upsert(ctx, chatId, msg);
          if (ctx.id === accountStore.activeId) {
            sendUI('tg:edited', { accountId: ctx.id, chatId, message: msg });
          }
        } catch (e) { console.error('edit event', e); }
      }
    },
    new Raw({
      types: [
        Api.UpdateDeleteMessages,
        Api.UpdateDeleteChannelMessages,
        Api.UpdateChannelTooLong,
        Api.UpdateEditMessage,
        Api.UpdateEditChannelMessage,
        Api.UpdateMessageReactions,
        Api.UpdateTranscribedAudio,
        Api.UpdateFolderPeers,
      ].filter(Boolean),
    })
  );
}

async function fetchSelfAvatar(c) {
  try {
    const buf = await Promise.race([
      c.downloadProfilePhoto('me', { isBig: false }),
      new Promise((resolve) => setTimeout(() => resolve(null), 2500)),
    ]);
    if (Buffer.isBuffer(buf) && buf.length) {
      return 'data:image/jpeg;base64,' + buf.toString('base64');
    }
  } catch { /* ignore */ }
  return null;
}

async function enforcePoolLimit(keepId) {
  const live = [...sessions.values()].filter((x) => x.client && x.connected && x.id !== keepId);
  if (live.length + 1 <= MAX_LIVE_CLIENTS) return;
  live.sort((a, b) => a.lastUsed - b.lastUsed);
  while (live.length + 1 > MAX_LIVE_CLIENTS) {
    const oldest = live.shift();
    if (!oldest) break;
    flushHistory(oldest);
    stopChannelSyncLoop(oldest);
    try { await oldest.client.disconnect(); } catch { /* ignore */ }
    oldest.client = null;
    oldest.connected = false;
    oldest.handlersAttached = false;
  }
}

// Register or update a freshly authenticated loginClient into accountStore & sessions
async function registerAuthenticatedClient(c, apiCreds, migrateOldHistory = false) {
  const me = await c.getMe();
  const id = String(me.id);
  const session = c.session.save();
  const avatar = await fetchSelfAvatar(c);

  // If this account already had an open client, close the old one cleanly
  const existingCtx = sessions.get(id);
  if (existingCtx && existingCtx.client && existingCtx.client !== c) {
    flushHistory(existingCtx);
    stopChannelSyncLoop(existingCtx);
    try { await existingCtx.client.disconnect(); } catch { /* ignore */ }
    existingCtx.client = null;
    existingCtx.connected = false;
    existingCtx.handlersAttached = false;
  }

  // Migrate legacy tgkid-history.bin if applicable
  if (migrateOldHistory && !fs.existsSync(historyFile(id))) {
    const oldHist = readSecure(userFile('tgkid-history.bin'));
    if (oldHist) {
      writeSecure(historyFile(id), oldHist);
      clearFile('tgkid-history.bin');
    }
  }

  let acc = accountStore.accounts.find((a) => a.id === id);
  const record = {
    id,
    apiId: Number(apiCreds.apiId),
    apiHash: String(apiCreds.apiHash).trim(),
    session,
    name: userName(me) || 'Telegram User',
    username: me.username || '',
    phone: me.phone || '',
    premium: !!me.premium,
    avatar: avatar || (acc && acc.avatar) || null,
    addedAt: (acc && acc.addedAt) || Date.now(),
  };
  if (acc) Object.assign(acc, record);
  else {
    accountStore.accounts.push(record);
    acc = record;
  }
  accountStore.activeId = id;
  saveAccounts();

  const ctx = getOrCreateCtx(id);
  ctx.client = c;
  ctx.connected = true;
  ctx.isPremium = !!me.premium;
  ctx.lastUsed = Date.now();
  ctx.handlersAttached = false;
  attachLiveHandlers(ctx);
  await enforcePoolLimit(id);

  return {
    me: publicAccount(acc),
    accounts: publicAccounts(),
    activeId: id,
  };
}

// Connect a stored account (or reuse its already-connected client)
async function ensureAccountConnected(acc) {
  const ctx = getOrCreateCtx(acc.id);
  if (ctx.client && ctx.connected) {
    ctx.lastUsed = Date.now();
    return ctx;
  }
  if (ctx.client) {
    try { await ctx.client.disconnect(); } catch { /* ignore */ }
    ctx.client = null;
  }
  const c = await makeClient(acc.apiId, acc.apiHash, acc.session);
  if (!(await c.checkAuthorization())) {
    try { await c.disconnect(); } catch { /* ignore */ }
    throw new Error('SESSION_EXPIRED');
  }
  const me = await c.getMe();
  acc.name = userName(me) || acc.name;
  acc.username = me.username || '';
  acc.phone = me.phone || acc.phone || '';
  acc.premium = !!me.premium;
  if (!acc.avatar) acc.avatar = await fetchSelfAvatar(c);
  acc.session = c.session.save();
  saveAccounts();

  ctx.client = c;
  ctx.connected = true;
  ctx.isPremium = !!me.premium;
  ctx.lastUsed = Date.now();
  ctx.handlersAttached = false;
  attachLiveHandlers(ctx);
  await enforcePoolLimit(acc.id);
  return ctx;
}

// ---------- credentials helpers ----------
function defaultCreds() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
    if (c && Number(c.apiId) && String(c.apiHash || '').trim()) {
      return { apiId: Number(c.apiId), apiHash: String(c.apiHash).trim() };
    }
  } catch { /* ignore */ }
  return null;
}

function resolveCreds(apiId, apiHash) {
  const id = Number(apiId);
  const hash = String(apiHash || '').trim();
  if (id && hash) return { apiId: id, apiHash: hash };
  const d = defaultCreds();
  if (d) return d;
  if (loginCreds && loginCreds.apiId && loginCreds.apiHash) return loginCreds;
  const first = accountStore.accounts[0];
  if (first && first.apiId && first.apiHash) return { apiId: Number(first.apiId), apiHash: String(first.apiHash).trim() };
  return null;
}

async function stopPendingLogin() {
  qrSeq++;
  if (loginClient) {
    const c = loginClient;
    loginClient = null;
    try { await c.disconnect(); } catch { /* ignore */ }
  }
}

const errMsg = (e) => (e && (e.errorMessage || e.message)) || String(e);

function friendlyAuthError(e) {
  const code = (e && e.errorMessage) || '';
  if (code === 'PASSWORD_HASH_INVALID') return 'Incorrect 2FA password. Please try again.';
  if (code === 'PHONE_CODE_INVALID') return 'Incorrect verification code. Please check and try again.';
  if (code === 'PHONE_CODE_EXPIRED') return 'Verification code expired. Please go back and request a new code.';
  if (code === 'PHONE_NUMBER_INVALID') return 'Invalid phone number (include country code, e.g. +855... or +84...).';
  if (code === 'PHONE_NUMBER_BANNED') return 'This phone number is banned on Telegram.';
  if (code.startsWith('FLOOD_WAIT')) return `Too many attempts. Please wait ${e.seconds || 'a moment'}s and try again.`;
  return errMsg(e);
}

function resolveAppIconPath(key) {
  const file = key === 'icon' ? 'icon.ico' : 'logo.ico';
  const candidate = path.join(__dirname, 'src', 'logo', file);
  return fs.existsSync(candidate) ? candidate : path.join(__dirname, 'src', 'logo', 'logo.ico');
}
function applyDesktopIcon(key) {
  if (!win || win.isDestroyed()) return;
  try {
    const img = nativeImage.createFromPath(resolveAppIconPath(key));
    if (img && !img.isEmpty()) win.setIcon(img);
  } catch { /* ignore */ }
}

// ---------- IPC: settings ----------
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (_e, patch) => {
  settings = { ...settings, ...patch };
  saveSettings();
  if (patch && patch.uiScale !== undefined) applyUiScale();
  if (patch && patch.appIcon !== undefined) applyDesktopIcon(settings.appIcon);
  return settings;
});

ipcMain.handle('tg:update-profile', async (_e, { firstName, lastName, about }) => {
  try {
    const ctx = requireActive();
    await ctx.client.invoke(new Api.account.UpdateProfile({
      firstName: firstName !== undefined ? String(firstName) : undefined,
      lastName: lastName !== undefined ? String(lastName) : undefined,
      about: about !== undefined ? String(about) : undefined,
    }));
    const me = await ctx.client.getMe();
    const acc = accountStore.accounts.find((a) => a.id === ctx.id);
    if (acc && me) {
      acc.name = userName(me) || acc.name;
      acc.username = me.username || '';
      saveAccounts();
      sendAccountsUpdate();
    }
    return { ok: true, name: acc ? acc.name : userName(me) };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:clear-cache', () => {
  const ctx = activeCtx();
  if (ctx) {
    ctx.photoCache.clear();
    ctx.thumbCache.clear();
    ctx.avatarCache.clear();
    ctx.storyMediaCache.clear();
    ctx.emojiMediaCache.clear();
  }
  return { ok: true };
});

// ---------- In-place App Updater (no uninstall required; preserves userData) ----------
let updateDownloaded = null; // { path, version, size, isSetup }
let updateDownloading = false;

function getInstallMode() {
  if (process.env.PORTABLE_EXECUTABLE_FILE) return 'portable';
  if (app.isPackaged) return 'installed';
  return 'dev';
}

function configUpdateUrl() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
    return String((c && c.updateUrl) || '').trim();
  } catch { return ''; }
}

function compareSemver(a, b) {
  const parse = (v) => String(v || '')
    .replace(/^v/i, '')
    .split(/[-+]/)[0]
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function normalizeFeedUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { throw new Error('Invalid update URL'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('Update URL must use http:// or https://');
  }
  if (/^github\.com$/i.test(u.hostname)) {
    const m = /^\/([^/]+)\/([^/]+)(?:\/releases(?:\/latest)?)?\/?$/i.exec(u.pathname);
    if (m) return `https://api.github.com/repos/${m[1]}/${m[2].replace(/\.git$/i, '')}/releases/latest`;
  }
  return u.toString();
}

function httpGetRaw(urlStr, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, {
      headers: {
        'User-Agent': `TG-KID/${app.getVersion()}`,
        'Accept': 'application/vnd.github+json, application/json, text/yaml, */*',
      },
      timeout: 20000,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, u).toString();
        return httpGetRaw(nextUrl, redirectsLeft - 1).then(resolve, reject);
      }
      if (res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} checking updates`));
      }
      resolve(res);
    });
    req.on('timeout', () => { req.destroy(new Error('Update request timed out')); });
    req.on('error', reject);
  });
}

async function fetchText(urlStr) {
  const res = await httpGetRaw(urlStr);
  return await new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    res.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) { res.destroy(); return reject(new Error('Update manifest too large')); }
      chunks.push(c);
    });
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', reject);
  });
}

function parseSimpleYaml(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([a-zA-Z0-9_]+):\s*(.+?)\s*$/.exec(line);
    if (m && !(m[1] in out)) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

function parseUpdateManifest(rawText, feedUrl, installMode) {
  const trimmed = String(rawText || '').trim();
  if (trimmed.startsWith('{')) {
    const j = JSON.parse(trimmed);
    if (j.tag_name && Array.isArray(j.assets)) {
      const exes = j.assets.filter((a) => a && typeof a.name === 'string' && /\.exe$/i.test(a.name) && a.browser_download_url);
      let picked = null;
      if (installMode === 'portable') {
        picked = exes.find((a) => !/setup|uninstaller/i.test(a.name)) || exes[0];
      } else {
        picked = exes.find((a) => /setup/i.test(a.name)) || exes[0];
      }
      if (!picked) throw new Error('No Windows .exe asset found in latest release');
      return {
        version: String(j.tag_name).replace(/^v/i, '').trim(),
        downloadUrl: picked.browser_download_url,
        fileName: picked.name,
        size: Number(picked.size) || 0,
        notes: String(j.body || '').trim(),
      };
    }
    const dl = j.url || j.downloadUrl;
    if (!j.version || !dl) throw new Error('Update JSON missing version or url');
    const resolvedUrl = new URL(dl, feedUrl).toString();
    return {
      version: String(j.version).replace(/^v/i, '').trim(),
      downloadUrl: resolvedUrl,
      fileName: j.fileName || path.basename(new URL(resolvedUrl).pathname) || `TG-KID-Update-${j.version}.exe`,
      sha512: j.sha512 || '',
      sha256: j.sha256 || '',
      size: Number(j.size) || 0,
      notes: String(j.notes || j.releaseNotes || '').trim(),
    };
  }
  const y = parseSimpleYaml(trimmed);
  const relPath = y.path || y.url;
  if (!y.version || !relPath) throw new Error('Unrecognized update manifest format');
  const resolvedUrl = new URL(relPath, feedUrl).toString();
  return {
    version: String(y.version).replace(/^v/i, '').trim(),
    downloadUrl: resolvedUrl,
    fileName: path.basename(new URL(resolvedUrl).pathname) || `TG-KID-Setup-${y.version}.exe`,
    sha512: y.sha512 || '',
    sha256: y.sha256 || '',
    size: Number(y.size) || 0,
    notes: String(y.releaseNotes || '').trim(),
  };
}

function downloadInstaller(urlStr, destPath, expectedSha512, expectedSha256, onProgress) {
  return new Promise(async (resolve, reject) => {
    const partPath = destPath + '.part';
    try { fs.unlinkSync(partPath); } catch { /* ignore */ }
    let res;
    try {
      res = await httpGetRaw(urlStr);
    } catch (e) {
      return reject(e);
    }
    const total = Number(res.headers['content-length']) || 0;
    let downloaded = 0;
    const h512 = expectedSha512 ? crypto.createHash('sha512') : null;
    const h256 = expectedSha256 ? crypto.createHash('sha256') : null;
    const out = fs.createWriteStream(partPath);
    let lastEmit = 0;
    const fail = (err) => {
      try { out.close(); } catch { /* ignore */ }
      try { fs.unlinkSync(partPath); } catch { /* ignore */ }
      reject(err);
    };
    res.on('data', (chunk) => {
      downloaded += chunk.length;
      if (h512) h512.update(chunk);
      if (h256) h256.update(chunk);
      if (onProgress) {
        const now = Date.now();
        if (now - lastEmit >= 120 || (total && downloaded >= total)) {
          lastEmit = now;
          onProgress({
            downloaded,
            total,
            percent: total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0,
          });
        }
      }
    });
    res.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
      try {
        if (h512) {
          const got512 = h512.digest('base64');
          const exp = String(expectedSha512).trim();
          if (got512 !== exp && got512.toLowerCase() !== exp.toLowerCase()) {
            throw new Error('Downloaded update failed SHA-512 verification');
          }
        }
        if (h256) {
          const got256 = h256.digest('hex').toLowerCase();
          if (got256 !== String(expectedSha256).trim().toLowerCase()) {
            throw new Error('Downloaded update failed SHA-256 verification');
          }
        }
        try { fs.unlinkSync(destPath); } catch { /* ignore */ }
        fs.renameSync(partPath, destPath);
        resolve({ path: destPath, size: downloaded });
      } catch (err) {
        fail(err);
      }
    });
    res.pipe(out);
  });
}

const psQuote = (s) => "'" + String(s || '').replace(/'/g, "''") + "'";

ipcMain.handle('update:info', () => ({
  ok: true,
  version: app.getVersion(),
  packaged: app.isPackaged,
  installMode: getInstallMode(),
  execPath: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
  userDataPath: app.getPath('userData'),
  updateFeedUrl: settings.updateFeedUrl || configUpdateUrl() || '',
  autoCheckUpdates: !!settings.autoCheckUpdates,
  downloaded: updateDownloaded,
}));

ipcMain.handle('update:check', async (_e, { feedUrl } = {}) => {
  try {
    const rawFeed = feedUrl !== undefined ? String(feedUrl).trim() : (settings.updateFeedUrl || configUpdateUrl());
    if (!rawFeed) {
      return {
        ok: true,
        status: 'no-feed',
        currentVersion: app.getVersion(),
        message: 'No update URL set. Configure a GitHub Releases / manifest URL or pick a local update .exe file.',
      };
    }
    const normalized = normalizeFeedUrl(rawFeed);
    const body = await fetchText(normalized);
    const manifest = parseUpdateManifest(body, normalized, getInstallMode());
    const cmp = compareSemver(manifest.version, app.getVersion());
    return {
      ok: true,
      status: cmp > 0 ? 'available' : 'up-to-date',
      currentVersion: app.getVersion(),
      ...manifest,
    };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

ipcMain.handle('update:download', async (_e, { url, fileName, version, sha512, sha256 } = {}) => {
  if (updateDownloading) return { ok: false, error: 'An update download is already in progress' };
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Invalid download URL');
    updateDownloading = true;
    const dir = path.join(os.tmpdir(), 'tg-kid-update');
    fs.mkdirSync(dir, { recursive: true });
    const safeName = String(fileName || `TG-KID-Update-${version || 'latest'}.exe`).replace(/[\\/:*?"<>|]+/g, '_');
    const dest = path.join(dir, safeName.toLowerCase().endsWith('.exe') ? safeName : `${safeName}.exe`);
    const res = await downloadInstaller(u.toString(), dest, sha512, sha256, (p) => sendUI('update:progress', p));
    updateDownloaded = {
      path: res.path,
      version: String(version || ''),
      size: res.size,
      isSetup: /setup|installer/i.test(path.basename(res.path)),
    };
    return { ok: true, ...updateDownloaded };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  } finally {
    updateDownloading = false;
  }
});

ipcMain.handle('update:pick-file', async () => {
  try {
    const res = await dialog.showOpenDialog(win, {
      title: 'Select TG-KID Update (.exe)',
      filters: [{ name: 'Windows Executable / Installer', extensions: ['exe'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true };
    const fp = res.filePaths[0];
    const st = fs.statSync(fp);
    if (!st.isFile()) throw new Error('Selected path is not a file');
    const base = path.basename(fp);
    const vm = /(\d+\.\d+\.\d+)/.exec(base);
    updateDownloaded = {
      path: fp,
      version: vm ? vm[1] : 'local',
      size: st.size,
      isSetup: /setup|installer/i.test(base),
    };
    return { ok: true, name: base, ...updateDownloaded };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

ipcMain.handle('update:install', async (_e, { filePath, silent = true } = {}) => {
  try {
    if (process.platform !== 'win32') {
      throw new Error('In-place installer update is currently supported on Windows');
    }
    const targetPath = String(filePath || (updateDownloaded && updateDownloaded.path) || '');
    if (!targetPath || !fs.existsSync(targetPath)) {
      throw new Error('Update installer file not found');
    }
    if (path.extname(targetPath).toLowerCase() !== '.exe') {
      throw new Error('Update file must be a Windows .exe installer or portable build');
    }

    const dir = path.join(os.tmpdir(), 'tg-kid-update');
    fs.mkdirSync(dir, { recursive: true });
    const scriptPath = path.join(dir, 'apply-update.ps1');
    const portableTarget = process.env.PORTABLE_EXECUTABLE_FILE || '';
    const isSetupExe = /setup|installer/i.test(path.basename(targetPath));

    let psScript = '';
    if (portableTarget && !isSetupExe) {
      psScript = [
        `$ErrorActionPreference = 'Stop'`,
        `$pidToWait = ${Number(process.pid)}`,
        `$src = ${psQuote(targetPath)}`,
        `$dst = ${psQuote(portableTarget)}`,
        `Wait-Process -Id $pidToWait -Timeout 25 -ErrorAction SilentlyContinue`,
        `Start-Sleep -Milliseconds 700`,
        `for ($i = 0; $i -lt 12; $i++) {`,
        `  try { Copy-Item -LiteralPath $src -Destination $dst -Force; break } catch { Start-Sleep -Milliseconds 500 }`,
        `}`,
        `Start-Process -FilePath $dst`,
      ].join('\r\n');
    } else {
      const relaunchHint = app.isPackaged && !portableTarget ? process.execPath : '';
      const silentArg = silent ? `-ArgumentList '/S'` : '';
      psScript = [
        `$ErrorActionPreference = 'SilentlyContinue'`,
        `$pidToWait = ${Number(process.pid)}`,
        `$installer = ${psQuote(targetPath)}`,
        `$relaunch = ${psQuote(relaunchHint)}`,
        `Wait-Process -Id $pidToWait -Timeout 25 -ErrorAction SilentlyContinue`,
        `Start-Sleep -Milliseconds 700`,
        `$p = Start-Process -FilePath $installer ${silentArg} -Wait -PassThru`,
        ...(silent ? [
          `if ($p -and $p.ExitCode -ne 0) {`,
          `  $p = Start-Process -FilePath $installer -Wait -PassThru`,
          `}`,
        ] : []),
        `if (-not $p -or $p.ExitCode -eq 0) {`,
        `  $candidates = @($relaunch, (Join-Path $env:LOCALAPPDATA 'Programs\\tg-kid\\TG-KID.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\\TG-KID\\TG-KID.exe'), (Join-Path $env:ProgramFiles 'TG-KID\\TG-KID.exe')) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }`,
        `  $exe = $candidates | Select-Object -First 1`,
        `  if ($exe) { Start-Process -FilePath $exe }`,
        `}`,
      ].join('\r\n');
    }

    fs.writeFileSync(scriptPath, psScript, 'utf8');
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-WindowStyle', 'Hidden',
      '-File', scriptPath,
    ], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();

    flushAllHistories();
    setTimeout(() => app.quit(), 250);
    return { ok: true, relaunching: true };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

// ---------- Mobile Sync & Live OTA Update Server (auto-updates iOS .ipa & Android .apk UI) ----------
let mobileSyncServer = null;
let mobileSyncBoundPort = 0;

const MOBILE_BLOCKED_CHANNELS = new Set([
  'update:install',
  'update:pick-file',
  'update:download',
  'open-external',
  'win:minimize',
  'win:maximize',
  'win:close',
  'archive:export',
  'tg:download',
  'tg:download-chat-media',
  'mobile:sync-toggle',
]);

function extractBodyHtml(fullHtml) {
  const m = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(String(fullHtml || ''));
  const inner = m ? m[1] : String(fullHtml || '');
  return inner.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').trim();
}

function buildLiveOtaPayload() {
  let ver = app.getVersion();
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    if (pkg && pkg.version) ver = String(pkg.version);
  } catch { /* fallback to app.getVersion() */ }
  const rDir = path.join(__dirname, 'renderer');
  const htmlRaw = fs.readFileSync(path.join(rDir, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(rDir, 'style.css'), 'utf8');
  const rendererJs = fs.readFileSync(path.join(rDir, 'renderer.js'), 'utf8');
  const bridgePath = path.join(rDir, 'mobile-bridge.js');
  const bridgeJs = fs.existsSync(bridgePath) ? fs.readFileSync(bridgePath, 'utf8') : '';
  const bodyHtml = extractBodyHtml(htmlRaw);
  const h = crypto.createHash('sha256')
    .update(ver)
    .update(bodyHtml)
    .update(css)
    .update(rendererJs)
    .update(bridgeJs)
    .digest('hex')
    .slice(0, 16);
  return {
    ok: true,
    version: ver,
    buildHash: `${ver}-${h}`,
    updatedAt: Date.now(),
    bodyHtml,
    css,
    rendererJs,
    bridgeJs,
  };
}

function getLanUrls(port) {
  const out = [];
  const nets = os.networkInterfaces() || {};
  for (const list of Object.values(nets)) {
    for (const ni of list || []) {
      if (ni && ni.family === 'IPv4' && !ni.internal && ni.address) {
        out.push(`http://${ni.address}:${port}`);
      }
    }
  }
  if (!out.length) out.push(`http://127.0.0.1:${port}`);
  return out;
}

function verifyMobileToken(candidate) {
  const expected = String(settings.mobileSyncToken || '');
  const got = String(candidate || '');
  if (!expected || expected.length !== got.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(got, 'utf8'));
  } catch {
    return false;
  }
}

function stopMobileSyncServer() {
  for (const c of mobileSseClients) {
    try { c.end(); } catch { /* ignore */ }
  }
  mobileSseClients.clear();
  if (mobileSyncServer) {
    try { mobileSyncServer.close(); } catch { /* ignore */ }
    mobileSyncServer = null;
  }
  mobileSyncBoundPort = 0;
}

function startMobileSyncServer() {
  stopMobileSyncServer();
  const desiredPort = Math.min(65535, Math.max(1024, Number(settings.mobileSyncPort) || 47820));
  return new Promise((resolve, reject) => {
    const srv = http.createServer(async (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-TGKID-Token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
      }
      try {
        const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
        if (u.pathname === '/mobile/manifest' || u.pathname === '/mobile/ping') {
          const ota = buildLiveOtaPayload();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({
            ok: true,
            name: 'TG-KID',
            version: ota.version,
            buildHash: ota.buildHash,
            updatedAt: ota.updatedAt,
          }));
        }
        if (u.pathname === '/mobile/ota-bundle.json') {
          const ota = buildLiveOtaPayload();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify(ota));
        }

        const token = req.headers['x-tgkid-token'] || u.searchParams.get('token') || '';
        if (!verifyMobileToken(token)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Invalid Mobile Sync pairing token' }));
        }

        if (u.pathname === '/mobile/events' && req.method === 'GET') {
          const ota = buildLiveOtaPayload();
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
          });
          res.write(`data: ${JSON.stringify({ ch: 'mobile:hello', data: { version: ota.version, buildHash: ota.buildHash } })}\n\n`);
          mobileSseClients.add(res);
          const hb = setInterval(() => {
            try { res.write(':keepalive\n\n'); } catch { clearInterval(hb); mobileSseClients.delete(res); }
          }, 20000);
          req.on('close', () => {
            clearInterval(hb);
            mobileSseClients.delete(res);
          });
          return;
        }

        if ((u.pathname === '/mobile/stream' || u.pathname === '/stream') && (req.method === 'GET' || req.method === 'HEAD')) {
          if (!streamPort) {
            res.writeHead(503);
            return res.end();
          }
          const forwardUrl = new URL('/stream', `http://127.0.0.1:${streamPort}`);
          for (const [k, v] of u.searchParams.entries()) {
            if (k !== 'token') forwardUrl.searchParams.set(k, v);
          }
          forwardUrl.searchParams.set('token', STREAM_TOKEN);
          const fwdHeaders = {};
          if (req.headers.range) fwdHeaders.range = req.headers.range;
          const proxyReq = http.request(forwardUrl, { method: req.method, headers: fwdHeaders }, (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
            proxyRes.pipe(res);
          });
          proxyReq.on('error', () => {
            if (!res.headersSent) res.writeHead(502);
            res.end();
          });
          req.on('close', () => { try { proxyReq.destroy(); } catch { /* ignore */ } });
          return proxyReq.end();
        }

        if (u.pathname === '/mobile/rpc' && req.method === 'POST') {
          const body = await new Promise((resolveBody, rejectBody) => {
            const chunks = [];
            let len = 0;
            req.on('data', (c) => {
              len += c.length;
              if (len > 15 * 1024 * 1024) { req.destroy(); return rejectBody(new Error('Payload too large')); }
              chunks.push(c);
            });
            req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
            req.on('error', rejectBody);
          });
          const parsed = JSON.parse(body || '{}');
          const ch = String(parsed.channel || '');
          if (!ch || MOBILE_BLOCKED_CHANNELS.has(ch) || !ipcRegistry.has(ch)) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: `Channel not permitted on mobile sync: ${ch}` }));
          }
          if (ch === 'tg:stream-info') {
            const proto = req.headers['x-forwarded-proto'] || 'http';
            const host = req.headers.host || `127.0.0.1:${mobileSyncBoundPort}`;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({
              ok: true,
              baseUrl: `${proto}://${host}`,
              token: settings.mobileSyncToken,
              accountId: accountStore.activeId,
            }));
          }
          const fn = ipcRegistry.get(ch);
          const result = await fn({ sender: null }, parsed.data);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify(result === undefined ? { ok: true } : result));
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      } catch (e) {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
        try { res.end(JSON.stringify({ ok: false, error: errMsg(e) })); } catch { /* ignore */ }
      }
    });

    srv.once('error', (err) => {
      reject(err);
    });
    srv.listen(desiredPort, '0.0.0.0', () => {
      mobileSyncServer = srv;
      const addr = srv.address();
      mobileSyncBoundPort = addr && typeof addr === 'object' ? addr.port : desiredPort;
      resolve(mobileSyncBoundPort);
    });
  });
}

async function getMobileSyncStatus() {
  const port = mobileSyncBoundPort || Number(settings.mobileSyncPort) || 47820;
  const urls = getLanUrls(port);
  const primaryUrl = urls[0];
  let qrDataUrl = '';
  if (QRCode && mobileSyncServer) {
    try {
      const pairPayload = JSON.stringify({ url: primaryUrl, token: settings.mobileSyncToken });
      qrDataUrl = await QRCode.toDataURL(pairPayload, { margin: 1, width: 196 });
    } catch { /* ignore */ }
  }
  let buildHash = app.getVersion();
  try { buildHash = buildLiveOtaPayload().buildHash; } catch { /* ignore */ }
  return {
    ok: true,
    enabled: !!mobileSyncServer,
    port,
    urls,
    primaryUrl,
    token: settings.mobileSyncToken,
    qrDataUrl,
    connectedClients: mobileSseClients.size,
    buildHash,
  };
}

ipcMain.handle('mobile:sync-info', async () => getMobileSyncStatus());

ipcMain.handle('mobile:sync-toggle', async (_e, { enabled, port, rotateToken } = {}) => {
  try {
    if (rotateToken) {
      settings.mobileSyncToken = crypto.randomBytes(16).toString('hex');
    }
    if (port !== undefined && Number(port) >= 1024 && Number(port) <= 65535) {
      settings.mobileSyncPort = Number(port);
    }
    if (enabled !== undefined) {
      settings.mobileSyncEnabled = !!enabled;
    }
    saveSettings();
    if (settings.mobileSyncEnabled) {
      await startMobileSyncServer();
    } else {
      stopMobileSyncServer();
    }
    return await getMobileSyncStatus();
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

// ---------- IPC: multi-account management ----------
ipcMain.handle('accounts:list', () => ({
  ok: true,
  accounts: publicAccounts(),
  activeId: accountStore.activeId,
  builtIn: !!defaultCreds(),
}));

ipcMain.handle('accounts:switch', async (_e, { accountId }) => {
  try {
    const acc = accountStore.accounts.find((a) => a.id === String(accountId));
    if (!acc) return { ok: false, error: 'Account not found' };
    await ensureAccountConnected(acc);
    accountStore.activeId = acc.id;
    saveAccounts();
    return {
      ok: true,
      me: publicAccount(acc),
      accounts: publicAccounts(),
      activeId: acc.id,
    };
  } catch (e) {
    if (e && e.message === 'SESSION_EXPIRED') {
      // Remove expired session cleanly
      accountStore.accounts = accountStore.accounts.filter((a) => a.id !== String(accountId));
      saveAccounts();
      return { ok: false, expired: true, error: 'This session was logged out remotely. Please add the account again.', accounts: publicAccounts() };
    }
    return { ok: false, error: errMsg(e) };
  }
});

ipcMain.handle('accounts:toggle-live', async (_e, { accountId }) => {
  try {
    const acc = accountStore.accounts.find((a) => a.id === String(accountId));
    if (!acc) return { ok: false, error: 'Account not found' };
    if (acc.id === accountStore.activeId) {
      return { ok: false, error: 'Active account stays connected while open' };
    }
    const ctx = sessions.get(acc.id);
    if (ctx && ctx.client && ctx.connected) {
      flushHistory(ctx);
      try { await ctx.client.disconnect(); } catch { /* ignore */ }
      ctx.client = null;
      ctx.connected = false;
      ctx.handlersAttached = false;
    } else {
      await ensureAccountConnected(acc);
    }
    return { ok: true, accounts: publicAccounts(), activeId: accountStore.activeId };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

// ---------- IPC: auth & restore ----------
ipcMain.handle('auth:restore', async () => {
  const builtIn = defaultCreds();

  // One-time migration from legacy single-account tgkid-store.bin
  if (legacyStore) {
    const s = legacyStore;
    legacyStore = null;
    try {
      const c = await makeClient(s.apiId, s.apiHash, s.session);
      if (await c.checkAuthorization()) {
        const res = await registerAuthenticatedClient(c, { apiId: s.apiId, apiHash: s.apiHash }, true);
        clearFile('tgkid-store.bin');
        return { state: 'ready', ...res };
      }
      try { await c.disconnect(); } catch { /* ignore */ }
    } catch (e) { console.error('legacy restore failed', e); }
    clearFile('tgkid-store.bin');
  }

  if (accountStore.accounts.length) {
    // Try active account first, then fallback to remaining accounts if needed
    const ordered = [
      ...accountStore.accounts.filter((a) => a.id === accountStore.activeId),
      ...accountStore.accounts.filter((a) => a.id !== accountStore.activeId),
    ];
    for (const acc of ordered) {
      try {
        await ensureAccountConnected(acc);
        accountStore.activeId = acc.id;
        saveAccounts();
        return {
          state: 'ready',
          me: publicAccount(acc),
          accounts: publicAccounts(),
          activeId: acc.id,
        };
      } catch (e) {
        console.error('restore account failed', acc.id, e);
        if (e && e.message === 'SESSION_EXPIRED') {
          accountStore.accounts = accountStore.accounts.filter((a) => a.id !== acc.id);
          saveAccounts();
        }
      }
    }
  }

  return builtIn
    ? { state: 'login', hasCreds: true, builtIn: true, apiId: builtIn.apiId, apiHash: builtIn.apiHash, accounts: publicAccounts() }
    : { state: 'login', hasCreds: false, builtIn: false, accounts: publicAccounts() };
});

ipcMain.handle('auth:default-creds', () => {
  const d = defaultCreds();
  return d ? { hasCreds: true, builtIn: true, ...d } : { hasCreds: false, builtIn: false };
});

ipcMain.handle('auth:send-code', async (_e, { apiId, apiHash, phone }) => {
  try {
    await stopPendingLogin();
    loginCreds = resolveCreds(apiId, apiHash);
    if (!loginCreds) throw new Error('API ID and API Hash are required');
    loginClient = await makeClient(loginCreds.apiId, loginCreds.apiHash);
    const res = await loginClient.sendCode(loginCreds, phone.trim());
    loginPending = { phone: phone.trim(), phoneCodeHash: res.phoneCodeHash };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendlyAuthError(e) };
  }
});

ipcMain.handle('auth:sign-in', async (_e, { code }) => {
  try {
    if (!loginClient || !loginPending) throw new Error('Please request a code first');
    await loginClient.invoke(
      new Api.auth.SignIn({
        phoneNumber: loginPending.phone,
        phoneCodeHash: loginPending.phoneCodeHash,
        phoneCode: String(code).trim(),
      })
    );
    const c = loginClient;
    loginClient = null;
    const res = await registerAuthenticatedClient(c, loginCreds);
    return { ok: true, ...res };
  } catch (e) {
    if (e && e.errorMessage === 'SESSION_PASSWORD_NEEDED') {
      let hint = '';
      try {
        const pw = await loginClient.invoke(new Api.account.GetPassword());
        hint = (pw && pw.hint) || '';
      } catch { /* ignore */ }
      return { ok: false, needPassword: true, hint };
    }
    return { ok: false, error: friendlyAuthError(e) };
  }
});

async function verify2FAPassword(password) {
  try {
    if (!loginClient) {
      return { ok: false, expired: true, error: 'Login session expired. Please scan the QR code again.' };
    }
    const rawPw = String(password ?? '');
    if (!rawPw) {
      return { ok: false, error: 'Please enter your Telegram 2FA cloud password.' };
    }
    const c = loginClient;
    if (!c.connected) {
      await c.connect();
    }

    const attemptCheck = async (candidate) => {
      let pwState = await c.invoke(new Api.account.GetPassword());
      let srpCheck = await computeCheck(pwState, candidate);
      try {
        await c.invoke(new Api.auth.CheckPassword({ password: srpCheck }));
      } catch (chkErr) {
        if (chkErr && chkErr.errorMessage === 'SRP_ID_INVALID') {
          pwState = await c.invoke(new Api.account.GetPassword());
          srpCheck = await computeCheck(pwState, candidate);
          await c.invoke(new Api.auth.CheckPassword({ password: srpCheck }));
        } else {
          throw chkErr;
        }
      }
    };

    // Telegram SRP specification normalizes cloud passwords with Unicode NFKC
    const normalized = rawPw.normalize('NFKC');
    try {
      await attemptCheck(normalized);
    } catch (firstErr) {
      // Fallback in case user copy-pasted with accidental leading/trailing space or unnormalized form
      if (firstErr && firstErr.errorMessage === 'PASSWORD_HASH_INVALID') {
        const trimmed = normalized.trim();
        if (trimmed && trimmed !== normalized) {
          await attemptCheck(trimmed);
        } else if (rawPw !== normalized) {
          await attemptCheck(rawPw);
        } else {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }

    qrSeq++;
    if (loginClient === c) loginClient = null;
    const res = await registerAuthenticatedClient(c, loginCreds);
    return { ok: true, ...res };
  } catch (e) {
    return { ok: false, error: friendlyAuthError(e) };
  }
}

ipcMain.handle('auth:password', (_e, { password } = {}) => verify2FAPassword(password));
ipcMain.handle('auth:qr-password', (_e, { password } = {}) => verify2FAPassword(password));

// Direct MTProto QR login loop (avoids GramJS signInUserWithQrCode race & 2FA callback bugs)
async function runQrLoginLoop(c, creds, seq) {
  let wakeScan = null;
  const rawEvent = new Raw({ types: [Api.UpdateLoginToken] });
  const onTokenUpdate = (update) => {
    if (update instanceof Api.UpdateLoginToken && wakeScan) {
      const fn = wakeScan;
      wakeScan = null;
      fn();
    }
  };
  c.addEventHandler(onTokenUpdate, rawEvent);

  const cleanup = () => {
    wakeScan = null;
    try { c.removeEventHandler(onTokenUpdate, rawEvent); } catch { /* ignore */ }
  };

  const prompt2FA = async () => {
    cleanup();
    if (seq !== qrSeq || loginClient !== c) return;
    let hint = '';
    try {
      const pw = await c.invoke(new Api.account.GetPassword());
      hint = (pw && pw.hint) || '';
    } catch { /* ignore */ }
    if (seq !== qrSeq || loginClient !== c) return;
    sendUI('auth:qr-password', { hint });
  };

  const completeQr = async () => {
    cleanup();
    if (seq !== qrSeq || loginClient !== c) return;
    qrSeq++;
    loginClient = null;
    const res = await registerAuthenticatedClient(c, creds);
    sendUI('auth:qr-done', res);
  };

  try {
    while (seq === qrSeq && loginClient === c) {
      let result;
      try {
        result = await c.invoke(new Api.auth.ExportLoginToken({
          apiId: Number(creds.apiId),
          apiHash: creds.apiHash,
          exceptIds: [],
        }));
      } catch (err) {
        if (err && err.errorMessage === 'SESSION_PASSWORD_NEEDED') {
          await prompt2FA();
          return;
        }
        if (err && err.errorMessage === 'AUTH_TOKEN_EXPIRED') {
          continue;
        }
        throw err;
      }

      if (seq !== qrSeq || loginClient !== c) break;

      if (result instanceof Api.auth.LoginTokenSuccess) {
        await completeQr();
        return;
      }

      if (result instanceof Api.auth.LoginTokenMigrateTo) {
        await c._switchDC(result.dcId);
        if (seq !== qrSeq || loginClient !== c) break;
        try {
          const mig = await c.invoke(new Api.auth.ImportLoginToken({ token: result.token }));
          if (mig instanceof Api.auth.LoginTokenSuccess) {
            await completeQr();
            return;
          }
        } catch (migErr) {
          if (migErr && migErr.errorMessage === 'SESSION_PASSWORD_NEEDED') {
            await prompt2FA();
            return;
          }
          throw migErr;
        }
        continue;
      }

      if (result instanceof Api.auth.LoginToken) {
        const b64 = Buffer.from(result.token).toString('base64url');
        const image = await QRCode.toDataURL('tg://login?token=' + b64, {
          margin: 2,
          width: 240,
          color: { dark: '#0b1119', light: '#ffffff' },
        });
        if (seq !== qrSeq || loginClient !== c) break;
        sendUI('auth:qr', { image, expires: result.expires });

        const msLeft = result.expires ? (result.expires * 1000 - Date.now() - 1000) : 25000;
        const waitMs = Math.max(2500, Math.min(26000, msLeft));
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            if (wakeScan) wakeScan = null;
            resolve();
          }, waitMs);
          wakeScan = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    }
  } catch (err) {
    cleanup();
    if (seq !== qrSeq || loginClient !== c || (err && err.message === 'QR_CANCELLED')) return;
    sendUI('auth:qr-error', { error: friendlyAuthError(err) });
  } finally {
    cleanup();
  }
}

// QR login (uses loginClient so existing accounts remain connected!)
ipcMain.handle('auth:qr-start', async (_e, { apiId, apiHash } = {}) => {
  try {
    if (!QRCode) {
      return { ok: false, error: 'Missing "qrcode" package. Run "npm install" (or setup-and-build.ps1) first.' };
    }
    const resolved = resolveCreds(apiId, apiHash);
    if (!resolved) {
      return { ok: false, needCreds: true, error: 'API ID and API Hash are required (open Custom API Settings below)' };
    }
    await stopPendingLogin();
    loginCreds = resolved;
    const seq = ++qrSeq;
    const c = await makeClient(loginCreds.apiId, loginCreds.apiHash);
    if (seq !== qrSeq) {
      try { await c.disconnect(); } catch { /* ignore */ }
      return { ok: true };
    }
    loginClient = c;
    runQrLoginLoop(c, loginCreds, seq);
    return { ok: true };
  } catch (e) { return { ok: false, error: friendlyAuthError(e) }; }
});

ipcMain.handle('auth:qr-cancel', async () => {
  await stopPendingLogin();
  return { ok: true };
});

// Log out a specific account (or the active account). Switches to next account if others remain!
ipcMain.handle('auth:logout', async (_e, { accountId } = {}) => {
  const targetId = String(accountId || accountStore.activeId || '');
  if (!targetId) return { ok: false, error: 'No account selected' };

  const ctx = sessions.get(targetId);
  if (ctx) {
    if (ctx.saveTimer) { clearTimeout(ctx.saveTimer); ctx.saveTimer = null; }
    stopChannelSyncLoop(ctx);
    if (ctx.client) {
      try { await ctx.client.invoke(new Api.auth.LogOut()); } catch { /* ignore */ }
      try { await ctx.client.disconnect(); } catch { /* ignore */ }
    }
    sessions.delete(targetId);
  }
  accountStore.accounts = accountStore.accounts.filter((a) => a.id !== targetId);
  try { fs.unlinkSync(historyFile(targetId)); } catch { /* ignore */ }
  try { fs.rmSync(mediaDir(targetId), { recursive: true, force: true }); } catch { /* ignore */ }

  // If other accounts remain, keep running!
  if (accountStore.accounts.length > 0) {
    if (accountStore.activeId !== targetId) {
      saveAccounts();
      return { ok: true, switched: false, accounts: publicAccounts(), activeId: accountStore.activeId };
    }
    // Active account was logged out -> switch to next available account
    for (const nextAcc of accountStore.accounts) {
      try {
        await ensureAccountConnected(nextAcc);
        accountStore.activeId = nextAcc.id;
        saveAccounts();
        return {
          ok: true,
          switched: true,
          me: publicAccount(nextAcc),
          accounts: publicAccounts(),
          activeId: nextAcc.id,
        };
      } catch (e) {
        console.error('switch after logout failed', nextAcc.id, e);
      }
    }
  }

  // No accounts left
  accountStore.activeId = null;
  saveAccounts();
  const builtIn = defaultCreds();
  return {
    ok: true,
    empty: true,
    accounts: [],
    activeId: null,
    hasCreds: !!builtIn,
    builtIn: !!builtIn,
    ...(builtIn || {}),
  };
});

// ---------- IPC: chats & messages (scoped to active account) ----------
const requireActive = () => {
  const ctx = activeCtx();
  if (!ctx || !ctx.client) throw new Error('No active Telegram account connected');
  ctx.lastUsed = Date.now();
  return ctx;
};
const entityOf = (ctx, chatId) => ctx.entities.get(chatId) || chatId;

function cacheRawMessage(ctx, chatId, m) {
  if (!ctx || !m || !m.id) return;
  const k = `${String(chatId)}:${m.id}`;
  if (ctx.rawMsgCache.size >= 450 && !ctx.rawMsgCache.has(k)) {
    ctx.rawMsgCache.delete(ctx.rawMsgCache.keys().next().value);
  }
  ctx.rawMsgCache.set(k, m);
}

const isFileRefErr = (e) => /FILE_REFERENCE|FILEREF_UPGRADE/i.test((e && (e.errorMessage || e.message)) || '');

async function refreshMsg(ctx, chatId, id) {
  const ent = ctx.entities.get(String(chatId)) || await resolveProfileEntity(ctx, String(chatId));
  const [m] = await ctx.client.getMessages(ent || entityOf(ctx, chatId), { ids: Number(id) });
  if (!m) throw new Error('Message not found');
  cacheRawMessage(ctx, chatId, m);
  return m;
}

async function getMsg(ctx, chatId, id) {
  const key = `${String(chatId)}:${id}`;
  const cached = ctx.rawMsgCache.get(key);
  if (cached && cached.media) return cached;
  return refreshMsg(ctx, chatId, id);
}

function serializeDialog(ctx, d, forceArchived) {
  const id = String(d.id);
  const title = d.title || d.name || 'Unknown';
  ctx.entities.set(id, d.entity);
  ctx.titles.set(id, title);
  const last = d.message ? serializeMessage(d.message) : null;
  if (last) {
    upsert(ctx, id, last);
    queueVoiceCache(ctx, id, d.message);
  }
  const unread = d.unreadCount || 0;
  return {
    id,
    title,
    unread,
    archived: forceArchived !== undefined ? !!forceArchived : d.folderId === 1,
    restricted: !!(d.entity && d.entity.restricted),
    noforwards: !!(d.entity && d.entity.noforwards),
    date: (d.date || 0) * 1000,
    last: last ? preview(last) : '',
    lastOut: last ? last.out : false,
    pinned: !!d.pinned,
    premium: !!(d.entity && d.entity.premium),
    isUser: !!d.isUser,
    isGroup: !!d.isGroup,
    isBroadcast: !!(d.entity instanceof Api.Channel && d.entity.broadcast),
    isContact: !!(d.entity instanceof Api.User && d.entity.contact),
    isBot: !!(d.entity instanceof Api.User && d.entity.bot),
    muted: !!(d.dialog && d.dialog.notifySettings && d.dialog.notifySettings.muteUntil && d.dialog.notifySettings.muteUntil > Math.floor(Date.now() / 1000)),
    type: d.isUser ? 'user' : d.isGroup ? 'group' : 'channel',
  };
}

async function fetchDialogsSafe(ctx, folderId, limit = 100) {
  const out = [];
  const seen = new Set();
  let offsetDate = 0;
  let offsetId = 0;
  let offsetPeer = new Api.InputPeerEmpty();

  while (out.length < limit) {
    const batch = Math.min(100, limit - out.length);
    const r = await ctx.client.invoke(new Api.messages.GetDialogs({
      offsetDate,
      offsetId,
      offsetPeer,
      limit: batch,
      hash: bigInt.zero,
      folderId,
    }));
    if (!r || (Api.messages.DialogsNotModified && r instanceof Api.messages.DialogsNotModified)) break;

    const entities = new Map();
    for (const ent of [...(r.users || []), ...(r.chats || [])]) {
      if ((Api.UserEmpty && ent instanceof Api.UserEmpty) || (Api.ChatEmpty && ent instanceof Api.ChatEmpty)) continue;
      try {
        const pid = String(getPeerId(ent));
        entities.set(pid, ent);
        ctx.entities.set(pid, ent);
      } catch { /* ignore */ }
    }

    const messages = new Map();
    for (const m of r.messages || []) {
      if (!m) continue;
      try {
        if (typeof m._finishInit === 'function') m._finishInit(ctx.client, entities, undefined);
      } catch { /* ignore */ }
      try {
        const pid = m.peerId ? String(getPeerId(m.peerId)) : '';
        if (pid && m.id) messages.set(`${pid}:${m.id}`, m);
      } catch { /* ignore */ }
    }

    const prevLen = out.length;
    const dialogs = r.dialogs || [];
    for (const d of dialogs) {
      if (Api.DialogFolder && d instanceof Api.DialogFolder) continue;
      let peerId = '';
      try { peerId = String(getPeerId(d.peer)); } catch { continue; }
      if (!peerId || seen.has(peerId)) continue;
      const entity = entities.get(peerId);
      if (!entity) continue;
      seen.add(peerId);
      const msg = d.topMessage ? (messages.get(`${peerId}:${d.topMessage}`) || null) : null;
      const isUser = entity instanceof Api.User;
      const isGroup = !!(
        entity instanceof Api.Chat ||
        (Api.ChatForbidden && entity instanceof Api.ChatForbidden) ||
        (entity instanceof Api.Channel && entity.megagroup)
      );
      const effectiveFolderId = d.folderId === 1 ? 1 : 0;
      if (folderId === 1 && effectiveFolderId !== 1) continue;
      if (d.pts && peerId.startsWith('-100')) ctx.channelPts.set(peerId, d.pts);
      out.push({
        id: peerId,
        title: userName(entity) || entity.title || 'Unknown',
        entity,
        dialog: d,
        message: msg,
        date: (msg && msg.date) || 0,
        unreadCount: d.unreadCount || 0,
        pinned: !!d.pinned,
        folderId: effectiveFolderId,
        isUser,
        isGroup,
      });
    }

    if (out.length === prevLen || dialogs.length < batch || !(Api.messages.DialogsSlice && r instanceof Api.messages.DialogsSlice)) break;
    const lastEntry = out[out.length - 1];
    if (!lastEntry) break;
    offsetDate = lastEntry.date || 0;
    offsetId = (lastEntry.message && lastEntry.message.id) || (lastEntry.dialog && lastEntry.dialog.topMessage) || 0;
    try { offsetPeer = await ctx.client.getInputEntity(lastEntry.entity); } catch { break; }
  }
  return out;
}

ipcMain.handle('tg:chats', async () => {
  try {
    const ctx = requireActive();
    const [mainRes, archRes] = await Promise.allSettled([
      fetchDialogsSafe(ctx, 0, 100),
      fetchDialogsSafe(ctx, 1, 100),
    ]);
    if (mainRes.status === 'rejected' && archRes.status === 'rejected') {
      throw mainRes.reason || archRes.reason;
    }
    const byId = new Map();
    const mainDialogs = mainRes.status === 'fulfilled' ? mainRes.value : [];
    const archDialogs = archRes.status === 'fulfilled' ? archRes.value : [];
    for (const d of mainDialogs) {
      const c = serializeDialog(ctx, d, d.folderId === 1);
      byId.set(c.id, c);
    }
    for (const d of archDialogs) {
      if (d.folderId !== 1) continue;
      const c = serializeDialog(ctx, d, true);
      byId.set(c.id, c);
    }
    const chats = [...byId.values()];
    ctx.unreadTotal = chats.filter((c) => !c.archived && c.unread > 0).length;
    sendAccountsUpdate();
    precacheRecentChannels(ctx, chats);
    return { ok: true, chats };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

function inputPeerToId(ctx, peer) {
  if (!peer) return '';
  if (Api.InputPeerSelf && peer instanceof Api.InputPeerSelf) return String(ctx.id);
  try { return String(getPeerId(peer)); } catch { return ''; }
}

function folderTitleText(t) {
  if (!t) return 'Folder';
  if (typeof t === 'string') return t;
  if (typeof t.text === 'string') return t.text;
  return String(t);
}

ipcMain.handle('tg:folders', async () => {
  try {
    const ctx = requireActive();
    if (!Api.messages || !Api.messages.GetDialogFilters) {
      return { ok: true, folders: [{ id: 'all', title: 'All', isDefault: true }] };
    }
    const res = await ctx.client.invoke(new Api.messages.GetDialogFilters());
    const raw = (res && res.filters) || [];
    const folders = [];
    for (const f of raw) {
      if (Api.DialogFilterDefault && f instanceof Api.DialogFilterDefault) {
        folders.push({ id: 'all', title: 'All', isDefault: true });
      } else if ((Api.DialogFilter && f instanceof Api.DialogFilter) || (Api.DialogFilterChatlist && f instanceof Api.DialogFilterChatlist)) {
        const mapList = (arr) => (Array.isArray(arr) ? arr.map((p) => inputPeerToId(ctx, p)).filter(Boolean) : []);
        folders.push({
          id: String(f.id),
          title: folderTitleText(f.title),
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
          pinnedPeers: mapList(f.pinnedPeers),
          includePeers: mapList(f.includePeers),
          excludePeers: mapList(f.excludePeers),
        });
      }
    }
    if (!folders.some((f) => f.isDefault)) {
      folders.unshift({ id: 'all', title: 'All', isDefault: true });
    }
    return { ok: true, folders };
  } catch (e) {
    return { ok: true, folders: [{ id: 'all', title: 'All', isDefault: true }] };
  }
});

ipcMain.handle('tg:messages', async (_e, { chatId, limit = 60, offsetId = 0 }) => {
  try {
    const ctx = requireActive();
    chatId = String(chatId);
    if (!offsetId) ctx.activeChatId = chatId;
    const entity = entityOf(ctx, chatId);
    if (chatId.startsWith('-100') && !ctx.channelPts.has(chatId)) {
      seedChannelPts(ctx, chatId);
    }
    const raw = Array.from(await ctx.client.getMessages(entity, { limit, offsetId })).filter(Boolean);
    raw.forEach((m) => {
      cacheRawMessage(ctx, chatId, m);
      if (m.sender && m.senderId && !ctx.entities.has(String(m.senderId))) {
        ctx.entities.set(String(m.senderId), m.sender);
      }
    });
    const fetched = raw.map(serializeMessage);
    fetched.forEach((m) => upsert(ctx, chatId, m));
    raw.forEach((m) => queueVoiceCache(ctx, chatId, m));
    reconcile(ctx, chatId, fetched, !offsetId);
    if (settings.sendReadReceipts && !offsetId) {
      try { await ctx.client.markAsRead(entity); } catch { /* ignore */ }
    }
    const minId = fetched.length ? Math.min(...fetched.map((m) => m.id)) : 0;
    return {
      ok: true,
      messages: view(ctx, chatId, minId),
      minId,
      hasMore: fetched.length >= limit,
    };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

ipcMain.handle('tg:history', (_e, { chatId, minId = 0 }) => {
  const ctx = activeCtx();
  return { ok: true, messages: ctx ? view(ctx, chatId, minId) : [] };
});

function buildCustomEmojiEntities(customEmojis) {
  if (!Array.isArray(customEmojis) || !customEmojis.length) return undefined;
  return customEmojis
    .filter((ce) => ce && ce.id && Number(ce.length) > 0)
    .map((ce) => new Api.MessageEntityCustomEmoji({
      offset: Number(ce.offset) || 0,
      length: Number(ce.length),
      documentId: bigInt(String(ce.id)),
    }));
}

ipcMain.handle('tg:send', async (_e, { chatId, text, customEmojis, replyTo, silent }) => {
  try {
    const ctx = requireActive();
    const formattingEntities = buildCustomEmojiEntities(customEmojis);
    const sent = await ctx.client.sendMessage(entityOf(ctx, chatId), {
      message: text,
      formattingEntities,
      replyTo: replyTo || undefined,
      silent: !!silent,
    });
    const msg = serializeMessage(sent);
    if (formattingEntities && !msg.customEmojis) {
      msg.customEmojis = customEmojis.map((ce) => ({ offset: Number(ce.offset) || 0, length: Number(ce.length), id: String(ce.id) }));
    }
    upsert(ctx, chatId, msg);
    return { ok: true, message: msg };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:send-file', async (_e, { chatId, caption, customEmojis, replyTo, silent }) => {
  try {
    const ctx = requireActive();
    const capLimit = ctx.isPremium ? 4096 : 1024;
    if (caption && caption.length > capLimit) {
      return {
        ok: false,
        error: `Caption exceeds ${capLimit} characters` + (ctx.isPremium ? '' : ' (Telegram Premium allows 4,096)'),
      };
    }
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'] });
    if (r.canceled || !r.filePaths.length) return { ok: true, canceled: true };
    const file = r.filePaths[0];
    const st = fs.statSync(file);
    const limit = (ctx.isPremium ? 4 : 2) * 1024 * 1024 * 1024;
    if (st.size > limit)
      return { ok: false, error: ctx.isPremium ? 'File is larger than 4 GB' : 'File is larger than 2 GB (Telegram Premium allows up to 4 GB)' };
    const formattingEntities = buildCustomEmojiEntities(customEmojis);
    const sent = await ctx.client.sendFile(entityOf(ctx, chatId), {
      file: new CustomFile(path.basename(file), st.size, file),
      caption: caption || '',
      formattingEntities,
      replyTo: replyTo || undefined,
      silent: !!silent,
      workers: ctx.isPremium ? 8 : 4,
    });
    const msg = serializeMessage(sent);
    upsert(ctx, chatId, msg);
    return { ok: true, message: msg };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:edit', async (_e, { chatId, id, text, customEmojis }) => {
  try {
    const ctx = requireActive();
    const formattingEntities = buildCustomEmojiEntities(customEmojis);
    const res = await ctx.client.editMessage(entityOf(ctx, chatId), {
      message: id,
      text,
      formattingEntities,
    });
    const msg = serializeMessage(res);
    upsert(ctx, chatId, msg);
    return { ok: true, message: ctx.history[chatId].msgs[id] };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:delete', async (_e, { chatId, ids, revoke }) => {
  try {
    const ctx = requireActive();
    await ctx.client.deleteMessages(entityOf(ctx, chatId), ids, { revoke: !!revoke });
    if (ctx.history && ctx.history[chatId]) {
      ids.forEach((id) => { delete ctx.history[chatId].msgs[id]; });
      scheduleSave(ctx);
    }
    removeAudioCache(ctx.id, chatId, ids);
    return { ok: true };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:forward', async (_e, { fromChatId, ids, toChatId }) => {
  try {
    const ctx = requireActive();
    await ctx.client.forwardMessages(entityOf(ctx, toChatId), { messages: ids, fromPeer: entityOf(ctx, fromChatId) });
    return { ok: true };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:mark-read', async (_e, { chatId }) => {
  try {
    const ctx = requireActive();
    await ctx.client.markAsRead(entityOf(ctx, chatId));
    return { ok: true };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:search', async (_e, { chatId, query }) => {
  try {
    const ctx = requireActive();
    const found = Array.from(await ctx.client.getMessages(entityOf(ctx, chatId), { search: query, limit: 50 })).filter(Boolean);
    return { ok: true, messages: found.map(serializeMessage) };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:resolve', async (_e, { username }) => {
  try {
    const ctx = requireActive();
    const ent = await ctx.client.getEntity(username.replace(/^@/, ''));
    const id = String(getPeerId(ent));
    const title = userName(ent) || username;
    ctx.entities.set(id, ent);
    ctx.titles.set(id, title);
    const type = ent.className === 'User' ? 'user' : ent.broadcast ? 'channel' : 'group';
    return { ok: true, chat: { id, title, unread: 0, date: Date.now(), last: '', type, premium: !!ent.premium } };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:avatar', async (_e, { chatId }) => {
  try {
    const ctx = requireActive();
    if (ctx.avatarCache.has(chatId)) return { ok: true, url: ctx.avatarCache.get(chatId) };
    const buf = await ctx.client.downloadProfilePhoto(entityOf(ctx, chatId), { isBig: false });
    const url = Buffer.isBuffer(buf) && buf.length ? 'data:image/jpeg;base64,' + buf.toString('base64') : null;
    ctx.avatarCache.set(chatId, url);
    return { ok: true, url };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

// ---------- profile / peer info (user, group, channel) ----------
function userStatusInfo(st) {
  if (!st) return { kind: 'long' };
  if (st instanceof Api.UserStatusOnline) return { kind: 'online' };
  if (st instanceof Api.UserStatusOffline) return { kind: 'offline', at: (st.wasOnline || 0) * 1000 };
  if (st instanceof Api.UserStatusRecently) return { kind: 'recently' };
  if (st instanceof Api.UserStatusLastWeek) return { kind: 'week' };
  if (st instanceof Api.UserStatusLastMonth) return { kind: 'month' };
  return { kind: 'long' };
}

const WEEK_MIN = 7 * 1440;
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const hhmm = (min) => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
};

function businessHoursInfo(wh) {
  if (!wh || !Array.isArray(wh.weeklyOpen) || !wh.weeklyOpen.length) return null;
  const base = wh.weeklyOpen.map((r) => [Number(r.startMinute) || 0, Number(r.endMinute) || 0]);
  // ranges may wrap past the end of the week; add a shifted copy so every day can be intersected
  const ranges = [...base, ...base.filter(([, e]) => e > WEEK_MIN).map(([s, e]) => [s - WEEK_MIN, e - WEEK_MIN])];
  const always = base.some(([s, e]) => s <= 0 && e >= WEEK_MIN);

  let openNow = !!wh.openNow;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: wh.timezoneId, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    }).formatToParts(new Date());
    const get = (t) => (parts.find((p) => p.type === t) || {}).value;
    const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday'));
    if (day >= 0) {
      const now = day * 1440 + (Number(get('hour')) % 24) * 60 + Number(get('minute'));
      openNow = ranges.some(([s, e]) => now >= s && now < e);
    }
  } catch { /* unknown timezone: keep server value */ }

  const days = DAY_NAMES.map((name, i) => {
    const ds = i * 1440;
    const de = ds + 1440;
    const segs = ranges
      .map(([s, e]) => [Math.max(s, ds), Math.min(e, de)])
      .filter(([s, e]) => e > s)
      .sort((a, b) => a[0] - b[0]);
    if (!segs.length) return { day: name, text: 'closed' };
    if (segs.some(([s, e]) => s <= ds && e >= de)) return { day: name, text: 'open 24 hours' };
    return { day: name, text: segs.map(([s, e]) => `${hhmm(s - ds)} \u2013 ${hhmm(e - ds)}`).join(', ') };
  });
  return { always, openNow, timezone: wh.timezoneId || '', days };
}

const COUNTER_FILTERS = [
  ['photos', 'InputMessagesFilterPhotos'],
  ['videos', 'InputMessagesFilterVideo'],
  ['files', 'InputMessagesFilterDocument'],
  ['links', 'InputMessagesFilterUrl'],
  ['voice', 'InputMessagesFilterVoice'],
  ['music', 'InputMessagesFilterMusic'],
  ['gifs', 'InputMessagesFilterGif'],
].filter(([, cls]) => Api[cls]);

async function mediaCounters(ctx, peer) {
  try {
    const res = await ctx.client.invoke(new Api.messages.GetSearchCounters({
      peer,
      filters: COUNTER_FILTERS.map(([, cls]) => new Api[cls]()),
    }));
    const out = {};
    for (const c of res || []) {
      const def = COUNTER_FILTERS.find(([, cls]) => c.filter instanceof Api[cls]);
      if (def) out[def[0]] = c.count || 0;
    }
    return out;
  } catch (e) {
    console.error('search counters', errMsg(e));
    return null;
  }
}

async function resolveProfileEntity(ctx, key) {
  if (key === 'me') return ctx.client.getEntity('me');
  if (ctx.entities.has(key)) return ctx.entities.get(key);
  try {
    return await ctx.client.getEntity(bigInt(key));
  } catch {
    return await ctx.client.getEntity(key);
  }
}

async function pinnedStoriesCount(ctx, ent) {
  try {
    if (Api.stories && Api.stories.GetPinnedStories) {
      const peer = await ctx.client.getInputEntity(ent);
      const r = await ctx.client.invoke(new Api.stories.GetPinnedStories({ peer, offsetId: 0, limit: 1 }));
      if (r && typeof r.count === 'number') return r.count;
      if (r && Array.isArray(r.stories)) return r.stories.length;
    }
  } catch { /* ignore if unsupported */ }
  return 0;
}

async function bigProfilePhoto(ctx, key, ent) {
  const cacheKey = 'big:' + key;
  if (ctx.avatarCache.has(cacheKey)) return ctx.avatarCache.get(cacheKey);
  let url = null;
  try {
    const buf = await Promise.race([
      ctx.client.downloadProfilePhoto(ent, { isBig: true }),
      new Promise((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);
    if (Buffer.isBuffer(buf) && buf.length) url = 'data:image/jpeg;base64,' + buf.toString('base64');
  } catch { /* ignore */ }
  if (url) ctx.avatarCache.set(cacheKey, url);
  return url;
}

const activeUsername = (x) =>
  (x && x.username) ||
  (x && Array.isArray(x.usernames) && ((x.usernames.find((u) => u.active) || x.usernames[0] || {}).username)) ||
  '';

ipcMain.handle('tg:profile', async (_e, { chatId, userId } = {}) => {
  try {
    const ctx = requireActive();
    const key = String(userId || chatId);
    const ent = await resolveProfileEntity(ctx, key);
    if (!ent) throw new Error('Profile not found');
    const p = { id: key };

    if (ent instanceof Api.User) {
      const res = await ctx.client.invoke(new Api.users.GetFullUser({ id: ent }));
      const u = (res.users || []).find((x) => String(x.id) === String(ent.id)) || ent;
      const f = res.fullUser || {};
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
      p.businessHours = businessHoursInfo(f.businessWorkHours);
      if (f.businessLocation && f.businessLocation.address) p.location = f.businessLocation.address;
      if (f.personalChannelId) p.personalChannelId = '-100' + String(f.personalChannelId);
      const mu = f.notifySettings && f.notifySettings.muteUntil;
      p.muted = !!(mu && mu > Date.now() / 1000);
    } else if (ent instanceof Api.Channel) {
      const res = await ctx.client.invoke(new Api.channels.GetFullChannel({ channel: ent }));
      const ch = (res.chats || []).find((x) => String(x.id) === String(ent.id)) || ent;
      const f = res.fullChat || {};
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
      const res = await ctx.client.invoke(new Api.messages.GetFullChat({ chatId: ent.id }));
      const f = res.fullChat || {};
      p.id = String(getPeerId(ent));
      p.kind = 'group';
      p.title = ent.title || 'Group';
      p.about = f.about || '';
      p.members =
        (f.participants && Array.isArray(f.participants.participants) && f.participants.participants.length) ||
        ent.participantsCount || 0;
      p.inviteLink = (f.exportedInvite && f.exportedInvite.link) || '';
      const mu = f.notifySettings && f.notifySettings.muteUntil;
      p.muted = !!(mu && mu > Date.now() / 1000);
    } else {
      throw new Error('Unsupported profile type');
    }

    const [photo, counters, storiesCount] = await Promise.all([
      bigProfilePhoto(ctx, p.id, ent),
      p.isSelf ? Promise.resolve(null) : mediaCounters(ctx, ent),
      pinnedStoriesCount(ctx, ent),
    ]);
    p.photo = photo;
    p.counters = counters;
    p.storiesCount = storiesCount;
    if (storiesCount > 0) p.hasStories = true;
    if (QRCode && p.username) {
      try {
        p.qrImage = await QRCode.toDataURL('https://t.me/' + p.username, {
          margin: 2,
          width: 220,
          color: { dark: '#0b1119', light: '#ffffff' },
        });
      } catch { /* ignore */ }
    }
    p.inDialogs = ctx.entities.has(p.id);
    if (!ctx.entities.has(p.id)) ctx.entities.set(p.id, ent);
    if (!ctx.titles.has(p.id)) ctx.titles.set(p.id, p.title);
    return { ok: true, profile: p };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:mute', async (_e, { chatId, mute }) => {
  try {
    const ctx = requireActive();
    const ent = await resolveProfileEntity(ctx, String(chatId));
    const peer = await ctx.client.getInputEntity(ent);
    await ctx.client.invoke(new Api.account.UpdateNotifySettings({
      peer: new Api.InputNotifyPeer({ peer }),
      settings: new Api.InputPeerNotifySettings({ muteUntil: mute ? 2147483647 : 0 }),
    }));
    return { ok: true, muted: !!mute };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:block', async (_e, { chatId, block }) => {
  try {
    const ctx = requireActive();
    const ent = await resolveProfileEntity(ctx, String(chatId));
    const id = await ctx.client.getInputEntity(ent);
    await ctx.client.invoke(block ? new Api.contacts.Block({ id }) : new Api.contacts.Unblock({ id }));
    return { ok: true, blocked: !!block };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:contact-add', async (_e, { userId, firstName, lastName, phone }) => {
  try {
    const ctx = requireActive();
    const ent = await resolveProfileEntity(ctx, String(userId));
    const id = await ctx.client.getInputEntity(ent);
    await ctx.client.invoke(new Api.contacts.AddContact({
      id,
      firstName: String(firstName || 'Contact').trim() || 'Contact',
      lastName: String(lastName || '').trim(),
      phone: String(phone || '').trim(),
      addPhonePrivacyException: false,
    }));
    return { ok: true };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:contact-delete', async (_e, { userId }) => {
  try {
    const ctx = requireActive();
    const ent = await resolveProfileEntity(ctx, String(userId));
    const id = await ctx.client.getInputEntity(ent);
    await ctx.client.invoke(new Api.contacts.DeleteContacts({ id: [id] }));
    return { ok: true };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

const SHARED_FILTER_MAP = {
  photos: 'InputMessagesFilterPhotos',
  videos: 'InputMessagesFilterVideo',
  photoVideo: 'InputMessagesFilterPhotoVideo',
  files: 'InputMessagesFilterDocument',
  links: 'InputMessagesFilterUrl',
  voice: 'InputMessagesFilterVoice',
  music: 'InputMessagesFilterMusic',
  gifs: 'InputMessagesFilterGif',
};

ipcMain.handle('tg:shared-media', async (_e, { chatId, kind, limit = 40 }) => {
  try {
    const ctx = requireActive();
    const cls = SHARED_FILTER_MAP[kind];
    if (!cls || !Api[cls]) throw new Error('Unsupported media filter');
    const cid = String(chatId);
    const ent = await resolveProfileEntity(ctx, cid);
    const raw = Array.from(await ctx.client.getMessages(ent, {
      limit,
      filter: new Api[cls](),
    })).filter(Boolean);
    raw.forEach((m) => queueVoiceCache(ctx, cid, m));
    return { ok: true, items: raw.map(serializeMessage) };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:common-chats', async (_e, { userId, limit = 40 }) => {
  try {
    const ctx = requireActive();
    const ent = await resolveProfileEntity(ctx, String(userId));
    const id = await ctx.client.getInputEntity(ent);
    const res = await ctx.client.invoke(new Api.messages.GetCommonChats({
      userId: id,
      maxId: bigInt.zero,
      limit,
    }));
    const chats = (res.chats || []).map((ch) => {
      const cid = String(getPeerId(ch));
      const title = ch.title || 'Group';
      ctx.entities.set(cid, ch);
      ctx.titles.set(cid, title);
      return {
        id: cid,
        title,
        members: ch.participantsCount || 0,
        type: ch.broadcast ? 'channel' : 'group',
      };
    });
    return { ok: true, chats };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:photo', async (_e, { chatId, id }) => {
  try {
    const ctx = requireActive();
    const key = chatId + ':' + id;
    if (ctx.photoCache.has(key)) return { ok: true, url: ctx.photoCache.get(key) };
    const m = await getMsg(ctx, chatId, id);
    const buf = await ctx.client.downloadMedia(m, {});
    if (!Buffer.isBuffer(buf)) throw new Error('No photo data');
    const url = 'data:image/jpeg;base64,' + buf.toString('base64');
    if (ctx.photoCache.size > 120) ctx.photoCache.delete(ctx.photoCache.keys().next().value);
    ctx.photoCache.set(key, url);
    return { ok: true, url };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:audio', async (_e, { chatId, id }) => {
  try {
    chatId = String(chatId);
    // 1) Local cache first: works even after the message was deleted on Telegram
    const cur = activeCtx();
    if (cur) {
      const cached = readAudioCache(cur.id, chatId, id);
      if (cached) {
        markAudioCached(cur, chatId, id);
        return { ok: true, cached: true, url: `data:${cached.mime || 'audio/ogg'};base64,` + cached.data };
      }
    }
    // 2) Otherwise download from Telegram (and cache it for later)
    const ctx = requireActive();
    const stored = ctx.history && ctx.history[chatId] && ctx.history[chatId].msgs[id];
    if (stored && stored.deleted) {
      return { ok: false, error: 'This voice message was deleted before it could be saved' };
    }
    const m = await getMsg(ctx, chatId, id);
    const mime = audioMime(m);
    const buf = await ctx.client.downloadMedia(m, {});
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('No audio data');
    if (buf.length <= AUDIO_CACHE_MAX && writeAudioCache(ctx.id, chatId, id, mime, buf)) {
      markAudioCached(ctx, chatId, id);
    }
    return { ok: true, url: `data:${mime};base64,` + buf.toString('base64') };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:pin-chat', async (_e, { chatId, pinned }) => {
  try {
    const ctx = requireActive();
    const inputPeer = await ctx.client.getInputEntity(entityOf(ctx, chatId));
    await ctx.client.invoke(new Api.messages.ToggleDialogPin({
      peer: new Api.InputDialogPeer({ peer: inputPeer }),
      pinned: !!pinned,
    }));
    return { ok: true };
  } catch (e) {
    const ctx = activeCtx();
    if (e && e.errorMessage === 'PINNED_DIALOGS_TOO_MUCH') {
      return { ok: false, error: ctx && ctx.isPremium ? 'Maximum 10 pinned chats reached' : 'Limit of 5 pinned chats reached (Telegram Premium allows 10)' };
    }
    return { ok: false, error: errMsg(e) };
  }
});

ipcMain.handle('tg:archive-chat', async (_e, { chatId, archived }) => {
  try {
    const ctx = requireActive();
    const ent = await resolveProfileEntity(ctx, String(chatId));
    const inputPeer = await ctx.client.getInputEntity(ent);
    await ctx.client.invoke(new Api.folders.EditPeerFolders({
      folderPeers: [
        new Api.InputFolderPeer({
          peer: inputPeer,
          folderId: archived ? 1 : 0,
        }),
      ],
    }));
    return { ok: true, archived: !!archived };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

const MIME_EXT = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov',
  'audio/ogg': '.ogg', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/flac': '.flac',
  'application/pdf': '.pdf', 'application/zip': '.zip',
};

function suggestMediaFilename(m) {
  const info = mediaInfo(m) || {};
  if (info.name) return info.name.replace(/[\\/:*?"<>|]/g, '_');
  const doc = m && m.media && m.media.document;
  const mime = (doc && doc.mimeType) || '';
  const rawExt = mime.includes('/') ? '.' + mime.split('/')[1].split(';')[0].replace(/[^a-z0-9]/gi, '') : '';
  const ext = MIME_EXT[mime] || (rawExt.length >= 2 && rawExt.length <= 6 ? rawExt : '');
  if (info.type === 'photo') return `photo_${m.id}.jpg`;
  if (info.type === 'video') return `video_${m.id}${ext || '.mp4'}`;
  if (info.type === 'voice') return `voice_${m.id}${ext || '.ogg'}`;
  if (info.type === 'audio') return `audio_${m.id}${ext || '.mp3'}`;
  if (info.type === 'sticker') return `sticker_${m.id}${ext || '.webp'}`;
  return `file_${m.id}${ext || '.bin'}`;
}

ipcMain.handle('tg:download', async (_e, { chatId, id }) => {
  try {
    const ctx = requireActive();
    // Deleted voice messages: save from the local cache
    const stored = ctx.history && ctx.history[String(chatId)] && ctx.history[String(chatId)].msgs[id];
    const cached = readAudioCache(ctx.id, String(chatId), id);
    if (stored && stored.deleted && cached) {
      const ext = /mpeg|mp3/.test(cached.mime || '') ? 'mp3' : 'ogg';
      const r = await dialog.showSaveDialog(win, { defaultPath: `voice-${id}.${ext}` });
      if (r.canceled || !r.filePath) return { ok: true, canceled: true };
      fs.writeFileSync(r.filePath, Buffer.from(cached.data, 'base64'));
      shell.showItemInFolder(r.filePath);
      return { ok: true, path: r.filePath };
    }
    const m = await getMsg(ctx, chatId, id);
    const r = await dialog.showSaveDialog(win, { defaultPath: suggestMediaFilename(m) });
    if (r.canceled || !r.filePath) return { ok: true, canceled: true };
    await ctx.client.downloadMedia(m, { outputFile: r.filePath });
    shell.showItemInFolder(r.filePath);
    return { ok: true, path: r.filePath };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:download-cancel', () => {
  const ctx = activeCtx();
  if (ctx) ctx.downloadAbort = true;
  return { ok: true };
});

ipcMain.handle('tg:download-chat-media', async (_e, { chatId, kind = 'all', limit = 100 } = {}) => {
  const ctx = activeCtx();
  try {
    if (!ctx || !ctx.client) throw new Error('No active Telegram account connected');
    const cid = String(chatId);
    const pick = await dialog.showOpenDialog(win, {
      title: 'Choose folder to save chat media',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (pick.canceled || !pick.filePaths.length) return { ok: true, canceled: true };
    const dir = pick.filePaths[0];
    ctx.downloadAbort = false;

    const ent = await resolveProfileEntity(ctx, cid);
    const cap = Math.min(Math.max(Number(limit) || 100, 10), 500);
    const filterCls = kind !== 'all' ? SHARED_FILTER_MAP[kind] : null;
    const opts = { limit: cap };
    if (filterCls && Api[filterCls]) opts.filter = new Api[filterCls]();

    const raw = Array.from(await ctx.client.getMessages(ent, opts)).filter((m) => m && m.media && mediaInfo(m));
    const total = raw.length;
    if (!total) return { ok: true, total: 0, saved: 0, skipped: 0, failed: 0, dir };

    let done = 0;
    let saved = 0;
    let skipped = 0;
    let failed = 0;
    let lastError = '';
    for (const m of raw) {
      if (ctx.downloadAbort) break;
      const fname = `${m.id}_${suggestMediaFilename(m)}`;
      const outPath = path.join(dir, fname);
      try {
        if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
          skipped++;
        } else {
          await ctx.client.downloadMedia(m, { outputFile: outPath });
          saved++;
        }
      } catch (err) {
        failed++;
        lastError = errMsg(err);
      }
      done++;
      sendUI('tg:download-progress', {
        accountId: ctx.id,
        chatId: cid,
        done,
        total,
        saved,
        skipped,
        failed,
        name: fname,
      });
    }
    if (saved > 0 || skipped > 0) shell.openPath(dir);
    return {
      ok: true,
      canceled: !!ctx.downloadAbort,
      total,
      done,
      saved,
      skipped,
      failed,
      lastError,
      dir,
    };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:content-settings-get', async () => {
  try {
    const ctx = requireActive();
    if (!Api.account || !Api.account.GetContentSettings) {
      return { ok: false, error: 'Content settings API unavailable' };
    }
    const res = await ctx.client.invoke(new Api.account.GetContentSettings());
    return {
      ok: true,
      sensitiveEnabled: !!(res && res.sensitiveEnabled),
      sensitiveCanChange: !!(res && res.sensitiveCanChange),
    };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:content-settings-set', async (_e, { sensitiveEnabled }) => {
  try {
    const ctx = requireActive();
    if (!Api.account || !Api.account.SetContentSettings) {
      return { ok: false, error: 'Content settings API unavailable' };
    }
    await ctx.client.invoke(new Api.account.SetContentSettings({
      sensitiveEnabled: !!sensitiveEnabled,
    }));
    return { ok: true, sensitiveEnabled: !!sensitiveEnabled };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:global-privacy-get', async () => {
  try {
    const ctx = requireActive();
    if (!Api.account || !Api.account.GetGlobalPrivacySettings) {
      return { ok: false, error: 'Global privacy settings unavailable' };
    }
    const res = await ctx.client.invoke(new Api.account.GetGlobalPrivacySettings());
    return {
      ok: true,
      keepArchivedUnmuted: !!(res && res.keepArchivedUnmuted),
      archiveAndMuteNewNoncontactPeers: !!(res && res.archiveAndMuteNewNoncontactPeers),
    };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:global-privacy-set', async (_e, patch) => {
  try {
    const ctx = requireActive();
    if (!Api.account || !Api.account.GetGlobalPrivacySettings || !Api.account.SetGlobalPrivacySettings) {
      return { ok: false, error: 'Global privacy settings unavailable' };
    }
    const cur = await ctx.client.invoke(new Api.account.GetGlobalPrivacySettings());
    const next = new Api.GlobalPrivacySettings({
      archiveAndMuteNewNoncontactPeers:
        patch && patch.archiveAndMuteNewNoncontactPeers !== undefined
          ? !!patch.archiveAndMuteNewNoncontactPeers
          : !!(cur && cur.archiveAndMuteNewNoncontactPeers),
      keepArchivedUnmuted:
        patch && patch.keepArchivedUnmuted !== undefined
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
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

// ---------- Telegram Premium Custom Emoji Packs & Media ----------
function detectImageMime(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return 'application/octet-stream';
  if (buf.length > 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length > 6 && (buf.slice(0, 6).toString('ascii') === 'GIF87a' || buf.slice(0, 6).toString('ascii') === 'GIF89a')) {
    return 'image/gif';
  }
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return 'application/gzip';
  }
  const head = buf.slice(0, 64).toString('utf8').trimStart();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) {
    return 'image/svg+xml';
  }
  return 'image/jpeg';
}

function isRenderableImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
  if (buf.length > 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return true;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  if (buf.length > 6 && (buf.slice(0, 6).toString('ascii') === 'GIF87a' || buf.slice(0, 6).toString('ascii') === 'GIF89a')) return true;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  const head = buf.slice(0, 64).toString('utf8').trimStart();
  return head.startsWith('<svg') || head.startsWith('<?xml');
}

function registerEmojiDoc(ctx, doc) {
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
  const id = String(set.id);
  let items = null;
  if (rawSet && Array.isArray(rawSet.documents) && rawSet.documents.length) {
    items = rawSet.documents.map((d) => registerEmojiDoc(ctx, d)).filter(Boolean);
    ctx.emojiSetDocs.set(id, items);
  } else {
    if (rawSet && rawSet.cover) registerEmojiDoc(ctx, rawSet.cover);
    if (rawSet && Array.isArray(rawSet.covers)) rawSet.covers.forEach((d) => registerEmojiDoc(ctx, d));
  }
  const coverId = set.thumbDocumentId
    ? String(set.thumbDocumentId)
    : (items && items[0] && items[0].id) ||
      (rawSet && rawSet.cover && String(rawSet.cover.id)) ||
      (rawSet && Array.isArray(rawSet.covers) && rawSet.covers[0] && String(rawSet.covers[0].id)) ||
      null;
  return {
    id,
    accessHash: String(set.accessHash),
    title: set.title || 'Emoji Pack',
    shortName: set.shortName || '',
    count: set.count || (items ? items.length : 0),
    installed: installedIds ? installedIds.has(id) : !!set.installedDate,
    coverId,
  };
}

ipcMain.handle('tg:emoji-packs', async (_e, { refresh } = {}) => {
  try {
    const ctx = requireActive();
    if (ctx.emojiPacksCache && !refresh) {
      return { ok: true, isPremium: ctx.isPremium, packs: ctx.emojiPacksCache };
    }
    const [instRes, featRes] = await Promise.allSettled([
      ctx.client.invoke(new Api.messages.GetEmojiStickers({ hash: bigInt.zero })),
      ctx.client.invoke(new Api.messages.GetFeaturedEmojiStickers({ hash: bigInt.zero })),
    ]);

    const installedSets =
      instRes.status === 'fulfilled' && instRes.value && Array.isArray(instRes.value.sets)
        ? instRes.value.sets
        : [];
    const featuredSets =
      featRes.status === 'fulfilled' && featRes.value && Array.isArray(featRes.value.sets)
        ? featRes.value.sets
        : [];

    const installedIds = new Set(installedSets.map((s) => String(s.id)));
    const seen = new Set();
    const packs = [];

    for (const s of installedSets) {
      const p = serializeEmojiSet(ctx, s, installedIds);
      if (p && !seen.has(p.id)) {
        seen.add(p.id);
        packs.push(p);
      }
    }
    for (const sc of featuredSets) {
      const p = serializeEmojiSet(ctx, sc, installedIds);
      if (p && !seen.has(p.id)) {
        seen.add(p.id);
        packs.push(p);
      }
    }

    // Populate coverId for installed sets that didn't specify thumbDocumentId
    ctx.emojiPacksCache = packs;
    return { ok: true, isPremium: ctx.isPremium, packs };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

ipcMain.handle('tg:emoji-pack-items', async (_e, { id, accessHash }) => {
  try {
    const ctx = requireActive();
    const setId = String(id);
    if (ctx.emojiSetDocs.has(setId)) {
      return { ok: true, items: ctx.emojiSetDocs.get(setId) };
    }
    const res = await ctx.client.invoke(new Api.messages.GetStickerSet({
      stickerset: new Api.InputStickerSetID({
        id: bigInt(setId),
        accessHash: bigInt(String(accessHash)),
      }),
      hash: 0,
    }));
    const items = (res.documents || []).map((d) => registerEmojiDoc(ctx, d)).filter(Boolean);
    ctx.emojiSetDocs.set(setId, items);
    return { ok: true, items };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

ipcMain.handle('tg:emoji-search-sets', async (_e, { query }) => {
  try {
    const ctx = requireActive();
    const q = String(query || '').trim();
    if (!q) return { ok: true, packs: [] };
    const res = await ctx.client.invoke(new Api.messages.SearchEmojiStickerSets({
      excludeFeatured: false,
      q,
      hash: bigInt.zero,
    }));
    const packs = (res.sets || []).map((sc) => serializeEmojiSet(ctx, sc, null)).filter(Boolean);
    return { ok: true, packs };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

ipcMain.handle('tg:emoji-install-pack', async (_e, { id, accessHash, uninstall }) => {
  try {
    const ctx = requireActive();
    const stickerset = new Api.InputStickerSetID({
      id: bigInt(String(id)),
      accessHash: bigInt(String(accessHash)),
    });
    if (uninstall) {
      await ctx.client.invoke(new Api.messages.UninstallStickerSet({ stickerset }));
    } else {
      await ctx.client.invoke(new Api.messages.InstallStickerSet({ stickerset, archived: false }));
    }
    ctx.emojiPacksCache = null;
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

ipcMain.handle('tg:emoji-media', async (_e, { id }) => {
  try {
    const ctx = requireActive();
    const docId = String(id);
    if (ctx.emojiMediaCache.has(docId)) {
      return { ok: true, ...ctx.emojiMediaCache.get(docId) };
    }
    let doc = ctx.emojiDocs.get(docId);
    if (!doc) {
      const docs = await ctx.client.invoke(new Api.messages.GetCustomEmojiDocuments({
        documentId: [bigInt(docId)],
      }));
      for (const d of docs || []) registerEmojiDoc(ctx, d);
      doc = ctx.emojiDocs.get(docId);
    }
    if (!doc) return { ok: false, error: 'Custom emoji not found' };

    const meta = registerEmojiDoc(ctx, doc) || { alt: '\u2B50' };
    const sizeNum = Number(String(doc.size || 0));
    let entry = null;

    if (doc.mimeType === 'image/webp' || doc.mimeType === 'image/png') {
      const buf = await ctx.client.downloadMedia(doc, {});
      if (Buffer.isBuffer(buf) && buf.length) {
        entry = { url: `data:${doc.mimeType};base64,` + buf.toString('base64'), isVideo: false, alt: meta.alt };
      }
    } else if (doc.mimeType === 'video/webm' && sizeNum > 0 && sizeNum < 350000) {
      const buf = await ctx.client.downloadMedia(doc, {});
      if (Buffer.isBuffer(buf) && buf.length) {
        entry = { url: 'data:video/webm;base64,' + buf.toString('base64'), isVideo: true, alt: meta.alt };
      }
    }

    if (!entry) {
      const thumbs = (doc.thumbs || []).filter((t) => !(t instanceof Api.PhotoPathSize));
      const cached = thumbs.find((t) => t instanceof Api.PhotoCachedSize && Buffer.isBuffer(t.bytes) && t.bytes.length > 32);
      if (cached) {
        const mime = detectImageMime(cached.bytes);
        entry = { url: `data:${mime};base64,` + cached.bytes.toString('base64'), isVideo: false, alt: meta.alt };
      } else if (thumbs.length) {
        const best = thumbs[thumbs.length - 1];
        const buf = await ctx.client.downloadMedia(doc, { thumb: best });
        if (Buffer.isBuffer(buf) && buf.length) {
          const mime = detectImageMime(buf);
          entry = { url: `data:${mime};base64,` + buf.toString('base64'), isVideo: false, alt: meta.alt };
        }
      }
    }

    if (!entry) return { ok: false, alt: meta.alt, error: 'Preview unavailable' };
    if (ctx.emojiMediaCache.size > 600) {
      ctx.emojiMediaCache.delete(ctx.emojiMediaCache.keys().next().value);
    }
    ctx.emojiMediaCache.set(docId, entry);
    return { ok: true, ...entry };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

// ---------- reactions & Telegram Premium ----------
const FALLBACK_REACTIONS = ['\uD83D\uDC4D', '\u2764\uFE0F', '\uD83D\uDD25', '\uD83C\uDF89', '\uD83D\uDE01', '\uD83D\uDE22', '\uD83D\uDC4E', '\uD83E\uDD14'];

ipcMain.handle('tg:reactions-available', async () => {
  const ctx = activeCtx();
  const prem = !!(ctx && ctx.isPremium);
  try {
    if (!ctx || !ctx.client) throw new Error('Not connected');
    if (!ctx.reactionCache) {
      const res = await ctx.client.invoke(new Api.messages.GetAvailableReactions({ hash: 0 }));
      ctx.reactionCache = (res.reactions || [])
        .filter((r) => !r.inactive)
        .map((r) => ({ emoji: r.reaction, premium: !!r.premium }));
    }
    let list = ctx.reactionCache.length ? ctx.reactionCache : FALLBACK_REACTIONS.map((e) => ({ emoji: e, premium: false }));
    if (!prem) list = list.filter((r) => !r.premium);
    list = [...list.filter((r) => !r.premium), ...list.filter((r) => r.premium)];
    return { ok: true, reactions: list, isPremium: prem };
  } catch {
    return { ok: true, reactions: FALLBACK_REACTIONS.map((x) => ({ emoji: x, premium: false })), isPremium: prem };
  }
});

ipcMain.handle('tg:react', async (_e, { chatId, id, key }) => {
  try {
    const ctx = requireActive();
    const cur = await getMsg(ctx, chatId, id);
    const keyOf = (rc) => (rc && rc.emoticon) || (rc && rc.documentId ? 'doc:' + String(rc.documentId) : '');
    const chosen = ((cur.reactions && cur.reactions.results) || [])
      .filter((r) => r.chosenOrder !== undefined && r.chosenOrder !== null)
      .sort((a, b) => a.chosenOrder - b.chosenOrder)
      .map((r) => r.reaction);

    let next = [];
    if (key) {
      const idx = chosen.findIndex((rc) => keyOf(rc) === key);
      if (idx >= 0) {
        next = chosen.filter((_, i) => i !== idx);
      } else {
        const added = key.startsWith('doc:')
          ? new Api.ReactionCustomEmoji({ documentId: BigInt(key.slice(4)) })
          : new Api.ReactionEmoji({ emoticon: key });
        next = ctx.isPremium ? [...chosen.slice(-2), added] : [added];
      }
    }

    await ctx.client.invoke(new Api.messages.SendReaction({
      peer: entityOf(ctx, chatId),
      msgId: id,
      reaction: next,
    }));
    const m = await getMsg(ctx, chatId, id);
    const reactions = mapReactions(m.reactions) || [];
    const stored = ctx.history && ctx.history[chatId] && ctx.history[chatId].msgs[id];
    if (stored) { stored.reactions = reactions; scheduleSave(ctx); }
    return { ok: true, reactions };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

// ---------- Telegram Stories (view & react) ----------
function registerStoryEntities(ctx, users, chats) {
  for (const u of users || []) {
    try {
      const pid = String(getPeerId(u));
      ctx.entities.set(pid, u);
      const nm = userName(u);
      if (nm) ctx.titles.set(pid, nm);
    } catch { /* ignore */ }
  }
  for (const c of chats || []) {
    try {
      const pid = String(getPeerId(c));
      ctx.entities.set(pid, c);
      if (c.title) ctx.titles.set(pid, c.title);
    } catch { /* ignore */ }
  }
}

function storyMediaType(s) {
  if (!s || !s.media) return 'other';
  if (s.media instanceof Api.MessageMediaPhoto) return 'photo';
  if (s.media instanceof Api.MessageMediaDocument && s.media.document) {
    const doc = s.media.document;
    if ((doc.mimeType || '').startsWith('video/')) return 'video';
    for (const a of doc.attributes || []) {
      if (a instanceof Api.DocumentAttributeVideo) return 'video';
    }
    return 'photo';
  }
  return 'other';
}

function mapSentReaction(rc) {
  if (!rc || (Api.ReactionEmpty && rc instanceof Api.ReactionEmpty)) return null;
  if (rc.emoticon) return { emoji: rc.emoticon, key: rc.emoticon, custom: false };
  if (rc.documentId) return { emoji: '\u2B50', key: 'doc:' + String(rc.documentId), custom: true };
  if (Api.ReactionPaid && rc instanceof Api.ReactionPaid) return { emoji: '\u2B50', key: 'paid', custom: false, paid: true };
  return null;
}

function serializeStory(ctx, peerId, s) {
  if (!s || !(s instanceof Api.StoryItem)) return null;
  if (!ctx.storiesByPeer.has(peerId)) ctx.storiesByPeer.set(peerId, new Map());
  ctx.storiesByPeer.get(peerId).set(s.id, s);
  const views = s.views || null;
  const reactions = views && Array.isArray(views.reactions)
    ? (mapReactions({ results: views.reactions }) || [])
    : [];
  const recentViewers = views && Array.isArray(views.recentViewers)
    ? views.recentViewers.slice(0, 5).map((uid) => {
        const sid = String(uid);
        const u = ctx.entities.get(sid);
        return {
          id: sid,
          title: (u && userName(u)) || ctx.titles.get(sid) || '',
        };
      })
    : [];
  return {
    id: s.id,
    date: (s.date || 0) * 1000,
    expireDate: (s.expireDate || 0) * 1000,
    caption: s.caption || '',
    pinned: !!s.pinned,
    out: !!s.out,
    edited: !!s.edited,
    closeFriends: !!s.closeFriends,
    noforwards: !!s.noforwards,
    mediaType: storyMediaType(s),
    sentReaction: mapSentReaction(s.sentReaction),
    hasViewers: !!(views && views.hasViewers),
    viewsCount: views ? (views.viewsCount || 0) : 0,
    forwardsCount: views ? (views.forwardsCount || 0) : 0,
    reactionsCount: views ? (views.reactionsCount || 0) : 0,
    recentViewers,
    reactions,
  };
}

ipcMain.handle('tg:stories-list', async (_e, { hidden = false } = {}) => {
  try {
    const ctx = requireActive();
    if (!Api.stories || !Api.stories.GetAllStories) {
      return { ok: false, error: 'Stories API not supported' };
    }
    const res = await ctx.client.invoke(new Api.stories.GetAllStories({ hidden: !!hidden }));
    if (!res || (Api.stories.AllStoriesNotModified && res instanceof Api.stories.AllStoriesNotModified)) {
      return { ok: true, peers: [] };
    }
    registerStoryEntities(ctx, res.users, res.chats);
    const peers = [];
    for (const ps of res.peerStories || []) {
      const peerId = String(getPeerId(ps.peer));
      const ent = ctx.entities.get(peerId);
      const maxReadId = ps.maxReadId || 0;
      const rawStories = (ps.stories || []).filter(
        (s) => !(Api.StoryItemDeleted && s instanceof Api.StoryItemDeleted)
      );
      if (!rawStories.length) continue;
      let unreadCount = 0;
      let latestDate = 0;
      const serialized = [];
      for (const s of rawStories) {
        if (s.id > maxReadId) unreadCount++;
        const dt = (s.date || 0) * 1000;
        if (dt > latestDate) latestDate = dt;
        const item = serializeStory(ctx, peerId, s);
        if (item) serialized.push(item);
      }
      const isChannel = ent instanceof Api.Channel;
      peers.push({
        id: peerId,
        title: (ent && (userName(ent) || ent.title)) || ctx.titles.get(peerId) || 'Story',
        type: isChannel ? (ent.broadcast ? 'channel' : 'group') : 'user',
        username: activeUsername(ent),
        premium: !!(ent && ent.premium),
        isSelf: !!(ent && ent.self),
        maxReadId,
        totalCount: rawStories.length,
        unreadCount,
        latestDate,
        stories: serialized,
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
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:stories-peer', async (_e, { peerId, pinned = false } = {}) => {
  try {
    const ctx = requireActive();
    if (!Api.stories || !Api.stories.GetPeerStories) {
      return { ok: false, error: 'Stories API not supported' };
    }
    const ent = await resolveProfileEntity(ctx, String(peerId));
    const inputPeer = await ctx.client.getInputEntity(ent);
    const canonId = String(getPeerId(ent));
    let maxReadId = 0;
    let items = [];

    if (!pinned) {
      const res = await ctx.client.invoke(new Api.stories.GetPeerStories({ peer: inputPeer }));
      registerStoryEntities(ctx, res && res.users, res && res.chats);
      const ps = res && res.stories;
      maxReadId = (ps && ps.maxReadId) || 0;
      items = ((ps && ps.stories) || []).map((s) => serializeStory(ctx, canonId, s)).filter(Boolean);
    }

    if (pinned || !items.length) {
      const resP = await ctx.client.invoke(new Api.stories.GetPinnedStories({
        peer: inputPeer,
        offsetId: 0,
        limit: 40,
      }));
      registerStoryEntities(ctx, resP && resP.users, resP && resP.chats);
      const pinnedItems = ((resP && resP.stories) || [])
        .map((s) => serializeStory(ctx, canonId, s))
        .filter(Boolean);
      if (pinned || !items.length) items = pinnedItems;
      if (!items.length && ent && ent.self && Api.stories.GetStoriesArchive) {
        try {
          const resA = await ctx.client.invoke(new Api.stories.GetStoriesArchive({
            peer: inputPeer,
            offsetId: 0,
            limit: 40,
          }));
          registerStoryEntities(ctx, resA && resA.users, resA && resA.chats);
          items = ((resA && resA.stories) || [])
            .map((s) => serializeStory(ctx, canonId, s))
            .filter(Boolean);
        } catch { /* ignore archive fallback error */ }
      }
    }

    items.sort((a, b) => a.date - b.date || a.id - b.id);
    const isChannel = ent instanceof Api.Channel;
    return {
      ok: true,
      peer: {
        id: canonId,
        title: (ent && (userName(ent) || ent.title)) || ctx.titles.get(canonId) || 'Story',
        type: isChannel ? (ent.broadcast ? 'channel' : 'group') : 'user',
        username: activeUsername(ent),
        premium: !!(ent && ent.premium),
        isSelf: !!(ent && ent.self),
      },
      maxReadId,
      stories: items,
      stealth: !settings.sendReadReceipts,
    };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:story-media', async (_e, { peerId, storyId }) => {
  try {
    const ctx = requireActive();
    const pid = String(peerId);
    const sid = Number(storyId);
    const cacheKey = `${pid}:${sid}`;
    if (ctx.storyMediaCache.has(cacheKey)) {
      return { ok: true, ...ctx.storyMediaCache.get(cacheKey) };
    }
    let raw = ctx.storiesByPeer.get(pid) && ctx.storiesByPeer.get(pid).get(sid);
    if (!raw && Api.stories && Api.stories.GetStoriesByID) {
      const ent = await resolveProfileEntity(ctx, pid);
      const inputPeer = await ctx.client.getInputEntity(ent);
      const res = await ctx.client.invoke(new Api.stories.GetStoriesByID({ peer: inputPeer, id: [sid] }));
      registerStoryEntities(ctx, res && res.users, res && res.chats);
      raw = (res && res.stories || []).find((s) => s instanceof Api.StoryItem && s.id === sid);
      if (raw) serializeStory(ctx, pid, raw);
    }
    if (!raw || !raw.media) throw new Error('Story media unavailable');
    const mediaType = storyMediaType(raw);
    const buf = await ctx.client.downloadMedia(raw.media, {});
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('Empty story media');
    const mime = mediaType === 'video'
      ? ((raw.media.document && raw.media.document.mimeType) || 'video/mp4')
      : detectImageMime(buf);
    const payload = { mediaType, mime, url: `data:${mime};base64,${buf.toString('base64')}` };
    if (ctx.storyMediaCache.size >= 30) {
      ctx.storyMediaCache.delete(ctx.storyMediaCache.keys().next().value);
    }
    ctx.storyMediaCache.set(cacheKey, payload);
    return { ok: true, ...payload };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:story-read', async (_e, { peerId, maxId, force = false }) => {
  try {
    const ctx = requireActive();
    if (!settings.sendReadReceipts && !force) {
      return { ok: true, marked: false, stealth: true };
    }
    const ent = await resolveProfileEntity(ctx, String(peerId));
    const inputPeer = await ctx.client.getInputEntity(ent);
    await ctx.client.invoke(new Api.stories.ReadStories({ peer: inputPeer, maxId: Number(maxId) }));
    return { ok: true, marked: true, stealth: false };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:story-react', async (_e, { peerId, storyId, key }) => {
  try {
    const ctx = requireActive();
    const pid = String(peerId);
    const sid = Number(storyId);
    const ent = await resolveProfileEntity(ctx, pid);
    const inputPeer = await ctx.client.getInputEntity(ent);
    let reaction;
    if (!key) {
      reaction = new Api.ReactionEmpty();
    } else if (String(key).startsWith('doc:')) {
      reaction = new Api.ReactionCustomEmoji({ documentId: bigInt(String(key).slice(4)) });
    } else {
      reaction = new Api.ReactionEmoji({ emoticon: String(key) });
    }
    await ctx.client.invoke(new Api.stories.SendReaction({
      peer: inputPeer,
      storyId: sid,
      reaction,
      addToRecent: true,
    }));
    const raw = ctx.storiesByPeer.get(pid) && ctx.storiesByPeer.get(pid).get(sid);
    if (raw) raw.sentReaction = reaction;
    return { ok: true, sentReaction: mapSentReaction(reaction) };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:story-views', async (_e, {
  peerId, storyId, offset = '', limit = 50, q = '',
  justContacts = false, reactionsFirst = true, forwardsFirst = false,
} = {}) => {
  try {
    const ctx = requireActive();
    if (!Api.stories || !Api.stories.GetStoryViewsList) {
      return { ok: false, error: 'Story viewers API not supported' };
    }
    const ent = peerId ? await resolveProfileEntity(ctx, String(peerId)) : await ctx.client.getMe();
    const inputPeer = ent ? await ctx.client.getInputEntity(ent) : new Api.InputPeerSelf();
    const args = {
      peer: inputPeer,
      id: Number(storyId),
      offset: String(offset || ''),
      limit: Math.min(Math.max(Number(limit) || 50, 1), 100),
      justContacts: !!justContacts,
      reactionsFirst: !!reactionsFirst,
      forwardsFirst: !!forwardsFirst,
    };
    if (q && String(q).trim()) args.q = String(q).trim();
    const res = await ctx.client.invoke(new Api.stories.GetStoryViewsList(args));
    registerStoryEntities(ctx, res && res.users, res && res.chats);
    const items = [];
    for (const v of (res && res.views) || []) {
      if (Api.StoryView && v instanceof Api.StoryView) {
        const uid = String(v.userId);
        const u = ctx.entities.get(uid);
        items.push({
          kind: 'view',
          userId: uid,
          title: (u && userName(u)) || ctx.titles.get(uid) || `User ${uid}`,
          username: activeUsername(u),
          premium: !!(u && u.premium),
          date: (v.date || 0) * 1000,
          reaction: mapSentReaction(v.reaction),
          blocked: !!v.blocked,
          blockedMyStoriesFrom: !!v.blockedMyStoriesFrom,
        });
      } else if (Api.StoryViewPublicRepost && v instanceof Api.StoryViewPublicRepost) {
        const pid = String(getPeerId(v.peerId));
        const pe = ctx.entities.get(pid);
        items.push({
          kind: 'repost',
          peerId: pid,
          title: (pe && (userName(pe) || pe.title)) || ctx.titles.get(pid) || `Peer ${pid}`,
          username: activeUsername(pe),
          date: v.story && v.story.date ? v.story.date * 1000 : 0,
          blocked: !!v.blocked,
          blockedMyStoriesFrom: !!v.blockedMyStoriesFrom,
        });
      } else if (Api.StoryViewPublicForward && v instanceof Api.StoryViewPublicForward) {
        const m = v.message;
        const pid = m && m.peerId ? String(getPeerId(m.peerId)) : '';
        const pe = pid ? ctx.entities.get(pid) : null;
        items.push({
          kind: 'forward',
          peerId: pid,
          msgId: m ? m.id : 0,
          title: (pe && (userName(pe) || pe.title)) || (pid && ctx.titles.get(pid)) || 'Public forward',
          username: activeUsername(pe),
          date: m && m.date ? m.date * 1000 : 0,
          snippet: m && m.message ? String(m.message).slice(0, 100) : '',
          blocked: !!v.blocked,
          blockedMyStoriesFrom: !!v.blockedMyStoriesFrom,
        });
      }
    }
    return {
      ok: true,
      count: (res && res.count) || items.length,
      viewsCount: (res && res.viewsCount) || 0,
      forwardsCount: (res && res.forwardsCount) || 0,
      reactionsCount: (res && res.reactionsCount) || 0,
      nextOffset: (res && res.nextOffset) || '',
      items,
    };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
});

ipcMain.handle('tg:translate', async (_e, { chatId, id, ids, text, toLang }) => {
  const lang = toLang || settings.translateLang || 'en';
  try {
    const ctx = requireActive();
    const list = Array.isArray(ids) && ids.length ? ids : id ? [id] : [];
    if (list.length && chatId) {
      try {
        const res = await ctx.client.invoke(new Api.messages.TranslateText({
          peer: entityOf(ctx, chatId), id: list, toLang: lang,
        }));
        const translations = {};
        (res.result || []).forEach((r, idx) => {
          if (r && r.text) translations[list[idx]] = r.text;
        });
        if (Object.keys(translations).length) {
          return { ok: true, translations, text: id ? (translations[id] || '') : '' };
        }
      } catch (inner) {
        if (!text) throw inner;
      }
    }
    if (text && Api.TextWithEntities) {
      const res = await ctx.client.invoke(new Api.messages.TranslateText({
        text: [new Api.TextWithEntities({ text: String(text), entities: [] })],
        toLang: lang,
      }));
      const t = (res.result && res.result[0] && res.result[0].text) || '';
      return { ok: true, translations: id ? { [id]: t } : {}, text: t };
    }
    return { ok: false, error: 'No translatable text found' };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('tg:transcribe', async (_e, { chatId, id }) => {
  try {
    const ctx = requireActive();
    const call = () => ctx.client.invoke(new Api.messages.TranscribeAudio({ peer: entityOf(ctx, chatId), msgId: id }));
    let res = await call();
    let tries = 0;
    while (res.pending && tries < 6) {
      await new Promise((r) => setTimeout(r, 2000));
      const cached = ctx.history && ctx.history[chatId] && ctx.history[chatId].msgs[id];
      if (cached && cached.transcription) return { ok: true, text: cached.transcription, pending: false };
      res = await call();
      tries++;
    }
    const text = res.text || '';
    if (text && ctx.history && ctx.history[chatId] && ctx.history[chatId].msgs[id]) {
      ctx.history[chatId].msgs[id].transcription = text;
      scheduleSave(ctx);
    }
    return { ok: true, text, pending: !!res.pending };
  } catch (e) {
    if (e && e.errorMessage === 'PREMIUM_ACCOUNT_REQUIRED') {
      return { ok: false, error: 'Voice-to-Text requires a Telegram Premium account' };
    }
    return { ok: false, error: errMsg(e) };
  }
});

// ---------- deleted & edited log view / export (scoped to active account) ----------
function archiveItems(ctx, kind) {
  if (!ctx || !ctx.history) return [];
  const out = [];
  for (const [chatId, chat] of Object.entries(ctx.history)) {
    for (const m of Object.values(chat.msgs)) {
      const hit =
        kind === 'all'
          ? !!(m.deleted || (m.prev && m.prev.length))
          : kind === 'edited'
            ? !!(m.prev && m.prev.length)
            : !!m.deleted;
      if (hit) out.push({ ...m, chatId, chatTitle: chat.title || ctx.titles.get(chatId) || chatId });
    }
  }
  out.sort((a, b) => (b.deletedAt || b.date) - (a.deletedAt || a.date));
  return out;
}

ipcMain.handle('archive:list', async (_e, { kind }) => {
  const ctx = activeCtx();
  if (ctx && ctx.activeChatId && ctx.activeChatId.startsWith('-100')) {
    await syncChannelDiff(ctx, ctx.activeChatId);
  }
  return {
    ok: true,
    items: archiveItems(ctx, kind),
  };
});

ipcMain.handle('archive:export', async (_e, { kind }) => {
  try {
    const ctx = activeCtx();
    const items = archiveItems(ctx, kind);
    const acc = accountStore.accounts.find((a) => a.id === accountStore.activeId);
    const slug = acc && (acc.username || acc.phone || acc.id) ? `-${acc.username || acc.phone || acc.id}` : '';
    const r = await dialog.showSaveDialog(win, {
      defaultPath: `tgkid${slug}-${kind}-messages.txt`,
      filters: [{ name: 'Text', extensions: ['txt'] }, { name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return { ok: true, canceled: true };
    if (r.filePath.toLowerCase().endsWith('.json')) {
      fs.writeFileSync(r.filePath, JSON.stringify(items, null, 2), 'utf8');
    } else {
      const lines = items.map((m) => {
        const t = (ms) => new Date(ms).toLocaleString();
        let s = `[${t(m.date)}] ${m.chatTitle} | ${m.sender || (m.out ? 'You' : '?')}: ${m.text || (m.media ? '[' + (m.media.name || m.media.type) + ']' : '')}`;
        if (m.deleted) s += `\n    (deleted${m.deletedAt ? ' at ' + t(m.deletedAt) : ''})`;
        (m.prev || []).forEach((p) => { s += `\n    (earlier version: ${p})`; });
        return s;
      });
      fs.writeFileSync(r.filePath, lines.join('\n\n'), 'utf8');
    }
    shell.showItemInFolder(r.filePath);
    return { ok: true, count: items.length };
  } catch (e) { return { ok: false, error: errMsg(e) }; }
});

ipcMain.handle('open-external', (_e, url) => {
  if (/^https:\/\//.test(url)) shell.openExternal(url);
});

// ---------- local HTTP Range streaming server (video, GIF, sticker, photo) ----------
const STREAM_TOKEN = crypto.randomBytes(16).toString('hex');
let streamServer = null;
let streamPort = 0;

ipcMain.handle('tg:stream-info', () => ({
  ok: streamPort > 0,
  baseUrl: streamPort > 0 ? `http://127.0.0.1:${streamPort}` : '',
  token: STREAM_TOKEN,
  accountId: accountStore.activeId,
}));

function stickerFallbackSvg(doc) {
  let alt = '\u2728';
  for (const a of (doc && doc.attributes) || []) {
    if (a instanceof Api.DocumentAttributeSticker && a.alt) { alt = a.alt; break; }
  }
  const safeAlt = String(alt).replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="156" height="156" viewBox="0 0 156 156"><rect width="156" height="156" rx="22" fill="#15202b" fill-opacity="0.72" stroke="#2dd4bf" stroke-opacity="0.28"/><text x="78" y="92" font-size="68" text-anchor="middle" font-family="Segoe UI Emoji, Apple Color Emoji, Noto Color Emoji, sans-serif">${safeAlt}</text></svg>`;
  return Buffer.from(svg, 'utf8');
}

async function downloadBestThumb(ctx, chatId, msgId, m) {
  const { utils } = require('telegram');
  let curMsg = m;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (curMsg.media instanceof Api.MessageMediaPhoto) {
        let buf = await ctx.client.downloadMedia(curMsg, { thumb: 1 });
        if (!isRenderableImage(buf)) buf = await ctx.client.downloadMedia(curMsg, { thumb: 0 });
        if (!isRenderableImage(buf)) buf = await ctx.client.downloadMedia(curMsg, {});
        return isRenderableImage(buf) ? buf : null;
      }
      const doc = curMsg.media && curMsg.media.document;
      if (!doc) return null;
      const thumbs = (doc.thumbs || []).filter((t) => !(t instanceof Api.PhotoPathSize) && !(t instanceof Api.PhotoSizeEmpty));
      const rasterThumbs = thumbs.filter((t) => t instanceof Api.PhotoSize || t instanceof Api.VideoSize);
      const progThumbs = thumbs.filter((t) => t instanceof Api.PhotoSizeProgressive);
      const cached = thumbs.find((t) => t instanceof Api.PhotoCachedSize && Buffer.isBuffer(t.bytes) && t.bytes.length);
      const stripped = thumbs.find((t) => t instanceof Api.PhotoStrippedSize && Buffer.isBuffer(t.bytes) && t.bytes.length);

      for (let i = rasterThumbs.length - 1; i >= 0; i--) {
        const buf = await ctx.client.downloadMedia(curMsg, { thumb: rasterThumbs[i] });
        if (isRenderableImage(buf)) return buf;
      }
      for (let i = progThumbs.length - 1; i >= 0; i--) {
        const pt = progThumbs[i];
        const sz = Math.max(...(pt.sizes || [512]));
        const buf = await ctx.client.downloadFile(new Api.InputDocumentFileLocation({
          id: doc.id,
          accessHash: doc.accessHash,
          fileReference: doc.fileReference,
          thumbSize: pt.type || '',
        }), { fileSize: bigInt(sz), dcId: doc.dcId });
        if (isRenderableImage(buf)) return buf;
      }
      if (cached && isRenderableImage(cached.bytes)) return cached.bytes;
      if (stripped && utils && typeof utils.strippedPhotoToJpg === 'function') {
        const jpg = utils.strippedPhotoToJpg(stripped.bytes);
        if (isRenderableImage(jpg)) return jpg;
      }
      const docSize = Number(String(doc.size || 0));
      if (/^image\//i.test(doc.mimeType || '') && docSize > 0 && docSize < 4 * 1024 * 1024) {
        const buf = await ctx.client.downloadMedia(curMsg, {});
        if (isRenderableImage(buf)) return buf;
      }
      return null;
    } catch (e) {
      if (attempt === 0 && isFileRefErr(e)) {
        curMsg = await refreshMsg(ctx, chatId, msgId);
        continue;
      }
      throw e;
    }
  }
  return null;
}

async function downloadFullImageWithRefresh(ctx, chatId, msgId, m) {
  let curMsg = m;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const buf = await ctx.client.downloadMedia(curMsg, {});
      if (isRenderableImage(buf)) return buf;
      return null;
    } catch (e) {
      if (attempt === 0 && isFileRefErr(e)) {
        curMsg = await refreshMsg(ctx, chatId, msgId);
        continue;
      }
      throw e;
    }
  }
  return null;
}

async function openIterFirstChunk(ctx, chatId, msgId, m, doc, start) {
  let curDoc = doc;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const iter = ctx.client.iterDownload({
        file: curDoc,
        offset: bigInt(start),
        requestSize: 512 * 1024,
      });
      const it = iter[Symbol.asyncIterator]();
      const first = await it.next();
      return { iter, it, first };
    } catch (e) {
      if (attempt === 0 && isFileRefErr(e)) {
        const fresh = await refreshMsg(ctx, chatId, msgId);
        if (fresh && fresh.media && fresh.media.document) {
          curDoc = fresh.media.document;
          continue;
        }
      }
      throw e;
    }
  }
}

function startStreamServer() {
  if (streamServer) return;
  streamServer = http.createServer(async (req, res) => {
    let closed = false;
    req.on('close', () => { closed = true; });
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/stream' || u.searchParams.get('token') !== STREAM_TOKEN) {
        res.writeHead(403);
        return res.end();
      }
      const accId = u.searchParams.get('acc') || accountStore.activeId;
      const chatId = u.searchParams.get('chat') || '';
      const msgId = Number(u.searchParams.get('id') || '0');
      const wantThumb = u.searchParams.get('thumb') === '1';
      const ctx = sessions.get(accId) || activeCtx();
      if (!ctx || !ctx.client || !chatId || !msgId) {
        res.writeHead(404);
        return res.end();
      }

      const m = await getMsg(ctx, chatId, msgId);
      if (closed) return;

      const doc = m.media instanceof Api.MessageMediaDocument ? m.media.document : null;
      const docMime = (doc && doc.mimeType) || '';
      const docName = ((doc && doc.attributes || []).find((a) => a instanceof Api.DocumentAttributeFilename) || {}).fileName || '';
      const isDocSticker = !!(doc && (doc.attributes || []).some((a) => a instanceof Api.DocumentAttributeSticker));
      const isTgs = docMime.toLowerCase().includes('tgsticker') || docName.toLowerCase().endsWith('.tgs');

      if (wantThumb || isTgs) {
        const tk = `th:${chatId}:${msgId}`;
        const hit = ctx.thumbCache.get(tk);
        if (hit) {
          res.writeHead(200, { 'Content-Type': hit.mime, 'Content-Length': hit.buf.length, 'Cache-Control': 'public, max-age=3600' });
          return res.end(req.method === 'HEAD' ? undefined : hit.buf);
        }
        let buf = await downloadBestThumb(ctx, chatId, msgId, m);
        if (closed) return;
        if (!buf && isDocSticker && doc) {
          buf = stickerFallbackSvg(doc);
        }
        if (!Buffer.isBuffer(buf) || !buf.length) {
          res.writeHead(404);
          return res.end();
        }
        const mime = detectImageMime(buf);
        if (ctx.thumbCache.size >= 250) ctx.thumbCache.delete(ctx.thumbCache.keys().next().value);
        ctx.thumbCache.set(tk, { mime, buf });
        res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=3600' });
        return res.end(req.method === 'HEAD' ? undefined : buf);
      }

      if (m.media instanceof Api.MessageMediaPhoto) {
        const ik = `img:${chatId}:${msgId}`;
        const hit = ctx.thumbCache.get(ik);
        if (hit) {
          res.writeHead(200, { 'Content-Type': hit.mime, 'Content-Length': hit.buf.length, 'Cache-Control': 'public, max-age=3600' });
          return res.end(req.method === 'HEAD' ? undefined : hit.buf);
        }
        const buf = await downloadFullImageWithRefresh(ctx, chatId, msgId, m);
        if (closed) return;
        if (!Buffer.isBuffer(buf) || !buf.length) {
          res.writeHead(404);
          return res.end();
        }
        const mime = detectImageMime(buf);
        if (ctx.thumbCache.size >= 250) ctx.thumbCache.delete(ctx.thumbCache.keys().next().value);
        ctx.thumbCache.set(ik, { mime, buf });
        res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=3600' });
        return res.end(req.method === 'HEAD' ? undefined : buf);
      }

      if (!doc) {
        res.writeHead(404);
        return res.end();
      }

      const total = Number(String(doc.size || 0));
      const isImageDoc = /^image\//i.test(docMime) || (isDocSticker && !docMime.toLowerCase().includes('video'));
      if (isImageDoc && total > 0 && total < 10 * 1024 * 1024) {
        const ik = `img:${chatId}:${msgId}`;
        const hit = ctx.thumbCache.get(ik);
        if (hit) {
          res.writeHead(200, { 'Content-Type': hit.mime, 'Content-Length': hit.buf.length, 'Cache-Control': 'public, max-age=3600' });
          return res.end(req.method === 'HEAD' ? undefined : hit.buf);
        }
        let buf = await downloadFullImageWithRefresh(ctx, chatId, msgId, m);
        if (!buf) buf = await downloadBestThumb(ctx, chatId, msgId, m);
        if (!buf && isDocSticker) buf = stickerFallbackSvg(doc);
        if (closed) return;
        if (!Buffer.isBuffer(buf) || !buf.length) {
          res.writeHead(404);
          return res.end();
        }
        const mime = detectImageMime(buf);
        if (ctx.thumbCache.size >= 250) ctx.thumbCache.delete(ctx.thumbCache.keys().next().value);
        ctx.thumbCache.set(ik, { mime, buf });
        res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=3600' });
        return res.end(req.method === 'HEAD' ? undefined : buf);
      }

      const mime = docMime || 'video/mp4';
      if (!total) {
        res.writeHead(404);
        return res.end();
      }

      let start = 0;
      let end = total - 1;
      const range = req.headers.range;
      let statusCode = 200;
      const headers = {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
      };
      if (range) {
        const match = /bytes=(\d+)-(\d*)/.exec(range);
        if (!match) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          return res.end();
        }
        start = Number(match[1]);
        end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
        if (start >= total || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          return res.end();
        }
        statusCode = 206;
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
        headers['Content-Length'] = end - start + 1;
      } else {
        headers['Content-Length'] = total;
      }

      if (req.method === 'HEAD') {
        res.writeHead(statusCode, headers);
        return res.end();
      }

      const { it, first } = await openIterFirstChunk(ctx, chatId, msgId, m, doc, start);
      if (closed) return;

      res.writeHead(statusCode, headers);
      let remaining = end - start + 1;
      const writeChunk = async (chunk) => {
        if (!chunk || !chunk.length || closed || remaining <= 0) return;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        remaining -= slice.length;
        if (!res.write(slice)) {
          await new Promise((resolve) => {
            const done = () => {
              res.removeListener('drain', done);
              req.removeListener('close', done);
              resolve();
            };
            res.once('drain', done);
            req.once('close', done);
          });
        }
      };

      if (first && !first.done) {
        await writeChunk(first.value);
      }
      while (!closed && remaining > 0) {
        const step = await it.next();
        if (step.done) break;
        await writeChunk(step.value);
      }
      if (!closed) res.end();
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end();
      } else {
        try { res.end(); } catch { /* ignore */ }
      }
    }
  });
  streamServer.listen(0, '127.0.0.1', () => {
    const addr = streamServer.address();
    streamPort = addr && typeof addr === 'object' ? addr.port : 0;
  });
}

ipcMain.handle('win:minimize', () => {
  if (win && !win.isDestroyed()) win.minimize();
  return { ok: true };
});
ipcMain.handle('win:maximize', () => {
  if (!win || win.isDestroyed()) return { ok: false, maximized: false };
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return { ok: true, maximized: win.isMaximized() };
});
ipcMain.handle('win:close', () => {
  if (win && !win.isDestroyed()) win.close();
  return { ok: true };
});
ipcMain.handle('win:is-maximized', () => ({
  ok: true,
  maximized: !!(win && !win.isDestroyed() && win.isMaximized()),
}));

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 740,
    minWidth: 860,
    minHeight: 520,
    title: 'TG-KID',
    icon: resolveAppIconPath(settings.appIcon),
    backgroundColor: '#0f131d',
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', applyUiScale);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('maximize', () => sendUI('win:maximized', true));
  win.on('unmaximize', () => sendUI('win:maximized', false));
}

app.setAppUserModelId('com.tgkid.app');

app.whenReady().then(() => {
  loadSettings();
  loadAccounts();
  startStreamServer();
  if (settings.mobileSyncEnabled) {
    startMobileSyncServer().catch((e) => console.error('Mobile Sync server failed to start:', e));
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => { flushAllHistories(); });

app.on('window-all-closed', async () => {
  flushAllHistories();
  stopMobileSyncServer();
  if (streamServer) { try { streamServer.close(); } catch { /* ignore */ } }
  await stopPendingLogin();
  for (const ctx of sessions.values()) {
    stopChannelSyncLoop(ctx);
    try { if (ctx.client) await ctx.client.disconnect(); } catch { /* ignore */ }
  }
  if (process.platform !== 'darwin') app.quit();
});
