// Voice and video calls (WebRTC). Sound and video go directly between the two devices, encrypted.
// The setup messages travel over Supabase, locked with the same chat key as your messages.

// STUN is enough on many networks. If calls stay on "Connecting…" (common on mobile data),
// add a TURN server from a provider to this list, for example:
//   { urls: "turn:YOUR-SERVER:3478", username: "NAME", credential: "PASSWORD" }
const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }, ...(window.KYO_TURN || [])];
const RING_MS = 45000;

let callInbox = null, call = null;
const endedCalls = new Set();

function listenCalls() {
  stopCalls();
  const mine = me.id;
  callInbox = db.channel("calls-" + mine).on("broadcast", { event: "signal" }, ({ payload }) => onSignal(payload, mine));
  callInbox.subscribe();
}
function stopCalls() {
  endCall(!!call);
  callRun++; callHistory = []; missedOnly = false;
  $("callLog").replaceChildren(); $("contacts").replaceChildren(); $("newCallBox").close();
  if (callInbox) db.removeChannel(callInbox);
  callInbox = null;
}

// A channel into the other person's call inbox
function openLine(to) {
  const channel = db.channel("calls-" + to);
  const ready = new Promise((ok, no) => channel.subscribe(s => {
    if (s === "SUBSCRIBED") ok();
    if (s === "CHANNEL_ERROR" || s === "TIMED_OUT") no(new Error("No connection"));
  }));
  ready.catch(() => {});
  return { channel, ready };
}
async function signal(c, data) {
  const from = c.me;
  const sealed = await KC.seal((await chatKey(c.other)).key, JSON.stringify({ ...data, id: c.id }), from, c.other);
  await c.line.ready;
  await c.line.channel.send({ type: "broadcast", event: "signal", payload: { from, ...sealed } });
}

async function onSignal(payload, mine) {
  const from = payload?.from;
  if (!from || me?.id !== mine || from === mine || window.isBlocked?.(from)) return;
  let m;
  try { m = JSON.parse(await KC.open((await chatKey(from)).key, payload, from, mine)); } catch { return; }
  if (me?.id !== mine) return;
  const current = call && call.id === m.id && call.other === from;

  if (m.type === "end") {
    endedCalls.add(m.id);
    if (current) finish(m.reason === "busy" ? "On another call" : m.reason === "declined" ? "Call declined" : "Call ended");
    return;
  }
  if (m.type === "answer" && current && call.outgoing && !call.answered) {
    call.answered = true;
    clearInterval(call.repeat); clearTimeout(call.timeout);
    callState("Connecting…");
    call.pc.setRemoteDescription(m.sdp).catch(() => endCall(true, "Call failed"));
    return;
  }
  if (m.type !== "offer" || endedCalls.has(m.id)) return;
  if (current) { if (!call.answered) keepRinging(); return; }
  if (call || window.inGroupCall?.()) {
    const busy = { me: mine, other: from, id: m.id, line: openLine(from) };
    signal(busy, { type: "end", reason: "busy" }).catch(() => {}).finally(() => db.removeChannel(busy.line.channel));
    return;
  }
  const c = call = { me: mine, other: from, id: m.id, video: !!m.video, offer: m.sdp, outgoing: false, line: openLine(from) };
  const { data } = await db.from("profiles").select("username").eq("id", from).single();
  if (call !== c) return;
  showCall("@" + (data?.username || "unknown"), c.video ? "Incoming video call" : "Incoming voice call");
  const ring = () => { beep(); navigator.vibrate?.(500); };
  ring(); c.ring = setInterval(ring, 1500);
  keepRinging();
}
// The caller repeats the offer while ringing. If it stops, they've gone or it was answered elsewhere.
function keepRinging() {
  clearTimeout(call.timeout);
  call.timeout = setTimeout(() => { if (call && !call.answered) finish("Missed call"); }, 9000);
}

async function media(c) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: c.video ? { facingMode: "user" } : false });
  if (call !== c) { stream.getTracks().forEach(t => t.stop()); throw new Error("cancelled"); }
  c.stream = stream;
  $("localVideo").srcObject = stream;
  const pc = c.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  stream.getTracks().forEach(t => pc.addTrack(t, stream));
  pc.ontrack = e => { $("remoteVideo").srcObject = e.streams[0]; $("remoteVideo").play().catch(() => {}); };
  pc.onconnectionstatechange = () => {
    if (call !== c) return;
    clearTimeout(c.lost);
    if (pc.connectionState === "connected") {
      clearTimeout(c.connecting);
      c.since ||= Date.now();
      markAnswered(c.id);
      clearInterval(c.clock);
      c.clock = setInterval(() => {
        const s = Math.floor((Date.now() - c.since) / 1000);
        callState(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
      }, 500);
    }
    if (pc.connectionState === "disconnected") c.lost = setTimeout(() => endCall(true, "Connection lost"), 10000);
    if (pc.connectionState === "failed") endCall(true, "Couldn't connect on this network");
  };
  return pc;
}
// Collect the network routes first, so one message carries everything
function gathered(pc) {
  return new Promise(done => {
    if (pc.iceGatheringState === "complete") return done();
    const timer = setTimeout(done, 3000);
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState === "complete") { clearTimeout(timer); done(); }
    });
  });
}
const connectLimit = c => c.connecting = setTimeout(() => { if (call === c && !c.since) endCall(true, "Couldn't connect on this network"); }, 25000);
const mediaError = err => ["NotAllowedError", "NotFoundError", "NotReadableError"].includes(err.name)
  ? "Allow microphone and camera access" : "Call failed";

async function startCall(video, who = peer) {
  if (!who || call || window.inGroupCall?.()) return;
  if (who.group) return window.startGroupCall(video, who);
  if (window.isBlocked?.(who.id)) return alert(`You blocked @${who.username}. Unblock them to call.`);
  if (!window.RTCPeerConnection || !navigator.mediaDevices) return alert("Calls aren't supported in this browser.");
  stopRecording(false);
  const other = who.id;
  const c = call = { me: me.id, other, id: crypto.randomUUID(), video, outgoing: true, line: openLine(other) };
  showCall("@" + who.username, "Calling…");
  try {
    const pc = await media(c);
    // Tell their phone right away, so its alert arrives while the call is still ringing
    const record = { t: "text", text: video ? "📹 Video call" : "📞 Voice call", call: c.id, video };
    deliver(other, MARK + JSON.stringify(record), video ? "video" : "voice").then(refreshCalls).catch(() => {});
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    if (call !== c) return;
    const send = () => signal(c, { type: "offer", video, sdp: pc.localDescription.toJSON() });
    await send();
    if (call !== c) return;
    callState("Ringing…");
    c.repeat = setInterval(() => send().catch(() => {}), 3000);
    c.timeout = setTimeout(() => endCall(true, "No answer"), RING_MS);
  } catch (err) { if (call === c) endCall(false, mediaError(err)); }
}

async function acceptCall() {
  const c = call;
  if (!c || c.outgoing || c.answered) return;
  c.answered = true;
  clearInterval(c.ring); clearTimeout(c.timeout); navigator.vibrate?.(0);
  callButtons();
  callState("Connecting…");
  try {
    const pc = await media(c);
    await pc.setRemoteDescription(c.offer);
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    if (call !== c) return;
    await signal(c, { type: "answer", sdp: pc.localDescription.toJSON() });
    connectLimit(c);
  } catch (err) { if (call === c) endCall(true, mediaError(err)); }
}

// End the call; tell the other side if asked
function endCall(tell, message) {
  const c = call;
  if (!c) return;
  const reason = !c.outgoing && !c.answered ? "declined" : "ended";
  finish(message, tell ? signal(c, { type: "end", reason }) : null);
}
function finish(message, goodbye) {
  const c = call;
  if (!c) return;
  call = null;
  endedCalls.add(c.id);
  setTimeout(refreshCalls, 500);
  [c.ring, c.repeat, c.clock].forEach(clearInterval);
  [c.timeout, c.connecting, c.lost].forEach(clearTimeout);
  navigator.vibrate?.(0);
  c.stream?.getTracks().forEach(t => t.stop());
  c.pc?.close();
  Promise.resolve(goodbye).catch(() => {}).finally(() => db.removeChannel(c.line.channel));
  $("localVideo").srcObject = $("remoteVideo").srcObject = null;
  const wasMin = $("callBox").classList.contains("min");
  $("callBox").classList.remove("min");
  if (wasMin && message && me) { flash(message); return $("callBox").close(); }
  if (!message || !me) return $("callBox").close();
  callState(message);
  $("callBox").classList.add("over");
  setTimeout(() => { if (!call) $("callBox").close(); }, 2000);
}

function showCall(name, state) {
  $("callName").textContent = name;
  callState(state);
  $("callBox").classList.remove("over");
  $("callBox").classList.toggle("video", call.video);
  $("localVideo").style.transform = "scaleX(-1)";
  $("muteBtn").textContent = "Mute";
  $("cameraBtn").textContent = "Camera off";
  callButtons();
  if (!$("callBox").open) $("callBox").show();
}
function callButtons() {
  const incoming = !call.outgoing && !call.answered;
  $("acceptBtn").hidden = !incoming;
  $("muteBtn").hidden = incoming;
  $("cameraBtn").hidden = incoming || !call.video;
  $("callMin").hidden = incoming;
  $("flipBtn").hidden = incoming || !call.video;
}
function callState(text) { $("callState").textContent = text; }
function toggleTrack(kind, button, on, off) {
  const track = call?.stream?.getTracks().find(t => t.kind === kind);
  if (!track) return;
  track.enabled = !track.enabled;
  button.textContent = track.enabled ? on : off;
}

$("voiceCall").onclick = () => startCall(false);
$("videoCall").onclick = () => startCall(true);
$("acceptBtn").onclick = acceptCall;
$("hangBtn").onclick = () => call ? endCall(true) : $("callBox").close();
$("muteBtn").onclick = e => toggleTrack("audio", e.target, "Mute", "Unmute");
$("cameraBtn").onclick = e => toggleTrack("video", e.target, "Camera off", "Camera on");
$("flipBtn").onclick = async () => {
  const c = call;
  if (!c?.stream || !c.pc) return;
  const next = c.facing === "environment" ? "user" : "environment", old = c.stream.getVideoTracks()[0], was = old ? old.enabled : true;
  old?.stop();
  try {
    const track = (await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: next } } })).getVideoTracks()[0];
    if (call !== c) return track.stop();
    track.enabled = was;
    await c.pc.getSenders().find(s => s.track?.kind === "video" || s.track === null && old)?.replaceTrack(track);
    if (old) c.stream.removeTrack(old);
    c.stream.addTrack(track);
    c.facing = next;
    $("localVideo").srcObject = c.stream;
    $("localVideo").style.transform = next === "user" ? "scaleX(-1)" : "none";
  } catch { alert("Couldn't switch the camera."); }
};
$("callBox").oncancel = e => e.preventDefault();
$("callBox").onclose = () => { if (call && !$("callBox").open) endCall(true); };
// Leaving the app (home button, switching apps) must not hang up a call that is going.
// Phones fire "pagehide" then too, so only end a call that hasn't connected yet.
window.addEventListener("pagehide", () => { if (call && !call.since) endCall(true); });

// ---- Calls tab ----
// History comes from the encrypted call messages. Which calls you answered is remembered on this device.
let callHistory = [], callRun = 0, missedOnly = false;

function answeredCalls() {
  try { return new Set(JSON.parse(localStorage.getItem("kyo-answered:" + me.id)) || []); } catch { return new Set(); }
}
function markAnswered(id) {
  try { localStorage.setItem("kyo-answered:" + me.id, JSON.stringify([...answeredCalls().add(id)].slice(-300))); } catch {}
}
function refreshCalls() { if (me && !$("callsView").hidden) showCalls(); }

async function showCalls() {
  const run = ++callRun, mine = me.id;
  if (!callHistory.length) $("callLog").replaceChildren(el("p", "Loading…", "help"));
  try {
    const rows = check(await db.from("messages").select("*")
      .or(`sender_id.eq.${mine},recipient_id.eq.${mine}`).order("id", { ascending: false }).limit(300));
    const found = [];
    const hidden = await hiddenIds(rows.map(m => m.id));
    for (const m of rows) {
      if (hiddenNow.has(m.id) || hidden.has(m.id)) continue;
      const out = m.sender_id === mine, other = out ? m.recipient_id : m.sender_id;
      const p = parse(await reveal(m, other));
      if (run !== callRun || me?.id !== mine) return;
      if (p?.call) found.push({ id: p.call, other, out, video: !!p.video, at: m.created_at });
    }
    const ids = [...new Set(found.map(c => c.other))];
    const people = ids.length ? check(await db.from("profiles").select("id, username").in("id", ids)) : [];
    const groupFound = window.groupCallHistory ? await groupCallHistory().catch(() => []) : [];
    if (run !== callRun || me?.id !== mine) return;
    const names = new Map(people.map(p => [p.id, p.username]));
    callHistory = [...found.map(c => ({ ...c, name: names.get(c.other) || "unknown" })), ...groupFound]
      .sort((a, b) => new Date(b.at) - new Date(a.at));
    drawCalls();
  } catch (err) {
    if (run === callRun && me) $("callLog").replaceChildren(el("p", "Couldn't load calls: " + err.message, "help"));
  }
}

function drawCalls() {
  const answered = answeredCalls(), groups = [];
  for (const c of callHistory) {
    const missed = !c.out && !answered.has(c.id) && call?.id !== c.id;
    if (missedOnly && !missed) continue;
    const day = dayLabel(c.at), day2 = day === "Today" || day === "Yesterday" ? day : "Earlier";
    const last = groups.at(-1);
    // calls in a row with the same person share one line
    if (last && last.other === c.other && last.missed === missed && last.out === c.out && last.video === c.video && dayLabel(last.at) === day) last.count++;
    else groups.push({ ...c, missed, section: day2, count: 1 });
  }
  const out = [];
  let section;
  for (const g of groups) {
    if (g.section !== section) out.push(el("h4", section = g.section));
    const row = el("div", null, "crow" + (g.missed ? " missed" : ""));
    const info = el("button", null, "info"), detail = el("small");
    const kind = g.missed ? "Missed" : g.out ? "Outgoing" : "Incoming";
    detail.append(icon(g.out ? "arrow-up-right" : "arrow-down-left"),
      `${g.group ? "Group · " : ""}${kind} · ${g.section === "Earlier" ? dayLabel(g.at) + ", " : ""}${clock(g.at)}`);
    info.type = "button";
    info.append(el("strong", (g.group ? "" : "@") + g.name + (g.count > 1 ? ` (${g.count})` : "")), detail);
    const who = g.group ? { id: g.other, username: g.name, group: true } : { id: g.other, username: g.name };
    info.onclick = () => { tab("chats"); openChat(who); };
    const again = el("button", null, "again");
    again.type = "button";
    again.setAttribute("aria-label", `${g.video ? "Video" : "Voice"} call ${g.group ? "" : "@"}${g.name}`);
    again.append(icon(g.video ? "video" : "phone"));
    again.onclick = () => startCall(g.video, who);
    row.append(g.group ? groupAvatar(g.name, g.other) : avatar(g.other, g.name), info, again);
    out.push(row);
  }
  if (!out.length) out.push(el("p", missedOnly ? "No missed calls" : "No calls yet. Tap the red button to start one.", "help"));
  $("callLog").replaceChildren(...out);
}

for (const [id, only] of [["allCalls", false], ["missedCalls", true]]) {
  $(id).onclick = () => {
    missedOnly = only;
    $("allCalls").classList.toggle("on", !only);
    $("missedCalls").classList.toggle("on", only);
    drawCalls();
  };
}

// Pick someone you've chatted with, then voice or video
$("newCall").onclick = async () => {
  $("contacts").replaceChildren(el("p", "Loading…", "help"));
  $("newCallBox").showModal();
  const { data, error } = await db.rpc("chat_list");
  if (!me) return;
  const rows = (data || []).map(r => {
    const row = el("div", null, "crow"), info = el("span", null, "info");
    info.append(el("strong", "@" + r.username));
    row.append(avatar(r.user_id, r.username), info);
    for (const video of [false, true]) {
      const b = el("button", null, "again");
      b.type = "button";
      b.setAttribute("aria-label", `${video ? "Video" : "Voice"} call @${r.username}`);
      b.append(icon(video ? "video" : "phone"));
      b.onclick = () => { $("newCallBox").close(); startCall(video, { id: r.user_id, username: r.username }); };
      row.append(b);
    }
    return row;
  });
  if (!rows.length) rows.push(el("p", error ? error.message : "Start a chat first, then you can call that person.", "help"));
  $("contacts").replaceChildren(...rows);
};
$("closeNewCall").onclick = () => $("newCallBox").close();
