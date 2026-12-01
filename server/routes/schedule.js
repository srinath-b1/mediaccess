'use strict';
/**
 * Doctor schedules (time slots) and patient records.
 * A doctor with slots:manage:own can only touch slots whose doctor_id equals
 * their own doctor profile; slots:manage:all (owner) can manage any doctor.
 */
const { db, transaction } = require('../db');
const { HttpError } = require('../lib/http');
const { validate, rules, idParam, DATE, TIME } = require('../lib/validate');
const { nowLocal, addMinutes, todayLocal, addDays } = require('../lib/time');
const { authenticate, requirePermission, can } = require('../middleware/auth');
const { audit } = require('../services/audit');
const realtime = require('../services/realtime');

const q = {
  doctorExists: db.prepare('SELECT id FROM doctors WHERE id = ?'),
  slot: db.prepare('SELECT * FROM slots WHERE id = ?'),
  insertSlot: db.prepare('INSERT OR IGNORE INTO slots (doctor_id, start_at, end_at) VALUES (?, ?, ?)'),
  setStatus: db.prepare("UPDATE slots SET status = ? WHERE id = ? AND status != 'booked'"),
  deleteSlot: db.prepare("DELETE FROM slots WHERE id = ? AND status != 'booked'"),
  list: db.prepare(`SELECT s.id, s.doctor_id, s.start_at, s.end_at, s.status, a.id AS appointment_id, a.ref, p.name AS patient_name
    FROM slots s LEFT JOIN appointments a ON a.slot_id = s.id AND a.status != 'cancelled' LEFT JOIN users p ON p.id = a.patient_id
    WHERE s.doctor_id = ? AND s.start_at >= ? AND s.start_at < ? ORDER BY s.start_at`),
  overlap: db.prepare('SELECT COUNT(*) c FROM slots WHERE doctor_id = ? AND start_at < ? AND end_at > ?'),
  patients: db.prepare(`SELECT p.id, p.name, p.email, p.phone, COUNT(a.id) AS visits,
      SUM(a.status = 'completed') AS completed, MAX(s.start_at) AS last_visit, MIN(CASE WHEN s.start_at >= ? AND a.status='confirmed' THEN s.start_at END) AS next_visit
    FROM appointments a JOIN users p ON p.id = a.patient_id JOIN slots s ON s.id = a.slot_id
    WHERE (? IS NULL OR a.doctor_id = ?) GROUP BY p.id ORDER BY last_visit DESC`),
  history: db.prepare(`SELECT a.id, a.ref, a.status, a.reason, a.doctor_notes, s.start_at, du.name AS doctor_name, dep.name AS department
    FROM appointments a JOIN slots s ON s.id = a.slot_id JOIN doctors doc ON doc.id = a.doctor_id JOIN users du ON du.id = doc.user_id
    JOIN departments dep ON dep.id = doc.department_id
    WHERE a.patient_id = ? AND (? IS NULL OR a.doctor_id = ?) ORDER BY s.start_at DESC`),
  patient: db.prepare("SELECT u.id, u.name, u.email, u.phone, u.created_at FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ? AND r.name = 'patient'"),
  treated: db.prepare('SELECT COUNT(*) c FROM appointments WHERE patient_id = ? AND doctor_id = ?'),
};

/** Resolve which doctor the caller is acting on, enforcing ownership. */
function targetDoctor(user, requested) {
  if (requested && can(user, 'slots:manage:all')) {
    const id = idParam(requested);
    if (!q.doctorExists.get(id)) throw new HttpError(404, 'Doctor not found');
    return id;
  }
  if (can(user, 'slots:manage:own') && user.doctorId) {
    if (requested && Number(requested) !== user.doctorId) throw new HttpError(403, 'You can only manage your own schedule');
    return user.doctorId;
  }
  throw new HttpError(403, 'Select a doctor to manage');
}

function assertSlotAccess(user, slot) {
  if (!slot) throw new HttpError(404, 'Slot not found');
  if (can(user, 'slots:manage:all')) return;
  if (can(user, 'slots:manage:own') && slot.doctor_id === user.doctorId) return;
  throw new HttpError(404, 'Slot not found');
}

module.exports = function scheduleRoutes(router) {
  router.get('/api/slots', authenticate, requirePermission('slots:manage:own', 'slots:manage:all'), async (req, res) => {
    const doctorId = targetDoctor(req.user, req.query.doctor_id);
    const from = req.query.from && DATE.test(req.query.from) ? req.query.from : todayLocal();
    const to = req.query.to && DATE.test(req.query.to) ? req.query.to : addDays(from, 7);
    res.json(200, { doctor_id: doctorId, slots: q.list.all(doctorId, `${from}T00:00`, `${addDays(to, 1)}T00:00`) });
  });

  // Bulk-generate slots for one or more days between start and end with a fixed duration
  router.post('/api/slots/generate', authenticate, requirePermission('slots:manage:own', 'slots:manage:all'), async (req, res) => {
    const data = validate(req.body, {
      doctor_id: rules.int({ min: 1 }),
      date: rules.string({ required: true, pattern: DATE, message: 'must be YYYY-MM-DD' }),
      days: rules.int({ min: 1, max: 30, default: 1 }),
      start: rules.string({ required: true, pattern: TIME, message: 'must be HH:MM' }),
      end: rules.string({ required: true, pattern: TIME, message: 'must be HH:MM' }),
      duration: rules.int({ required: true, min: 5, max: 240 }),
      break_start: rules.string({ pattern: TIME, message: 'must be HH:MM' }),
      break_end: rules.string({ pattern: TIME, message: 'must be HH:MM' }),
      skip_sundays: rules.bool({ default: true }),
    });
    if (data.end <= data.start) throw new HttpError(422, 'End time must be after start time');
    const doctorId = targetDoctor(req.user, data.doctor_id);
    const now = nowLocal();
    let created = 0;
    let skipped = 0;
    transaction(() => {
      for (let d = 0; d < data.days; d++) {
        const day = addDays(data.date, d);
        const [y, m, dd] = day.split('-').map(Number);
        if (data.skip_sundays && new Date(y, m - 1, dd).getDay() === 0) continue;
        let cursor = `${day}T${data.start}`;
        const stop = `${day}T${data.end}`;
        while (addMinutes(cursor, data.duration) <= stop) {
          const end = addMinutes(cursor, data.duration);
          const inBreak = data.break_start && data.break_end && cursor < `${day}T${data.break_end}` && end > `${day}T${data.break_start}`;
          if (!inBreak && cursor > now && q.overlap.get(doctorId, end, cursor).c === 0) {
            created += q.insertSlot.run(doctorId, cursor, end).changes;
          } else skipped++;
          cursor = end;
        }
      }
    });
    audit(req, 'slots.generated', { entity: 'doctor', entityId: doctorId, meta: { ...data, created } });
    realtime.toPublic('slots:changed', { doctor_id: doctorId });
    res.json(201, { created, skipped });
  });

  router.patch('/api/slots/:id', authenticate, requirePermission('slots:manage:own', 'slots:manage:all'), async (req, res) => {
    const data = validate(req.body, { status: rules.enum(['available', 'blocked'], { required: true }) });
    const slot = q.slot.get(idParam(req.params.id));
    assertSlotAccess(req.user, slot);
    if (slot.status === 'booked') throw new HttpError(409, 'Booked slots cannot be changed - cancel the appointment first');
    q.setStatus.run(data.status, slot.id);
    audit(req, 'slot.updated', { entity: 'slot', entityId: slot.id, meta: { status: data.status } });
    realtime.toPublic('slot:updated', { ...slot, status: data.status });
    res.json(200, { ok: true });
  });

  router.delete('/api/slots/:id', authenticate, requirePermission('slots:manage:own', 'slots:manage:all'), async (req, res) => {
    const slot = q.slot.get(idParam(req.params.id));
    assertSlotAccess(req.user, slot);
    if (slot.status === 'booked') throw new HttpError(409, 'Booked slots cannot be deleted');
    const hasHistory = db.prepare('SELECT COUNT(*) c FROM appointments WHERE slot_id = ?').get(slot.id).c;
    if (hasHistory) q.setStatus.run('blocked', slot.id); else q.deleteSlot.run(slot.id);
    audit(req, 'slot.deleted', { entity: 'slot', entityId: slot.id });
    realtime.toPublic('slot:updated', { ...slot, status: 'deleted' });
    res.json(200, { ok: true });
  });

  // ---------- Patient records ----------
  router.get('/api/patients', authenticate, requirePermission('patients:read:all', 'patients:read:assigned'), async (req, res) => {
    const scopeDoctor = can(req.user, 'patients:read:all') ? null : req.user.doctorId;
    if (!can(req.user, 'patients:read:all') && !scopeDoctor) throw new HttpError(403, 'No patient access');
    res.json(200, { patients: q.patients.all(nowLocal(), scopeDoctor, scopeDoctor) });
  });

  router.get('/api/patients/:id', authenticate, requirePermission('patients:read:all', 'patients:read:assigned'), async (req, res) => {
    const id = idParam(req.params.id);
    const all = can(req.user, 'patients:read:all');
    if (!all && (!req.user.doctorId || q.treated.get(id, req.user.doctorId).c === 0)) {
      audit(req, 'patient.access_denied', { status: 'denied', entity: 'patient', entityId: id });
      throw new HttpError(404, 'Patient not found');
    }
    const patient = q.patient.get(id);
    if (!patient) throw new HttpError(404, 'Patient not found');
    const scope = all ? null : req.user.doctorId;
    audit(req, 'patient.record_viewed', { entity: 'patient', entityId: id });
    res.json(200, { patient, history: q.history.all(id, scope, scope) });
  });
};
