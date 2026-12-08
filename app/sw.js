// Service worker do Espaço Due: cache offline + notificações push (FCM)
const VERSAO = 'due-app-v11';
const SHELL = ['/app/', '/app/index.html', '/app/styles.css', '/app/app.js', '/app/agenda.js', '/app/fisio.js', '/app/config.js', '/app/manifest.webmanifest',
  '/app/img/logo-dark.png', '/app/img/logo-light.png', '/app/img/icon-192.png', '/app/img/favicon.png'];

importScripts('/app/config.js');
try {
  const FB = 'https://www.gstatic.com/firebasejs/13.4.0';
  importScripts(`${FB}/firebase-app-compat.js`, `${FB}/firebase-messaging-compat.js`);
  if (self.APP_CONFIG?.firebase?.apiKey && !self.APP_CONFIG.firebase.apiKey.startsWith('COLE')) {
    firebase.initializeApp(self.APP_CONFIG.firebase);
    const messaging = firebase.messaging();
    // Mensagens só com "data" (sem "notification") são exibidas aqui.
    // As que trazem "notification" o próprio Firebase já exibe.
    messaging.onBackgroundMessage((p) => {
      if (p.notification) return;
      const d = p.data || {};
      self.registration.showNotification(d.title || 'Espaço Due', {
        body: d.body || '', icon: '/app/img/icon-192.png', badge: '/app/img/icon-192.png', data: { link: d.link || '/app/' },
      });
    });
  }
} catch (e) {
  console.warn('Firebase Messaging indisponível no SW', e);
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSAO).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSAO).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Rede primeiro para o app (sempre pega a versão nova), cache como reserva offline.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Só cuida do app (/app/); o site institucional fica fora do cache.
  const mesmoSite = url.origin === location.origin && url.pathname.startsWith('/app/');
  const sdk = url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/');
  if (!mesmoSite && !sdk) return;
  if (sdk) {
    e.respondWith(caches.match(req).then((r) => r || fetch(req).then((res) => {
      const copia = res.clone(); caches.open(VERSAO).then((c) => c.put(req, copia)); return res;
    })));
    return;
  }
  e.respondWith(fetch(req).then((res) => {
    if (res.ok) { const copia = res.clone(); caches.open(VERSAO).then((c) => c.put(req, copia)); }
    return res;
  }).catch(() => caches.match(req).then((r) => r || caches.match('/app/index.html'))));
});

self.addEventListener('notificationclick', (e) => {
  // Notificações do FCM (com FCM_MSG) são tratadas pelo SDK.
  if (e.notification.data?.FCM_MSG) return;
  e.notification.close();
  const link = e.notification.data?.link || '/app/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const aberto = cs.find((c) => new URL(c.url).origin === location.origin);
    if (aberto) { aberto.focus(); return aberto.navigate(link).catch(() => {}); }
    return self.clients.openWindow(link);
  }));
});
