'use strict';

/**
 * i.LON SmartServer Bridge — Modbus TCP mode.
 *
 * Reads configured Modbus register(s) from the i.LON SmartServer on a
 * configurable poll interval and publishes each reading through Socket.IO
 * + persists to SQLite.
 *
 * Activate by setting BRIDGE_MODE=modbus in .env (or in the DB settings table).
 *
 * Channel configuration:
 *   - ilon_point field is expected to be the Modbus register address (decimal).
 *     e.g. "40001" for holding register 1.
 *
 * Reference: jsmodbus npm package (https://github.com/Cloud-Automation/node-modbus)
 */

const net = require('net');
const db  = require('../db');

let activeClient = null;
let pollTimer    = null;

/**
 * Parse the ilon_point field as a Modbus register address.
 * Supports: "40001" → holding register 1 (0-based: 0)
 */
function parseRegister(ilon_point) {
  const addr = parseInt(ilon_point, 10);
  if (isNaN(addr)) return null;
  // Modbus 4xxxx = holding registers; strip leading '4' group
  if (addr >= 40001) return addr - 40001;
  if (addr >= 30001) return addr - 30001; // input registers
  return addr;
}

function startModbridgeBridge(io) {
  const settings = {};
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    settings[row.key] = row.value;
  }

  const host     = settings.ilon_host      || process.env.ILON_MODBUS_HOST || '192.168.1.100';
  const port     = parseInt(settings.ilon_port || process.env.ILON_MODBUS_PORT || '502', 10);
  const interval = parseInt(settings.poll_interval_ms || process.env.ILON_POLL_INTERVAL_MS || '2000', 10);

  console.log(`[Bridge/Modbus] Connecting to ${host}:${port} — poll every ${interval}ms`);

  let jsmodbus;
  try {
    jsmodbus = require('jsmodbus');
  } catch {
    console.error('[Bridge/Modbus] jsmodbus not installed — run: npm install jsmodbus');
    return;
  }

  const socket = new net.Socket();
  activeClient = new jsmodbus.client.TCP(socket, 1);

  socket.connect({ host, port });

  socket.on('connect', () => {
    console.log(`[Bridge/Modbus] Connected to i.LON at ${host}:${port}`);
    io.emit('bridge:status', { mode: 'modbus', connected: true });
    startPolling(io, activeClient, interval);
  });

  socket.on('error', (err) => {
    console.error('[Bridge/Modbus] Connection error:', err.message);
    io.emit('bridge:status', { mode: 'modbus', connected: false, error: err.message });
  });

  socket.on('close', () => {
    console.warn('[Bridge/Modbus] Connection closed — will retry in 5s');
    io.emit('bridge:status', { mode: 'modbus', connected: false });
    clearInterval(pollTimer);
    setTimeout(() => startModbridgeBridge(io), 5000);
  });
}

async function startPolling(io, client, interval) {
  const insertReading = db.prepare(
    'INSERT INTO readings (channel_id, value, timestamp) VALUES (?, ?, ?)'
  );

  pollTimer = setInterval(async () => {
    const channels = db.prepare(
      "SELECT id, name, unit, color, icon, min_threshold, max_threshold, ilon_point FROM channels WHERE visible = 1 AND ilon_point != ''"
    ).all();

    const timestamp = Math.floor(Date.now() / 1000);
    const readings  = [];

    for (const ch of channels) {
      const reg = parseRegister(ch.ilon_point);
      if (reg === null) continue;

      try {
        const resp = await client.readHoldingRegisters(reg, 1);
        // i.LON typically encodes a scaled integer; adjust scale factor as needed
        const rawValue = resp.response.body.values[0];
        const value    = rawValue / 10; // default: divide by 10 for 1-decimal precision

        insertReading.run(ch.id, value, timestamp);

        readings.push({
          channel_id:    ch.id,
          channel_name:  ch.name,
          unit:          ch.unit,
          color:         ch.color,
          icon:          ch.icon,
          value,
          timestamp,
          min_threshold: ch.min_threshold,
          max_threshold: ch.max_threshold,
          alert: (ch.min_threshold !== null && value < ch.min_threshold)
              || (ch.max_threshold !== null && value > ch.max_threshold),
        });
      } catch (err) {
        console.error(`[Bridge/Modbus] Error reading channel ${ch.name} (reg ${reg}):`, err.message);
      }
    }

    if (readings.length > 0) {
      io.emit('sensor:reading', readings);
    }
  }, interval);
}

function stopModbusBridge() {
  clearInterval(pollTimer);
  if (activeClient) {
    try { activeClient.socket.destroy(); } catch {}
  }
}

module.exports = { startModbusBridge: startModbridgeBridge, stopModbusBridge };
