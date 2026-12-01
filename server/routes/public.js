'use strict';
/** Public, unauthenticated catalogue + real-time streams. Exposes no personal data. */
const config = require('../config');
const { db } = require('../db');
const { HttpError } = require('../lib/http');
const { idParam, DATE } = require('../lib/validate');
const { nowLocal, todayLocal, addDays } = require('../lib/time');
const realtime = require('../services/realtime');

const q = {
  departments: db.prepare(`SELECT d.id, d.name, d.description, d.icon, d.color,
      (SELECT COUNT(*) FROM doctors doc JOIN users u ON u.id = doc.user_id WHERE doc.department_id = d.id AND u.is_active = 1) AS doctor_count
    FROM departments d WHERE d.is_active = 1 ORDER BY d.name`),
  doctors: db.prepare(`SELECT doc.id, u.name, doc.department_id, dep.name AS department, dep.color, doc.specialization,
      doc.qualification, doc.experience_years, doc.fee, doc.bio, doc.room,
      (SELECT COUNT(*) FROM slots s WHERE s.doctor_id = doc.id AND s.status = 'available' AND s.start_at > ?) AS open_slots,
      (SELECT MIN(s.start_at) FROM slots s WHERE s.doctor_id = doc.id AND s.status = 'available' AND s.start_at > ?) AS next_available
    FROM doctors doc JOIN users u ON u.id = doc.user_id JOIN departments dep ON dep.id = doc.department_id
    WHERE u.is_active = 1 AND dep.is_active = 1 AND (? IS NULL OR doc.department_id = ?)
    ORDER BY dep.name, u.name`),
  doctor: db.prepare(`SELECT doc.id FROM doctors doc JOIN users u ON u.id = doc.user_id WHERE doc.id = ? AND u.is_active = 1`),
  slots: db.prepare(`SELECT id, start_at, end_at, status FROM slots
    WHERE doctor_id = ? AND start_at >= ? AND start_at < ? AND status != 'blocked' ORDER BY start_at`),
  slotDays: db.prepare(`SELECT substr(start_at,1,10) AS date, SUM(status='available') AS available, COUNT(*) AS total
    FROM slots WHERE doctor_id = ? AND start_at > ? AND status != 'blocked' GROUP BY 1 ORDER BY 1 LIMIT 21`),
  counts: db.prepare(`SELECT (SELECT COUNT(*) FROM departments WHERE is_active=1) departments,
      (SELECT COUNT(*) FROM doctors doc JOIN users u ON u.id=doc.user_id WHERE u.is_active=1) doctors,
      (SELECT COUNT(*) FROM slots WHERE status='available' AND start_at > ?) open_slots`),
};

module.exports = function publicRoutes(router) {
  router.get('/api/health', async (req, res) => res.json(200, { status: 'ok', uptime: process.uptime(), time: new Date().toISOString() }));

  router.get('/api/public/info', async (req, res) => {
    res.json(200, { hospitalName: config.hospitalName, ...q.counts.get(nowLocal()) });
  });

  router.get('/api/public/departments', async (req, res) => res.json(200, { departments: q.departments.all() }));

  router.get('/api/public/doctors', async (req, res) => {
    const dep = req.query.department_id ? idParam(req.query.department_id) : null;
    const now = nowLocal();
    res.json(200, { doctors: q.doctors.all(now, now, dep, dep) });
  });

  router.get('/api/public/doctors/:id/slots', async (req, res) => {
    const id = idParam(req.params.id);
    if (!q.doctor.get(id)) throw new HttpError(404, 'Doctor not found');
    const date = req.query.date || todayLocal();
    if (!DATE.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    const now = nowLocal();
    const from = date === todayLocal() ? now : `${date}T00:00`;
    const slots = q.slots.all(id, from, `${addDays(date, 1)}T00:00`);
    res.json(200, { date, slots, days: q.slotDays.all(id, now) });
  });

  // Anonymous live feed: slot availability changes (no personal data is ever sent here)
  router.get('/api/realtime/public', async (req, res) => realtime.connect(req, res, null));

  // Authenticated live feed (ticket from POST /api/realtime/ticket)
  router.get('/api/realtime/stream', async (req, res) => {
    const user = realtime.redeemTicket(String(req.query.ticket || ''));
    if (!user) throw new HttpError(401, 'Invalid or expired realtime ticket');
    realtime.connect(req, res, user);
  });
};
