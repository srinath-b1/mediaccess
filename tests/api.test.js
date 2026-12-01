'use strict';
/**
 * End-to-end API tests (node:test, no dependencies).
 * Run: npm test
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mediaccess-test-'));
process.env.DB_FILE = path.join(tmp, 'test.db');
process.env.LOG_DIR = path.join(tmp, 'logs');
process.env.JWT_SECRET = 'test-secret-'.padEnd(48, 'x');
process.env.SEED_DEMO = 'true';
process.env.AUTH_RATE_LIMIT_MAX = '1000';
process.env.RATE_LIMIT_MAX = '10000';

const { server } = require('../server/index.js');
const { db } = require('../server/db');
let base;

before(() => new Promise((r) => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(() => { server.close(); setTimeout(() => process.exit(0), 100).unref(); });

async function call(method, url, { token, body, headers = {} } = {}) {
  const h = { ...headers };
  if (body) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch { /* non-json */ }
  return { status: res.status, data, headers: res.headers };
}
const login = async (email, password) => (await call('POST', '/api/auth/login', { body: { email, password } })).data;

async function freeSlot(doctorId = 1) {
  const now = new Date();
  for (let i = 1; i < 8; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const { data } = await call('GET', `/api/public/doctors/${doctorId}/slots?date=${date}`);
    const s = data.slots.find((x) => x.status === 'available');
    if (s) return s;
  }
  throw new Error('no free slot');
}

test('health + security headers', async () => {
  const r = await call('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('authentication: each role signs in and receives its permissions', async () => {
  const owner = await login('owner@mediaccess.local', 'Owner@12345');
  const doctor = await login('ananya.rao@mediaccess.local', 'Doctor@123');
  const patient = await login('patient@mediaccess.local', 'Patient@123');
  assert.equal(owner.user.role, 'owner');
  assert.ok(owner.user.permissions.includes('permissions:manage'));
  assert.equal(doctor.user.role, 'doctor');
  assert.ok(doctor.user.permissions.includes('appointments:read:assigned'));
  assert.equal(patient.user.role, 'patient');
  assert.deepEqual(patient.user.permissions, ['appointments:book', 'appointments:cancel:own', 'appointments:read:own']);
});

test('authentication: bad credentials, missing / forged tokens are rejected', async () => {
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'patient@mediaccess.local', password: 'nope' } })).status, 401);
  assert.equal((await call('GET', '/api/auth/me')).status, 401);
  const forged = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIiwidHlwIjoiYWNjZXNzIn0.';
  assert.equal((await call('GET', '/api/auth/me', { token: forged })).status, 401);
});

test('input validation returns 422 with field errors', async () => {
  const r = await call('POST', '/api/auth/register', { body: { name: 'A', email: 'bad', password: 'weak' } });
  assert.equal(r.status, 422);
  assert.ok(r.data.details.email && r.data.details.password && r.data.details.name);
});

test('RBAC: patient and doctor cannot reach owner APIs', async () => {
  const patient = await login('patient@mediaccess.local', 'Patient@123');
  const doctor = await login('ananya.rao@mediaccess.local', 'Doctor@123');
  for (const t of [patient.accessToken, doctor.accessToken]) {
    assert.equal((await call('GET', '/api/admin/stats', { token: t })).status, 403);
    assert.equal((await call('GET', '/api/admin/audit', { token: t })).status, 403);
    assert.equal((await call('PUT', '/api/admin/roles/patient/permissions', { token: t, body: { permissions: [] } })).status, 403);
  }
  assert.equal((await call('POST', '/api/slots/generate', { token: patient.accessToken, body: { date: '2030-01-01', start: '09:00', end: '10:00', duration: 30 } })).status, 403);
});

test('booking: register, book, double-booking prevented under concurrency, notifications sent', async () => {
  const a = (await call('POST', '/api/auth/register', { body: { name: 'Test One', email: 'one@test.dev', password: 'Strong@123' } })).data;
  const b = (await call('POST', '/api/auth/register', { body: { name: 'Test Two', email: 'two@test.dev', password: 'Strong@123' } })).data;
  const slot = await freeSlot(2);
  const [r1, r2] = await Promise.all([
    call('POST', '/api/appointments', { token: a.accessToken, body: { slot_id: slot.id, reason: 'race' } }),
    call('POST', '/api/appointments', { token: b.accessToken, body: { slot_id: slot.id, reason: 'race' } }),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [201, 409]);
  const winner = r1.status === 201 ? r1 : r2;
  await new Promise((r) => setTimeout(r, 50));
  const notes = db.prepare('SELECT COUNT(*) c FROM notifications WHERE title IN (?, ?)').get('Appointment confirmed', 'New patient booking').c;
  assert.ok(notes >= 2);
  // the loser cannot see the winner's appointment (row-level access control => 404)
  const loser = r1.status === 201 ? b : a;
  assert.equal((await call('GET', `/api/appointments/${winner.data.appointment.id}`, { token: loser.accessToken })).status, 404);
});

test('data access control: doctor sees only own appointments, patient only own', async () => {
  const doctor = await login('ananya.rao@mediaccess.local', 'Doctor@123');
  const { data } = await call('GET', '/api/appointments', { token: doctor.accessToken });
  assert.ok(data.appointments.length > 0);
  assert.ok(data.appointments.every((x) => x.doctor_id === doctor.user.doctorId));
  const patient = await login('patient@mediaccess.local', 'Patient@123');
  const mine = (await call('GET', '/api/appointments', { token: patient.accessToken })).data.appointments;
  assert.ok(mine.every((x) => x.patient_id === patient.user.id));
  // doctor cannot manage another doctor's slot
  const other = db.prepare('SELECT id FROM slots WHERE doctor_id != ? AND status = ? LIMIT 1').get(doctor.user.doctorId, 'available');
  assert.equal((await call('DELETE', `/api/slots/${other.id}`, { token: doctor.accessToken })).status, 404);
});

test('permission management: owner revokes a role permission and it applies immediately', async () => {
  const owner = await login('owner@mediaccess.local', 'Owner@12345');
  const patient = await login('patient@mediaccess.local', 'Patient@123');
  let r = await call('PUT', '/api/admin/roles/patient/permissions', { token: owner.accessToken, body: { permissions: ['appointments:read:own'] } });
  assert.equal(r.status, 200);
  const slot = await freeSlot(3);
  r = await call('POST', '/api/appointments', { token: patient.accessToken, body: { slot_id: slot.id } });
  assert.equal(r.status, 403);
  await call('PUT', '/api/admin/roles/patient/permissions', { token: owner.accessToken, body: { permissions: ['appointments:book', 'appointments:read:own', 'appointments:cancel:own'] } });
  // owner can never strip its own protected permissions
  r = await call('PUT', '/api/admin/roles/owner/permissions', { token: owner.accessToken, body: { permissions: [] } });
  assert.ok(r.data.permissions.includes('permissions:manage'));
});

test('deactivating a user revokes the live session', async () => {
  const owner = await login('owner@mediaccess.local', 'Owner@12345');
  const p = await login('meera.joshi@mediaccess.local', 'Patient@123');
  assert.equal((await call('GET', '/api/auth/me', { token: p.accessToken })).status, 200);
  await call('PATCH', `/api/admin/users/${p.user.id}/status`, { token: owner.accessToken, body: { is_active: false } });
  assert.equal((await call('GET', '/api/auth/me', { token: p.accessToken })).status, 401);
  await call('PATCH', `/api/admin/users/${p.user.id}/status`, { token: owner.accessToken, body: { is_active: true } });
});

test('account lockout after 5 failed attempts', async () => {
  await call('POST', '/api/auth/register', { body: { name: 'Lock Me', email: 'lock@test.dev', password: 'Strong@123' } });
  for (let i = 0; i < 5; i++) await call('POST', '/api/auth/login', { body: { email: 'lock@test.dev', password: 'wrong' } });
  const r = await call('POST', '/api/auth/login', { body: { email: 'lock@test.dev', password: 'Strong@123' } });
  assert.equal(r.status, 423);
});

test('audit log is append-only and records security events', async () => {
  const denied = db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE status = 'denied'").get().c;
  assert.ok(denied > 0);
  assert.throws(() => db.exec('DELETE FROM audit_logs'), /append-only/);
  assert.throws(() => db.exec("UPDATE audit_logs SET action = 'x'"), /append-only/);
});

test('static server blocks path traversal', async () => {
  const res = await fetch(base + '/..%2f..%2fpackage.json');
  assert.notEqual(res.status, 200);
});
