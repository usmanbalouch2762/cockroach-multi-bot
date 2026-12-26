/**
 * Cockroach Multi-Session WhatsApp Bot
 * XLICON-V2-MD plugins/handler par based. Har number ka alag session folder,
 * alag socket, alag message store. Web pairing: POST /api/pair {number}
 */
const cfg = require('./config');
const fs = require('fs');
const path = require('path');
const express = require('express');
const pino = require('pino');
const { Boom } = require('@hapi/boom');
const baileys = require('@whiskeysockets/baileys');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason,
  fetchLatestWaWebVersion, Browsers } = baileys;
const serializeMessage = require('./handler.js');

global.generateWAMessageContent = baileys.generateWAMessageContent;
global.generateWAMessageFromContent = baileys.generateWAMessageFromContent;
global.generateMessageID = baileys.generateMessageID;
global.prepareWAMessageMedia = baileys.prepareWAMessageMedia;
global.proto = baileys.proto;
global.generateProfilePicture = baileys.generateProfilePicture;
global.downloadMediaMessage = baileys.downloadMediaMessage;
global.bannedChats = [];
try { const J = require('jimp'); global.Jimp = J.read ? J : (J.Jimp || J.default); } catch {}

// ---------- plugins (aik dafa load, sab sessions share karte hain) ----------
const plugins = new Map();
(function loadPlugins() {
  const dir = path.join(__dirname, 'plugins');
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
    try {
      const p = require(path.join(dir, file));
      if (p.name && typeof p.execute === 'function') {
        plugins.set(p.name.toLowerCase(), p);
        (p.aliases || []).forEach(a => plugins.set(String(a).toLowerCase(), p));
      }
    } catch (e) { console.error('plugin skip', file, e.message); }
  }
  console.log(`Plugins loaded: ${new Set(plugins.values()).size}`);
})();

// ---------- session registry ----------
const SESSIONS_DIR = path.join(__dirname, 'sessions');
fs.mkdirSync(SESSIONS_DIR, { recursive: true });
const sessions = new Map(); // number -> {sock,status,store,startedAt,requestId}
const pairRequests = new Map(); // requestId -> number

const ramMB = () => Math.round(process.memoryUsage().rss / 1048576);
function guard() {
  if (sessions.size >= cfg.maxSessions)
    return `Limit full: max ${cfg.maxSessions} numbers. Admin se MAX_SESSIONS barhao.`;
  if (ramMB() > cfg.maxRamMB)
    return `RAM full (${ramMB()}MB / ${cfg.maxRamMB}MB). Naya number abhi nahi lag sakta.`;
  return null;
}

async function startSession(number, { pairing = false } = {}) {
  const existing = sessions.get(number);
  if (existing && existing.status !== 'closed') return existing;

  const authDir = path.join(SESSIONS_DIR, number);
  fs.mkdirSync(authDir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  let version;
  try { ({ version } = await fetchLatestWaWebVersion()); } catch {}
  const registered = Boolean(state.creds?.registered);

  const sess = { number, sock: null, status: 'connecting', store: new Map(),
    startedAt: Date.now(), requestId: null, pairingCode: null };
  sessions.set(number, sess);

  const sock = makeWASocket({
    version, auth: state, logger: pino({ level: 'silent' }),
    browser: registered ? Browsers.android('13') : Browsers.ubuntu('Chrome'),
    syncFullHistory: false, markOnlineOnConnect: false,
    keepAliveIntervalMs: 15000, connectTimeoutMs: 60000,
    getMessage: async key => sess.store.get(key?.id),
  });
  sess.sock = sock;
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (u) => {
    if (u.connection === 'open') {
      sess.status = 'connected'; sess.pairingCode = null;
      if (!state.creds.registered) { state.creds.registered = true; await saveCreds().catch(() => {}); }
      console.log(`[${number}] connected. Sessions: ${sessions.size}, RAM ${ramMB()}MB`);
      sock.sendMessage(number + '@s.whatsapp.net', {
        text: `🪳 *Cockroach Bot linked!*\nPrefix: ${global.BOT_PREFIX}\nMenu: ${global.BOT_PREFIX}menu`
      }).catch(() => {});
    } else if (u.connection === 'close') {
      const code = (u.lastDisconnect?.error instanceof Boom)
        ? u.lastDisconnect.error.output.statusCode : 0;
      sess.status = 'closed';
      console.log(`[${number}] closed code=${code}`);
      if (code === DisconnectReason.loggedOut) {
        sessions.delete(number);
        fs.rmSync(authDir, { recursive: true, force: true });
      } else if (registered || sess.everConnected) {
        setTimeout(() => { sessions.delete(number); startSession(number).catch(() => {}); }, 4000);
      } else {
        // pairing fail/expire: folder saaf, dobara try ho sakay
        setTimeout(() => {
          if (sess.status === 'closed') { sessions.delete(number);
            if (!state.creds.registered) fs.rmSync(authDir, { recursive: true, force: true }); }
        }, 5000);
      }
    }
  });
  sock.ev.on('connection.update', u => { if (u.connection === 'open') sess.everConnected = true; });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const raw of messages || []) {
      if (!raw?.message || raw.key?.remoteJid === 'status@broadcast') continue;
      if (raw.key?.id) {
        sess.store.set(raw.key.id, raw.message);
        while (sess.store.size > 300) sess.store.delete(sess.store.keys().next().value);
      }
      try {
        const m = await serializeMessage(sock, raw);
        let blocked = false;
        for (const p of new Set(plugins.values())) {
          if (typeof p.onMessage === 'function') {
            try { if (await p.onMessage(sock, m) === true) { blocked = true; break; } }
            catch (e) { console.error(`[${number}] onMessage ${p.name}:`, e.message); }
          }
        }
        if (blocked) continue;
        if (m.body && m.body.startsWith(global.BOT_PREFIX)) {
          const args = m.body.slice(global.BOT_PREFIX.length).trim().split(/\s+/);
          const cmd = (args.shift() || '').toLowerCase();
          const plugin = plugins.get(cmd);
          if (plugin) {
            try { await plugin.execute(sock, m, args); }
            catch (e) { console.error(`[${number}] ${cmd}:`, e.message);
              m.reply('Error running command.').catch(() => {}); }
          }
        }
      } catch (e) { console.error(`[${number}] msg error:`, e.message); }
    }
  });

  if (pairing && !registered) {
    // socket ko connect honay do, phir code mango (dead code se bachne ke liye)
    await new Promise(r => setTimeout(r, 3500));
    sess.pairingCode = await sock.requestPairingCode(number);
    sess.status = 'pairing';
    // 4 minute mein link na ho to session band (RAM bachao)
    setTimeout(() => {
      if (sess.status === 'pairing') { try { sock.end(); } catch {} }
    }, 4 * 60 * 1000);
  }
  return sess;
}

// ---------- web ----------
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Token');
  res.set('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/health', (req, res) => res.json({ ok: true, sessions: sessions.size,
  maxSessions: cfg.maxSessions, ramMB: ramMB(), maxRamMB: cfg.maxRamMB,
  connected: [...sessions.values()].filter(s => s.status === 'connected').length }));

app.post('/api/pair', async (req, res) => {
  const number = String(req.body?.number || '').replace(/\D/g, '');
  if (!/^\d{10,15}$/.test(number))
    return res.status(400).json({ error: 'Number ghalat hai. Country code ke sath likho, maslan 923001234567' });
  const existing = sessions.get(number);
  if (existing?.status === 'connected')
    return res.json({ status: 'connected', number, message: 'Ye number pehle se linked hai.' });
  if (!existing) { const g = guard(); if (g) return res.status(503).json({ error: g }); }
  try {
    const sess = await startSession(number, { pairing: true });
    const requestId = number + '-' + Date.now();
    sess.requestId = requestId; pairRequests.set(requestId, number);
    res.json({ code: sess.pairingCode, requestId, number, status: sess.status });
  } catch (e) {
    console.error('pair error', number, e.message);
    res.status(502).json({ error: 'Pairing code nahi mila: ' + e.message + ' — 1 minute baad dobara try karo.' });
  }
});

app.get('/api/status', (req, res) => {
  const number = pairRequests.get(req.query.id) ||
    String(req.query.number || '').replace(/\D/g, '');
  const sess = sessions.get(number);
  if (!sess) return res.json({ status: 'timeout', number });
  res.json({ status: sess.status === 'connected' ? 'ready' : sess.status,
    number, sessionId: sess.status === 'connected' ? number : null });
});

function adminOnly(req, res, next) {
  if (!cfg.adminToken || req.get('X-Admin-Token') !== cfg.adminToken)
    return res.status(401).json({ error: 'Admin token chahiye (ADMIN_TOKEN env).' });
  next();
}
app.get('/api/sessions', adminOnly, (req, res) => res.json({
  ramMB: ramMB(), maxSessions: cfg.maxSessions,
  sessions: [...sessions.values()].map(s => ({ number: s.number, status: s.status,
    since: new Date(s.startedAt).toISOString() })) }));
app.post('/api/disconnect', adminOnly, async (req, res) => {
  const number = String(req.body?.number || '').replace(/\D/g, '');
  const sess = sessions.get(number);
  if (!sess) return res.status(404).json({ error: 'Session nahi mila' });
  try { await sess.sock.logout(); } catch { try { sess.sock.end(); } catch {} }
  sessions.delete(number);
  fs.rmSync(path.join(SESSIONS_DIR, number), { recursive: true, force: true });
  res.json({ ok: true, number });
});

// RAM guard: limit se upar jaye to sab se purana pairing session band karo
setInterval(() => {
  if (ramMB() > cfg.maxRamMB) {
    const pairing = [...sessions.values()].filter(s => s.status === 'pairing')
      .sort((a, b) => a.startedAt - b.startedAt)[0];
    if (pairing) { console.log('RAM guard: pairing session band', pairing.number);
      try { pairing.sock.end(); } catch {} }
  }
}, 30000);

app.listen(cfg.port, async () => {
  console.log(`Cockroach Multi Bot web :${cfg.port} | max ${cfg.maxSessions} sessions | RAM limit ${cfg.maxRamMB}MB`);
  // purane linked numbers wapas chalao
  for (const name of fs.readdirSync(SESSIONS_DIR)) {
    if (!/^\d{10,15}$/.test(name)) continue;
    try {
      const creds = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, name, 'creds.json'), 'utf8'));
      if (creds.registered) { console.log('restore', name); await startSession(name); }
    } catch {}
  }
});
