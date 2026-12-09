// Minimise a call to keep chatting. A green bar at the top shows the call; tap it to come back.
let callMin = null;
function minimizeCall() {
  const d = call ? $("callBox") : gc ? $("gcBox") : null;
  if (!d) return;
  d.classList.add("min");
  callMin = d;
  syncCallBar();
}
function expandCall() {
  callMin?.classList.remove("min");
  callMin = null;
  syncCallBar();
}
function syncCallBar() {
  const active = !!(call || gc);
  if (!active && callMin) { callMin.classList.remove("min"); callMin = null; }
  const show = !!callMin && active;
  $("callBar").hidden = !show;
  document.body.classList.toggle("incall", show);
  if (!show) return;
  $("callBarName").textContent = gc ? gc.name : $("callName").textContent;
  const time = gc ? $("gcTimer").textContent : $("callState").textContent;
  $("callBarTime").textContent = /^\d+:\d\d$/.test(time) ? time : "";
}
$("callMin").onclick = $("gcMin").onclick = minimizeCall;
$("callBarOpen").onclick = expandCall;
$("callBarEnd").onclick = () => { if (gc) leaveGroupCall(); else if (call) endCall(true); };
setInterval(syncCallBar, 500);

// Small floating video while minimised: the other person's video (or the current speaker in a group call)
function pipStream() {
  if (gc) {
    const peers = [...gc.peers.values()].filter(p => p.meta.video || p.meta.screen);
    return (peers.find(p => p.id === gc.speaking) || peers[0])?.stream || null;
  }
  const s = call?.video && call.answered !== false && $("remoteVideo").srcObject;
  return s && s.getVideoTracks().length ? s : null;
}
function syncPip(show) {
  const stream = show ? pipStream() : null, v = $("callPipVideo");
  $("callPip").hidden = !stream;
  if (v.srcObject !== stream) { v.srcObject = stream; if (stream) v.play().catch(() => {}); }
}
(() => {
  const pip = $("callPip");
  let drag = null;
  pip.addEventListener("pointerdown", e => {
    const r = pip.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, x: e.clientX, y: e.clientY, moved: false };
    pip.setPointerCapture(e.pointerId);
  });
  pip.addEventListener("pointermove", e => {
    if (!drag) return;
    if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 8) drag.moved = true;
    if (!drag.moved) return;
    const w = pip.offsetWidth, h = pip.offsetHeight;
    pip.style.left = Math.min(Math.max(0, e.clientX - drag.dx), innerWidth - w) + "px";
    pip.style.top = Math.min(Math.max(0, e.clientY - drag.dy), innerHeight - h) + "px";
    pip.style.right = "auto";
  });
  pip.addEventListener("pointerup", () => { const moved = drag?.moved; drag = null; if (!moved) expandCall(); });
})();

// Keep the screen on during a call
let wake = null;
async function keepAwake(on) {
  try {
    if (on && !wake && !document.hidden && navigator.wakeLock) {
      wake = await navigator.wakeLock.request("screen");
      wake.addEventListener("release", () => { wake = null; });
    } else if (!on && wake) { const w = wake; wake = null; await w.release(); }
  } catch { wake = null; }
}
setInterval(() => { keepAwake(!!(call || gc)); syncPip(!!callMin && !!(call || gc)); }, 500);
