const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  delay,
  Browsers,
  makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'SOUVIK123';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-memory store for stats, active sessions, and admin logs
const SESSIONS_DIR = path.join(__dirname, 'sessions');
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

const state = {
  totalUsers: 0,
  totalPaired: 0,
  dailyNew: 0,
  lastResetDate: new Date().toDateString(),
  activeSessions: new Map(), // number -> { status, connectedAt, userName }
  logs: [] // { id, number, code, status, time }
};

function checkDailyReset() {
  const today = new Date().toDateString();
  if (state.lastResetDate !== today) {
    state.dailyNew = 0;
    state.lastResetDate = today;
  }
}

function addLog(entry) {
  state.logs.unshift({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    time: new Date().toISOString(),
    ...entry
  });
  if (state.logs.length > 100) state.logs.length = 100;
}

function requireAdmin(req, res, next) {
  const key = req.headers['x-admin-key'] || req.query.key;
  if (!key || key !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Unauthorized: Invalid Admin Password' });
  }
  next();
}

// 1. Health Check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

// 2. Public Stats
app.get('/api/stats', (req, res) => {
  checkDailyReset();
  res.json({
    totalUsers: state.totalUsers,
    activeSessions: state.activeSessions.size,
    activeBots: state.activeSessions.size,
    totalPaired: state.totalPaired,
    dailyNew: state.dailyNew
  });
});

// 3. Generate WhatsApp Pairing Code
app.post('/api/pair', async (req, res) => {
  checkDailyReset();
  const rawNumber = String(req.body?.number || '').replace(/\D/g, '');
  if (!/^\d{10,15}$/.test(rawNumber)) {
    return res.status(400).json({ error: 'Enter a valid 10–15 digit phone number with country code.' });
  }

  const sessionFolder = path.join(SESSIONS_DIR, rawNumber);
  try {
    if (fs.existsSync(sessionFolder)) {
      fs.rmSync(sessionFolder, { recursive: true, force: true });
    }
    fs.mkdirSync(sessionFolder, { recursive: true });

    const logger = pino({ level: 'silent' });
    const { state: authState, saveCreds } = await useMultiFileAuthState(sessionFolder);

    const sock = makeWASocket({
      auth: {
        creds: authState.creds,
        keys: makeCacheableSignalKeyStore(authState.keys, logger)
      },
      printQRInTerminal: false,
      logger,
      browser: Browsers.ubuntu('Chrome')
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect } = update;
      if (connection === 'open') {
        state.totalPaired += 1;
        state.dailyNew += 1;
        state.activeSessions.set(rawNumber, {
          number: rawNumber,
          status: 'Connected',
          connectedAt: new Date().toISOString()
        });
        addLog({ number: rawNumber, code: 'CONNECTED', status: 'Paired Successfully' });
        try {
          await sock.sendMessage(sock.user.id, {
            text: `*X DAIRY MILK MD*\n\nYour WhatsApp is now paired successfully!\nPowered by *SOUVIK*`
          });
        } catch (_) {}
      } else if (connection === 'close') {
        state.activeSessions.delete(rawNumber);
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        if (statusCode === 401) {
          addLog({ number: rawNumber, code: 'LOGGED_OUT', status: 'Session Closed' });
        }
      }
    });

    await delay(1800);
    if (!authState.creds.registered) {
      const code = await sock.requestPairingCode(rawNumber);
      const formattedCode = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      state.totalUsers += 1;
      addLog({ number: rawNumber, code: formattedCode, status: 'Code Generated' });
      return res.json({
        code: formattedCode,
        number: rawNumber,
        expiresIn: 60
      });
    } else {
      return res.status(400).json({ error: 'Number is already registered.' });
    }
  } catch (err) {
    console.error('Pairing error:', err);
    return res.status(500).json({ error: 'Could not generate pairing code. Try again shortly.' });
  }
});

// 4. Admin Overview Endpoint
app.get('/api/admin/overview', requireAdmin, (req, res) => {
  checkDailyReset();
  res.json({
    stats: {
      totalUsers: state.totalUsers,
      activeSessions: state.activeSessions.size,
      totalPaired: state.totalPaired,
      dailyNew: state.dailyNew,
      uptimeSeconds: Math.floor(process.uptime())
    },
    sessions: Array.from(state.activeSessions.values()),
    logs: state.logs
  });
});

// 5. Admin Disconnect Session
app.delete('/api/admin/session/:number', requireAdmin, (req, res) => {
  const num = String(req.params.number || '').replace(/\D/g, '');
  state.activeSessions.delete(num);
  const sessionFolder = path.join(SESSIONS_DIR, num);
  if (fs.existsSync(sessionFolder)) {
    fs.rmSync(sessionFolder, { recursive: true, force: true });
  }
  addLog({ number: num, code: 'ADMIN_DEL', status: 'Disconnected by Admin' });
  res.json({ ok: true });
});

// Fallback to index.html or admin.html
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`X DAIRY MILK MD Server running on port ${PORT}`);
});
