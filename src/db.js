'use strict';
require('dotenv').config();
const fs   = require('fs');
const path = require('path');

const DB_PATH = path.resolve(process.env.DB_PATH || './iot_dashboard.db');

// sql.js is loaded synchronously via initSqlJs
let SQL = null;
let db  = null;

/**
 * Persist the in-memory database back to the file.
 * Called after every write operation.
 */
function persist() {
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

/**
 * Initialize the database synchronously.
 * sql.js requires a one-time async init, but we call this before the server
 * starts, so we block with a synchronous trick using child_process.execFileSync.
 *
 * Actually: initSqlJs returns a Promise, so we make our db.js export a
 * Promise (init()) that callers await before using `db`.
 */
async function init() {
  const initSqlJs = require('sql.js');

  SQL = await initSqlJs();

  // Load existing DB from file, or create fresh
  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  // Enable WAL-equivalent (sql.js doesn't support WAL in WASM)
  db.run('PRAGMA foreign_keys = ON;');

  createSchema();
  seedIfEmpty();

  console.log(`[DB] Database ready at ${DB_PATH}`);
  return dbProxy;
}

// ─── Schema ──────────────────────────────────────────────────────────────────
function createSchema() {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id          TEXT PRIMARY KEY,
      username    TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role        TEXT NOT NULL CHECK(role IN ('admin','viewer')),
      created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now'))
    );

    CREATE TABLE IF NOT EXISTS channels (
      id              TEXT PRIMARY KEY,
      name            TEXT NOT NULL,
      unit            TEXT NOT NULL DEFAULT '',
      icon            TEXT NOT NULL DEFAULT '📡',
      color           TEXT NOT NULL DEFAULT '#6366f1',
      min_threshold   REAL,
      max_threshold   REAL,
      ilon_point      TEXT NOT NULL DEFAULT '',
      poll_interval_ms INTEGER NOT NULL DEFAULT 2000,
      visible         INTEGER NOT NULL DEFAULT 1,
      sort_order      INTEGER NOT NULL DEFAULT 0,
      created_at      INTEGER NOT NULL DEFAULT (strftime('%s','now'))
    );

    CREATE TABLE IF NOT EXISTS readings (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id  TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      value       REAL NOT NULL,
      timestamp   INTEGER NOT NULL DEFAULT (strftime('%s','now'))
    );

    CREATE INDEX IF NOT EXISTS idx_readings_channel_ts
      ON readings(channel_id, timestamp DESC);

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  persist();
}

// ─── Seed ────────────────────────────────────────────────────────────────────
function seedIfEmpty() {
  const bcryptjs = require('bcryptjs');

  const userCount = dbProxy.get('SELECT COUNT(*) as c FROM users').c;
  if (userCount > 0) return;

  console.log('[DB] Seeding initial data…');

  const adminHash  = bcryptjs.hashSync('admin123', 10);
  const viewerHash = bcryptjs.hashSync('viewer123', 10);

  dbProxy.run(
    'INSERT INTO users (id, username, password_hash, role) VALUES (?,?,?,?)',
    ['user-admin-001', 'admin', adminHash, 'admin']
  );
  dbProxy.run(
    'INSERT INTO users (id, username, password_hash, role) VALUES (?,?,?,?)',
    ['user-viewer-001', 'viewer', viewerHash, 'viewer']
  );

  const channels = [
    { id: 'ch-temp-001',    name: 'Temperature', unit: '°C',  icon: '🌡️', color: '#f97316', min: 15,  max: 40,   point: 'NV1', order: 0 },
    { id: 'ch-hum-001',     name: 'Humidity',    unit: '%',   icon: '💧', color: '#3b82f6', min: 20,  max: 80,   point: 'NV2', order: 1 },
    { id: 'ch-press-001',   name: 'Pressure',    unit: 'hPa', icon: '🌀', color: '#8b5cf6', min: 950, max: 1050, point: 'NV3', order: 2 },
    { id: 'ch-voltage-001', name: 'Voltage',     unit: 'V',   icon: '⚡', color: '#10b981', min: 210, max: 240,  point: 'NV4', order: 3 },
  ];

  for (const ch of channels) {
    dbProxy.run(
      'INSERT INTO channels (id,name,unit,icon,color,min_threshold,max_threshold,ilon_point,sort_order) VALUES (?,?,?,?,?,?,?,?,?)',
      [ch.id, ch.name, ch.unit, ch.icon, ch.color, ch.min, ch.max, ch.point, ch.order]
    );
  }

  const settingRows = [
    ['ilon_host',        '192.168.1.100'],
    ['ilon_port',        '502'],
    ['poll_interval_ms', '2000'],
    ['mqtt_broker',      'mqtt://localhost:1883'],
    ['bridge_mode',      process.env.BRIDGE_MODE || 'mock'],
  ];
  for (const [key, value] of settingRows) {
    db.run('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)', [key, value]);
  }

  persist();
  console.log('[DB] Seed complete — 2 users, 4 channels');
}

// ─── Synchronous-style API wrapper ───────────────────────────────────────────
// sql.js has a different API from better-sqlite3, so we create a thin wrapper
// that mimics the synchronous better-sqlite3 interface used throughout the app.

const dbProxy = {
  /**
   * Execute a query that returns multiple rows.
   * Returns an array of plain objects.
   */
  all(sql, params = []) {
    try {
      const stmt = db.prepare(sql);
      stmt.bind(params);
      const rows = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
      stmt.free();
      return rows;
    } catch (e) {
      console.error('[DB] all() error:', e.message, '\nSQL:', sql);
      throw e;
    }
  },

  /**
   * Execute a query that returns a single row.
   * Returns a plain object, or undefined if not found.
   */
  get(sql, params = []) {
    try {
      const stmt = db.prepare(sql);
      stmt.bind(params);
      const row = stmt.step() ? stmt.getAsObject() : undefined;
      stmt.free();
      return row;
    } catch (e) {
      console.error('[DB] get() error:', e.message, '\nSQL:', sql);
      throw e;
    }
  },

  /**
   * Execute a write statement (INSERT/UPDATE/DELETE/CREATE).
   * Automatically persists the DB to disk.
   */
  run(sql, params = []) {
    try {
      db.run(sql, params);
      persist();
    } catch (e) {
      console.error('[DB] run() error:', e.message, '\nSQL:', sql);
      throw e;
    }
  },

  /**
   * Execute multiple statements in a transaction.
   * @param {Function} fn — called with no args; should call dbProxy.run() inside
   */
  transaction(fn) {
    db.run('BEGIN');
    try {
      fn();
      db.run('COMMIT');
      persist();
    } catch (e) {
      db.run('ROLLBACK');
      throw e;
    }
  },

  close() {
    persist();
    db.close();
  },
};

module.exports = { init, dbProxy };
