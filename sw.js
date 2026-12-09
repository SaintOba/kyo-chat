// Makes Kyo Chat installable, keeps a copy of the app files, and handles notification taps.
// Only the app's own files are cached. Messages and Supabase requests are never stored here.
const CACHE = "kyo-chat-v27";
const FILES = ["./", "index.html", "style.css", "config.js", "supabase.js", "icons.js", "crypto.js", "app.js", "media.js", "extras.js", "push.js", "settings.js", "turn.js", "calls.js", "groups.js", "info.js", "callbar.js", "groupcall.js", "attachments.js", "select.js", "more.js", "update.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "emoji/smile.svg", "emoji/laugh.svg", "emoji/love.svg", "emoji/cool.svg", "emoji/cry.svg", "emoji/angry.svg", "emoji/shock.svg", "emoji/wink.svg", "emoji/sleep.svg", "emoji/think.svg", "emoji/fire.svg", "emoji/heart.svg"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Newest version from the internet first; saved copy only when offline
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  const key = e.request.mode === "navigate" ? "./" : e.request;
  e.respondWith(fetch(e.request).then(res => {
    if (res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then(c => c.put(key, copy)));
    }
    return res;
  }).catch(async () => await caches.match(key, { ignoreSearch: true }) || Response.error()));
});

// A new message arrived while the app may be closed
self.addEventListener("push", e => {
  let data = {};
  try { data = e.data.json(); } catch {}
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    // If the app is on screen it already shows the message. iPhones require a notification every time.
    if (!/iphone|ipad|macintosh/i.test(navigator.userAgent) && list.some(c => c.visibilityState === "visible")) return;
    const title = data.username ? (data.group ? "" : "@") + data.username : "Kyo Chat";
    // A call: stays on screen, vibrates, and is replaced by the next ring
    if (data.call) {
      if (data.ts && Date.now() - data.ts > 60000) return;
      return self.registration.showNotification("📞 " + title, {
        body: data.body || "Incoming call", icon: "icons/icon-192.png", tag: "call-" + (data.id || ""), renotify: true,
        requireInteraction: true, vibrate: [400, 200, 400, 200, 400, 200, 400, 200, 400],
        data: { id: data.id, username: data.username, group: !!data.group, call: true }
      });
    }
    return self.registration.showNotification(title, {
      body: data.body || "New message", icon: "icons/icon-192.png", tag: data.id || "kyo", renotify: true,
      data: { id: data.id, username: data.username, group: !!data.group }
    });
  }));
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    if (!list.length) return self.clients.openWindow("./");
    list[0].postMessage({ open: e.notification.data });
    return list[0].focus();
  }));
});
