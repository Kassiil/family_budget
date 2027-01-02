const VERSION = 'budget-v11';
const SHELL = [
  './', './index.html', './styles.css', './app.js', './manifest.json',
  './icon.svg', './icon-192.svg', './icon-512.svg', './icon-maskable.svg'
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await Promise.allSettled(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' }))));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => { if (e.data === 'skip-waiting') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (/supabase|auth\/v1|rest\/v1|realtime/.test(url.href)) return;

  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const c = await caches.open(VERSION);
        c.put('./index.html', fresh.clone());
        return fresh;
      } catch {
        return (await caches.match('./index.html')) || (await caches.match('./')) || Response.error();
      }
    })());
    return;
  }

  const isFont = /fonts\.(googleapis|gstatic)\.com/.test(url.host);
  const isSame = url.origin === self.location.origin;
  if (!isSame && !isFont) return;

  e.respondWith((async () => {
    const cached = await caches.match(req);
    const network = fetch(req).then(async (res) => {
      if (res && res.status === 200) { const c = await caches.open(VERSION); c.put(req, res.clone()); }
      return res;
    }).catch(() => null);
    return cached || (await network) || Response.error();
  })());
});