// Local-only server: serves the React build and a few read-only API routes.
import http from 'node:http';
import { pipeline } from 'node:stream';
import { readRange } from './lib/spaces.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authEnabled, clearedCookie, isLoggedIn, login, loginPage, logout, sessionCookie } from './lib/auth.js';
import { getFiles } from './lib/cache.js';
import { progress } from './lib/pool.js';
import { markDuplicates, scanLinks } from './lib/report.js';
import { loadScan, removeSource, saveScan } from './lib/scanStore.js';

const PORT = Number(process.env.PORT) || 5178;
const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript','.css': 'text/css' };

// The scan runs in the background, because a big one takes many minutes.
let job = { state: 'idle' };

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function body(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1_000_000) throw new Error('Request is too large');
  }
  return JSON.parse(text || '{}');
}

const list = (value) => (Array.isArray(value) ? value.map((v) => String(v).trim()).filter(Boolean) : []);

async function runScan(input) {
  try {
    const cached = await getFiles();
    const files = markDuplicates(cached.files.map((f) => ({ ...f })));
    progress.text = 'Starting the scan…';
    const scan = await scanLinks(files, {
      websites: list(input.websites),
      bucket: input.bucket !== false,
      maxPages: Math.min(Math.max(Number(input.maxPages) || 5000, 1), 20000),
    });
    await saveScan(cached.listedAt, files, scan);
    job = { state: 'done' };
  } catch (error) {
    console.error(error.name, error.message);
    job = { state: 'error', error: `${error.name}: ${error.message}` };
  }
  progress.text = '';
}

http.createServer(async (req, res) => {
  // Refuse other host names so no outside web page can read the data through the browser.
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) {
    return send(res, 403, { error: 'Localhost only' });
  }
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');

    if (authEnabled()) {
      if (pathname === '/login') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(loginPage);
      }
      if (pathname === '/api/login' && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'JSON required' });
        const { user, password } = await body(req);
        const token = login(user, password);
        if (token === 'locked') return send(res, 429, { error: 'Too many wrong tries. Wait 5 minutes.' });
        if (!token) return send(res, 401, { error: 'Wrong user name or password' });
        res.setHeader('set-cookie', sessionCookie(token));
        return send(res, 200, { ok: true });
      }
      if (pathname === '/api/logout') {
        logout(req);
        res.writeHead(302, { location: '/login', 'set-cookie': clearedCookie });
        return res.end();
      }
      if (!isLoggedIn(req)) {
        if (pathname.startsWith('/api/')) return send(res, 401, { error: 'Please log in' });
        res.writeHead(302, { location: '/login' });
        return res.end();
      }
    }

    // PDF bytes for the thumbnails, so the bucket needs no CORS rule.
    if (pathname === '/api/pdf' && req.method === 'GET') {
      const key = searchParams.get('key') ?? '';
      if (!/\.pdf$/i.test(key)) return send(res, 400, { error: 'PDF files only' });
      const object = await readRange(searchParams.get('bucket'), key, req.headers.range);
      // The viewer may have given up while Spaces was answering.
      if (res.destroyed) return object.Body.destroy();
      res.writeHead(object.ContentRange ? 206 : 200, {
        'content-type': 'application/pdf',
        'content-length': object.ContentLength,
        'accept-ranges': 'bytes',
        'x-content-type-options': 'nosniff',
        ...(object.ContentRange && { 'content-range': object.ContentRange }),
      });
      // The viewer stops the first request early; that is not an error.
      return pipeline(object.Body, res, () => {});
    }

    if (pathname === '/api/progress') return send(res, 200, progress);
    if (pathname === '/api/job') return send(res, 200, job);
    if (pathname === '/api/files' && req.method === 'GET') {
      const cached = await getFiles(searchParams.has('fresh'));
      progress.text = '';
      const files = markDuplicates(cached.files.map((f) => ({ ...f })));
      const saved = await loadScan(cached.listedAt);
      if (saved) {
        for (const file of files) file.refs = saved.refs[`${file.bucket}/${file.key}`] ?? [];
      }
      return send(res, 200, {
        listedAt: cached.listedAt,
        files,
        scan: saved && { at: saved.at, counts: saved.counts, warnings: saved.warnings },
      });
    }
    if (pathname === '/api/scan/remove' && req.method === 'POST') {
      if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'JSON required' });
      if (job.state === 'running') return send(res, 409, { error: 'A scan is running, wait until it is done' });
      const { source } = await body(req);
      const cached = await getFiles();
      await removeSource(cached.listedAt, String(source));
      return send(res, 200, { ok: true });
    }
    if (pathname === '/api/scan' && req.method === 'POST') {
      if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'JSON required' });
      if (job.state === 'running') return send(res, 409, { error: 'A scan is already running' });
      const input = await body(req);
      job = { state: 'running' };
      runScan(input);
      return send(res, 202, job);
    }
    const file = path.join(DIST, pathname === '/' ? 'index.html' : pathname);
    if (!file.startsWith(DIST + path.sep)) return send(res, 404, { error: 'Not found' });
    const content = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(content);
  } catch (error) {
    // Too late for an error answer: just drop the connection, and keep the server running.
    if (res.headersSent || res.destroyed) return res.destroy();
    if (error.code === 'ENOENT') return send(res, 404, { error: 'Not found' });
    console.error(error.name, error.message);
    send(res, 500, { error: `${error.name}: ${error.message}` });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Tool is running: http://localhost:${PORT}`));
