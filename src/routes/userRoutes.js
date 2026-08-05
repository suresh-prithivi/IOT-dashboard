'use strict';
const express  = require('express');
const { v4: uuidv4 } = require('uuid');
const bcryptjs = require('bcryptjs');
const { dbProxy: db } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(requireAuth, requireAdmin);

const safe = u => ({ id: u.id, username: u.username, role: u.role, created_at: u.created_at });

// GET /api/users
router.get('/', (req, res) => {
  res.json(db.all('SELECT id,username,role,created_at FROM users ORDER BY created_at ASC').map(safe));
});

// POST /api/users
router.post('/', (req, res) => {
  const { username, password, role = 'viewer' } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  if (!['admin', 'viewer'].includes(role)) return res.status(400).json({ error: 'role must be admin or viewer' });

  if (db.get('SELECT id FROM users WHERE username = ?', [username])) {
    return res.status(409).json({ error: 'Username already exists' });
  }

  const id   = uuidv4();
  const hash = bcryptjs.hashSync(password, 10);
  db.run('INSERT INTO users (id,username,password_hash,role) VALUES (?,?,?,?)', [id, username, hash, role]);
  res.status(201).json(safe(db.get('SELECT id,username,role,created_at FROM users WHERE id = ?', [id])));
});

// PUT /api/users/:id
router.put('/:id', (req, res) => {
  const user = db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const { username, password, role } = req.body;
  const keys = [], vals = [];
  if (username) { keys.push('username'); vals.push(username); }
  if (role && ['admin','viewer'].includes(role)) { keys.push('role'); vals.push(role); }
  if (password) { keys.push('password_hash'); vals.push(bcryptjs.hashSync(password, 10)); }
  if (keys.length === 0) return res.json(safe(user));

  db.run(`UPDATE users SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, [...vals, req.params.id]);
  res.json(safe(db.get('SELECT id,username,role,created_at FROM users WHERE id = ?', [req.params.id])));
});

// DELETE /api/users/:id
router.delete('/:id', (req, res) => {
  const user   = db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const admins = db.get("SELECT COUNT(*) as c FROM users WHERE role = 'admin'");
  if (user.role === 'admin' && admins.c <= 1) {
    return res.status(400).json({ error: 'Cannot delete the last admin account' });
  }
  db.run('DELETE FROM users WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

module.exports = router;
