'use strict';
const config = require('../config');
const { db, transaction } = require('../db');
const { hashPassword, verifyPassword, signJwt, randomToken, sha256 } = require('../lib/crypto');
const { HttpError } = require('../lib/http');
const { validate, rules, EMAIL, PHONE, PASSWORD } = require('../lib/validate');
const { authenticate, resolveUser } = require('../middleware/auth');
const { authLimiter, sameOrigin } = require('../middleware/security');
const { audit } = require('../services/audit');
const { notify } = require('../services/notify');
const realtime = require('../services/realtime');

const REFRESH_COOKIE = 'ma_rt';
const PW_MSG = 'must be 8+ characters with upper & lower case letters, a number and a symbol';

const q = {
  byEmail: db.prepare('SELECT u.*, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = ?'),
  roleId: db.prepare('SELECT id FROM roles WHERE name = ?'),
  insertUser: db.prepare('INSERT INTO users (role_id, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)'),
  failed: db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?'),
  success: db.prepare("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = datetime('now') WHERE id = ?"),
  insertRt: db.prepare('INSERT INTO refresh_tokens (user_id, token_hash, expires_at, created_ip) VALUES (?, ?, ?, ?)'),
  findRt: db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?'),
  revokeRt: db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE id = ?'),
  revokeAllRt: db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?'),
  bumpTv: db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?'),
  tv: db.prepare('SELECT token_version FROM users WHERE id = ?'),
  updateProfile: db.prepare('UPDATE users SET name = COALESCE(?, name), phone = COALESCE(?, phone), telegram_chat_id = ? WHERE id = ?'),
  pwHash: db.prepare('SELECT password_hash FROM users WHERE id = ?'),
  setPw: db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?'),
};

function issueSession(req, res, user) {
  const tv = q.tv.get(user.id).token_version;
  const accessToken = signJwt({ sub: String(user.id), role: user.role, tv, typ: 'access' });
  const rt = randomToken(48);
  const expires = new Date(Date.now() + config.refreshTokenTtlSec * 1000).toISOString();
  q.insertRt.run(user.id, sha256(rt), expires, req.ip);
  res.setCookie(REFRESH_COOKIE, rt, { path: '/api/auth', maxAge: config.refreshTokenTtlSec, secure: config.cookieSecure, sameSite: 'Strict' });
  const profile = resolveUser(user.id);
  return { accessToken, expiresIn: config.accessTokenTtlSec, user: profile };
}

module.exports = function authRoutes(router) {
  // ---------- Register (customers / patients self sign-up) ----------
  router.post('/api/auth/register', authLimiter, async (req, res) => {
    const data = validate(req.body, {
      name: rules.string({ required: true, min: 2, max: 80 }),
      email: rules.string({ required: true, lower: true, max: 254, pattern: EMAIL, message: 'must be a valid email' }),
      phone: rules.string({ max: 20, pattern: PHONE, message: 'must be a valid phone number' }),
      password: rules.string({ required: true, max: 128, pattern: PASSWORD, message: PW_MSG }),
    });
    if (q.byEmail.get(data.email)) throw new HttpError(409, 'An account with this email already exists');
    const roleId = q.roleId.get('patient').id;
    const r = q.insertUser.run(roleId, data.name, data.email, data.phone || null, hashPassword(data.password));
    const user = { id: Number(r.lastInsertRowid), role: 'patient' };
    audit(req, 'auth.register', { entity: 'user', entityId: user.id, actor: user, meta: { email: data.email } });
    notify(user.id, { title: 'Welcome to MediAccess', body: `Hi ${data.name}, your patient account is ready. You can now book appointments online.`, type: 'success' });
    realtime.toPermission('stats:read', 'stats:changed', { reason: 'user.registered' });
    res.json(201, issueSession(req, res, user));
  });

  // ---------- Login (all roles) with brute-force lockout ----------
  router.post('/api/auth/login', authLimiter, async (req, res) => {
    const data = validate(req.body, {
      email: rules.string({ required: true, lower: true, max: 254 }),
      password: rules.string({ required: true, max: 128 }),
    });
    const user = q.byEmail.get(data.email);
    const generic = new HttpError(401, 'Invalid email or password');
    if (!user) {
      verifyPassword(data.password, 'scrypt$16384$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86)); // equalise timing
      audit(req, 'auth.login', { status: 'failure', meta: { email: data.email, reason: 'unknown_email' } });
      throw generic;
    }
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      audit(req, 'auth.login', { status: 'blocked', actor: user, meta: { reason: 'locked' } });
      throw new HttpError(423, `Account temporarily locked after repeated failures. Try again after ${new Date(user.locked_until).toLocaleTimeString()}.`);
    }
    if (!user.is_active) {
      audit(req, 'auth.login', { status: 'blocked', actor: user, meta: { reason: 'inactive' } });
      throw new HttpError(403, 'This account has been deactivated. Contact the hospital administrator.');
    }
    if (!verifyPassword(data.password, user.password_hash)) {
      const fails = user.failed_logins + 1;
      const lock = fails >= config.lockout.maxAttempts ? new Date(Date.now() + config.lockout.minutes * 60_000).toISOString() : null;
      q.failed.run(lock ? 0 : fails, lock, user.id);
      audit(req, lock ? 'auth.lockout' : 'auth.login', { status: 'failure', actor: user, meta: { attempts: fails } });
      throw generic;
    }
    q.success.run(user.id);
    audit(req, 'auth.login', { actor: user, entity: 'user', entityId: user.id });
    res.json(200, issueSession(req, res, user));
  });

  // ---------- Refresh: rotate refresh token, detect reuse ----------
  router.post('/api/auth/refresh', sameOrigin, async (req, res) => {
    const rt = req.cookies[REFRESH_COOKIE];
    if (!rt) throw new HttpError(401, 'No session');
    const row = q.findRt.get(sha256(rt));
    if (!row) throw new HttpError(401, 'Invalid session');
    if (row.revoked) {
      // A revoked token being replayed => likely theft. Kill every session of that user.
      transaction(() => { q.revokeAllRt.run(row.user_id); q.bumpTv.run(row.user_id); });
      audit(req, 'auth.refresh_reuse_detected', { status: 'blocked', actor: { id: row.user_id }, meta: {} });
      throw new HttpError(401, 'Session invalidated for security reasons. Please sign in again.');
    }
    if (new Date(row.expires_at) < new Date()) throw new HttpError(401, 'Session expired');
    const user = resolveUser(row.user_id);
    if (!user) throw new HttpError(401, 'Account disabled');
    q.revokeRt.run(row.id);
    res.json(200, issueSession(req, res, user));
  });

  router.post('/api/auth/logout', sameOrigin, async (req, res) => {
    const rt = req.cookies[REFRESH_COOKIE];
    if (rt) {
      const row = q.findRt.get(sha256(rt));
      if (row) { q.revokeRt.run(row.id); audit(req, 'auth.logout', { actor: { id: row.user_id } }); }
    }
    res.setCookie(REFRESH_COOKIE, '', { path: '/api/auth', maxAge: 0, secure: config.cookieSecure });
    res.json(200, { ok: true });
  });

  router.post('/api/auth/logout-all', authenticate, async (req, res) => {
    transaction(() => { q.revokeAllRt.run(req.user.id); q.bumpTv.run(req.user.id); });
    audit(req, 'auth.logout_all', { entity: 'user', entityId: req.user.id });
    res.setCookie(REFRESH_COOKIE, '', { path: '/api/auth', maxAge: 0, secure: config.cookieSecure });
    res.json(200, { ok: true });
  });

  router.get('/api/auth/me', authenticate, async (req, res) => res.json(200, { user: req.user }));

  router.patch('/api/auth/me', authenticate, async (req, res) => {
    const data = validate(req.body, {
      name: rules.string({ min: 2, max: 80 }),
      phone: rules.string({ max: 20, pattern: PHONE, message: 'must be a valid phone number' }),
      telegram_chat_id: rules.string({ max: 32, pattern: /^-?\d+$/, message: 'must be a numeric Telegram chat id' }),
    });
    q.updateProfile.run(data.name ?? null, data.phone ?? null, data.telegram_chat_id ?? null, req.user.id);
    audit(req, 'user.profile_updated', { entity: 'user', entityId: req.user.id, meta: { fields: Object.keys(data) } });
    res.json(200, { user: resolveUser(req.user.id) });
  });

  router.post('/api/auth/change-password', authenticate, authLimiter, async (req, res) => {
    const data = validate(req.body, {
      currentPassword: rules.string({ required: true, max: 128 }),
      newPassword: rules.string({ required: true, max: 128, pattern: PASSWORD, message: PW_MSG }),
    });
    if (!verifyPassword(data.currentPassword, q.pwHash.get(req.user.id).password_hash)) {
      audit(req, 'auth.password_change', { status: 'failure' });
      throw new HttpError(400, 'Current password is incorrect');
    }
    transaction(() => { q.setPw.run(hashPassword(data.newPassword), req.user.id); q.revokeAllRt.run(req.user.id); });
    audit(req, 'auth.password_change', { entity: 'user', entityId: req.user.id });
    res.json(200, issueSession(req, res, { id: req.user.id, role: req.user.role }));
  });

  // Exchange a valid access token for a one-time SSE ticket
  router.post('/api/realtime/ticket', authenticate, async (req, res) => {
    res.json(200, { ticket: realtime.issueTicket(req.user) });
  });
};
