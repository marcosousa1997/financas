// Guarda a app para abrir sem internet. Os dados do Supabase nunca passam pela cache.
const V = 'financas-v46';
const SHELL = ['./', './index.html', './novo.html', './manifest-novo.webmanifest', './icon-novo-180.png', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.hostname.endsWith('supabase.co')) return;
  if (url.origin === location.origin && url.pathname.endsWith('/quotes.json')) { e.respondWith(fetch(req).catch(() => caches.match(req))); return; }
  if (req.mode === 'navigate' && url.origin === location.origin && url.pathname.endsWith('/novo.html')) {
    e.respondWith(fetch(req).catch(() => caches.match('./novo.html')));   // atalho "novo movimento": nunca substitui o index em cache
    return;
  }
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(r => { const c = r.clone(); caches.open(V).then(x => x.put('./index.html', c)); return r; })
      .catch(() => caches.match('./index.html')));
    return;
  }
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
    if (r.ok && (url.origin === location.origin || /jsdelivr|cdnjs|fonts\.(googleapis|gstatic)/.test(url.hostname))) { const c = r.clone(); caches.open(V).then(x => x.put(req, c)); }
    return r;
  })));
});
