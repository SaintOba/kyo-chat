// Shows an "Update" button next to the app name when a newer version of Kyo Chat has been uploaded.
const WATCH = ["index.html", "style.css", "app.js", "media.js", "extras.js", "settings.js", "calls.js", "groups.js", "groupcall.js",
  "info.js", "attachments.js", "select.js", "crypto.js", "icons.js", "turn.js", "sw.js"];
let versionAtStart = null, updateShown = false;

// A fingerprint of the files on the server; it changes whenever any of them is replaced
async function versionStamp() {
  try {
    const parts = await Promise.all(WATCH.map(async f => {
      const r = await fetch(f, { method: "HEAD", cache: "no-store" });
      return r.ok ? r.headers.get("etag") || r.headers.get("last-modified") || "" : "x";
    }));
    return parts.join("|");
  } catch { return null; }
}
function showUpdate() {
  if (updateShown) return;
  updateShown = true;
  $("updateBtn").hidden = false;
}
async function checkUpdate() {
  if (updateShown) return;
  const now = await versionStamp();
  if (!now) return;
  if (versionAtStart === null) versionAtStart = now;
  else if (now !== versionAtStart) showUpdate();
}
$("updateBtn").onclick = () => {
  if ((typeof call !== "undefined" && call) || window.inGroupCall?.()) {
    if (!confirm("You're on a call. Updating will end it. Update now?")) return;
  }
  location.reload();
};
checkUpdate();
setInterval(checkUpdate, 3 * 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkUpdate(); });
window.addEventListener("online", checkUpdate);
// The service worker also tells us when a new copy of the app has been installed
const hadWorker = !!navigator.serviceWorker?.controller;
navigator.serviceWorker?.addEventListener("controllerchange", () => { if (hadWorker) showUpdate(); });
