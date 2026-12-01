'use strict';
/**
 * Bootstraps the owner account and (optionally) realistic demo data:
 * departments, doctors, patients, 7 days of slots and some appointments.
 * Runs automatically on first start; `npm run seed` runs it manually.
 */
const config = require('./config');
const { db, transaction } = require('./db');
const { hashPassword, bookingRef } = require('./lib/crypto');
const { todayLocal, addDays, addMinutes, nowLocal } = require('./lib/time');

function roleId(name) { return db.prepare('SELECT id FROM roles WHERE name = ?').get(name).id; }

function ensureOwner() {
  const exists = db.prepare("SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'owner' LIMIT 1").get();
  if (exists) return;
  db.prepare('INSERT INTO users (role_id, name, email, password_hash) VALUES (?, ?, ?, ?)')
    .run(roleId('owner'), config.owner.name, config.owner.email, hashPassword(config.owner.password));
  console.log(`[seed] Owner account created: ${config.owner.email}`);
}

const DEPARTMENTS = [
  ['Cardiology', 'Heart & vascular care, ECG, echo and cardiac rehab.', 'heart', '#e11d48'],
  ['Neurology', 'Brain, spine and nervous-system disorders.', 'brain', '#7c3aed'],
  ['Orthopedics', 'Bones, joints, sports injuries and physiotherapy.', 'bone', '#ea580c'],
  ['Pediatrics', 'Complete care for infants, children and teens.', 'baby', '#0284c7'],
  ['Dermatology', 'Skin, hair and nail treatments.', 'skin', '#db2777'],
  ['General Medicine', 'Primary care, fevers, diabetes and check-ups.', 'stethoscope', '#0d9488'],
];

const DOCTORS = [
  ['Dr. Ananya Rao', 'ananya.rao@mediaccess.local', 'Cardiology', 'Interventional Cardiologist', 'MD, DM (Cardiology)', 14, 900, 'C-101'],
  ['Dr. Vikram Mehta', 'vikram.mehta@mediaccess.local', 'Cardiology', 'Heart Failure Specialist', 'MD, DNB', 9, 800, 'C-104'],
  ['Dr. Priya Nair', 'priya.nair@mediaccess.local', 'Neurology', 'Neurologist', 'MD, DM (Neurology)', 11, 1000, 'N-201'],
  ['Dr. Arjun Sharma', 'arjun.sharma@mediaccess.local', 'Orthopedics', 'Joint Replacement Surgeon', 'MS (Ortho)', 16, 850, 'O-12'],
  ['Dr. Kavya Iyer', 'kavya.iyer@mediaccess.local', 'Pediatrics', 'Pediatrician', 'MD (Pediatrics)', 8, 600, 'P-05'],
  ['Dr. Rahul Verma', 'rahul.verma@mediaccess.local', 'Dermatology', 'Cosmetic Dermatologist', 'MD (Dermatology)', 7, 700, 'D-09'],
  ['Dr. Sneha Kulkarni', 'sneha.kulkarni@mediaccess.local', 'General Medicine', 'Physician & Diabetologist', 'MBBS, MD', 12, 500, 'G-02'],
  ['Dr. Imran Khan', 'imran.khan@mediaccess.local', 'General Medicine', 'Family Physician', 'MBBS, DNB', 6, 450, 'G-03'],
];

const PATIENTS = [
  ['Rohan Gupta', 'patient@mediaccess.local', '+91 98450 11111'],
  ['Meera Joshi', 'meera.joshi@mediaccess.local', '+91 98450 22222'],
  ['Aditya Singh', 'aditya.singh@mediaccess.local', '+91 98450 33333'],
];

const REASONS = ['Follow-up consultation', 'Chest discomfort while walking', 'Recurring headaches', 'Knee pain after running',
  'Child vaccination check', 'Skin rash for 2 weeks', 'Annual health check-up', 'Fever and body ache'];

function seedDemo() {
  if (db.prepare('SELECT COUNT(*) c FROM departments').get().c > 0) return;
  console.log('[seed] Creating demo hospital data...');
  transaction(() => {
    const depIds = {};
    const insDep = db.prepare('INSERT INTO departments (name, description, icon, color) VALUES (?, ?, ?, ?)');
    DEPARTMENTS.forEach((d) => { depIds[d[0]] = Number(insDep.run(...d).lastInsertRowid); });

    const insUser = db.prepare('INSERT INTO users (role_id, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)');
    const insDoc = db.prepare(`INSERT INTO doctors (user_id, department_id, specialization, qualification, experience_years, fee, bio, room)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const docPw = hashPassword('Doctor@123');
    const patPw = hashPassword('Patient@123');
    const doctorIds = DOCTORS.map(([name, email, dep, spec, qual, exp, fee, room]) => {
      const uid = Number(insUser.run(roleId('doctor'), name, email, '+91 80 4000 ' + String(1000 + Math.floor(Math.random() * 8999)), docPw).lastInsertRowid);
      return Number(insDoc.run(uid, depIds[dep], spec, qual, exp, fee, `${name} has ${exp}+ years of experience in ${spec.toLowerCase()}.`, room).lastInsertRowid);
    });
    const patientIds = PATIENTS.map(([n, e, p]) => Number(insUser.run(roleId('patient'), n, e, p, patPw).lastInsertRowid));

    // Slots: yesterday..+7 days, 09:00-13:00 and 16:00-19:00, 30 minutes
    const insSlot = db.prepare('INSERT OR IGNORE INTO slots (doctor_id, start_at, end_at, status) VALUES (?, ?, ?, ?)');
    const insAppt = db.prepare(`INSERT INTO appointments (ref, slot_id, doctor_id, patient_id, reason, status, doctor_notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now', ?), datetime('now', ?))`);
    const now = nowLocal();
    let k = 0;
    for (const docId of doctorIds) {
      for (let d = -2; d < 7; d++) {
        const day = addDays(todayLocal(), d);
        const [y, m, dd] = day.split('-').map(Number);
        if (new Date(y, m - 1, dd).getDay() === 0) continue;
        for (const [s, e] of [['09:00', '13:00'], ['16:00', '19:00']]) {
          let cur = `${day}T${s}`;
          while (cur < `${day}T${e}`) {
            const end = addMinutes(cur, 30);
            k++;
            const past = cur < now;
            const book = past ? k % 3 === 0 : k % 7 === 0;
            const r = insSlot.run(docId, cur, end, book ? 'booked' : 'available');
            if (book && r.changes) {
              const pid = patientIds[k % patientIds.length];
              insAppt.run(bookingRef(), Number(r.lastInsertRowid), docId, pid, REASONS[k % REASONS.length],
                past ? (k % 9 === 0 ? 'no_show' : 'completed') : 'confirmed',
                past ? 'Vitals normal. Advised follow-up in 2 weeks.' : null,
                `-${(k % 6) + 1} days`, `-${k % 2} days`);
            }
            cur = end;
          }
        }
      }
    }
  });
  console.log('[seed] Demo data ready. Doctors: Doctor@123 | Patients: Patient@123 (e.g. patient@mediaccess.local)');
}

module.exports = { ensureOwner, seedDemo };

if (require.main === module) {
  ensureOwner();
  seedDemo();
}
