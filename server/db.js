'use strict';
/**
 * Database layer - SQLite through Node's built-in `node:sqlite` driver.
 * WAL mode gives concurrent readers + one writer, which is plenty for a
 * single hospital. All queries elsewhere use prepared statements
 * (parameter binding) so SQL injection is not possible.
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });

const db = new DatabaseSync(config.dbFile);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS roles (
  id          INTEGER PRIMARY KEY,
  name        TEXT UNIQUE NOT NULL,          -- owner | doctor | patient
  label       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS permissions (
  id          INTEGER PRIMARY KEY,
  key         TEXT UNIQUE NOT NULL,          -- e.g. appointments:read:all
  description TEXT NOT NULL,
  category    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id       INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS users (
  id               INTEGER PRIMARY KEY,
  role_id          INTEGER NOT NULL REFERENCES roles(id),
  name             TEXT NOT NULL,
  email            TEXT UNIQUE NOT NULL,
  phone            TEXT,
  password_hash    TEXT NOT NULL,
  is_active        INTEGER NOT NULL DEFAULT 1,
  token_version    INTEGER NOT NULL DEFAULT 0,  -- bump to revoke all tokens
  failed_logins    INTEGER NOT NULL DEFAULT 0,
  locked_until     TEXT,
  telegram_chat_id TEXT,
  last_login_at    TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Per-user permission overrides managed by the owner (grant or revoke)
CREATE TABLE IF NOT EXISTS user_permissions (
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  effect        TEXT NOT NULL CHECK (effect IN ('allow','deny')),
  PRIMARY KEY (user_id, permission_id)
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT UNIQUE NOT NULL,
  expires_at  TEXT NOT NULL,
  revoked     INTEGER NOT NULL DEFAULT 0,
  created_ip  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS departments (
  id          INTEGER PRIMARY KEY,
  name        TEXT UNIQUE NOT NULL,
  description TEXT,
  icon        TEXT DEFAULT 'heart',
  color       TEXT DEFAULT '#0ea5a4',
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS doctors (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  department_id    INTEGER NOT NULL REFERENCES departments(id),
  specialization   TEXT,
  qualification    TEXT,
  experience_years INTEGER DEFAULT 0,
  fee              INTEGER DEFAULT 0,
  bio              TEXT,
  room             TEXT
);

CREATE TABLE IF NOT EXISTS slots (
  id          INTEGER PRIMARY KEY,
  doctor_id   INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  start_at    TEXT NOT NULL,                 -- ISO local "YYYY-MM-DDTHH:MM"
  end_at      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','booked','blocked')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (doctor_id, start_at)
);
CREATE INDEX IF NOT EXISTS idx_slots_doctor_start ON slots(doctor_id, start_at);

CREATE TABLE IF NOT EXISTS appointments (
  id           INTEGER PRIMARY KEY,
  ref          TEXT UNIQUE NOT NULL,
  slot_id      INTEGER NOT NULL REFERENCES slots(id),
  doctor_id    INTEGER NOT NULL REFERENCES doctors(id),
  patient_id   INTEGER NOT NULL REFERENCES users(id),
  reason       TEXT,
  status       TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','completed','cancelled','no_show')),
  doctor_notes TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_appt_doctor ON appointments(doctor_id);
CREATE INDEX IF NOT EXISTS idx_appt_patient ON appointments(patient_id);

CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  type        TEXT NOT NULL DEFAULT 'info',
  is_read     INTEGER NOT NULL DEFAULT 0,
  channels    TEXT,                          -- JSON: delivery result per channel
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read);

CREATE TABLE IF NOT EXISTS audit_logs (
  id          INTEGER PRIMARY KEY,
  actor_id    INTEGER,
  actor_role  TEXT,
  action      TEXT NOT NULL,
  entity      TEXT,
  entity_id   TEXT,
  status      TEXT NOT NULL DEFAULT 'success',
  ip          TEXT,
  user_agent  TEXT,
  meta        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);

-- Audit logs are append-only: block updates and deletes at the database level.
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
`);

/* ------------------------------------------------------------------ */
/* RBAC catalogue                                                      */
/* ------------------------------------------------------------------ */
const ROLES = [
  { name: 'owner', label: 'Owner / Administrator' },
  { name: 'doctor', label: 'Doctor' },
  { name: 'patient', label: 'Patient / Customer' },
];

const PERMISSIONS = [
  // Appointments
  ['appointments:book', 'Book an appointment slot', 'Appointments'],
  ['appointments:read:own', 'View own bookings', 'Appointments'],
  ['appointments:cancel:own', 'Cancel own bookings', 'Appointments'],
  ['appointments:read:assigned', 'View bookings assigned to me (doctor)', 'Appointments'],
  ['appointments:update:assigned', 'Update status/notes of my bookings', 'Appointments'],
  ['appointments:read:all', 'View every booking in the hospital', 'Appointments'],
  ['appointments:manage:all', 'Cancel / update any booking', 'Appointments'],
  // Patients
  ['patients:read:assigned', 'View records of my patients', 'Patients'],
  ['patients:read:all', 'View all patients', 'Patients'],
  // Schedules
  ['slots:manage:own', 'Create / remove my own time slots', 'Schedules'],
  ['slots:manage:all', 'Manage any doctor\'s time slots', 'Schedules'],
  // Administration
  ['departments:manage', 'Create / edit departments', 'Administration'],
  ['doctors:manage', 'Onboard / edit doctors', 'Administration'],
  ['users:manage', 'Activate / deactivate users, reset access', 'Administration'],
  ['permissions:manage', 'Edit role & user permissions', 'Administration'],
  ['audit:read', 'Read audit logs', 'Administration'],
  ['stats:read', 'View hospital analytics', 'Administration'],
  ['notifications:broadcast', 'Send announcements to users', 'Administration'],
];

const DEFAULT_GRANTS = {
  // Owner: every administrative permission (patient self-service actions are not needed)
  owner: PERMISSIONS.map((p) => p[0]).filter((k) => !['appointments:book', 'appointments:read:own', 'appointments:cancel:own'].includes(k)),
  doctor: [
    'appointments:read:assigned', 'appointments:update:assigned',
    'patients:read:assigned', 'slots:manage:own',
  ],
  patient: ['appointments:book', 'appointments:read:own', 'appointments:cancel:own'],
};

// Permissions the owner role can never lose (prevents administrative lock-out)
const PROTECTED_OWNER_PERMISSIONS = ['permissions:manage', 'users:manage'];

function bootstrapRbac() {
  const insRole = db.prepare('INSERT OR IGNORE INTO roles (name, label) VALUES (?, ?)');
  const insPerm = db.prepare('INSERT OR IGNORE INTO permissions (key, description, category) VALUES (?, ?, ?)');
  ROLES.forEach((r) => insRole.run(r.name, r.label));
  PERMISSIONS.forEach((p) => insPerm.run(...p));

  // Only apply default grants the first time a role has no permissions at all,
  // so the owner's later edits are never overwritten on restart.
  const roleCount = db.prepare('SELECT COUNT(*) c FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.name = ?');
  const grant = db.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
    SELECT r.id, p.id FROM roles r, permissions p WHERE r.name = ? AND p.key = ?`);
  for (const [role, keys] of Object.entries(DEFAULT_GRANTS)) {
    if (roleCount.get(role).c === 0) keys.forEach((k) => grant.run(role, k));
  }
  // Owner always gets newly added permissions + protected ones
  DEFAULT_GRANTS.owner.forEach((k) => {
    if (PROTECTED_OWNER_PERMISSIONS.includes(k)) grant.run('owner', k);
  });
}
bootstrapRbac();

/** Run fn inside a transaction (BEGIN IMMEDIATE takes the write lock up-front). */
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}

module.exports = { db, transaction, ROLES, PERMISSIONS, PROTECTED_OWNER_PERMISSIONS };
