// Push notifications: they arrive even when Kyo Chat is closed.
// Paste your VAPID PUBLIC key between the quotes. Never put the private key in this file.
const VAPID_PUBLIC_KEY = "BP94jNnuv6tLeHXMVhjn8yuhTGU2JtQFcVMjVQzr2bf8c-FXuiSufzkf0g4XNA3mDXXkY6qmPwAYq1bFD3oZ1Ow";
let pushOn = false;

const keyBytes = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
async function pushRegistration() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !await swReady) return null;
  return navigator.serviceWorker.ready;
}

// Matches this device's subscription to the "Browser notifications" switch
async function syncPush() {
  try {
    const reg = await pushRegistration();
    if (!reg || !me) return;
    let sub = await reg.pushManager.getSubscription();
    if (!prefs.notify || Notification.permission !== "granted") {
      pushOn = false;
      if (sub) { await db.from("push_subscriptions").delete().eq("endpoint", sub.endpoint); await sub.unsubscribe(); }
      return;
    }
    if (VAPID_PUBLIC_KEY.startsWith("PASTE")) return console.warn("Push is not set up: add your public key in push.js");
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
    const { keys: k } = sub.toJSON();
    const { error } = await db.rpc("save_push_subscription", { p_endpoint: sub.endpoint, p_p256dh: k.p256dh, p_auth: k.auth });
    if (error) throw error;
    pushOn = true;
  } catch (err) { pushOn = false; console.warn("Push notifications unavailable:", err.message); }
}

// After logging out, this device must stop getting that account's alerts
async function stopPush() {
  pushOn = false;
  try { await (await (await pushRegistration())?.pushManager.getSubscription())?.unsubscribe(); } catch {}
}
