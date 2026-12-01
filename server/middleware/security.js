'use strict';
/**
 * Infrastructure / API security middleware:
 *  - Security headers (CSP, HSTS, frame protection, MIME sniffing, referrer, permissions policy)
 *  - Strict CORS allow-list
 *  - In-memory sliding-window rate limiting (global + stricter on auth routes)
 *  - Same-origin check on cookie-authenticated endpoints (CSRF defence)
 */
const config = require('../config');
const { HttpError } = require('../lib/http');

function securityHeaders(req, res, next) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (config.isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.removeHeader('X-Powered-By');
  return next();
}

function cors(req, res, next) {
  const origin = req.headers.origin;
  if (origin && config.corsOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  return next();
}

function createRateLimiter({ windowMs, max, keyPrefix }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  }, windowMs).unref();
  return function rateLimit(req, res, next) {
    const key = `${keyPrefix}:${req.ip}`;
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.reset < now) { entry = { count: 0, reset: now + windowMs }; hits.set(key, entry); }
    entry.count += 1;
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((entry.reset - now) / 1000)));
      throw new HttpError(429, 'Too many requests, please slow down.');
    }
    return next();
  };
}

const globalLimiter = createRateLimiter({ windowMs: config.rateLimit.windowMs, max: config.rateLimit.max, keyPrefix: 'g' });
const authLimiter = createRateLimiter({ windowMs: config.rateLimit.windowMs, max: config.rateLimit.authMax, keyPrefix: 'auth' });

/** For endpoints that rely on cookies (refresh/logout) require same-origin requests. */
function sameOrigin(req, res, next) {
  const origin = req.headers.origin;
  if (origin) {
    const host = req.headers.host;
    let ok = false;
    try { ok = new URL(origin).host === host || config.corsOrigins.includes(origin); } catch { ok = false; }
    if (!ok) throw new HttpError(403, 'Cross-site request blocked');
  }
  return next();
}

module.exports = { securityHeaders, cors, globalLimiter, authLimiter, sameOrigin, createRateLimiter };
