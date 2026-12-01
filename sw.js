// Only application assets are eligible for caching. Local videos use blob: URLs.
importScripts('./offline-manifest.js');
const base = self.registration.scope;
const prefix = 'framequarry/' + new URL(base).pathname + '/';
const cacheName = prefix + self.OFFLINE_MANIFEST.version;
const media = new Set(self.OFFLINE_MANIFEST.files.filter(name => /\.(?:webm|wav)$/.test(name)).map(name=>new URL(name,base).href));
const items = new Set(self.OFFLINE_MANIFEST.files.map((name) => new URL(name, base).href));

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.addAll([...items].map((url) => new Request(url, { cache: 'reload' }))))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
      }
      await self.clients.claim();
    })()
  );
});

async function rangeResponse(response, range) {
  const bytes = await response.blob();
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  let start, end;
  if (match && (match[1] || match[2])) {
    start = match[1] ? Number(match[1]) : Math.max(0, bytes.size - Number(match[2]));
    end = match[1] && match[2] ? Math.min(bytes.size - 1, Number(match[2])) : bytes.size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= bytes.size) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + bytes.size } });
  }
  return new Response(bytes.slice(start, end + 1), {
    status: 206,
    headers: {
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': response.headers.get('Content-Type') || 'video/webm',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.size,
    },
  });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.hash = '';
  url.search = '';
  const file = url.pathname.endsWith('/') ? new URL('index.html', url).href : url.href;
  if (!items.has(file)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      const stored = await cache.match(file);
      if (!stored) return fetch(request);
      const range = request.headers.get('Range');
      return range && media.has(file) ? rangeResponse(stored, range) : stored;
    })()
  );
});
