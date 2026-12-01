'use strict';
/**
 * Schema-style input validation. Every API input passes through `validate`,
 * which whitelists fields (unknown fields are dropped), trims strings,
 * enforces types/lengths/patterns and returns clean data or a 422 error.
 */
const { HttpError } = require('./http');

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i;
const PHONE = /^\+?[0-9\s-]{7,20}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
const COLOR = /^#[0-9a-f]{6}$/i;

const rules = {
  string: (o = {}) => ({ type: 'string', ...o }),
  int: (o = {}) => ({ type: 'int', ...o }),
  bool: (o = {}) => ({ type: 'bool', ...o }),
  enum: (values, o = {}) => ({ type: 'enum', values, ...o }),
  array: (o = {}) => ({ type: 'array', ...o }),
};

function validate(input, schema) {
  const out = {};
  const errors = {};
  for (const [field, rule] of Object.entries(schema)) {
    let v = input?.[field];
    if (v === undefined || v === null || v === '') {
      if (rule.required) errors[field] = 'is required';
      else if (rule.default !== undefined) out[field] = rule.default;
      continue;
    }
    switch (rule.type) {
      case 'string': {
        if (typeof v !== 'string') { errors[field] = 'must be text'; break; }
        v = v.trim();
        if (rule.lower) v = v.toLowerCase();
        if (rule.min && v.length < rule.min) { errors[field] = `must be at least ${rule.min} characters`; break; }
        if (v.length > (rule.max || 500)) { errors[field] = `must be at most ${rule.max || 500} characters`; break; }
        if (rule.pattern && !rule.pattern.test(v)) { errors[field] = rule.message || 'has an invalid format'; break; }
        out[field] = v;
        break;
      }
      case 'int': {
        const n = Number(v);
        if (!Number.isInteger(n)) { errors[field] = 'must be a whole number'; break; }
        if (rule.min !== undefined && n < rule.min) { errors[field] = `must be >= ${rule.min}`; break; }
        if (rule.max !== undefined && n > rule.max) { errors[field] = `must be <= ${rule.max}`; break; }
        out[field] = n;
        break;
      }
      case 'bool':
        if (typeof v !== 'boolean') { errors[field] = 'must be true/false'; break; }
        out[field] = v;
        break;
      case 'enum':
        if (!rule.values.includes(v)) { errors[field] = `must be one of: ${rule.values.join(', ')}`; break; }
        out[field] = v;
        break;
      case 'array':
        if (!Array.isArray(v) || v.length > (rule.max || 200)) { errors[field] = 'must be a list'; break; }
        out[field] = v;
        break;
      default:
        break;
    }
  }
  if (Object.keys(errors).length) throw new HttpError(422, 'Validation failed', errors);
  return out;
}

/** Strong password: 8+ chars with upper, lower, digit and symbol. */
const PASSWORD = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,128}$/;

const idParam = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
};

module.exports = { validate, rules, idParam, EMAIL, PHONE, DATETIME, DATE, TIME, COLOR, PASSWORD };
