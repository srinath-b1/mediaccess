'use strict';
/**
 * MediAccess server entry point.
 * Request pipeline:
 *   securityHeaders -> CORS -> rate limit (/api) -> JSON body parser (100 KB cap)
 *   -> route-level middleware (authenticate -> requirePermission) -> handler
 *   -> central error handler -> access log
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
require('./db');
const { Router, HttpError, enhance, readJsonBody, runChain } = require('./lib/http');
const { securityHeaders, cors, globalLimiter } = require('./middleware/security');
const { accessLog, setAuditHook } = require('./services/audit');
const realtime = require('./services/realtime');
const { ensureOwner, seedDemo } = require('./seed');

const router = new Router();
require('./routes/public')(router);
require('./routes/auth')(router);
require('./routes/appointments')(router);
require('./routes/schedule')(router);
require('./routes/admin')(router);
require('./routes/notifications')(router);

// Stream audit events live to anyone allowed to read the audit log
setAuditHook((record) => realtime.toPermission('audit:read', 'audit:new', record));

/* ------------------------------ static files ------------------------------ */
const PUBLIC_DIR = path.join(config.root, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};
const PAGE_ALIASES = { '/': '/index.html', '/login': '/login.html', '/app': '/app.html', '/book': '/index.html' };

function serveStatic(req, res) {
  let urlPath = PAGE_ALIASES[req.path] || req.path;
  let filePath;
  try { filePath = path.normalize(path.join(PUBLIC_DIR, decodeURIComponent(urlPath))); } catch { filePath = ''; }
  // Path traversal protection: resolved path must stay inside /public
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      const notFound = path.join(PUBLIC_DIR, '404.html');
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(notFound).on('error', () => res.end('Not found')).pipe(res);
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ------------------------------- dispatcher ------------------------------- */
async function handle(req, res) {
  const started = performance.now();
  enhance(req, res, { trustProxy: config.trustProxy });
  res.on('finish', () => { if (req.path.startsWith('/api/')) accessLog(req, res, started); });
  try {
    await runChain([securityHeaders, cors], req, res);
    if (res.writableEnded) return;

    if (!req.path.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      return serveStatic(req, res);
    }

    const isStream = req.path.startsWith('/api/realtime/') && req.method === 'GET';
    if (!isStream) await runChain([globalLimiter], req, res);

    const match = router.match(req.method, req.path);
    if (!match) throw new HttpError(404, 'API route not found');
    if (match.methodNotAllowed) throw new HttpError(405, 'Method not allowed');
    req.params = match.params;
    req.body = await readJsonBody(req);
    await runChain(match.route.handlers, req, res);
    if (!res.headersSent && !isStream) throw new HttpError(500, 'No response');
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error('[error]', req.method, req.path, err);
    if (!res.headersSent) {
      res.json(status, {
        error: status === 500 ? 'Internal server error' : err.message, // never leak stack traces
        ...(err.details ? { details: err.details } : {}),
      });
    }
  }
}

/* --------------------------------- start ---------------------------------- */
ensureOwner();
if (config.seedDemo) seedDemo();

const server = http.createServer(handle);
server.headersTimeout = 20_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 10_000;

if (require.main === module) {
  server.listen(config.port, config.host, () => {
    console.log(`\n  🏥  ${config.hospitalName} is running`);
    console.log(`  ➜  ${config.appUrl}`);
    console.log(`  ➜  Owner login: ${config.owner.email}${config.isProd ? '' : ' / ' + config.owner.password}\n`);
  });
}

function shutdown() {
  console.log('Shutting down...');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

module.exports = { server };
