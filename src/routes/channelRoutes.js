'use strict';
const express   = require('express');
const { v4: uuidv4 } = require('uuid');
const { dbProxy: db } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(requireAuth);

// GET /api/channels
router.get('/', (req, res) => {
  const channels = db.all('SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC');
  res.json(channels);
});

// GET /api/channels/:id
router.get('/:id', (req, res) => {
  const channel = db.get('SELECT * FROM channels WHERE id = ?', [req.params.id]);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });
  res.json(channel);
});

// POST /api/channels
router.post('/', requireAdmin, (req, res) => {
  const {
    name, unit = '', icon = '📡', color = '#6366f1',
    min_threshold = null, max_threshold = null,
    ilon_point = '', poll_interval_ms = 2000,
    visible = 1, sort_order,
  } = req.body;

  if (!name) return res.status(400).json({ error: 'name is required' });

  const maxRow = db.get('SELECT MAX(sort_order) as m FROM channels');
  const maxOrder = (maxRow && maxRow.m != null) ? maxRow.m : 0;
  const id = uuidv4();

  db.run(
    'INSERT INTO channels (id,name,unit,icon,color,min_threshold,max_threshold,ilon_point,poll_interval_ms,visible,sort_order) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [id, name, unit, icon, color, min_threshold, max_threshold, ilon_point, poll_interval_ms,
     visible ? 1 : 0, sort_order !== undefined ? sort_order : maxOrder + 1]
  );

  const channel = db.get('SELECT * FROM channels WHERE id = ?', [id]);
  res.status(201).json(channel);
});

// PUT /api/channels/:id
router.put('/:id', requireAdmin, (req, res) => {
  const existing = db.get('SELECT * FROM channels WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Channel not found' });

  const fields = [
    'name', 'unit', 'icon', 'color', 'min_threshold', 'max_threshold',
    'ilon_point', 'poll_interval_ms', 'visible', 'sort_order',
  ];

  const keys = [], vals = [];
  for (const f of fields) {
    if (req.body[f] !== undefined) { keys.push(f); vals.push(req.body[f]); }
  }
  if (keys.length === 0) return res.json(existing);

  db.run(
    `UPDATE channels SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`,
    [...vals, req.params.id]
  );

  res.json(db.get('SELECT * FROM channels WHERE id = ?', [req.params.id]));
});

// PATCH /api/channels/reorder
router.patch('/reorder', requireAdmin, (req, res) => {
  const { order } = req.body;
  if (!Array.isArray(order)) return res.status(400).json({ error: 'order must be an array' });

  db.transaction(() => {
    for (const item of order) {
      db.run('UPDATE channels SET sort_order = ? WHERE id = ?', [item.sort_order, item.id]);
    }
  });

  res.json({ ok: true });
});

// DELETE /api/channels/:id
router.delete('/:id', requireAdmin, (req, res) => {
  const existing = db.get('SELECT * FROM channels WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Channel not found' });
  db.run('DELETE FROM channels WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

module.exports = router;
