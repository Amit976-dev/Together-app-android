// Keeps the app itself on the phone, so it opens instantly and even without a connection.
// Films, messages and account data always come from the network and are never stored here.
const NAME = "together-%VERSION%", FILES = %FILES%;
addEventListener("install", (e) => e.waitUntil(caches.open(NAME).then((c) => c.addAll(FILES)).then(() => skipWaiting())));
addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== NAME).map((k) => caches.delete(k)))).then(() => clients.claim())));
addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || /^\/(api|m|i|ws|health)(\/|$)/.test(u.pathname)) return;
  if (e.request.mode === "navigate") e.respondWith(fetch(e.request).catch(() => caches.match("/")));
  else if (FILES.includes(u.pathname)) e.respondWith(caches.match(u.pathname).then((r) => r || fetch(e.request)));
});
addEventListener("push", (e) => e.waitUntil((async () => {
  const m = e.data?.json() ?? {}, apple = /Apple/.test(navigator.vendor || "") || /iPhone|iPad/.test(navigator.userAgent);
  // Already looking at the app: it shows the news itself. (iPhones require every push to be shown.)
  if (!apple && (await clients.matchAll({ type: "window" })).some((c) => c.visibilityState === "visible")) return;
  await registration.showNotification(m.title || "Together", { body: m.body, tag: m.tag, icon: "/icon-192.png", badge: "/badge.png", vibrate: [80, 60, 80], data: m.url || "/" });
})()));
addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: "window" }).then((cs) => {
    if (!cs[0]) return clients.openWindow(e.notification.data);
    cs[0].postMessage({ go: e.notification.data });
    return cs[0].focus();
  }));
});
