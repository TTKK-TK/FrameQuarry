import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webm': 'video/webm', '.mp4': 'video/mp4', '.wav':'audio/wav', '.fqs':'application/octet-stream',
  '.md': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
}));

function fail(res, code, message, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(message);
}

// A paused video player seeks by requesting individual byte ranges.
function getRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 &&
    start <= end && end < size ? { start, end } : null;
}

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
  catch { return fail(res, 400, 'Invalid path'); }
  const requested = pathname.slice(1) + (pathname.endsWith('/') ? 'index.html' : '');
  if (requested.split(/[\\/]/).some(part => part.startsWith('.')) || requested.includes('\0')) return fail(res, 404, 'Not found');
  try {
    const file = await realpath(resolve(root, requested));
    const inside = relative(root, file);
    if (inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) return fail(res, 404, 'Not found');
    const info = await stat(file);
    const mime = types.get(extname(file));
    if (!info.isFile() || !mime) return fail(res, 404, 'Not found');
    const headers = { 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    const range = req.headers.range && getRange(req.headers.range, info.size);
    if (req.headers.range && !range) return fail(res, 416, 'Unsatisfiable range', { 'Content-Range': 'bytes */' + info.size });
    if (range) headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + info.size;
    headers['Content-Length'] = range ? range.end - range.start + 1 : info.size;
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD' || !info.size) return res.end();
    const stream = createReadStream(file, range || undefined);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  } catch { fail(res, 404, 'Not found'); }
});

const port = Number(process.env.PORT || 4173);
server.listen(port, '127.0.0.1', () => console.log('FrameQuarry: http://127.0.0.1:' + server.address().port));
