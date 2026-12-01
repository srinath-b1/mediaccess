'use strict';
/**
 * Cryptographic helpers built on node:crypto only.
 *  - Password hashing: scrypt (memory-hard KDF) with a per-user random salt.
 *  - JWT: HS256 signed tokens with constant-time signature comparison.
 *  - Opaque tokens: random 256-bit values stored as SHA-256 hashes.
 */
const crypto = require('node:crypto');
const config = require('../config');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password, stored) {
  try {
    const [algo, n, saltB64, hashB64] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: SCRYPT.r, p: SCRYPT.p });
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

const b64url = (input) => Buffer.from(input).toString('base64url');

function signJwt(payload, ttlSec = config.accessTokenTtlSec) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const body = { ...payload, iat: now, exp: now + ttlSec, iss: 'mediaccess', jti: crypto.randomUUID() };
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(body))}`;
  const sig = crypto.createHmac('sha256', config.jwtSecret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyJwt(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  let header;
  try { header = JSON.parse(Buffer.from(h, 'base64url').toString()); } catch { return null; }
  if (header.alg !== 'HS256') return null; // block "alg: none" & algorithm confusion
  const expected = crypto.createHmac('sha256', config.jwtSecret).update(`${h}.${p}`).digest();
  const given = Buffer.from(s, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(p, 'base64url').toString()); } catch { return null; }
  if (payload.iss !== 'mediaccess') return null;
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

function bookingRef() {
  return 'MA-' + crypto.randomBytes(4).toString('hex').toUpperCase();
}

module.exports = { hashPassword, verifyPassword, signJwt, verifyJwt, randomToken, sha256, bookingRef };
