// Serves the locked website (see tools/app/locked_site.py): every address is read from site/ and decrypted.
const SCOPE = new URL(self.registration.scope).pathname;
const OPEN = new Set(['unlock-sw.js', 'lock.json', 'robots.txt', 'favicon.svg']);
const DAYS = 14;   // the browser forgets the key after this
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', ico: 'image/x-icon',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf',
  xml: 'application/xml', txt: 'text/plain; charset=utf-8', csv: 'text/csv', tsv: 'text/tab-separated-values', wasm: 'application/wasm',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', webmanifest: 'application/manifest+json' };
const KEY_URL = new URL('__twin_key', self.registration.scope).href;
let key = null;
async function forget() { key = null; await caches.delete('twin-lock'); }
async function getKey() {
  if (key) return key;
  const saved = await (await caches.open('twin-lock')).match(KEY_URL);
  if (!saved) return null;
  try {   // a key from an older copy of this worker, or an old one: ask for the password again
    const { raw, at } = await saved.json();
    if (!(Date.now() - at <= DAYS * 864e5)) throw new Error('expired');
    key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)), 'AES-GCM', false, ['decrypt']);
    return key;
  } catch { await forget(); return null; }
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', (e) => {
  const reply = (m) => e.source?.postMessage(m);
  if (e.data?.type === 'twin-key') {
    key = null;
    const raw = btoa(String.fromCharCode(...new Uint8Array(e.data.raw)));
    e.waitUntil(caches.open('twin-lock').then((c) => c.put(KEY_URL, new Response(JSON.stringify({ raw, at: Date.now() })))).then(() => reply({ type: 'twin-key-saved' })));
  } else if (e.data?.type === 'twin-has-key') e.waitUntil(getKey().then((k) => reply({ type: 'twin-has-key', has: !!k })));
});
async function decrypt(res, k) {
  const box = new Uint8Array(await res.arrayBuffer());
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.slice(0, 12) }, k, box.slice(12)));
}
const locked = (request, rel, search) => {
  if (rel === '' || rel === 'index.html') return fetch(request);   // the password page
  return request.mode === 'navigate' ? Response.redirect(`${SCOPE}?to=${encodeURIComponent(rel + search)}`, 302) : new Response('Locked', { status: 403 });
};
async function serve(request, rel, search) {
  const k = await getKey();
  if (!k) return locked(request, rel, search);
  const tries = rel === '' || rel.endsWith('/') ? [rel + 'index.html'] : /\.[a-z0-9]+$/i.test(rel.split('/').pop()) ? [rel] : [rel + '.html', rel + '/index.html'];
  for (const t of tries) {
    const res = await fetch(SCOPE + 'site/' + t);
    if (!res.ok) continue;
    if (t === rel + '/index.html') return Response.redirect(SCOPE + rel + '/' + search, 301);   // relative links need the slash
    let plain;
    try { plain = await decrypt(res, k); } catch { await forget(); return locked(request, rel, search); }   // the password has changed since
    const type = TYPES[t.split('.').pop().toLowerCase()] || 'application/octet-stream';
    const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get('Range') || '');
    if (!range) return new Response(plain, { headers: { 'Content-Type': type, 'Content-Length': plain.length } });
    const start = range[1] ? +range[1] : Math.max(0, plain.length - +range[2]);
    const end = range[1] && range[2] ? Math.min(+range[2], plain.length - 1) : plain.length - 1;
    return new Response(plain.slice(start, end + 1), { status: 206, headers: { 'Content-Type': type, 'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${plain.length}`, 'Accept-Ranges': 'bytes' } });   // video asks for ranges
  }
  if (request.mode !== 'navigate') return new Response('Not found', { status: 404 });
  const page = await fetch(SCOPE + 'site/404.html');
  return new Response(await decrypt(page, k), { status: 404, headers: { 'Content-Type': TYPES.html } });
}
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(SCOPE)) return;
  const rel = decodeURIComponent(url.pathname.slice(SCOPE.length));
  if (OPEN.has(rel) || rel.startsWith('site/')) return;
  e.respondWith(serve(e.request, rel, url.search).catch(() => fetch(e.request)));   // never break the page
});
