'use strict';
const express = require('express');
const { dbProxy: db } = require('../db');
const { requireAuth } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(requireAuth);

// GET /api/readings
router.get('/', (req, res) => {
  const { channel_id, from, to, limit = 500, page = 1, format = 'json' } = req.query;
  if (!channel_id) return res.status(400).json({ error: 'channel_id is required' });

  const now   = Math.floor(Date.now() / 1000);
  const fromTs = from ? parseInt(from, 10) : now - 3600;
  const toTs   = to   ? parseInt(to,   10) : now;
  const lim    = Math.min(parseInt(limit, 10) || 500, 5000);
  const offset = (Math.max(parseInt(page, 10) || 1, 1) - 1) * lim;

  const rows = db.all(
    `SELECT r.id, r.channel_id, r.value, r.timestamp,
            c.name as channel_name, c.unit
     FROM readings r
     JOIN channels c ON c.id = r.channel_id
     WHERE r.channel_id = ? AND r.timestamp >= ? AND r.timestamp <= ?
     ORDER BY r.timestamp DESC
     LIMIT ? OFFSET ?`,
    [channel_id, fromTs, toTs, lim, offset]
  );

  const totalRow = db.get(
    'SELECT COUNT(*) as c FROM readings WHERE channel_id = ? AND timestamp >= ? AND timestamp <= ?',
    [channel_id, fromTs, toTs]
  );

  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="readings_${channel_id}.csv"`);
    const header = 'id,channel_id,channel_name,value,unit,timestamp_unix,timestamp_iso\n';
    const lines  = rows.map(r =>
      `${r.id},${r.channel_id},${r.channel_name},${r.value},${r.unit},${r.timestamp},${new Date(r.timestamp * 1000).toISOString()}`
    );
    return res.send(header + lines.join('\n'));
  }

  return res.json({ data: rows.reverse(), total: totalRow ? totalRow.c : 0, page: parseInt(page) || 1, limit: lim });
});

// GET /api/readings/latest
router.get('/latest', (req, res) => {
  const latest = db.all(`
    SELECT r.channel_id, r.value, r.timestamp,
           c.name as channel_name, c.unit, c.icon, c.color, c.min_threshold, c.max_threshold
    FROM readings r
    JOIN channels c ON c.id = r.channel_id
    WHERE r.id IN (SELECT MAX(id) FROM readings GROUP BY channel_id)
  `);
  res.json(latest);
});

module.exports = router;
