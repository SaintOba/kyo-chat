// Photos, voice notes, status and profile pictures
const MARK = "\u0001", DAY = 864e5;
const blobs = new Map(), urls = new Map(), nodes = new Map(), avatars = new Map();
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
  return !p ? text : p.t === "text" ? String(p.text) : p.t === "image" ? "Photo" : p.t === "voice" ? "Voice note" : p.t === "video" ? "Video" : p.t === "file" ? "File: " + String(p.name || "") : p.t === "deleted" ? "This message was deleted" : p.t === "react" ? "Reacted " + String(p.e || "") : p.t === "edit" ? String(p.text) : "Unsupported message";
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
  // only known photo, sound and video types are shown; everything else can only be saved
  const type = f.mime === "image/jpeg" || /^(audio\/(mp4|webm|ogg)|video\/(mp4|webm|quicktime|3gpp))/.test(f.mime) ? f.mime : "application/octet-stream";
  const plain = new Blob([data], { type }), url = URL.createObjectURL(plain);
  blobs.set(url, plain);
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
    if (kind === "voice") return box.replaceChildren(voicePlayer(url));
    const img = el("img"), open = el("button", null, "openPhoto");
    img.alt = "Photo"; img.src = url;
    open.type = "button"; open.setAttribute("aria-label", "Open photo");
    open.onclick = () => openPhoto(url);
    open.ondblclick = e => e.stopPropagation();
    open.append(img);
    box.replaceChildren(open);
  }).catch(() => { box.textContent = "Couldn't load file"; nodes.delete(f.path); });
  return box;
}

function content(text) {
  const p = parse(text), out = document.createDocumentFragment();
  if (!p) { out.append(rich(text)); return out; }
  if (p.t === "deleted") { out.append(el("em", "🚫 This message was deleted", "gone")); return out; }
  if (p.fwd) out.append(el("em", "↪ Forwarded", "fwd"));
  if (Number.isInteger(p.re)) out.append(quote(p.re));
  if (typeof p.st === "string") {
    const q = el("div", null, "quote"), line = el("span");
    line.append(rich(p.st));
    q.append(el("strong", "Reply to status"), line);
    out.append(q);
  }
  if (p.t === "text") { out.append(rich(p.text)); if (p.gcall && window.groupCallButton) out.append(groupCallButton(p)); }
  else if ((p.t === "video" || p.t === "file") && p.file) out.append(attachmentCard(p));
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

async function sendFile(to, kind, blob, extra) {
  const from = me.id, re = replyTo ?? undefined;
  setReply(null);
  const group = groupsById.has(to);
  if (!group) await chatKey(to); // fail before uploading if we can't encrypt for them
  const file = await upload(group ? `${from}/g-${to}` : `${from}/${to}`, blob);
  if (me?.id !== from) return;
  await deliver(to, MARK + JSON.stringify({ t: kind, file, re, ...extra }));
}

$("photo").onchange = async e => {
  const f = e.target.files[0], to = peer?.id;
  e.target.value = "";
  if (!f || !to) return;
  $("attach").classList.add("busy");
  try { await sendPhoto(to, f); }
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
const STATUS_COLOURS = ["#075e54", "#5b3f8c", "#a8324a", "#1f5f99", "#8a5a12", "#2f2f33"];
const STATUS_SECONDS = 5;

async function postStatus(text, photo, bg) {
  const owner = me.id;
  const audience = check(await db.rpc("status_audience"));
  const file = photo ? await upload(`${owner}/status`, await shrink(photo, 1600)) : undefined;
  const body = MARK + JSON.stringify({ t: "status", text, file, bg });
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

// Which updates you've opened is remembered on this device only
function seenPosts() {
  try { return new Set(JSON.parse(localStorage.getItem("kyo-seen:" + me.id)) || []); } catch { return new Set(); }
}
function markSeen(post) {
  try { localStorage.setItem("kyo-seen:" + me.id, JSON.stringify([...seenPosts().add(post)].slice(-200))); } catch {}
}

function when(date) {
  const mins = Math.floor((Date.now() - new Date(date)) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} minute${mins > 1 ? "s" : ""} ago`;
  const day = new Date(date).toDateString() === new Date().toDateString() ? "Today" : "Yesterday";
  return `${day}, ${new Date(date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

// One ring segment per update: coloured if new, grey once seen
function ring(id, name, posts) {
  const box = el("span", null, "ring"), seen = seenPosts(), step = 360 / posts.length, gap = posts.length > 1 ? 8 : 0;
  if (posts.length) box.style.background = `conic-gradient(${posts.map((p, i) => {
    const colour = seen.has(p.id) ? "var(--line)" : "var(--red)", from = i * step, to = (i + 1) * step - gap;
    return `${colour} ${from}deg ${to}deg, transparent ${to}deg ${(i + 1) * step}deg`;
  }).join(",")})`;
  box.append(avatar(id, name));
  return box;
}

function statusRow(who, title, detail, onclick) {
  const row = el("button", null, "srow"), info = el("span", null, "info");
  row.type = "button";
  info.append(el("strong", title), el("small", detail));
  row.append(who, info);
  row.onclick = onclick;
  return row;
}

let statusRun = 0, statusGroups = [];
function drawStatuses() {
  const seen = seenPosts();
  const mine = statusGroups.find(g => g.id === me.id), others = statusGroups.filter(g => g !== mine);
  const posts = mine?.posts || [];
  const myRing = ring(me.id, me.username, posts);
  if (!posts.length) { const plus = el("b", null, "plus"); plus.append(icon("plus")); myRing.append(plus); }
  const out = [statusRow(myRing, "My status",
    posts.length ? when(posts.at(-1).at) : "Tap to add status update",
    () => posts.length ? openViewer([mine], 0) : composeStatus())];

  const isNew = g => g.posts.some(p => !seen.has(p.id));
  for (const [label, list] of [["Recent updates", others.filter(isNew)], ["Viewed updates", others.filter(g => !isNew(g))]]) {
    if (!list.length) continue;
    out.push(el("h4", label));
    list.forEach((g, i) => out.push(statusRow(ring(g.id, g.name, g.posts), "@" + g.name, when(g.posts.at(-1).at), () => openViewer(list, i))));
  }
  $("statuses").replaceChildren(...out);
}

async function loadStatuses() {
  const run = ++statusRun, id = me.id;
  const rows = check(await db.from("status_shares").select("*, owner:profiles!status_shares_owner_id_fkey(username)")
    .eq("viewer_id", id).order("created_at", { ascending: false }).limit(100));
  const groups = new Map();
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
    if (!groups.has(r.owner_id)) groups.set(r.owner_id, { id: r.owner_id, name: r.owner.username, posts: [] });
    groups.get(r.owner_id).posts.unshift({ id: r.post_id, at: r.created_at, data: p });
  }
  if (run !== statusRun || me?.id !== id) return;
  statusGroups = [...groups.values()];
  drawStatuses();
}

const showStatuses = () => loadStatuses().catch(err => { if (me) { drawStatuses(); $("statuses").append(el("p", err.message, "help")); } });

// Full-screen viewer: tap right for next, left for back, hold to pause
let show = null;
function openViewer(list, g) {
  const seen = seenPosts(), first = list[g].posts.findIndex(p => !seen.has(p.id));
  show = { list, g, i: Math.max(0, first) };
  $("viewer").showModal();
  playStatus();
}

function playStatus() {
  const s = show, group = s.list[s.g], post = group.posts[s.i], p = post.data, mine = group.id === me.id;
  cancelAnimationFrame(s.frame);
  s.done = 0; s.last = null; s.ready = !p.file; s.paused = false; s.held = false; s.recorded = false;
  markSeen(post.id);

  $("viewerBars").replaceChildren(...group.posts.map((_, n) => {
    const bar = el("span"), fill = el("i");
    fill.style.width = n < s.i ? "100%" : "0";
    bar.append(fill);
    return bar;
  }));
  $("viewerAvatar").replaceChildren(avatar(group.id, group.name));
  $("viewerName").textContent = mine ? "My status" : "@" + group.name;
  $("viewerTime").textContent = when(post.at);
  $("deleteStatus").hidden = !mine;
  $("replyStatus").hidden = mine;
  $("statusReply").value = "";
  $("statusReply").blur();
  $("viewsList").hidden = true;
  $("viewsBtn").hidden = !mine;
  $("viewsBtn").setAttribute("aria-expanded", "false");
  if (mine) loadViews(post.id);

  const body = $("viewerBody");
  body.replaceChildren();
  body.style.background = p.file ? "#000" : STATUS_COLOURS[p.bg] || STATUS_COLOURS[0];
  const words = el("p", null, p.file ? "caption" : "words");
  if (p.text) words.append(rich(p.text));
  if (p.file) {
    const img = el("img"); img.alt = "Status photo";
    img.onload = () => s.ready = true;
    body.append(img);
    fileUrl(p.file).then(url => img.src = url).catch(() => { img.replaceWith(el("span", "Couldn't load photo")); s.ready = true; });
  }
  if (p.text) body.append(words);

  const tick = now => {
    if (show !== s) return;
    if (s.ready && !s.recorded) { s.recorded = true; if (!mine) recordView(post.id); }
    if (s.ready && !s.paused && !s.held && s.last) s.done += now - s.last;
    s.last = now;
    $("viewerBars").children[s.i].firstChild.style.width = Math.min(100, s.done / (STATUS_SECONDS * 10)) + "%";
    if (s.done >= STATUS_SECONDS * 1000) return stepStatus(1);
    s.frame = requestAnimationFrame(tick);
  };
  s.frame = requestAnimationFrame(tick);
}

function stepStatus(by) {
  if (!show) return;
  const posts = show.list[show.g].posts;
  show.i += by;
  if (show.i >= posts.length) {
    if (++show.g >= show.list.length) return $("viewer").close();
    show.i = 0;
  } else if (show.i < 0) {
    if (show.g > 0) show.g--;
    show.i = 0;
  }
  playStatus();
}

// Who viewed: the owner sees this list, nobody else
function recordView(post) {
  db.from("status_views").insert({ post_id: post, viewer_id: me.id }).then(() => {}, () => {}); // a repeat view is simply refused
}

let viewsRun = 0;
async function loadViews(post) {
  const run = ++viewsRun;
  $("viewsBtn").textContent = "👁 …";
  $("viewsList").replaceChildren();
  const { data, error } = await db.from("status_views")
    .select("viewer_id, viewed_at, viewer:profiles!status_views_viewer_id_fkey(username)")
    .eq("post_id", post).order("viewed_at", { ascending: false });
  if (run !== viewsRun || !me) return;
  $("viewsBtn").textContent = error ? "👁 Views unavailable" : `👁 ${data.length}`;
  const rows = (data || []).map(v => {
    const li = el("li"), info = el("div");
    info.append(el("strong", "@" + v.viewer.username), el("small", when(v.viewed_at)));
    li.append(avatar(v.viewer_id, v.viewer.username), info);
    return li;
  });
  if (!rows.length) rows.push(el("li", error ? "Couldn't load views: " + error.message : "No views yet"));
  $("viewsList").replaceChildren(...rows);
}
$("viewsBtn").onclick = () => {
  const open = $("viewsList").hidden;
  $("viewsList").hidden = !open;
  $("viewsBtn").setAttribute("aria-expanded", String(open));
  if (show) show.held = open;
};

// Replies arrive as a normal encrypted chat message that quotes the status
$("statusReply").onfocus = () => { if (show) show.held = true; };
$("statusReply").onblur = () => { if (show) show.held = !!$("statusReply").value.trim(); };
$("replyStatus").onsubmit = async e => {
  e.preventDefault();
  const text = $("statusReply").value.replaceAll("\u0001", "").trim();
  if (!text || !show) return;
  const group = show.list[show.g], data = group.posts[show.i].data;
  const words = Array.from(data.text || "").slice(0, 80).join("");
  const st = data.file ? (words ? "📷 " + words : "📷 Photo") : words;
  $("statusReplyBtn").disabled = true;
  try {
    await deliver(group.id, MARK + JSON.stringify({ t: "text", text, st }));
    $("statusReply").value = "";
    $("statusReply").blur();
    $("statusReply").placeholder = "Reply sent ✓";
    if (show) show.held = false;
    setTimeout(() => $("statusReply").placeholder = "Reply", 2000);
  } catch (err) { alert("Reply not sent: " + err.message); }
  $("statusReplyBtn").disabled = false;
};

let pressed = 0, typingReply = false;
$("viewerBody").onpointerdown = () => {
  typingReply = document.activeElement === $("statusReply");
  $("statusReply").blur();
  pressed = Date.now();
  if (show) show.paused = true;
};
$("viewerBody").onpointercancel = () => { if (show) show.paused = false; };
$("viewerBody").onpointerup = e => {
  if (!show) return;
  show.paused = false;
  if (typingReply) return; // first tap only closes the keyboard
  if (!$("viewsList").hidden) return $("viewsBtn").click();
  if (Date.now() - pressed < 300) stepStatus(e.clientX < innerWidth / 3 ? -1 : 1);
};
$("viewerBody").oncontextmenu = e => e.preventDefault();
$("viewer").onkeydown = e => { if (e.target === $("statusReply")) return; if (e.key === "ArrowRight") stepStatus(1); if (e.key === "ArrowLeft") stepStatus(-1); };
$("closeViewer").onclick = () => $("viewer").close();
$("viewer").onclose = () => {
  if (show) cancelAnimationFrame(show.frame);
  show = null;
  $("viewerBody").replaceChildren();
  if (me) drawStatuses();
};
$("deleteStatus").onclick = async () => {
  const post = show.list[show.g].posts[show.i];
  show.paused = true;
  if (!confirm("Delete this status update?")) { if (show) show.paused = false; return; }
  try { await deleteStatus(post.id, post.data.file); $("viewer").close(); await showStatuses(); }
  catch (err) { alert(err.message); }
};

// Composer: coloured text status, or a photo with a caption
let statusColour = 0, statusPhoto = null, previewUrl = null;
function composeStatus(photo = null) {
  statusPhoto = photo;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = photo ? URL.createObjectURL(photo) : null;
  $("statusText").value = "";
  $("statusText").placeholder = photo ? "Add a caption…" : "Type a status";
  $("statusPreview").hidden = !photo;
  if (photo) $("statusPreview").src = previewUrl; else $("statusPreview").removeAttribute("src");
  $("statusColour").hidden = !!photo;
  $("statusBox").classList.toggle("photo", !!photo);
  $("statusBox").style.background = photo ? "#000" : STATUS_COLOURS[statusColour];
  $("statusBox").showModal();
  if (!photo) $("statusText").focus();
}
$("textStatus").onclick = () => composeStatus();
$("statusPhoto").onchange = e => {
  const photo = e.target.files[0];
  e.target.value = "";
  if (photo) composeStatus(photo);
};
$("statusColour").onclick = () => {
  statusColour = (statusColour + 1) % STATUS_COLOURS.length;
  $("statusBox").style.background = STATUS_COLOURS[statusColour];
};
$("closeStatus").onclick = () => $("statusBox").close();
$("statusForm").onsubmit = async e => {
  e.preventDefault();
  const text = $("statusText").value.trim();
  if (!text && !statusPhoto) return;
  $("postBtn").disabled = true;
  try {
    await postStatus(text, statusPhoto, statusPhoto ? undefined : statusColour);
    $("statusBox").close(); await showStatuses();
  } catch (err) { alert("Status not posted: " + err.message); }
  $("postBtn").disabled = false;
};

function tab(name) {
  for (const t of ["chats", "calls", "status", "settings"]) {
    $(t + "View").hidden = t !== name;
    $("open" + t[0].toUpperCase() + t.slice(1)).classList.toggle("on", t === name);
  }
  if (name === "status") { drawStatuses(); showStatuses(); }
  if (name === "calls") window.showCalls?.();
}
$("openChats").onclick = () => tab("chats");
$("openCalls").onclick = () => tab("calls");
$("openStatus").onclick = () => tab("status");
$("openSettings").onclick = () => tab("settings");

function resetMedia() {
  resetSettings();
  resetExtras();
  stopRecording(false);
  urls.forEach(u => URL.revokeObjectURL(u));
  urls.clear(); blobs.clear(); nodes.clear(); avatars.clear();
  playingNote?.pause(); playingNote = null; $("photoBox").close(); $("docBox").close(); $("notice").hidden = true;
  $("statusBox").close(); $("viewer").close(); statusRun++; statusGroups = []; tab("chats"); $("statuses").replaceChildren(); $("viewerBody").replaceChildren(); $("statusForm").reset(); $("statusPreview").removeAttribute("src"); statusPhoto = null; $("myAvatar").replaceChildren(); $("peerAvatar").replaceChildren(); $("total").hidden = true;
}
