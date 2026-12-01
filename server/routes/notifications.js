'use strict';
const { db } = require('../db');
const { idParam } = require('../lib/validate');
const { authenticate } = require('../middleware/auth');

const q = {
  list: db.prepare('SELECT id, title, body, type, is_read, channels, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50'),
  unread: db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND is_read = 0'),
  read: db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?'), // user_id scoping = data access control
  readAll: db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?'),
};

module.exports = function notificationRoutes(router) {
  router.get('/api/notifications', authenticate, async (req, res) => {
    res.json(200, {
      notifications: q.list.all(req.user.id).map((n) => ({ ...n, channels: n.channels ? JSON.parse(n.channels) : null })),
      unread: q.unread.get(req.user.id).c,
    });
  });
  router.patch('/api/notifications/:id/read', authenticate, async (req, res) => {
    q.read.run(idParam(req.params.id), req.user.id);
    res.json(200, { ok: true });
  });
  router.post('/api/notifications/read-all', authenticate, async (req, res) => {
    q.readAll.run(req.user.id);
    res.json(200, { ok: true });
  });
};
