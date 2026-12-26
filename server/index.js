// HTTP server on Node's built-in http module: static files + JSON API + SSE.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { state, save, flush, summary } from './store.js';
import * as orch from './orchestrator.js';
import { subscribe } from './events.js';
import { saveUpload, MAX_UPLOAD } from './uploads.js';
import { listPrs } from './prs.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json',
};

// Vendor files served straight from node_modules.
const VENDOR = {
  '/vendor/lucide.js': join(ROOT, 'node_modules/lucide/dist/umd/lucide.min.js'),
};
const VENDOR_DIRS = {
  '/vendor/inter/': join(ROOT, 'node_modules/@fontsource-variable/inter') + '/',
};

const routes = [
  ['GET', /^\/api\/state$/, () => summary()],
  ['GET', /^\/api\/threads\/([\w-]+)$/, (_, [id]) => orch.getThread(id)],
  ['PATCH', /^\/api\/threads\/([\w-]+)$/, (b, [id]) => orch.updateThread(id, b)],
  ['GET', /^\/api\/prs$/, (_, __, url) => {
    const t = orch.getThread(url.searchParams.get('threadId') || 'coordinator');
    const projects = t.kind === 'coordinator' ? state.projects : state.projects.filter((p) => p.id === t.projectId);
    return listPrs(projects, { fresh: url.searchParams.has('fresh') });
  }],
  ['POST', /^\/api\/threads\/([\w-]+)\/messages$/, (b, [id]) => orch.send(id, b.text, { attachments: b.attachments, contextProjectId: b.contextProjectId })],
  ['POST', /^\/api\/threads\/([\w-]+)\/stop$/, (_, [id]) => ({ stopped: orch.stop(id) })],
  ['POST', /^\/api\/threads\/([\w-]+)\/reset$/, (_, [id]) => (orch.resetThread(id), { ok: true })],
  ['POST', /^\/api\/threads\/([\w-]+)\/status$/, (b, [id]) => (orch.setStatus(id, b.status), { ok: true })],
  ['DELETE', /^\/api\/threads\/([\w-]+)$/, (_, [id]) => (orch.removeThread(id), { ok: true })],
  ['POST', /^\/api\/projects$/, (b) => orch.addProject(b)],
  ['PATCH', /^\/api\/projects\/([\w-]+)$/, (b, [id]) => orch.updateProject(id, b)],
  ['DELETE', /^\/api\/projects\/([\w-]+)$/, (_, [id]) => (orch.removeProject(id), { ok: true })],
  ['POST', /^\/api\/tasks$/, (b) => orch.createTask(b)],
  ['PATCH', /^\/api\/settings$/, (b) => {
    for (const k of ['model', 'taskPermissionMode', 'coordinatorCwd', 'autoForward']) if (k in b) state.settings[k] = String(b[k]);
    save();
    return state.settings;
  }],
];

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/events') return subscribe(req, res);
    if (url.pathname.startsWith('/api/')) {
      // Reject cross-site requests: this server can run code on your machine.
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return json(res, 403, { error: 'Bad origin' });
      if (req.method === 'POST' && url.pathname === '/api/uploads') {
        const buf = await rawBody(req, MAX_UPLOAD);
        return json(res, 200, saveUpload(url.searchParams.get('name'), buf, req.headers['content-type']));
      }
      for (const [method, re, handler] of routes) {
        const m = req.method === method && url.pathname.match(re);
        if (m) return json(res, 200, await handler(await body(req), m.slice(1), url));
      }
      return json(res, 404, { error: 'Not found' });
    }
    return serveStatic(url.pathname, res);
  } catch (err) {
    json(res, err.status || 500, { error: err.message });
  }
});

async function serveStatic(pathname, res) {
  let file = VENDOR[pathname];
  const dir = Object.keys(VENDOR_DIRS).find((prefix) => pathname.startsWith(prefix));
  if (!file && dir) {
    file = join(VENDOR_DIRS[dir], normalize(pathname.slice(dir.length)));
    if (!file.startsWith(VENDOR_DIRS[dir])) return json(res, 403, { error: 'Forbidden' });
  }
  if (!file) {
    const rel = normalize(pathname === '/' ? '/index.html' : pathname);
    file = join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC)) return json(res, 403, { error: 'Forbidden' });
  }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    // SPA fallback
    if (!extname(pathname)) return serveStatic('/', res);
    json(res, 404, { error: 'Not found' });
  }
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data ?? null));
}

async function rawBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw orch.httpError(413, `File too large (max ${Math.round(limit / 1048576)} MB)`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function body(req) {
  if (req.method === 'GET' || req.method === 'DELETE') return {};
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1e6) throw orch.httpError(413, 'Body too large');
  }
  try { return raw ? JSON.parse(raw) : {}; } catch { throw orch.httpError(400, 'Invalid JSON'); }
}

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flush(); process.exit(0); });

server.listen(PORT, HOST, () => console.log(`Orchestration Agent on http://${HOST}:${PORT}`));
