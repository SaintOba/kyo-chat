// Group calls (up to 6 people), laid out like a video meeting. Everyone connects directly to everyone else
// (WebRTC). Setup messages travel over a Supabase channel, locked with the same pairwise keys as chats.
let gc = null;
const GC_MAX = 6, GC_FRESH = 3 * 3600e3;
const inGroupCall = () => !!gc;

const initials = n => String(n || "?").replace(/^@/, "")[0].toUpperCase();
const hueOf = s => [...String(s)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 11);
const outVideo = c => c.screenTrack || c.videoTrack || null;

async function startGroupCall(video, who = peer) {
  if (!who?.group || gc) return;
  const gid = who.id, cid = crypto.randomUUID();
  const ok = await joinGroupCall(gid, cid, video, true);
  if (!ok) return;
  const record = { t: "text", text: video ? "📹 Group video call" : "📞 Group voice call", gcall: cid, video, at: Date.now() };
  deliverGroup(gid, MARK + JSON.stringify(record), false, video ? "video" : "voice").catch(err => flash("Call started, but the group wasn't told: " + err.message));
}

// A "Join" button inside the call message
function groupCallButton(p) {
  const b = el("button", gc?.cid === p.gcall ? "In this call" : "Join call", "joinCall");
  b.type = "button";
  b.disabled = Date.now() - (p.at || 0) > GC_FRESH || gc?.cid === p.gcall;
  if (Date.now() - (p.at || 0) > GC_FRESH) b.textContent = "Call ended";
  b.onclick = e => { e.stopPropagation(); if (peer?.group) joinGroupCall(peer.id, p.gcall, !!p.video); };
  return b;
}

// Someone started a call: ring if it's fresh
let inviteTimer, inviteRing;
function maybeInvite(r, text) {
  const p = parse(text);
  if (!p?.gcall || Date.now() - (p.at || 0) > 45000 || gc || (typeof call !== "undefined" && call) || endedInvites.has(p.gcall)) return;
  const g = groupsById.get(r.group_id);
  showInvite({ gid: r.group_id, cid: p.gcall, video: !!p.video, group: g?.name || "Group", from: memberName(r.group_id, r.sender_id) });
}
const endedInvites = new Set();
function showInvite(i) {
  hideInvite();
  $("gcInviteText").textContent = `@${i.from} is starting a group ${i.video ? "video" : "voice"} call`;
  $("gcInviteGroup").textContent = i.group;
  $("gcInviteJoin").onclick = () => { hideInvite(); joinGroupCall(i.gid, i.cid, i.video); };
  $("gcInviteNo").onclick = hideInvite;
  endedInvites.add(i.cid);
  $("gcInvite").show();
  const ring = () => { beep(); navigator.vibrate?.(400); };
  ring(); inviteRing = setInterval(ring, 1800);
  inviteTimer = setTimeout(hideInvite, 30000);
}
function hideInvite() {
  clearInterval(inviteRing); clearTimeout(inviteTimer);
  navigator.vibrate?.(0);
  if ($("gcInvite").open) $("gcInvite").close();
}

async function joinGroupCall(gid, cid, video, starting) {
  if (gc || (typeof call !== "undefined" && call)) { alert("You're already on a call. End it first."); return false; }
  if (!window.RTCPeerConnection || !navigator.mediaDevices) { alert("Calls aren't supported in this browser."); return false; }
  hideInvite();
  stopRecording(false);
  let g = groupsById.get(gid);
  if (!g?.members?.length) g = await loadGroup(gid).catch(err => { alert(err.message); return null; });
  if (!g || gc) return false;
  const c = gc = { gid, cid, name: g.name, peers: new Map(), tiles: new Map(), joined: Date.now(), view: "gallery", meters: new Map(), muted: false, cam: false, sharing: false, since: 0 };
  $("gcTitle").textContent = g.name;
  $("gcTimer").textContent = "Connecting…";
  $("gcStage").replaceChildren();
  $("gcPeople").hidden = true;
  $("gcBox").show();
  try {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: video ? { facingMode: "user" } : false }); }
    catch (err) {
      if (!video) throw err;
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      flash("Camera unavailable. Joined with sound only.");
    }
    if (gc !== c) { stream.getTracks().forEach(t => t.stop()); return false; }
    c.audioTrack = stream.getAudioTracks()[0];
    c.videoTrack = stream.getVideoTracks()[0] || null;
    c.cam = !!c.videoTrack;
    c.ctx = new (window.AudioContext || window.webkitAudioContext)();
    c.tick = setInterval(() => gcTick(c), 300);
    const channel = c.channel = db.channel("gcall-" + cid, { config: { presence: { key: me.id } } });
    channel.on("presence", { event: "sync" }, () => gcSync(c))
      .on("broadcast", { event: "sig" }, ({ payload }) => gcSignal(c, payload))
      .subscribe(s => {
        if (gc !== c) return;
        if (s === "SUBSCRIBED") channel.track(gcMeta(c));
        if (s === "CHANNEL_ERROR" || s === "TIMED_OUT") leaveGroupCall("No connection");
      });
    markAnswered(cid);
    gcDraw(c);
    return true;
  } catch (err) { if (gc === c) leaveGroupCall(mediaError(err)); return false; }
}

const gcMeta = c => ({ name: me.username, muted: c.muted, video: c.cam && !c.sharing, screen: c.sharing, at: c.joined });
const gcUpdateMeta = c => c.channel?.track(gcMeta(c));

function gcSync(c) {
  if (gc !== c) return;
  const state = c.channel.presenceState();
  const order = Object.entries(state).map(([id, v]) => [id, v[0]?.at || 0]).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
  if (order.findIndex(([id]) => id === me.id) >= GC_MAX) return leaveGroupCall("This call is full (6 people)");
  const inside = new Set(order.slice(0, GC_MAX).map(([id]) => id));
  for (const id of inside) {
    if (id === me.id) continue;
    const p = c.peers.get(id) || gcPeer(c, id);
    p.meta = state[id][0] || {};
    if (!p.pc && me.id > id) gcConnect(c, id);   // the person with the larger id always makes the offer
  }
  for (const id of [...c.peers.keys()]) if (!inside.has(id)) gcDrop(c, id);
  gcDraw(c);
}
function gcPeer(c, id) {
  const p = { id, meta: {}, stream: new MediaStream(), pc: null, state: "connecting", tries: 0 };
  c.peers.set(id, p);
  return p;
}
function gcDrop(c, id) {
  const p = c.peers.get(id);
  if (!p) return;
  clearTimeout(p.retry);
  try { p.pc?.close(); } catch {}
  c.peers.delete(id);
  c.meters.delete(id);
  const t = c.tiles.get(id);
  if (t) { t.node.remove(); c.tiles.delete(id); }
}

function gcPc(c, p) {
  try { p.pc?.close(); } catch {}
  const pc = p.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  p.state = "connecting";
  pc.ontrack = e => { if (!p.stream.getTracks().includes(e.track)) p.stream.addTrack(e.track); gcDraw(c); };
  pc.onconnectionstatechange = () => {
    if (gc !== c || p.pc !== pc) return;
    p.state = pc.connectionState;
    if (pc.connectionState === "connected") { c.since ||= Date.now(); clearTimeout(p.retry); }
    if (pc.connectionState === "failed") gcRetry(c, p);
    gcDraw(c);
  };
  return pc;
}
function gcRetry(c, p) {
  if (gc !== c || !c.peers.has(p.id) || p.tries >= 3) return;
  p.tries++;
  try { p.pc?.close(); } catch {}
  p.pc = null;
  if (me.id > p.id) setTimeout(() => { if (gc === c && c.peers.get(p.id) === p && !p.pc) gcConnect(c, p.id); }, 1500);
}
async function gcAttach(c, pc) {
  for (const t of pc.getTransceivers()) {
    t.direction = "sendrecv";
    await t.sender.replaceTrack(t.receiver.track.kind === "audio" ? c.audioTrack : outVideo(c));
  }
}
async function gcSend(c, to, data) {
  const sealed = await KC.seal((await chatKey(to)).key, JSON.stringify({ ...data, cid: c.cid }), me.id, to);
  await c.channel.send({ type: "broadcast", event: "sig", payload: { from: me.id, to, ...sealed } });
}

async function gcConnect(c, id) {
  const p = c.peers.get(id);
  if (!p || p.pc) return;
  const pc = gcPc(c, p);
  try {
    pc.addTransceiver("audio", { direction: "sendrecv" });
    pc.addTransceiver("video", { direction: "sendrecv" });
    await gcAttach(c, pc);
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    if (gc !== c || p.pc !== pc) return;
    await gcSend(c, id, { type: "offer", sdp: pc.localDescription.toJSON() });
    p.retry = setTimeout(() => { if (gc === c && p.pc === pc && pc.connectionState !== "connected") gcRetry(c, p); }, 15000);
  } catch { if (gc === c && p.pc === pc) { p.state = "failed"; gcRetry(c, p); } }
}

async function gcSignal(c, payload) {
  if (gc !== c || !payload || payload.to !== me.id || payload.from === me.id) return;
  const from = payload.from;
  let m;
  try { m = JSON.parse(await KC.open((await chatKey(from)).key, payload, from, me.id)); } catch { return; }
  if (gc !== c || m.cid !== c.cid) return;
  let g = groupsById.get(c.gid);
  if (!g?.members.some(x => x.id === from)) { g = await loadGroup(c.gid).catch(() => null); if (!g?.members.some(x => x.id === from)) return; }
  const p = c.peers.get(from) || gcPeer(c, from);
  try {
    if (m.type === "offer") {
      const pc = gcPc(c, p);
      await pc.setRemoteDescription(m.sdp);
      await gcAttach(c, pc);
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      if (gc !== c || p.pc !== pc) return;
      await gcSend(c, from, { type: "answer", sdp: pc.localDescription.toJSON() });
    } else if (m.type === "answer" && p.pc?.signalingState === "have-local-offer") {
      clearTimeout(p.retry);
      await p.pc.setRemoteDescription(m.sdp);
    }
  } catch { if (gc === c) { p.state = "failed"; gcDraw(c); } }
}

// ---- Screen ----
const initialsFace = (name, id) => { const f = el("div", null, "face"), b = el("span", initials(name)); b.style.background = `hsl(${hueOf(id || name)} 45% 38%)`; f.append(b); return f; };

function gcTile(c, id, name) {
  let t = c.tiles.get(id);
  if (t) return t;
  const node = el("div", null, "tile"), video = el("video"), tag = el("span", null, "tag");
  video.autoplay = true; video.playsInline = true; video.muted = id === me.id;
  const label = el("span"), mic = el("i");
  tag.append(mic, label);
  node.append(initialsFace(name, id), video, tag);
  node.onclick = () => { c.pinned = c.pinned === id ? null : id; gcDraw(c); };
  t = { node, video, label, mic };
  c.tiles.set(id, t);
  $("gcStage").append(node);
  return t;
}

function gcDraw(c) {
  if (gc !== c) return;
  const everyone = [{ id: me.id, name: me.username + " (You)", meta: { muted: c.muted, video: c.cam && !c.sharing, screen: c.sharing }, self: true },
    ...[...c.peers.values()].map(p => ({ id: p.id, name: "@" + (p.meta.name || memberName(c.gid, p.id)), meta: p.meta, p }))];
  const n = everyone.length, narrow = innerWidth < 700;
  const cols = c.view === "speaker" ? Math.max(1, n - 1) : n === 1 ? 1 : narrow ? (n <= 2 ? 1 : 2) : n <= 4 ? 2 : 3;
  const stage = $("gcStage");
  stage.classList.toggle("speaker", c.view === "speaker" && n > 1);
  stage.style.setProperty("--cols", cols);
  stage.style.setProperty("--rows", Math.ceil(n / cols));
  const main = c.view === "speaker" && n > 1 ? (everyone.find(x => x.id === c.pinned) || everyone.find(x => x.id === c.speaking && !x.self) || everyone.find(x => !x.self)).id : null;
  everyone.forEach((x, i) => {
    const t = gcTile(c, x.id, x.name);
    const showVideo = !!(x.meta.video || x.meta.screen);
    const stream = x.self ? (showVideo ? (c.localView ||= new MediaStream()) : null) : x.p.stream;
    if (x.self) {
      const want = outVideo(c);
      if (c.localView && c.localView.getTracks()[0] !== want) { c.localView.getTracks().forEach(k => c.localView.removeTrack(k)); if (want) c.localView.addTrack(want); }
    }
    if (t.video.srcObject !== stream && stream) t.video.srcObject = stream;
    t.video.play?.().catch(() => {});
    t.node.classList.toggle("novideo", !showVideo);
    t.node.classList.toggle("mirror", !!x.self && !x.meta.screen && c.facing !== "environment");
    t.node.classList.toggle("main", x.id === main);
    t.node.classList.toggle("speaking", c.speaking === x.id && !x.meta.muted);
    t.node.style.order = x.id === main ? -1 : i;
    t.label.textContent = x.name + (x.p && x.p.state !== "connected" ? (x.p.state === "failed" ? " · can't connect" : " · connecting…") : "");
    t.mic.replaceChildren(icon(x.meta.muted ? "mic-off" : "mic"));
    t.mic.className = x.meta.muted ? "muted" : "";
    c.meters.has(x.id) || x.self || !x.p.stream.getAudioTracks().length || gcMeter(c, x.id, x.p.stream);
  });
  // buttons
  $("gcMic").classList.toggle("off", c.muted);
  $("gcMic").lastChild.textContent = c.muted ? "Unmute" : "Mute";
  $("gcMic").firstChild.replaceWith(icon(c.muted ? "mic-off" : "mic"));
  $("gcCam").classList.toggle("off", !c.cam);
  $("gcCam").lastChild.textContent = c.cam ? "Stop Video" : "Start Video";
  $("gcCam").firstChild.replaceWith(icon(c.cam ? "video" : "video-off"));
  $("gcFlip").hidden = !c.cam || c.sharing;
  $("gcShare").classList.toggle("on", c.sharing);
  $("gcShare").lastChild.textContent = c.sharing ? "Stop Share" : "Share";
  $("gcShare").hidden = !navigator.mediaDevices?.getDisplayMedia;
  $("gcView").lastChild.textContent = c.view === "speaker" ? "Gallery view" : "Speaker view";
  $("gcPeopleCount").textContent = n;
  $("gcPeopleList").replaceChildren(...everyone.map(x => {
    const row = el("div", null, "prow");
    const av = el("span", initials(x.name.replace(/^@/, "")), "pav"); av.style.background = `hsl(${hueOf(x.id)} 45% 38%)`;
    const st = el("span", null, "pst");
    st.append(icon(x.meta.muted ? "mic-off" : "mic"), icon(x.meta.video || x.meta.screen ? "video" : "video-off"));
    row.append(av, el("strong", x.name), st);
    return row;
  }));
}

// timer and "who is talking"
function gcMeter(c, id, stream) {
  try {
    const an = c.ctx.createAnalyser();
    an.fftSize = 512;
    c.ctx.createMediaStreamSource(stream).connect(an);
    c.meters.set(id, { an, data: new Uint8Array(an.fftSize) });
  } catch {}
}
function gcTick(c) {
  if (gc !== c) return;
  if (c.since) { const s = Math.floor((Date.now() - c.since) / 1000); $("gcTimer").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }
  else $("gcTimer").textContent = c.peers.size ? "Connecting…" : "Waiting for others to join…";
  if (!c.meters.has(me.id) && c.audioTrack) gcMeter(c, me.id, new MediaStream([c.audioTrack]));
  let best = null, top = 0.02;
  for (const [id, m] of c.meters) {
    if ((id === me.id ? c.muted : c.peers.get(id)?.meta.muted)) continue;
    m.an.getByteTimeDomainData(m.data);
    let sum = 0;
    for (const v of m.data) sum += ((v - 128) / 128) ** 2;
    const level = Math.sqrt(sum / m.data.length);
    if (level > top) { top = level; best = id; }
  }
  if (best) { const changed = best !== c.speaking; c.speaking = best; c.lastSpoke = Date.now(); if (changed) gcDraw(c); }
  else if (c.speaking && Date.now() - c.lastSpoke > 1500) { c.speaking = null; gcDraw(c); }
}

// ---- Buttons ----
$("gcMic").onclick = () => {
  const c = gc; if (!c?.audioTrack) return;
  c.muted = !c.muted; c.audioTrack.enabled = !c.muted;
  gcUpdateMeta(c); gcDraw(c);
};
async function gcSetVideo(c) {
  for (const p of c.peers.values()) for (const t of p.pc?.getTransceivers() || []) if (t.receiver.track.kind === "video") await t.sender.replaceTrack(outVideo(c)).catch(() => {});
  gcUpdateMeta(c); gcDraw(c);
}
$("gcCam").onclick = async () => {
  const c = gc; if (!c) return;
  if (c.cam) {
    c.videoTrack?.stop(); c.videoTrack = null; c.cam = false;
  } else {
    try { c.videoTrack = (await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } })).getVideoTracks()[0]; c.cam = true; }
    catch (err) { return alert("Allow camera access to turn on video."); }
    if (gc !== c) return c.videoTrack.stop();
  }
  await gcSetVideo(c);
};
$("gcFlip").onclick = async () => {
  const c = gc; if (!c?.cam || c.sharing) return;
  const next = c.facing === "environment" ? "user" : "environment";
  c.videoTrack?.stop();
  try {
    c.videoTrack = (await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: next } } })).getVideoTracks()[0];
    c.facing = next;
    if (gc !== c) return c.videoTrack.stop();
  } catch { c.videoTrack = null; c.cam = false; alert("Couldn't switch the camera."); }
  await gcSetVideo(c);
};
$("gcShare").onclick = async () => {
  const c = gc; if (!c) return;
  if (c.sharing) return gcStopShare(c);
  try {
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true });
    if (gc !== c) return s.getTracks().forEach(t => t.stop());
    c.screenTrack = s.getVideoTracks()[0]; c.sharing = true;
    c.screenTrack.onended = () => gcStopShare(c);
    await gcSetVideo(c);
  } catch {}
};
async function gcStopShare(c) {
  if (gc !== c || !c.sharing) return;
  c.screenTrack?.stop(); c.screenTrack = null; c.sharing = false;
  await gcSetVideo(c);
}
$("gcView").onclick = () => { if (gc) { gc.view = gc.view === "speaker" ? "gallery" : "speaker"; gcDraw(gc); } };
$("gcPeopleBtn").onclick = () => { $("gcPeople").hidden = !$("gcPeople").hidden; };
$("gcLeave").onclick = () => leaveGroupCall();
$("gcBox").oncancel = e => e.preventDefault();
$("gcBox").onclose = () => { if (gc) leaveGroupCall(); };
window.addEventListener("pagehide", () => { if (gc && !gc.since) leaveGroupCall(); });
window.addEventListener("resize", () => gc && gcDraw(gc));

function leaveGroupCall(message) {
  const c = gc;
  if (!c) return;
  gc = null;
  clearInterval(c.tick);
  for (const p of c.peers.values()) { clearTimeout(p.retry); try { p.pc?.close(); } catch {} }
  [c.audioTrack, c.videoTrack, c.screenTrack].forEach(t => t?.stop());
  try { c.ctx?.close(); } catch {}
  if (c.channel) { c.channel.untrack?.(); db.removeChannel(c.channel); }
  $("gcStage").replaceChildren();
  $("gcBox").classList.remove("min");
  if ($("gcBox").open) $("gcBox").close();
  if (message && me) flash(message);
}
const stopGroupCall = () => { leaveGroupCall(); hideInvite(); endedInvites.clear(); };
