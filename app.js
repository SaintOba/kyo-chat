const $ = id => document.getElementById(id);
const cfg = window.KYO_CONFIG, KC = window.KyoCrypto;
let db, me, peer, channels = [], online = new Set(), msgs = new Map(), signup = false, listRun = 0;
let keys, chatKeys = new Map(), lockState;

if (!cfg.url.startsWith("http")) {
  $("authMsg").textContent = "Setup needed: add your Supabase URL and key in config.js";
  $("authBtn").disabled = true;
} else {
  db = supabase.createClient(cfg.url, cfg.key);
  // setTimeout: avoid calling Supabase inside the auth callback
  db.auth.onAuthStateChange((_e, session) => setTimeout(() => session ? start(session.user) : stop()));
}

$("toggle").onclick = () => {
  signup = !signup;
  $("username").hidden = !signup;
  $("username").required = signup;
  $("authBtn").textContent = signup ? "Sign up" : "Log in";
  $("toggle").textContent = signup ? "Have an account? Log in" : "New here? Create an account";
  $("authMsg").textContent = "";
};

$("authForm").onsubmit = async e => {
  e.preventDefault();
  $("authBtn").disabled = true;
  $("authMsg").textContent = "";
  const email = $("email").value.trim(), password = $("password").value;
  try {
    if (signup) {
      const username = $("username").value.trim().toLowerCase();
      const check = await db.rpc("username_available", { name: username });
      if (check.error) throw check.error;
      if (!check.data) throw new Error("That username is taken");
      const { data, error } = await db.auth.signUp({ email, password, options: { data: { username }, emailRedirectTo: location.origin } });
      if (error) throw error;
      if (!data.session) $("authMsg").textContent = "Check your email to confirm, then log in.";
    } else {
      const { error } = await db.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
  } catch (err) { $("authMsg").textContent = err.message; }
  $("authBtn").disabled = false;
};

async function logout() {
  if (me) await KC.forget(me.id).catch(() => {});
  await db.auth.signOut();
}
$("logout").onclick = $("lockOut").onclick = $("recOut").onclick = logout;

async function start(user) {
  if (me?.id === user.id) return;
  me = { id: user.id };
  const { data, error } = await db.from("profiles").select("username").eq("id", user.id).single();
  if (error) { me = null; $("authMsg").textContent = error.message; return; }
  me.username = data.username;
  $("me").textContent = "@" + data.username;
  $("auth").hidden = true;
  $("password").value = "";

  const [pub, backup, local] = await Promise.all([
    db.from("public_keys").select("public_key").eq("user_id", user.id).maybeSingle(),
    db.from("key_backups").select("salt, iv, wrapped_key, rec_salt, rec_iv, rec_wrapped_key").eq("user_id", user.id).maybeSingle(),
    KC.load(user.id).catch(() => null)
  ]);
  if (me?.id !== user.id) return;
  if (pub.error || backup.error) {
    me = null; $("auth").hidden = false;
    $("authMsg").textContent = (pub.error || backup.error).message;
    return;
  }
  if (local && local.pub === pub.data?.public_key) { keys = local; return enter(); }
  lockState = { pub: pub.data?.public_key, backup: backup.data };
  setMode(lockState.pub ? "unlock" : "new");
  $("lock").hidden = false;
}

function setMode(mode) {
  lockState.mode = mode;
  const choosing = mode !== "unlock";
  $("lockTitle").textContent = { new: "Protect your chats", unlock: "Unlock your chats", recover: "Recover your chats" }[mode];
  $("lockHelp").textContent = {
    new: "Create a passphrase of at least 12 characters, different from your login password. Several random words work well.",
    unlock: "Enter your encryption passphrase.",
    recover: "Enter your recovery key, then choose a new passphrase of at least 12 characters."
  }[mode];
  $("code").hidden = mode !== "recover"; $("code").required = mode === "recover";
  $("pass").placeholder = mode === "recover" ? "New passphrase" : "Encryption passphrase";
  $("pass2").hidden = !choosing; $("pass2").required = choosing;
  $("forgot").hidden = mode === "new";
  $("forgot").textContent = mode === "recover" ? "Back to passphrase" : "Forgot passphrase?";
  $("code").value = $("pass").value = $("pass2").value = $("lockMsg").textContent = "";
}
$("forgot").onclick = () => setMode(lockState.mode === "recover" ? "unlock" : "recover");

// Resolves once the user confirms they saved the key
function showCode(code) {
  $("recForm").reset();
  $("recCode").textContent = code;
  $("copy").textContent = "Copy";
  $("lock").hidden = true; $("recovery").hidden = false;
  return new Promise(done => $("recForm").onsubmit = e => {
    e.preventDefault();
    $("recovery").hidden = true; $("recCode").textContent = ""; $("lock").hidden = false;
    done();
  });
}
$("copy").onclick = () => navigator.clipboard.writeText($("recCode").textContent)
  .then(() => $("copy").textContent = "Copied", () => $("copy").textContent = "Select the key and copy it");

$("lockForm").onsubmit = async e => {
  e.preventDefault();
  const id = me.id, pass = $("pass").value, mode = lockState.mode, saved = lockState;
  $("lockMsg").textContent = "";
  if (mode !== "unlock" && pass.length < 12) return $("lockMsg").textContent = "Use at least 12 characters";
  if (mode !== "unlock" && pass !== $("pass2").value) return $("lockMsg").textContent = "Passphrases do not match";
  $("lockBtn").disabled = $("forgot").disabled = true;
  try {
    let next;
    if (mode === "unlock") {
      const priv = await KC.unlock(pass, saved.backup).catch(() => { throw new Error("Wrong passphrase"); });
      next = { priv, pub: saved.pub };
    } else {
      const k = mode === "new" ? await KC.create(pass)
        : await KC.recover($("code").value, saved.backup, pass).catch(() => { throw new Error("Wrong recovery key"); });
      if (me?.id !== id) return;
      await showCode(k.recovery);
      if (me?.id !== id) return;
      const b = k.backup;
      if (mode === "new") {
        const { error } = await db.rpc("setup_keys", { pub: k.pub, k_salt: b.salt, k_iv: b.iv, wrapped: b.wrapped_key, r_salt: b.rec_salt, r_iv: b.rec_iv, r_wrapped: b.rec_wrapped_key });
        if (error) throw error;
      } else {
        const { error } = await db.from("key_backups").update(b).eq("user_id", id).select("user_id").single();
        if (error) throw new Error("Not saved, so your old recovery key still applies. " + error.message);
      }
      next = { priv: k.priv, pub: k.pub || saved.pub };
    }
    if (me?.id === id) {
      keys = next;
      await KC.save(id, next).catch(() => {});
      enter();
    }
  } catch (err) { $("lockMsg").textContent = err.message; }
  finally { $("lockBtn").disabled = $("forgot").disabled = false; }
};

function enter() {
  $("lock").hidden = true;
  $("code").value = $("pass").value = $("pass2").value = $("lockMsg").textContent = "";
  $("app").hidden = false;
  showMe();
  loadSettings();

  const inbox = db.channel("inbox-" + me.id)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `recipient_id=eq.${me.id}` }, p => { notify(p.new); incoming(p.new); })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `sender_id=eq.${me.id}` }, p => incoming(p.new))
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages", filter: `sender_id=eq.${me.id}` }, p => incoming(p.new))
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages", filter: `recipient_id=eq.${me.id}` }, p => incoming(p.new))
    .subscribe(s => { if (s === "SUBSCRIBED") { loadList(); if (peer) loadThread(); } });

  const presence = db.channel("online", { config: { presence: { key: me.id } } });
  presence.on("presence", { event: "sync" }, () => {
    online = new Set(Object.keys(presence.presenceState()));
    showStatus();
  }).subscribe(s => { if (s === "SUBSCRIBED") presence.track({}); });

  channels = [inbox, presence];
  window.listenCalls?.();
  window.listenGroups?.();
  loadList();
}

function stop() {
  window.stopGroupCall?.();
  window.stopGroups?.();
  window.stopCalls?.();
  $("deleteBox").close();
  window.clearSelection?.(); $("forwardBox").close();
  resetMedia();
  channels.forEach(c => db.removeChannel(c));
  channels = []; me = peer = keys = null; msgs.clear(); online.clear(); chatKeys.clear();
  $("lock").hidden = $("recovery").hidden = true; $("verify").hidden = true;
  $("recCode").textContent = $("code").value = "";
  $("lockBtn").disabled = $("forgot").disabled = false;
  $("pass").value = $("pass2").value = $("text").value = "";
  $("list").replaceChildren(); $("msgs").replaceChildren();
  $("search").value = ""; $("peer").textContent = "Select a chat"; $("peerAvatar").replaceChildren(); $("status").textContent = "";
  $("send").hidden = true; $("app").classList.remove("open");
  $("app").hidden = true; $("auth").hidden = false;
}

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

// Gets a person's key and remembers it; refuses if it ever changes
async function chatKey(id) {
  if (chatKeys.has(id)) return chatKeys.get(id);
  const { data, error } = await db.from("public_keys").select("public_key").eq("user_id", id).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("This person hasn't set up encryption yet");
  const pin = `kyo-pin:${me.id}:${id}`;
  let known;
  try { known = localStorage.getItem(pin); } catch {}
  if (known && known !== data.public_key) throw new Error("Warning: this contact's security key changed. Messaging is blocked.");
  try { localStorage.setItem(pin, data.public_key); } catch {}
  const entry = { pub: data.public_key, key: await KC.chatKey(keys.priv, data.public_key, me.id, id) };
  chatKeys.set(id, entry);
  return entry;
}

async function reveal(m, other) {
  if (m.ciphertext === "deleted-for-everyone") return MARK + JSON.stringify({ t: "deleted" });
  try {
    const { key } = await chatKey(other);
    return await KC.open(key, m, m.sender_id, m.sender_id === me.id ? other : me.id);
  } catch { return "[Can't decrypt this message]"; }
}

$("verify").onclick = async () => {
  try {
    const { pub } = await chatKey(peer.id);
    alert(`Safety number with @${peer.username}:\n\n${await KC.safetyNumber(keys.pub, pub)}\n\nCompare it in person or on a call. It should be identical on both phones.`);
  } catch (err) { alert(err.message); }
};

async function loadList() {
  if (!me) return;
  const run = ++listRun, q = $("search").value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "");
  const [res, groupRows] = await Promise.all([q
    ? db.from("profiles").select("user_id:id, username").ilike("username", `%${q.replace(/_/g, "\\_")}%`).neq("id", me.id).limit(20)
    : db.rpc("chat_list"), window.groupRows ? window.groupRows(q) : [], q ? 0 : window.loadFlags?.()]);
  if (run !== listRun || !me) return;
  const rows = [...(res.data || [])];
  if (!q) await Promise.all(rows.map(async r => r.body = await reveal(r, r.user_id)));
  if (run !== listRun || !me) return;
  rows.push(...groupRows);
  if (!q) rows.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
  const shown = q || !window.arrange ? rows : window.arrange(rows);
  const items = shown.map(r => {
    const li = el("li", null, peer?.id === r.user_id ? "active" : ""), info = el("div");
    info.append(el("strong", (r.group ? "" : "@") + r.username));
    if (r.body) { const last = el("small", r.sender_id === me.id ? "You: " : ""); last.append(rich(preview(r.body))); info.append(last); }
    li.append(r.group ? groupAvatar(r.username, r.user_id) : avatar(r.user_id, r.username), info);
    if (r.created_at) {
      const side = el("div", null, "side");
      const when = el("small", dayLabel(r.created_at) === "Today" ? clock(r.created_at) : dayLabel(r.created_at));
      const muted = mutedChats.has(r.user_id);
      if (muted) when.append(" ", icon("bell-off"));
      side.append(when);
      if (r.unread > 0) side.append(el("span", r.unread, "badge" + (muted ? " muted" : "")));
      else if (window.isPinned?.(r.user_id)) side.append(el("span", null, "pinmark")), side.lastChild.append(icon("pin"));
      li.append(side);
    }
    window.chatMenu?.(li, r);
    li.onclick = () => openChat(r.group ? { id: r.user_id, username: r.username, group: true } : { id: r.user_id, username: r.username });
    return li;
  });
  if (!q) {
    const total = rows.reduce((n, r) => n + (mutedChats.has(r.user_id) ? 0 : Number(r.unread || 0)), 0);
    $("total").textContent = total; $("total").hidden = !total;
    document.title = total ? `(${total}) Kyo Chat` : "Kyo Chat";
  }
  if (!q && window.archiveRow) items.unshift(...window.archiveRow(rows));
  if (!items.length) items.push(el("li", res.error ? res.error.message : q ? "No user found" : "Search a username to start chatting", "empty"));
  $("list").replaceChildren(...items);
}

let timer;
$("search").oninput = () => { clearTimeout(timer); timer = setTimeout(loadList, 250); };

async function openChat(p) {
  stopRecording(false);
  if (peer?.id !== p.id) { setReply(null); $("text").value = ""; }
  $("picker").hidden = true;
  peer = p; msgs.clear();
  if (p.group) { stopTypingWatch(); watchGroupTyping(p.id); } else watchTyping(p.id);
  $("peer").textContent = (p.group ? "" : "@") + p.username;
  $("peerAvatar").replaceChildren(p.group ? groupAvatar(p.username, p.id) : avatar(p.id, p.username));
  if (!p.group) showPeer(p);
  $("send").hidden = false; $("verify").hidden = !!p.group; $("text").value = ""; composer(); window.updateBlocked?.();
  $("app").classList.add("open");
  $("search").value = "";
  showStatus(); render();
  if (p.group && !await openGroupData(p)) return;
  await loadThread();
  loadList();
}

async function loadThread() {
  if (peer.group) return loadGroupThread();
  const id = peer.id;
  const { data, error } = await db.from("messages").select("*")
    .or(`and(sender_id.eq.${me.id},recipient_id.eq.${id}),and(sender_id.eq.${id},recipient_id.eq.${me.id})`)
    .order("id", { ascending: false }).limit(100);
  if (peer?.id !== id) return;
  if (error) return alert(error.message);
  await Promise.all(data.map(async m => m.text = await reveal(m, id)));
  if (peer?.id !== id) return;
  const hidden = await hiddenIds(data.map(m => m.id));
  if (peer?.id !== id) return;
  data.forEach(m => hidden.has(m.id) ? msgs.delete(m.id) : msgs.set(m.id, m));
  window.setThread?.(id, data.length ? data[data.length - 1].id : null, data.length < 100);
  render(); await markRead();
}

async function incoming(m) {
  if (!me || !keys) return;
  const other = m.sender_id === me.id ? m.recipient_id : m.sender_id;
  if (peer?.id === other && m.sender_id === other && !m.read_at) clearTyping();
  if (m.sender_id === other) await window.unarchive?.(other);
  if (peer?.id === other && !hiddenNow.has(m.id)) {
    const text = await reveal(m, other);
    if (peer?.id !== other) return;
    // keep a read receipt that arrived while decrypting
    msgs.set(m.id, { ...m, text, read_at: m.read_at || msgs.get(m.id)?.read_at }); render(); markRead();
  }
  loadList();
}

async function markRead() {
  if (peer?.group) return markGroupRead();
  if (!peer || document.hidden) return;
  if (matchMedia("(max-width:700px)").matches && !$("app").classList.contains("open")) return;
  const ids = [...msgs.values()].filter(m => m.recipient_id === me.id && !m.read_at).map(m => m.id);
  if (!ids.length) return;
  const now = new Date().toISOString();
  const { error } = await db.from("messages").update({ read_at: now }).in("id", ids);
  if (!error) { ids.forEach(i => { if (msgs.has(i)) msgs.get(i).read_at = now; }); loadList(); }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && me) markRead(); });

const clock = t => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function dayLabel(t) {
  const d = new Date(t), y = new Date(); y.setDate(y.getDate() - 1);
  if (d.toDateString() === new Date().toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
}

// Ticks: sent, or read. In a group, read means everyone else has read it.
function paintTick(tick, m) {
  const group = !!peer?.group, rs = group ? gReads.get(m.id) : null;
  const all = group ? !!rs && rs.total > 0 && rs.readers >= rs.total : !!m.read_at;
  const some = group ? !!rs && rs.readers > 0 : !!m.read_at;
  tick.className = "tick" + (all ? " read" : "");
  tick.replaceChildren(icon(some ? "check-check" : "check"));
  tick.title = rs ? `Read by ${rs.readers} of ${rs.total}` : "";
}

function render(keepPlace) {
  const box = $("msgs"), fromBottom = box.scrollHeight - box.scrollTop;
  const all = [...msgs.values()].sort((a, b) => a.id - b.id);
  const hide = window.derive ? window.derive(all) : new Set();
  const list = all.filter(m => !hide.has(m.id));
  box.replaceChildren(...list.flatMap((m, i) => {
    const note = parse(m.text);
    let node;
    if (note?.sys) { node = el("div", null, "sysmsg"); node.append(el("span", String(note.text))); }
    else {
      const mine = m.sender_id === me.id, d = node = el("div", null, "msg" + (mine ? " mine" : "") + (m.reacts?.size ? " has-reacts" : ""));
      const meta = el("small", clock(m.created_at));
      if (m.edited) meta.prepend("edited ");
      if (mine) {
        const tick = el("span");
        paintTick(tick, m);
        meta.append(tick);
      }
      d.dataset.id = m.id;
      const gone = note?.t === "deleted";
      d.append(content(m.text), meta);
      if (peer?.group && !mine) d.prepend(senderTag(m.sender_id));
      if (m.reacts?.size && !gone) d.append(window.reactBadge(m));
      if (!gone) d.ondblclick = () => setReply(m); // hold a message for everything else (select.js)
    }
    const label = dayLabel(m.created_at);
    return !i || dayLabel(list[i - 1].created_at) !== label ? [el("div", label, "day"), node] : [node];
  }));
  box.scrollTop = keepPlace ? box.scrollHeight - fromBottom : box.scrollHeight;
  window.paintSelection?.();
  window.afterRender?.();
}

function showStatus() {
  $("status").textContent = !peer ? "" : peer.group ? groupStatus() : peerTyping ? "typing…" : online.has(peer.id) ? "online" : "offline";
  $("status").classList.toggle("typing", !!peer && (peer.group ? gTypers.size > 0 : peerTyping));
}

$("back").onclick = () => { window.clearSelection?.(); stopRecording(false); resetExtras(); $("text").value = ""; $("verify").hidden = true; $("send").hidden = true; $("peer").textContent = "Select a chat"; $("status").textContent = ""; $("msgs").replaceChildren(); $("app").classList.remove("open"); peer = null; msgs.clear(); loadList(); };

// Encrypts and sends one message
async function deliver(to, body, ring) {
  if (groupsById.has(to)) return deliverGroup(to, body, false, ring);
  const from = me.id;
  const sealed = await KC.seal((await chatKey(to)).key, body, from, to);
  const { data, error } = await db.from("messages").insert({ sender_id: from, recipient_id: to, ...sealed, ...(ring ? { ring } : {}) }).select().single();
  if (error) throw error;
  incoming(data);
}

$("send").onsubmit = async e => {
  e.preventDefault();
  const body = $("text").value.replaceAll("\u0001", "").trim();
  if (!body || !peer) return;
  if (editing !== null) return window.finishEdit(body);
  const to = peer.id, re = replyTo, original = re === null ? null : msgs.get(re);
  $("text").value = ""; composer(); setReply(null); $("picker").hidden = true; lastSent = 0;
  try { await deliver(to, re === null ? body : "\u0001" + JSON.stringify({ t: "text", text: body, re })); }
  catch (err) { if (peer?.id === to) { $("text").value = body; composer(); setReply(original); } alert("Not sent: " + err.message); }
};

// ---- Deleting messages ----
const hiddenNow = new Set();
// Which of these messages has this account deleted "for me"?
async function hiddenIds(ids) {
  if (!ids.length) return new Set();
  const { data } = await db.from("hidden_messages").select("message_id").in("message_id", ids);
  return new Set((data || []).map(r => r.message_id));
}
