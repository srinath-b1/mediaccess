'use strict';
/**
 * Real-time layer using Server-Sent Events (SSE).
 * Every database write that matters (slot booked, appointment updated,
 * notification created, audit event) is pushed instantly to connected
 * browsers, so all dashboards stay live without polling.
 *
 * Security: EventSource cannot send an Authorization header, so an
 * authenticated client first exchanges its JWT for a single-use ticket
 * (30 s lifetime) and opens the stream with ?ticket=...  JWTs therefore
 * never appear in URLs or server logs.
 */
const { randomToken } = require('../lib/crypto');

const clients = new Map(); // id -> { res, user|null }
const tickets = new Map(); // ticket -> { user, expires }
let nextId = 1;

function issueTicket(user) {
  const t = randomToken(24);
  tickets.set(t, { user, expires: Date.now() + 30_000 });
  return t;
}

function redeemTicket(t) {
  const entry = tickets.get(t);
  tickets.delete(t);
  if (!entry || entry.expires < Date.now()) return null;
  return entry.user;
}

function connect(req, res, user) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const id = nextId++;
  clients.set(id, { res, user });
  send(res, 'connected', { id, role: user?.role || 'public' });
  req.on('close', () => clients.delete(id));
}

function send(res, event, data) {
  try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* client gone */ }
}

function broadcast(filter, event, data) {
  for (const c of clients.values()) if (filter(c)) send(c.res, event, data);
}

const toPublic = (event, data) => broadcast(() => true, event, data);
const toUser = (userId, event, data) => broadcast((c) => c.user?.id === userId, event, data);
const toRole = (role, event, data) => broadcast((c) => c.user?.role === role, event, data);
const toPermission = (perm, event, data) => broadcast((c) => c.user?.permissions?.includes(perm), event, data);

// heartbeat keeps proxies from closing idle connections; also purge stale tickets
setInterval(() => {
  for (const c of clients.values()) { try { c.res.write(': ping\n\n'); } catch { /* ignore */ } }
  const now = Date.now();
  for (const [t, e] of tickets) if (e.expires < now) tickets.delete(t);
}, 25_000).unref();

const stats = () => ({ connected: clients.size, authenticated: [...clients.values()].filter((c) => c.user).length });

module.exports = { issueTicket, redeemTicket, connect, toPublic, toUser, toRole, toPermission, stats };
