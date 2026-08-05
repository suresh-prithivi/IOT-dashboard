'use strict';
require('dotenv').config();

const express    = require('express');
const http       = require('http');
const cors       = require('cors');
const { Server } = require('socket.io');
const { init: initDb } = require('./db');

async function startServer() {
  // ── Init database (async because sql.js is WASM) ─────────────────────────
  const db = await initDb();

  // ── Express ───────────────────────────────────────────────────────────────
  const app = express();
  app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173', credentials: true }));
  app.use(express.json());

  // Make db available to routes via app.locals
  app.locals.db = db;

  // ── Routes ─────────────────────────────────────────────────────────────────
  app.use('/auth',         require('./routes/authRoutes'));
  app.use('/api/channels', require('./routes/channelRoutes'));
  app.use('/api/readings', require('./routes/readingRoutes'));
  app.use('/api/users',    require('./routes/userRoutes'));
  app.use('/api/settings', require('./routes/settingsRoutes'));
  app.get('/health', (_req, res) => res.json({ status: 'ok', ts: Date.now() }));

  // ── Socket.IO ─────────────────────────────────────────────────────────────
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: process.env.CORS_ORIGIN || 'http://localhost:5173',
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });
  app.set('io', io);

  io.on('connection', (socket) => {
    console.log(`[WS] Client connected: ${socket.id}`);

    // Send latest readings immediately on new connection
    try {
      const latest = db.all(`
        SELECT r.channel_id, r.value, r.timestamp,
               c.name as channel_name, c.unit, c.icon, c.color,
               c.min_threshold, c.max_threshold
        FROM readings r
        JOIN channels c ON c.id = r.channel_id
        WHERE r.id IN (SELECT MAX(id) FROM readings GROUP BY channel_id)
      `);

      if (latest.length > 0) {
        socket.emit('sensor:reading', latest.map(r => ({
          ...r,
          alert: (r.min_threshold != null && r.value < r.min_threshold)
              || (r.max_threshold != null && r.value > r.max_threshold),
        })));
      }
    } catch (e) {
      console.error('[WS] Error sending initial readings:', e.message);
    }

    socket.on('disconnect', () => console.log(`[WS] Client disconnected: ${socket.id}`));
  });

  // ── Bridge ────────────────────────────────────────────────────────────────
  const row = db.get("SELECT value FROM settings WHERE key = 'bridge_mode'");
  const mode = (row ? row.value : null) || process.env.BRIDGE_MODE || 'mock';
  console.log(`[Bridge] Mode: ${mode}`);

  switch (mode) {
    case 'modbus': {
      const { startModbusBridge } = require('./bridge/ilonBridge');
      startModbusBridge(io, db);
      break;
    }
    case 'mqtt': {
      const { startMqttBridge } = require('./bridge/mqttBridge');
      startMqttBridge(io, db);
      break;
    }
    default: {
      const { startMockEmitter } = require('./mock/sensorEmitter');
      const interval = parseInt(process.env.ILON_POLL_INTERVAL_MS || '2000', 10);
      startMockEmitter(io, db, interval);
    }
  }

  // ── Listen ────────────────────────────────────────────────────────────────
  const PORT = parseInt(process.env.PORT || '4000', 10);
  httpServer.listen(PORT, () => {
    console.log(`\n🚀  IoT Dashboard backend → http://localhost:${PORT}`);
    console.log(`    Health: http://localhost:${PORT}/health`);
    console.log(`    Login:  POST http://localhost:${PORT}/auth/login`);
  });

  // ── Graceful shutdown ─────────────────────────────────────────────────────
  const shutdown = () => { db.close(); process.exit(0); };
  process.on('SIGINT',  shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
