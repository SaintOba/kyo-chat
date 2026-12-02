// Photos, voice notes, status and profile pictures
const MARK = "\u0001", DAY = 864e5;
const urls = new Map(), nodes = new Map(), avatars = new Map();
const AUDIO = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/ogg;codecs=opus"];
const to64 = b => btoa(String.fromCharCode(...new Uint8Array(b)));
const from64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const check = r => { if (r.error) throw r.error; return r.data; };

function parse(text) {
  if (!text?.startsWith(MARK)) return null;
  try { return JSON.parse(text.slice(1)); } catch { return null; }
}
function preview(text) {
  const p = parse(text);
  return !p ? text : p.t === "text" ? String(p.text) : p.t === "image" ? "Photo" : p.t === "voice" ? "Voice note" : "Unsupported message";
}

// Each file gets its own random key, which travels inside the encrypted message
async function upload(folder, blob) {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, await blob.arrayBuffer());
  const path = `${folder}/${crypto.randomUUID()}`;
  check(await db.storage.from("media").upload(path, new Blob([data]), { contentType: "application/octet-stream" }));
  return { path, key: to64(await crypto.subtle.exportKey("raw", key)), iv: to64(iv), mime: blob.type };
}

async function fileUrl(f) {
  if (urls.has(f.path)) return urls.get(f.path);
  const blob = check(await db.storage.from("media").download(f.path));
  const key = await crypto.subtle.importKey("raw", from64(f.key), "AES-GCM", false, ["decrypt"]);
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: from64(f.iv) }, key, await blob.arrayBuffer());
  const type = f.mime === "image/jpeg" || /^audio\/(mp4|webm|ogg)/.test(f.mime) ? f.mime : "application/octet-stream";
  const url = URL.createObjectURL(new Blob([data], { type }));
  urls.set(f.path, url);
  return url;
}

// Nodes are reused so a playing voice note isn't reset when new messages arrive
function mediaNode(f, kind) {
  if (!f) return el("span", "Unsupported message");
  if (nodes.has(f.path)) return nodes.get(f.path);
  const box = el("div", "Loading…", "media");
  nodes.set(f.path, box);
  fileUrl(f).then(url => {
    const n = el(kind === "voice" ? "audio" : "img");
    if (kind === "voice") n.controls = true; else n.alt = "Photo";
    n.src = url;
    box.replaceChildren(n);
  }).catch(() => { box.textContent = "Couldn't load file"; nodes.delete(f.path); });
  return box;
}

function content(text) {
  const p = parse(text), out = document.createDocumentFragment();
  if (!p) { out.append(rich(text)); return out; }
  if (Number.isInteger(p.re)) out.append(quote(p.re));
  if (p.t === "text") out.append(rich(p.text));
  else out.append(["image", "voice"].includes(p.t) ? mediaNode(p.file, p.t) : el("span", "Unsupported message"));
  return out;
}

// Redraws photos to shrink them; this also removes location data
async function shrink(file, max, square) {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height);
  const sw = square ? side : img.width, sh = square ? side : img.height;
  const scale = Math.min(1, max / Math.max(sw, sh));
  const c = document.createElement("canvas");
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error("Couldn't read that photo")), "image/jpeg", .8));
}

async function sendFile(to, kind, blob) {
  const from = me.id, re = replyTo ?? undefined;
  setReply(null);
  await chatKey(to); // fail before uploading if we can't encrypt for them
  const file = await upload(`${from}/${to}`, blob);
  if (me?.id !== from) return;
  await deliver(to, MARK + JSON.stringify({ t: kind, file, re }));
}

$("photo").onchange = async e => {
  const f = e.target.files[0], to = peer?.id;
  e.target.value = "";
  if (!f || !to) return;
  $("attach").classList.add("busy");
  try { await sendFile(to, "image", await shrink(f, 1600)); }
  catch (err) { alert("Photo not sent: " + err.message); }
  $("attach").classList.remove("busy");
};

// Voice notes, up to 2 minutes
let rec, starting = false;
function stopRecording(send) {
  if (!rec) return;
  rec.send = send;
  rec.recorder.stop();
}
$("mic").onclick = async () => {
  if (rec) return stopRecording(true);
  const to = peer?.id, from = me.id;
  if (!to || starting) return;
  starting = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (me?.id !== from || peer?.id !== to) return stream.getTracks().forEach(t => t.stop());
    const mimeType = AUDIO.find(t => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32000 });
    const mine = rec = { recorder, send: false }, parts = [];
    recorder.ondataavailable = e => parts.push(e.data);
    recorder.onstop = async () => {
      clearTimeout(mine.timer);
      stream.getTracks().forEach(t => t.stop());
      rec = null; recordingUi(false);
      if (!mine.send || me?.id !== from) return;
      try { await sendFile(to, "voice", new Blob(parts, { type: recorder.mimeType })); }
      catch (err) { alert("Voice note not sent: " + err.message); }
    };
    recorder.start();
    mine.timer = setTimeout(() => stopRecording(true), 120000);
    recordingUi(true);
  } catch (err) { alert("Couldn't record. Allow microphone access. " + err.message); }
  finally { starting = false; }
};
function recordingUi(on) {
  $("mic").replaceChildren(icon(on ? "send-horizontal" : "mic"));
  $("cancel").hidden = !on;
  $("text").disabled = on;
  $("text").placeholder = on ? "Recording…" : "Message";
  composer();
}
// Mic when the box is empty, send button once you type
function composer() {
  const typing = !!$("text").value.trim() && !rec;
  $("sendBtn").hidden = !typing; $("mic").hidden = typing;
}
$("text").oninput = () => { composer(); sendTyping(); };
$("cancel").onclick = () => stopRecording(false);

// Profile pictures
function avatar(id, name) {
  const box = el("span", (name || "?")[0].toUpperCase(), "avatar");
  if (!avatars.has(id)) avatars.set(id, db.storage.from("avatars").download(id)
    .then(r => r.data ? URL.createObjectURL(new Blob([r.data], { type: "image/jpeg" })) : null).catch(() => null));
  avatars.get(id).then(url => {
    if (!url) return;
    const img = el("img"); img.alt = ""; img.src = url;
    box.replaceChildren(img);
  });
  return box;
}
$("avatarFile").onchange = async e => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f || !me) return;
  try {
    const blob = await shrink(f, 256, true);
    check(await db.storage.from("avatars").upload(me.id, blob, { upsert: true, contentType: "image/jpeg" }));
    avatars.set(me.id, Promise.resolve(URL.createObjectURL(blob)));
    showMe();
  } catch (err) { alert("Picture not saved: " + err.message); }
};
function showMe() { $("myAvatar").replaceChildren(avatar(me.id, me.username)); }

// Status: disappears after 24 hours
async function postStatus(text, photo) {
  const owner = me.id;
  const audience = check(await db.rpc("status_audience"));
  const file = photo ? await upload(`${owner}/status`, await shrink(photo, 1600)) : undefined;
  const body = MARK + JSON.stringify({ t: "status", text, file });
  const post = crypto.randomUUID(), rows = [];
  for (const viewer of new Set([owner, ...audience])) {
    try { rows.push({ post_id: post, owner_id: owner, viewer_id: viewer, ...await KC.seal((await chatKey(viewer)).key, body, owner, viewer) }); }
    catch (err) { if (viewer === owner) throw err; }
  }
  if (me?.id !== owner) return;
  check(await db.from("status_shares").insert(rows));
}

async function deleteStatus(post, file) {
  if (file) check(await db.storage.from("media").remove([file.path]));
  check(await db.from("status_shares").delete().eq("post_id", post).eq("owner_id", me.id));
}

let statusRun = 0;
function addCard() {
  const c = el("button", null, "card add");
  c.append(avatar(me.id, me.username), el("span", "Add status", "name"), icon("plus"));
  c.onclick = () => $("statusBox").showModal();
  return c;
}

function para(text) { const n = el("p"); n.append(rich(text)); return n; }

function view(r, p) {
  const mine = r.owner_id === me.id;
  $("viewerName").textContent = mine ? "My status" : "@" + r.owner.username;
  const parts = [];
  if (p.file) parts.push(mediaNode(p.file, "image"));
  if (p.text) parts.push(para(p.text));
  parts.push(el("small", new Date(r.created_at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })));
  if (mine) {
    const del = el("button", "Delete", "link");
    del.onclick = () => deleteStatus(r.post_id, p.file).then(() => { $("viewer").close(); showStatuses(); }).catch(err => alert(err.message));
    parts.push(del);
  }
  $("viewerBody").replaceChildren(...parts);
  $("viewer").showModal();
}

async function loadStatuses() {
  const run = ++statusRun, id = me.id;
  const rows = check(await db.from("status_shares").select("*, owner:profiles!status_shares_owner_id_fkey(username)")
    .eq("viewer_id", id).order("created_at", { ascending: false }).limit(100));
  const cards = [];
  for (const r of rows) {
    let p = null;
    try { p = parse(await KC.open((await chatKey(r.owner_id)).key, r, r.owner_id, id)); } catch {}
    if (me?.id !== id) return;
    if (Date.now() - new Date(r.created_at) > DAY) {
      // expired: the owner's app deletes it
      if (r.owner_id === id) deleteStatus(r.post_id, p?.file).catch(() => {});
      continue;
    }
    if (p?.t !== "status") continue;
    const card = el("button", null, "card");
    if (p.file) fileUrl(p.file).then(url => { const img = el("img", null, "bg"); img.alt = ""; img.src = url; card.prepend(img); }).catch(() => {});
    else { const words = el("span", null, "words"); words.append(rich(p.text)); card.append(words); }
    card.append(avatar(r.owner_id, r.owner.username), el("span", r.owner_id === id ? "My status" : "@" + r.owner.username, "name"));
    card.onclick = () => view(r, p);
    cards.push(card);
  }
  if (run === statusRun && me?.id === id) $("statuses").replaceChildren(addCard(), ...cards);
}

const showStatuses = () => loadStatuses().catch(err => { if (me) $("statuses").replaceChildren(addCard(), el("p", err.message, "help")); });
function tab(name) {
  for (const t of ["chats", "status", "settings"]) {
    $(t + "View").hidden = t !== name;
    $("open" + t[0].toUpperCase() + t.slice(1)).classList.toggle("on", t === name);
  }
  if (name === "status") { $("statuses").replaceChildren(addCard()); showStatuses(); }
}
$("openChats").onclick = () => tab("chats");
$("openStatus").onclick = () => tab("status");
$("openSettings").onclick = () => tab("settings");
$("closeStatus").onclick = () => $("statusBox").close();
$("closeViewer").onclick = () => $("viewer").close();
$("viewer").onclose = () => $("viewerBody").replaceChildren();
$("statusForm").onsubmit = async e => {
  e.preventDefault();
  const text = $("statusText").value.trim(), photo = $("statusPhoto").files[0];
  if (!text && !photo) return;
  $("postBtn").disabled = true;
  try { await postStatus(text, photo); $("statusForm").reset(); $("statusBox").close(); await showStatuses(); }
  catch (err) { alert("Status not posted: " + err.message); }
  $("postBtn").disabled = false;
};

function resetMedia() {
  resetSettings();
  resetExtras();
  stopRecording(false);
  urls.forEach(u => URL.revokeObjectURL(u));
  urls.clear(); nodes.clear(); avatars.clear();
  $("statusBox").close(); $("viewer").close(); tab("chats"); $("statuses").replaceChildren(); $("viewerBody").replaceChildren(); $("statusForm").reset(); $("myAvatar").replaceChildren(); $("peerAvatar").replaceChildren(); $("total").hidden = true;
}
