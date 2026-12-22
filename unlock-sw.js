// Decrypts the locked example's files (see tools/app/lock_site.py) for the browser that knows the password.
const LOCKED = /\/app\/(mock-jy|files)\//;
const TYPES = { json: 'application/json', js: 'text/javascript', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', mp4: 'video/mp4', csv: 'text/csv', tsv: 'text/tab-separated-values', txt: 'text/plain' };
const KEY_URL = new URL('__twin_key', self.registration.scope).href;
let key = null;
async function getKey() {
  if (key) return key;
  const saved = await (await caches.open('twin-lock')).match(KEY_URL);
  if (saved) key = await crypto.subtle.importKey('raw', await saved.arrayBuffer(), 'AES-GCM', false, ['decrypt']);
  return key;
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', (e) => {
  if (e.data?.type !== 'twin-key') return;
  key = null;
  e.waitUntil(caches.open('twin-lock').then((c) => c.put(KEY_URL, new Response(e.data.raw))).then(() => e.source?.postMessage({ type: 'twin-key-saved' })));
});
async function open(request) {
  const k = await getKey();
  if (!k) return new Response('Locked: open the example page and enter the password.', { status: 403 });
  const res = await fetch(request.url, { cache: 'force-cache' });
  if (!res.ok) return res;
  const box = new Uint8Array(await res.arrayBuffer());
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.slice(0, 12) }, k, box.slice(12)));
  const type = TYPES[new URL(request.url).pathname.split('.').pop().toLowerCase()] || 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get('Range') || '');
  if (!range) return new Response(plain, { headers: { 'Content-Type': type, 'Content-Length': plain.length } });
  const start = range[1] ? +range[1] : Math.max(0, plain.length - +range[2]);
  const end = range[1] && range[2] ? Math.min(+range[2], plain.length - 1) : plain.length - 1;
  return new Response(plain.slice(start, end + 1), { status: 206, headers: { 'Content-Type': type, 'Content-Length': end - start + 1,
    'Content-Range': `bytes ${start}-${end}/${plain.length}`, 'Accept-Ranges': 'bytes' } });   // video asks for ranges
}
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === 'GET' && url.origin === location.origin && LOCKED.test(url.pathname)) e.respondWith(open(e.request));
});
