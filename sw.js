// Shows notifications and reopens the chat when one is tapped
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    if (!list.length) return self.clients.openWindow("./");
    list[0].postMessage({ open: e.notification.data });
    return list[0].focus();
  }));
});
