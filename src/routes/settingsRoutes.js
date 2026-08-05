'use strict';
const express = require('express');
const { dbProxy: db } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(requireAuth);

router.get('/', (req, res) => {
  const rows = db.all('SELECT key, value FROM settings');
  const settings = {};
  for (const row of rows) settings[row.key] = row.value;
  res.json(settings);
});

router.put('/', requireAdmin, (req, res) => {
  const allowed = ['ilon_host','ilon_port','poll_interval_ms','mqtt_broker','bridge_mode'];

  db.transaction(() => {
    for (const key of allowed) {
      if (req.body[key] !== undefined) {
        db.run('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, String(req.body[key])]);
      }
    }
  });

  const rows = db.all('SELECT key, value FROM settings');
  const settings = {};
  for (const row of rows) settings[row.key] = row.value;
  res.json(settings);
});

module.exports = router;
