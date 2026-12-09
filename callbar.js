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
