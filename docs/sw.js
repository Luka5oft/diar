// Service worker – zvyš verzi při změně seznamu souborů.
const CACHE = 'diar-v15';
const SHELL = [
  './', './index.html', './style.css', './app.js', './config.js', './push.js', './push-config.js', './push.css', './shop.js', './skins.css', './calendar.js', './calendar.css', './account.js', './account.css', './admin.js', './supcal.js', './projects.js', './projects.css', './categories.js', './categories.css', './subtasks.js', './priprava.js', './priprava.css', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Vlastní soubory: nejdřív síť (hned vidíš novou verzi), offline z cache.
  if (url.origin === self.location.origin) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))),
    );
    return;
  }

  // Knihovna z CDN (verze se nemění často): nejdřív cache.
  if (url.hostname === 'cdn.jsdelivr.net') {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })),
    );
  }
  // Supabase API se necachuje.
});

// --- Push ---
// Tlačítka Odložit / Hotovo ukazují jen Chrome/Edge (a nové Firefoxy); Safari/iPhone je nemá,
// tam se po klepnutí na upozornění otevře v aplikaci nabídka odložení.
const minLabel = (m) => (m % 60 === 0 ? `${m / 60} h` : `${m} min`);

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { body: e.data?.text() }; }
  const opts = {
    body: data.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: data.tag,
    silent: !!data.silent,
    data: { url: data.url || './', task: data.task || null, min: data.snooze_min || 10 },
  };
  if (data.task) {
    opts.actions = [
      { action: 'snooze', title: `Odložit o ${minLabel(data.snooze_min || 10)}` },
      { action: 'done', title: 'Hotovo' },
    ];
  }
  e.waitUntil(Promise.all([
    self.registration.showNotification(data.title || 'Diář', opts),
    // počet úkolů po termínu na ikoně (iOS/Android PWA; jinde tiše nic)
    (typeof data.badge === 'number' && self.navigator?.setAppBadge)
      ? self.navigator.setAppBadge(data.badge).catch(() => {}) : Promise.resolve(),
  ]));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { url, task, min } = e.notification.data || {};
  const action = e.action || (task ? 'open' : '');
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const msg = { type: 'notif-action', action, task, min };
      if (task && list.length) {
        // aplikace už běží: provede se v ní; tlačítka bez přepnutí do okna
        for (const c of list) c.postMessage(msg);
        if (action === 'open') return list[0].focus();
        return undefined;
      }
      if (task) {
        const q = new URLSearchParams({ a: action, t: task, m: String(min || 10) });
        return self.clients.openWindow(`./?${q}`);
      }
      const target = new URL(url || './', self.registration.scope).href;
      for (const c of list) if ('focus' in c) { c.navigate(target); return c.focus(); }
      return self.clients.openWindow(target);
    }),
  );
});
