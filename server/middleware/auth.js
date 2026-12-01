'use strict';
/**
 * Authentication & authorization middleware.
 *
 *  authenticate  -> verifies the Bearer JWT, then re-loads the user from the DB on
 *                   every request so deactivation / role changes / logout-everywhere
 *                   (token_version bump) take effect immediately.
 *  requirePermission(...keys) -> RBAC check against the user's *effective* permissions:
 *                   role permissions + per-user "allow" overrides - per-user "deny" overrides.
 *  requireRole(...roles) -> coarse role gate where needed.
 */
const { db } = require('../db');
const { verifyJwt } = require('../lib/crypto');
const { HttpError } = require('../lib/http');
const { audit } = require('../services/audit');

const loadUser = db.prepare(`
  SELECT u.id, u.name, u.email, u.phone, u.is_active, u.token_version, u.telegram_chat_id, r.name AS role, r.id AS role_id,
         d.id AS doctor_id
  FROM users u JOIN roles r ON r.id = u.role_id
  LEFT JOIN doctors d ON d.user_id = u.id
  WHERE u.id = ?`);

const rolePerms = db.prepare(`
  SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?`);
const userOverrides = db.prepare(`
  SELECT p.key, up.effect FROM user_permissions up JOIN permissions p ON p.id = up.permission_id WHERE up.user_id = ?`);

function effectivePermissions(userId, roleId) {
  const set = new Set(rolePerms.all(roleId).map((r) => r.key));
  for (const o of userOverrides.all(userId)) {
    if (o.effect === 'allow') set.add(o.key);
    else set.delete(o.key);
  }
  return [...set].sort();
}

function resolveUser(userId, tokenVersion) {
  const u = loadUser.get(userId);
  if (!u || !u.is_active) return null;
  if (tokenVersion !== undefined && u.token_version !== tokenVersion) return null;
  return {
    id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, roleId: u.role_id,
    doctorId: u.doctor_id ?? null, telegramChatId: u.telegram_chat_id,
    permissions: effectivePermissions(u.id, u.role_id),
  };
}

function authenticate(req, res, next) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new HttpError(401, 'Authentication required');
  const payload = verifyJwt(token);
  if (!payload || payload.typ !== 'access') throw new HttpError(401, 'Invalid or expired session');
  const user = resolveUser(Number(payload.sub), payload.tv);
  if (!user) throw new HttpError(401, 'Session revoked or account disabled');
  req.user = user;
  return next();
}

/** Allows the request when the user holds ANY of the listed permissions. */
function requirePermission(...keys) {
  return function permissionGuard(req, res, next) {
    if (!req.user) throw new HttpError(401, 'Authentication required');
    if (!keys.some((k) => req.user.permissions.includes(k))) {
      audit(req, 'access.denied', { status: 'denied', meta: { required: keys, path: req.path, method: req.method } });
      throw new HttpError(403, 'You do not have permission to perform this action');
    }
    return next();
  };
}

function requireRole(...roles) {
  return function roleGuard(req, res, next) {
    if (!req.user || !roles.includes(req.user.role)) {
      audit(req, 'access.denied', { status: 'denied', meta: { requiredRole: roles, path: req.path } });
      throw new HttpError(403, 'This area is restricted');
    }
    return next();
  };
}

const can = (user, key) => !!user && user.permissions.includes(key);

module.exports = { authenticate, requirePermission, requireRole, resolveUser, effectivePermissions, can };
