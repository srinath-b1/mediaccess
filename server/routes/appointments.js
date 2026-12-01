'use strict';
/**
 * Booking & appointment records.
 * Data Access Control: every query is scoped by the caller's effective permissions:
 *   appointments:read:all       -> whole hospital (owner)
 *   appointments:read:assigned  -> only rows where doctor_id = caller's doctor profile
 *   appointments:read:own       -> only rows where patient_id = caller
 * Row-level checks are enforced in SQL (not in the UI), so a forged request can
 * never return another user's records.
 */
const { db, transaction } = require('../db');
const { HttpError } = require('../lib/http');
const { validate, rules, idParam, DATE } = require('../lib/validate');
const { bookingRef } = require('../lib/crypto');
const { nowLocal, pretty } = require('../lib/time');
const { authenticate, requirePermission, can } = require('../middleware/auth');
const { audit } = require('../services/audit');
const { notify } = require('../services/notify');
const realtime = require('../services/realtime');

const BASE_SELECT = `
  SELECT a.id, a.ref, a.status, a.reason, a.doctor_notes, a.created_at, a.updated_at,
         s.id AS slot_id, s.start_at, s.end_at,
         doc.id AS doctor_id, du.name AS doctor_name, doc.specialization, doc.room, doc.fee,
         dep.id AS department_id, dep.name AS department, dep.color AS department_color,
         p.id AS patient_id, p.name AS patient_name, p.email AS patient_email, p.phone AS patient_phone
  FROM appointments a
  JOIN slots s ON s.id = a.slot_id
  JOIN doctors doc ON doc.id = a.doctor_id
  JOIN users du ON du.id = doc.user_id
  JOIN departments dep ON dep.id = doc.department_id
  JOIN users p ON p.id = a.patient_id`;

const q = {
  slotForUpdate: db.prepare(`SELECT s.*, du.id AS doctor_user_id, du.name AS doctor_name, dep.name AS department, doc.room, du.is_active AS doctor_active
    FROM slots s JOIN doctors doc ON doc.id = s.doctor_id JOIN users du ON du.id = doc.user_id JOIN departments dep ON dep.id = doc.department_id
    WHERE s.id = ?`),
  claimSlot: db.prepare("UPDATE slots SET status = 'booked' WHERE id = ? AND status = 'available'"),
  releaseSlot: db.prepare("UPDATE slots SET status = 'available' WHERE id = ? AND status = 'booked'"),
  insertAppt: db.prepare('INSERT INTO appointments (ref, slot_id, doctor_id, patient_id, reason) VALUES (?, ?, ?, ?, ?)'),
  byId: db.prepare(`${BASE_SELECT} WHERE a.id = ?`),
  sameDayClash: db.prepare(`SELECT COUNT(*) c FROM appointments a JOIN slots s ON s.id = a.slot_id
    WHERE a.patient_id = ? AND a.status = 'confirmed' AND s.start_at < ? AND s.end_at > ?`),
  updateStatus: db.prepare("UPDATE appointments SET status = ?, doctor_notes = COALESCE(?, doctor_notes), updated_at = datetime('now') WHERE id = ?"),
  doctorUser: db.prepare('SELECT user_id FROM doctors WHERE id = ?'),
};

/** Builds the WHERE clause that limits rows to what the caller may see. */
function scopeFor(user) {
  if (can(user, 'appointments:read:all')) return { sql: '1 = 1', args: [] };
  const parts = [];
  const args = [];
  if (can(user, 'appointments:read:assigned') && user.doctorId) { parts.push('a.doctor_id = ?'); args.push(user.doctorId); }
  if (can(user, 'appointments:read:own')) { parts.push('a.patient_id = ?'); args.push(user.id); }
  if (!parts.length) return null;
  return { sql: `(${parts.join(' OR ')})`, args };
}

function loadVisible(user, id) {
  const appt = q.byId.get(id);
  if (!appt) throw new HttpError(404, 'Appointment not found');
  const visible = can(user, 'appointments:read:all')
    || (can(user, 'appointments:read:assigned') && user.doctorId === appt.doctor_id)
    || (can(user, 'appointments:read:own') && user.id === appt.patient_id);
  if (!visible) throw new HttpError(404, 'Appointment not found'); // 404, not 403: don't leak existence
  return appt;
}

function broadcastSlot(slotId) {
  const s = db.prepare('SELECT id, doctor_id, start_at, end_at, status FROM slots WHERE id = ?').get(slotId);
  if (s) realtime.toPublic('slot:updated', s);
}

function broadcastAppointment(appt, event) {
  const payload = { id: appt.id, ref: appt.ref, status: appt.status, doctor_id: appt.doctor_id, patient_id: appt.patient_id };
  realtime.toUser(appt.patient_id, event, payload);
  const du = q.doctorUser.get(appt.doctor_id);
  if (du) realtime.toUser(du.user_id, event, payload);
  realtime.toPermission('appointments:read:all', event, payload);
  realtime.toPermission('stats:read', 'stats:changed', { reason: event });
}

module.exports = function appointmentRoutes(router) {
  // ---------- Book a slot ----------
  router.post('/api/appointments', authenticate, requirePermission('appointments:book'), async (req, res) => {
    const data = validate(req.body, {
      slot_id: rules.int({ required: true, min: 1 }),
      reason: rules.string({ max: 500 }),
    });
    const result = transaction(() => {
      const slot = q.slotForUpdate.get(data.slot_id);
      if (!slot || !slot.doctor_active) throw new HttpError(404, 'Slot not found');
      if (slot.start_at <= nowLocal()) throw new HttpError(409, 'This time slot has already passed');
      if (slot.doctor_user_id === req.user.id) throw new HttpError(409, 'You cannot book your own slot');
      if (q.sameDayClash.get(req.user.id, slot.end_at, slot.start_at).c > 0) {
        throw new HttpError(409, 'You already have another appointment at this time');
      }
      // Atomic claim: only succeeds if the slot is still available -> no double booking
      const claimed = q.claimSlot.run(slot.id);
      if (claimed.changes !== 1) throw new HttpError(409, 'Sorry, this slot was just booked by someone else');
      const ref = bookingRef();
      const r = q.insertAppt.run(ref, slot.id, slot.doctor_id, req.user.id, data.reason || null);
      return { id: Number(r.lastInsertRowid), slot };
    });

    const appt = q.byId.get(result.id);
    audit(req, 'appointment.booked', { entity: 'appointment', entityId: appt.id, meta: { ref: appt.ref, slot: appt.start_at, doctor: appt.doctor_name } });

    const when = pretty(appt.start_at);
    const lines = [['Booking ref', appt.ref], ['Doctor', appt.doctor_name], ['Department', appt.department], ['When', when], ['Room', appt.room || '-']];
    notify(req.user.id, {
      title: 'Appointment confirmed',
      body: `Your appointment with ${appt.doctor_name} (${appt.department}) on ${when} is confirmed. Ref ${appt.ref}.`,
      type: 'success',
      emailLines: lines,
    });
    notify(result.slot.doctor_user_id, {
      title: 'New patient booking',
      body: `${appt.patient_name} booked ${when}. Reason: ${appt.reason || 'not specified'}. Ref ${appt.ref}.`,
      type: 'info',
      emailLines: [['Patient', appt.patient_name], ['Phone', appt.patient_phone || '-'], ['When', when], ['Reason', appt.reason || '-'], ['Booking ref', appt.ref]],
    });
    broadcastSlot(appt.slot_id);
    broadcastAppointment(appt, 'appointment:created');
    res.json(201, { appointment: appt });
  });

  // ---------- List (scoped) ----------
  router.get('/api/appointments', authenticate,
    requirePermission('appointments:read:all', 'appointments:read:assigned', 'appointments:read:own'),
    async (req, res) => {
      const scope = scopeFor(req.user);
      if (!scope) throw new HttpError(403, 'No access to appointments');
      const where = [scope.sql];
      const args = [...scope.args];
      const { status, date, q: search, when, doctor_id: doctorId } = req.query;
      if (status) {
        if (!['confirmed', 'completed', 'cancelled', 'no_show'].includes(status)) throw new HttpError(400, 'Bad status');
        where.push('a.status = ?'); args.push(status);
      }
      if (date) {
        if (!DATE.test(date)) throw new HttpError(400, 'Bad date');
        where.push('substr(s.start_at,1,10) = ?'); args.push(date);
      }
      if (when === 'upcoming') { where.push('s.start_at >= ?'); args.push(nowLocal()); }
      if (when === 'past') { where.push('s.start_at < ?'); args.push(nowLocal()); }
      if (doctorId) { where.push('a.doctor_id = ?'); args.push(idParam(doctorId)); }
      if (search) {
        const like = `%${String(search).slice(0, 60)}%`;
        where.push('(p.name LIKE ? OR du.name LIKE ? OR a.ref LIKE ? OR dep.name LIKE ?)');
        args.push(like, like, like, like);
      }
      const limit = Math.min(Number(req.query.limit) || 200, 500);
      const order = when === 'upcoming' ? 'ASC' : 'DESC';
      const rows = db.prepare(`${BASE_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.start_at ${order} LIMIT ${limit}`).all(...args);
      // Patients never need other patients' contact info; doctors/owners see their scoped rows only.
      res.json(200, { appointments: rows });
    });

  router.get('/api/appointments/:id', authenticate, async (req, res) => {
    res.json(200, { appointment: loadVisible(req.user, idParam(req.params.id)) });
  });

  // ---------- Cancel ----------
  router.patch('/api/appointments/:id/cancel', authenticate,
    requirePermission('appointments:cancel:own', 'appointments:manage:all', 'appointments:update:assigned'),
    async (req, res) => {
      const appt = loadVisible(req.user, idParam(req.params.id));
      const isOwner = can(req.user, 'appointments:manage:all');
      const isPatient = appt.patient_id === req.user.id && can(req.user, 'appointments:cancel:own');
      const isDoctor = appt.doctor_id === req.user.doctorId && can(req.user, 'appointments:update:assigned');
      if (!isOwner && !isPatient && !isDoctor) throw new HttpError(403, 'You cannot cancel this appointment');
      if (appt.status !== 'confirmed') throw new HttpError(409, `Appointment is already ${appt.status}`);
      if (isPatient && !isOwner && appt.start_at <= nowLocal()) throw new HttpError(409, 'Past appointments cannot be cancelled');
      transaction(() => {
        q.updateStatus.run('cancelled', null, appt.id);
        q.releaseSlot.run(appt.slot_id);
      });
      const updated = q.byId.get(appt.id);
      audit(req, 'appointment.cancelled', { entity: 'appointment', entityId: appt.id, meta: { ref: appt.ref, by: req.user.role } });
      const when = pretty(appt.start_at);
      notify(appt.patient_id, { title: 'Appointment cancelled', body: `Booking ${appt.ref} with ${appt.doctor_name} on ${when} was cancelled.`, type: 'warning' });
      const du = q.doctorUser.get(appt.doctor_id);
      if (du && du.user_id !== req.user.id) {
        notify(du.user_id, { title: 'Booking cancelled', body: `${appt.patient_name}'s booking ${appt.ref} on ${when} was cancelled. The slot is open again.`, type: 'warning' });
      }
      broadcastSlot(appt.slot_id);
      broadcastAppointment(updated, 'appointment:updated');
      res.json(200, { appointment: updated });
    });

  // ---------- Doctor / owner updates status & clinical notes ----------
  router.patch('/api/appointments/:id', authenticate,
    requirePermission('appointments:update:assigned', 'appointments:manage:all'),
    async (req, res) => {
      const data = validate(req.body, {
        status: rules.enum(['confirmed', 'completed', 'no_show']),
        doctor_notes: rules.string({ max: 2000 }),
      });
      const appt = loadVisible(req.user, idParam(req.params.id));
      const allowed = can(req.user, 'appointments:manage:all')
        || (can(req.user, 'appointments:update:assigned') && appt.doctor_id === req.user.doctorId);
      if (!allowed) throw new HttpError(403, 'You can only update your own patients\' appointments');
      if (appt.status === 'cancelled') throw new HttpError(409, 'Cancelled appointments cannot be changed');
      q.updateStatus.run(data.status || appt.status, data.doctor_notes ?? null, appt.id);
      const updated = q.byId.get(appt.id);
      audit(req, 'appointment.updated', { entity: 'appointment', entityId: appt.id, meta: { status: updated.status, notes_changed: data.doctor_notes !== undefined } });
      if (data.status === 'completed') {
        notify(appt.patient_id, { title: 'Visit completed', body: `Your visit with ${appt.doctor_name} (${appt.ref}) is marked completed. Get well soon!`, type: 'success' });
      }
      broadcastAppointment(updated, 'appointment:updated');
      res.json(200, { appointment: updated });
    });
};

module.exports.broadcastSlot = broadcastSlot;
