// Voice and video calls (WebRTC). Sound and video go directly between the two devices, encrypted.
// The setup messages travel over Supabase, locked with the same chat key as your messages.

// STUN is enough on many networks. If calls stay on "Connecting…" (common on mobile data),
// add a TURN server from a provider to this list, for example:
//   { urls: "turn:YOUR-SERVER:3478", username: "NAME", credential: "PASSWORD" }
const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];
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
  if (!from || me?.id !== mine || from === mine) return;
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
  if (call) {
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

async function startCall(video) {
  if (!peer || call) return;
  if (!window.RTCPeerConnection || !navigator.mediaDevices) return alert("Calls aren't supported in this browser.");
  stopRecording(false);
  const other = peer.id;
  const c = call = { me: me.id, other, id: crypto.randomUUID(), video, outgoing: true, line: openLine(other) };
  showCall("@" + peer.username, "Calling…");
  try {
    const pc = await media(c);
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    if (call !== c) return;
    const send = () => signal(c, { type: "offer", video, sdp: pc.localDescription.toJSON() });
    await send();
    if (call !== c) return;
    callState("Ringing…");
    c.repeat = setInterval(() => send().catch(() => {}), 3000);
    c.timeout = setTimeout(() => endCall(true, "No answer"), RING_MS);
    // A normal chat message: it keeps a record and triggers the push alert if their app is closed
    deliver(other, video ? "📹 Video call" : "📞 Voice call").catch(() => {});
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
  [c.ring, c.repeat, c.clock].forEach(clearInterval);
  [c.timeout, c.connecting, c.lost].forEach(clearTimeout);
  navigator.vibrate?.(0);
  c.stream?.getTracks().forEach(t => t.stop());
  c.pc?.close();
  Promise.resolve(goodbye).catch(() => {}).finally(() => db.removeChannel(c.line.channel));
  $("localVideo").srcObject = $("remoteVideo").srcObject = null;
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
  $("muteBtn").textContent = "Mute";
  $("cameraBtn").textContent = "Camera off";
  callButtons();
  if (!$("callBox").open) $("callBox").showModal();
}
function callButtons() {
  const incoming = !call.outgoing && !call.answered;
  $("acceptBtn").hidden = !incoming;
  $("muteBtn").hidden = incoming;
  $("cameraBtn").hidden = incoming || !call.video;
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
$("callBox").oncancel = e => e.preventDefault();
$("callBox").onclose = () => { if (call && !$("callBox").open) endCall(true); };
window.addEventListener("pagehide", () => endCall(true));
