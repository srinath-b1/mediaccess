'use strict';
/**
 * Owner / administration: analytics, departments, doctor onboarding,
 * user management, permission management (role matrix + per-user overrides),
 * audit log viewer and broadcast announcements.
 */
const { db, transaction, PROTECTED_OWNER_PERMISSIONS } = require('../db');
const { HttpError } = require('../lib/http');
const { validate, rules, idParam, EMAIL, PHONE, PASSWORD, COLOR } = require('../lib/validate');
const { hashPassword } = require('../lib/crypto');
const { nowLocal, todayLocal, addDays } = require('../lib/time');
const { authenticate, requirePermission, effectivePermissions } = require('../middleware/auth');
const { audit } = require('../services/audit');
const { notify } = require('../services/notify');
const realtime = require('../services/realtime');

const q = {
  roleId: db.prepare('SELECT id FROM roles WHERE name = ?'),
  emailTaken: db.prepare('SELECT id FROM users WHERE email = ?'),
  insertUser: db.prepare('INSERT INTO users (role_id, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)'),
  insertDoctor: db.prepare(`INSERT INTO doctors (user_id, department_id, specialization, qualification, experience_years, fee, bio, room)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  depExists: db.prepare('SELECT id FROM departments WHERE id = ?'),
  doctors: db.prepare(`SELECT doc.*, u.name, u.email, u.phone, u.is_active, dep.name AS department,
      (SELECT COUNT(*) FROM appointments a WHERE a.doctor_id = doc.id) AS total_appointments,
      (SELECT COUNT(*) FROM slots s WHERE s.doctor_id = doc.id AND s.status='available' AND s.start_at > ?) AS open_slots
    FROM doctors doc JOIN users u ON u.id = doc.user_id JOIN departments dep ON dep.id = doc.department_id ORDER BY u.name`),
  doctor: db.prepare('SELECT * FROM doctors WHERE id = ?'),
  updateDoctor: db.prepare(`UPDATE doctors SET department_id = COALESCE(?, department_id), specialization = COALESCE(?, specialization),
    qualification = COALESCE(?, qualification), experience_years = COALESCE(?, experience_years), fee = COALESCE(?, fee),
    bio = COALESCE(?, bio), room = COALESCE(?, room) WHERE id = ?`),
  departments: db.prepare(`SELECT d.*, (SELECT COUNT(*) FROM doctors doc WHERE doc.department_id = d.id) AS doctor_count FROM departments d ORDER BY d.name`),
  insertDep: db.prepare('INSERT INTO departments (name, description, icon, color) VALUES (?, ?, ?, ?)'),
  updateDep: db.prepare(`UPDATE departments SET name = COALESCE(?, name), description = COALESCE(?, description),
    icon = COALESCE(?, icon), color = COALESCE(?, color), is_active = COALESCE(?, is_active) WHERE id = ?`),
  user: db.prepare('SELECT u.id, u.name, u.email, u.is_active, r.name AS role, u.role_id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?'),
  setActive: db.prepare('UPDATE users SET is_active = ?, token_version = token_version + 1 WHERE id = ?'),
  revoke: db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?'),
  revokeRt: db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?'),
  unlock: db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?'),
  perms: db.prepare('SELECT id, key, description, category FROM permissions ORDER BY category, key'),
  roles: db.prepare('SELECT id, name, label FROM roles ORDER BY id'),
  matrix: db.prepare('SELECT r.name AS role, p.key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id'),
  clearRole: db.prepare('DELETE FROM role_permissions WHERE role_id = ?'),
  grantRole: db.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_id) SELECT ?, id FROM permissions WHERE key = ?'),
  overrides: db.prepare('SELECT p.key, up.effect FROM user_permissions up JOIN permissions p ON p.id = up.permission_id WHERE up.user_id = ?'),
  clearOverrides: db.prepare('DELETE FROM user_permissions WHERE user_id = ?'),
  addOverride: db.prepare('INSERT INTO user_permissions (user_id, permission_id, effect) SELECT ?, id, ? FROM permissions WHERE key = ?'),
  permKeyExists: db.prepare('SELECT 1 FROM permissions WHERE key = ?'),
};

module.exports = function adminRoutes(router) {
  // ---------- Analytics ----------
  router.get('/api/admin/stats', authenticate, requirePermission('stats:read'), async (req, res) => {
    const today = todayLocal();
    const now = nowLocal();
    const one = (sql, ...a) => db.prepare(sql).get(...a);
    const totals = {
      patients: one("SELECT COUNT(*) c FROM users u JOIN roles r ON r.id=u.role_id WHERE r.name='patient'").c,
      doctors: one('SELECT COUNT(*) c FROM doctors').c,
      departments: one('SELECT COUNT(*) c FROM departments WHERE is_active=1').c,
      appointments: one('SELECT COUNT(*) c FROM appointments').c,
      today: one("SELECT COUNT(*) c FROM appointments a JOIN slots s ON s.id=a.slot_id WHERE substr(s.start_at,1,10)=? AND a.status!='cancelled'", today).c,
      upcoming: one("SELECT COUNT(*) c FROM appointments a JOIN slots s ON s.id=a.slot_id WHERE s.start_at>=? AND a.status='confirmed'", now).c,
      open_slots: one("SELECT COUNT(*) c FROM slots WHERE status='available' AND start_at>?", now).c,
      revenue: one("SELECT COALESCE(SUM(doc.fee),0) c FROM appointments a JOIN doctors doc ON doc.id=a.doctor_id WHERE a.status='completed'").c,
      live_connections: realtime.stats().connected,
    };
    const byStatus = db.prepare('SELECT status, COUNT(*) count FROM appointments GROUP BY status').all();
    const byDepartment = db.prepare(`SELECT dep.name, dep.color, COUNT(a.id) count FROM departments dep
      LEFT JOIN doctors doc ON doc.department_id=dep.id LEFT JOIN appointments a ON a.doctor_id=doc.id AND a.status!='cancelled'
      GROUP BY dep.id ORDER BY count DESC`).all();
    const from = addDays(today, -6);
    const trendRows = db.prepare(`SELECT substr(created_at,1,10) d, COUNT(*) c FROM appointments WHERE substr(created_at,1,10) >= ? GROUP BY 1`).all(from);
    const trend = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(from, i);
      return { date: d, count: trendRows.find((r) => r.d === d)?.c || 0 };
    });
    const topDoctors = db.prepare(`SELECT u.name, dep.name department, COUNT(a.id) count FROM doctors doc JOIN users u ON u.id=doc.user_id
      JOIN departments dep ON dep.id=doc.department_id LEFT JOIN appointments a ON a.doctor_id=doc.id AND a.status!='cancelled'
      GROUP BY doc.id ORDER BY count DESC LIMIT 5`).all();
    const security = {
      failed_logins_24h: one("SELECT COUNT(*) c FROM audit_logs WHERE action IN ('auth.login','auth.lockout') AND status!='success' AND created_at > datetime('now','-1 day')").c,
      denied_24h: one("SELECT COUNT(*) c FROM audit_logs WHERE status='denied' AND created_at > datetime('now','-1 day')").c,
      locked_accounts: one("SELECT COUNT(*) c FROM users WHERE locked_until > ?", new Date().toISOString()).c,
    };
    res.json(200, { totals, byStatus, byDepartment, trend, topDoctors, security });
  });

  // ---------- Departments ----------
  router.get('/api/admin/departments', authenticate, requirePermission('departments:manage'), async (req, res) => {
    res.json(200, { departments: q.departments.all() });
  });

  router.post('/api/admin/departments', authenticate, requirePermission('departments:manage'), async (req, res) => {
    const d = validate(req.body, {
      name: rules.string({ required: true, min: 2, max: 60 }),
      description: rules.string({ max: 300 }),
      icon: rules.enum(['heart', 'brain', 'bone', 'baby', 'eye', 'tooth', 'lungs', 'skin', 'stethoscope', 'ear'], { default: 'stethoscope' }),
      color: rules.string({ pattern: COLOR, default: '#0ea5a4', message: 'must be a hex color' }),
    });
    let r;
    try { r = q.insertDep.run(d.name, d.description || null, d.icon, d.color); } catch { throw new HttpError(409, 'Department already exists'); }
    audit(req, 'department.created', { entity: 'department', entityId: Number(r.lastInsertRowid), meta: d });
    realtime.toPublic('catalog:changed', {});
    res.json(201, { id: Number(r.lastInsertRowid) });
  });

  router.put('/api/admin/departments/:id', authenticate, requirePermission('departments:manage'), async (req, res) => {
    const id = idParam(req.params.id);
    if (!q.depExists.get(id)) throw new HttpError(404, 'Department not found');
    const d = validate(req.body, {
      name: rules.string({ min: 2, max: 60 }),
      description: rules.string({ max: 300 }),
      icon: rules.enum(['heart', 'brain', 'bone', 'baby', 'eye', 'tooth', 'lungs', 'skin', 'stethoscope', 'ear']),
      color: rules.string({ pattern: COLOR, message: 'must be a hex color' }),
      is_active: rules.bool(),
    });
    try {
      q.updateDep.run(d.name ?? null, d.description ?? null, d.icon ?? null, d.color ?? null, d.is_active === undefined ? null : Number(d.is_active), id);
    } catch { throw new HttpError(409, 'Department name already in use'); }
    audit(req, 'department.updated', { entity: 'department', entityId: id, meta: d });
    realtime.toPublic('catalog:changed', {});
    res.json(200, { ok: true });
  });

  // ---------- Doctors ----------
  router.get('/api/admin/doctors', authenticate, requirePermission('doctors:manage', 'slots:manage:all'), async (req, res) => {
    res.json(200, { doctors: q.doctors.all(nowLocal()) });
  });

  router.post('/api/admin/doctors', authenticate, requirePermission('doctors:manage'), async (req, res) => {
    const d = validate(req.body, {
      name: rules.string({ required: true, min: 2, max: 80 }),
      email: rules.string({ required: true, lower: true, pattern: EMAIL, message: 'must be a valid email' }),
      phone: rules.string({ pattern: PHONE, message: 'must be a valid phone' }),
      password: rules.string({ required: true, pattern: PASSWORD, message: 'must be 8+ chars with upper, lower, number & symbol' }),
      department_id: rules.int({ required: true, min: 1 }),
      specialization: rules.string({ max: 100 }),
      qualification: rules.string({ max: 100 }),
      experience_years: rules.int({ min: 0, max: 70, default: 0 }),
      fee: rules.int({ min: 0, max: 1000000, default: 0 }),
      bio: rules.string({ max: 600 }),
      room: rules.string({ max: 30 }),
    });
    if (!q.depExists.get(d.department_id)) throw new HttpError(422, 'Department does not exist');
    if (q.emailTaken.get(d.email)) throw new HttpError(409, 'Email already registered');
    const ids = transaction(() => {
      const u = q.insertUser.run(q.roleId.get('doctor').id, d.name, d.email, d.phone || null, hashPassword(d.password));
      const userId = Number(u.lastInsertRowid);
      const doc = q.insertDoctor.run(userId, d.department_id, d.specialization || null, d.qualification || null, d.experience_years, d.fee, d.bio || null, d.room || null);
      return { userId, doctorId: Number(doc.lastInsertRowid) };
    });
    audit(req, 'doctor.created', { entity: 'doctor', entityId: ids.doctorId, meta: { ...d, password: undefined } });
    notify(ids.userId, { title: 'Welcome aboard, Doctor', body: `Your MediAccess doctor account is active. Sign in with ${d.email} to set up your schedule.`, type: 'success' });
    realtime.toPublic('catalog:changed', {});
    res.json(201, ids);
  });

  router.put('/api/admin/doctors/:id', authenticate, requirePermission('doctors:manage'), async (req, res) => {
    const id = idParam(req.params.id);
    if (!q.doctor.get(id)) throw new HttpError(404, 'Doctor not found');
    const d = validate(req.body, {
      department_id: rules.int({ min: 1 }),
      specialization: rules.string({ max: 100 }),
      qualification: rules.string({ max: 100 }),
      experience_years: rules.int({ min: 0, max: 70 }),
      fee: rules.int({ min: 0, max: 1000000 }),
      bio: rules.string({ max: 600 }),
      room: rules.string({ max: 30 }),
    });
    if (d.department_id && !q.depExists.get(d.department_id)) throw new HttpError(422, 'Department does not exist');
    q.updateDoctor.run(d.department_id ?? null, d.specialization ?? null, d.qualification ?? null, d.experience_years ?? null, d.fee ?? null, d.bio ?? null, d.room ?? null, id);
    audit(req, 'doctor.updated', { entity: 'doctor', entityId: id, meta: d });
    realtime.toPublic('catalog:changed', {});
    res.json(200, { ok: true });
  });

  // ---------- Users ----------
  router.get('/api/admin/users', authenticate, requirePermission('users:manage', 'patients:read:all'), async (req, res) => {
    const where = ['1=1'];
    const args = [];
    if (req.query.role) { where.push('r.name = ?'); args.push(String(req.query.role)); }
    if (req.query.q) { const like = `%${String(req.query.q).slice(0, 60)}%`; where.push('(u.name LIKE ? OR u.email LIKE ?)'); args.push(like, like); }
    const users = db.prepare(`SELECT u.id, u.name, u.email, u.phone, u.is_active, u.last_login_at, u.created_at, u.locked_until, r.name AS role,
        (SELECT COUNT(*) FROM user_permissions up WHERE up.user_id = u.id) AS overrides
      FROM users u JOIN roles r ON r.id = u.role_id WHERE ${where.join(' AND ')} ORDER BY u.created_at DESC LIMIT 500`).all(...args);
    res.json(200, { users });
  });

  router.patch('/api/admin/users/:id/status', authenticate, requirePermission('users:manage'), async (req, res) => {
    const id = idParam(req.params.id);
    const { is_active: active } = validate(req.body, { is_active: rules.bool({ required: true }) });
    const user = q.user.get(id);
    if (!user) throw new HttpError(404, 'User not found');
    if (user.id === req.user.id) throw new HttpError(409, 'You cannot deactivate your own account');
    transaction(() => { q.setActive.run(Number(active), id); q.revokeRt.run(id); });
    audit(req, active ? 'user.activated' : 'user.deactivated', { entity: 'user', entityId: id, meta: { email: user.email } });
    realtime.toUser(id, 'session:revoked', { reason: active ? 'reactivated' : 'deactivated' });
    realtime.toPublic('catalog:changed', {});
    res.json(200, { ok: true });
  });

  router.post('/api/admin/users/:id/revoke-sessions', authenticate, requirePermission('users:manage'), async (req, res) => {
    const id = idParam(req.params.id);
    if (!q.user.get(id)) throw new HttpError(404, 'User not found');
    transaction(() => { q.revoke.run(id); q.revokeRt.run(id); });
    audit(req, 'user.sessions_revoked', { entity: 'user', entityId: id });
    realtime.toUser(id, 'session:revoked', { reason: 'revoked_by_admin' });
    res.json(200, { ok: true });
  });

  router.post('/api/admin/users/:id/unlock', authenticate, requirePermission('users:manage'), async (req, res) => {
    const id = idParam(req.params.id);
    q.unlock.run(id);
    audit(req, 'user.unlocked', { entity: 'user', entityId: id });
    res.json(200, { ok: true });
  });

  // ---------- Permission management ----------
  router.get('/api/admin/permissions', authenticate, requirePermission('permissions:manage'), async (req, res) => {
    const matrix = {};
    for (const row of q.matrix.all()) (matrix[row.role] ||= []).push(row.key);
    res.json(200, { permissions: q.perms.all(), roles: q.roles.all(), matrix, protected: { owner: PROTECTED_OWNER_PERMISSIONS } });
  });

  router.put('/api/admin/roles/:role/permissions', authenticate, requirePermission('permissions:manage'), async (req, res) => {
    const role = q.roleId.get(req.params.role);
    if (!role) throw new HttpError(404, 'Role not found');
    const { permissions } = validate(req.body, { permissions: rules.array({ required: true, max: 100 }) });
    const keys = [...new Set(permissions.map(String))];
    keys.forEach((k) => { if (!q.permKeyExists.get(k)) throw new HttpError(422, `Unknown permission ${k}`); });
    if (req.params.role === 'owner') PROTECTED_OWNER_PERMISSIONS.forEach((k) => { if (!keys.includes(k)) keys.push(k); });
    const before = q.matrix.all().filter((r) => r.role === req.params.role).map((r) => r.key);
    transaction(() => { q.clearRole.run(role.id); keys.forEach((k) => q.grantRole.run(role.id, k)); });
    audit(req, 'permissions.role_updated', {
      entity: 'role', entityId: req.params.role,
      meta: { added: keys.filter((k) => !before.includes(k)), removed: before.filter((k) => !keys.includes(k)) },
    });
    realtime.toRole(req.params.role, 'permissions:changed', {});
    res.json(200, { role: req.params.role, permissions: keys.sort() });
  });

  router.get('/api/admin/users/:id/permissions', authenticate, requirePermission('permissions:manage'), async (req, res) => {
    const user = q.user.get(idParam(req.params.id));
    if (!user) throw new HttpError(404, 'User not found');
    res.json(200, { user, overrides: q.overrides.all(user.id), effective: effectivePermissions(user.id, user.role_id) });
  });

  router.put('/api/admin/users/:id/permissions', authenticate, requirePermission('permissions:manage'), async (req, res) => {
    const user = q.user.get(idParam(req.params.id));
    if (!user) throw new HttpError(404, 'User not found');
    const { overrides } = validate(req.body, { overrides: rules.array({ required: true, max: 100 }) });
    const clean = overrides.map((o) => {
      if (!o || !q.permKeyExists.get(String(o.key)) || !['allow', 'deny'].includes(o.effect)) throw new HttpError(422, 'Invalid override entry');
      return { key: String(o.key), effect: o.effect };
    });
    if (user.id === req.user.id && clean.some((o) => o.effect === 'deny' && PROTECTED_OWNER_PERMISSIONS.includes(o.key))) {
      throw new HttpError(409, 'You cannot remove your own administrative permissions');
    }
    transaction(() => { q.clearOverrides.run(user.id); clean.forEach((o) => q.addOverride.run(user.id, o.effect, o.key)); });
    audit(req, 'permissions.user_overrides_updated', { entity: 'user', entityId: user.id, meta: { overrides: clean } });
    realtime.toUser(user.id, 'permissions:changed', {});
    res.json(200, { overrides: clean, effective: effectivePermissions(user.id, user.role_id) });
  });

  // ---------- Audit log ----------
  router.get('/api/admin/audit', authenticate, requirePermission('audit:read'), async (req, res) => {
    const where = ['1=1'];
    const args = [];
    if (req.query.action) { where.push('a.action LIKE ?'); args.push(`${String(req.query.action).slice(0, 60)}%`); }
    if (req.query.status) { where.push('a.status = ?'); args.push(String(req.query.status)); }
    if (req.query.actor_id) { where.push('a.actor_id = ?'); args.push(idParam(req.query.actor_id)); }
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const rows = db.prepare(`SELECT a.*, u.name AS actor_name, u.email AS actor_email FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
      WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ${limit} OFFSET ${offset}`).all(...args);
    const total = db.prepare(`SELECT COUNT(*) c FROM audit_logs a WHERE ${where.join(' AND ')}`).get(...args).c;
    res.json(200, { logs: rows.map((r) => ({ ...r, meta: r.meta ? JSON.parse(r.meta) : null })), total });
  });

  // ---------- Broadcast announcement ----------
  router.post('/api/admin/broadcast', authenticate, requirePermission('notifications:broadcast'), async (req, res) => {
    const d = validate(req.body, {
      audience: rules.enum(['all', 'doctor', 'patient'], { required: true }),
      title: rules.string({ required: true, min: 3, max: 100 }),
      body: rules.string({ required: true, min: 3, max: 1000 }),
    });
    const users = db.prepare(`SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.is_active = 1 AND (? = 'all' OR r.name = ?) AND u.id != ?`)
      .all(d.audience, d.audience, req.user.id);
    users.forEach((u) => notify(u.id, { title: d.title, body: d.body, type: 'announcement' }));
    audit(req, 'notification.broadcast', { meta: { audience: d.audience, title: d.title, recipients: users.length } });
    res.json(200, { recipients: users.length });
  });
};
