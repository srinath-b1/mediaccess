'use strict';
/**
 * Audit & logging.
 *  - audit(): security-relevant business events -> audit_logs table (append-only,
 *    enforced by DB triggers) + JSON line in logs/audit.log.
 *  - accessLog(): every HTTP request -> logs/access.log (JSON lines).
 * Sensitive fields (passwords, tokens) are redacted before writing.
 */
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { db } = require('../db');

fs.mkdirSync(config.logDir, { recursive: true });
const auditStream = fs.createWriteStream(path.join(config.logDir, 'audit.log'), { flags: 'a' });
const accessStream = fs.createWriteStream(path.join(config.logDir, 'access.log'), { flags: 'a' });

const SENSITIVE = /pass(word)?|token|secret|authorization|cookie/i;
function redact(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = SENSITIVE.test(k) ? '[REDACTED]' : typeof v === 'object' ? redact(v) : v;
  }
  return out;
}

const insert = db.prepare(`INSERT INTO audit_logs
  (actor_id, actor_role, action, entity, entity_id, status, ip, user_agent, meta)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);

let onAudit = null; // hook so realtime can stream audit events to owners

function audit(req, action, { entity = null, entityId = null, status = 'success', meta = null, actor = null } = {}) {
  const user = actor || req?.user || null;
  const record = {
    ts: new Date().toISOString(),
    actor_id: user?.id ?? null,
    actor_role: user?.role ?? null,
    action,
    entity,
    entity_id: entityId !== null ? String(entityId) : null,
    status,
    ip: req?.ip ?? null,
    user_agent: req?.userAgent ?? null,
    meta: meta ? redact(meta) : null,
  };
  try {
    const r = insert.run(record.actor_id, record.actor_role, action, entity, record.entity_id, status,
      record.ip, record.user_agent, record.meta ? JSON.stringify(record.meta) : null);
    record.id = Number(r.lastInsertRowid);
  } catch (e) {
    console.error('[audit] DB write failed', e.message);
  }
  auditStream.write(JSON.stringify(record) + '\n');
  if (onAudit) onAudit(record);
}

function accessLog(req, res, startedAt) {
  accessStream.write(JSON.stringify({
    ts: new Date().toISOString(),
    method: req.method,
    path: req.path,
    status: res.statusCode,
    ms: Number((performance.now() - startedAt).toFixed(1)),
    ip: req.ip,
    user: req.user?.id ?? null,
  }) + '\n');
}

module.exports = { audit, accessLog, redact, setAuditHook: (fn) => { onAudit = fn; } };
