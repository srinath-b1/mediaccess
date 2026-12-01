'use strict';
/**
 * Configuration loader.
 * Reads a local .env file (if present) without any third-party dependency,
 * then exposes a frozen, validated config object.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv(path.join(ROOT, '.env'));

const env = process.env;
const isProd = env.NODE_ENV === 'production';

let jwtSecret = env.JWT_SECRET;
if (!jwtSecret || jwtSecret.length < 32) {
  if (isProd) {
    console.error('[config] JWT_SECRET must be set (>= 32 chars) in production. Refusing to start.');
    process.exit(1);
  }
  // Development fallback: random per boot (tokens are invalidated on restart).
  jwtSecret = crypto.randomBytes(48).toString('hex');
  console.warn('[config] JWT_SECRET not set - using a random development secret.');
}

const config = Object.freeze({
  root: ROOT,
  isProd,
  port: Number(env.PORT || 4000),
  host: env.HOST || '0.0.0.0',
  appUrl: env.APP_URL || `http://localhost:${env.PORT || 4000}`,
  dbFile: path.resolve(ROOT, env.DB_FILE || 'data/mediaccess.db'),
  logDir: path.resolve(ROOT, env.LOG_DIR || 'logs'),
  jwtSecret,
  accessTokenTtlSec: Number(env.ACCESS_TOKEN_TTL_SEC || 15 * 60),
  refreshTokenTtlSec: Number(env.REFRESH_TOKEN_TTL_SEC || 7 * 24 * 3600),
  corsOrigins: (env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  trustProxy: env.TRUST_PROXY === 'true',
  // Secure-only cookies need HTTPS. Defaults to on in production; set COOKIE_SECURE=false for plain-HTTP (IP-only) setups.
  cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProd,
  owner: {
    name: env.OWNER_NAME || 'Hospital Owner',
    email: (env.OWNER_EMAIL || 'owner@mediaccess.local').toLowerCase(),
    password: env.OWNER_PASSWORD || 'Owner@12345',
  },
  seedDemo: env.SEED_DEMO !== 'false',
  hospitalName: env.HOSPITAL_NAME || 'MediAccess Hospital',
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    secure: env.SMTP_SECURE === 'true',
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.SMTP_FROM || env.SMTP_USER || 'MediAccess <no-reply@mediaccess.local>',
  },
  telegramBotToken: env.TELEGRAM_BOT_TOKEN || '',
  rateLimit: {
    windowMs: 60_000,
    max: Number(env.RATE_LIMIT_MAX || 300),
    authMax: Number(env.AUTH_RATE_LIMIT_MAX || 10),
  },
  lockout: { maxAttempts: 5, minutes: 15 },
});

module.exports = config;
