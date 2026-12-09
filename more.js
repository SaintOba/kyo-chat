// Older messages, blocking, reactions, editing, pinned and archived chats, call alerts.
// Reactions and edits are small encrypted messages of their own: {t:"react", to, e} and {t:"edit", to, text}.

// ---- Older messages: scroll to the top to load more ----
const thread = { key: null, oldest: null, done: true, busy: false };
function setThread(key, oldest, done) { Object.assign(thread, { key, oldest, done, busy: false }); }
async function loadOlder() {
  const id = peer?.id;
  if (!id || thread.key !== id || thread.done || thread.busy || !me) return;
  thread.busy = true;
  try {
    let data, list;
    if (peer.group) {
      const r = await db.from("group_messages").select("*").eq("group_id", id).eq("recipient_id", me.id)
        .lt("mid", thread.oldest).order("mid", { ascending: false }).limit(50);
      if (r.error) return;
      data = r.data;
      list = await Promise.all(data.map(async x => asMessage(x, await reveal(x, x.sender_id))));
    } else {
      const r = await db.from("messages").select("*")
        .or(`and(sender_id.eq.${me.id},recipient_id.eq.${id}),and(sender_id.eq.${id},recipient_id.eq.${me.id})`)
        .lt("id", thread.oldest).order("id", { ascending: false }).limit(50);
      if (r.error) return;
      data = r.data;
      await Promise.all(data.map(async m => m.text = await reveal(m, id)));
      const hidden = await hiddenIds(data.map(m => m.id));
      list = data.filter(m => !hidden.has(m.id));
    }
    if (peer?.id !== id || thread.key !== id) return;
    if (data.length) thread.oldest = peer.group ? data[data.length - 1].mid : data[data.length - 1].id;
    thread.done = data.length < 50;
    list.forEach(m => msgs.has(m.id) || msgs.set(m.id, m));
    render(true);
  } finally { thread.busy = false; }
}
$("msgs").addEventListener("scroll", () => { if ($("msgs").scrollTop < 150) loadOlder(); });
// A short screen of messages can't be scrolled, so keep loading until it can
function afterRender() {
  const box = $("msgs");
  if (!thread.done && !thread.busy && box.scrollHeight <= box.clientHeight + 20) setTimeout(loadOlder, 0);
}

// ---- Reactions and edits ----
const QUICK = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const EDIT_MS = 15 * 60 * 1000;
const rewrap = (text, patch) => { const p = parse(text) || { t: "text", text }; return MARK + JSON.stringify({ ...p, ...patch }); };
const editable = m => {
  const p = parse(m.text);
  return m.sender_id === me.id && (!p || p.t === "text") && !p?.call && !p?.gcall && !p?.sys && Date.now() - new Date(m.created_at) < EDIT_MS;
};
// Works out reactions and edits from the loaded messages; returns the ids that aren't shown as bubbles
function derive(all) {
  const byId = new Map(all.map(m => [m.id, m]));
  for (const m of all) m.reacts = null;
  const hide = new Set();
  for (const m of all) {
    const p = parse(m.text);
    if (p?.t !== "react" && p?.t !== "edit") continue;
    hide.add(m.id);
    const t = byId.get(Number(p.to));
    if (!t || parse(t.text)?.t === "deleted") continue;
    if (p.t === "react") {
      t.reacts ||= new Map();
      p.e ? t.reacts.set(m.sender_id, String(p.e).slice(0, 8)) : t.reacts.delete(m.sender_id);
    } else if (t.sender_id === m.sender_id && ((x => !x || x.t === "text")(parse(t.text))) && new Date(m.created_at) - new Date(t.created_at) < EDIT_MS + 60000) {
      t.text = rewrap(t.text, { text: String(p.text) });
      t.edited = true;
    }
  }
  return hide;
}
function reactBadge(m) {
  const b = el("div", null, "reacts"), list = [...m.reacts.values()];
  b.append(el("span", [...new Set(list)].join("")));
  if (list.length > 1) b.append(el("small", String(list.length)));
  return b;
}
async function react(m, e) {
  const cur = m.reacts?.get(me.id);
  clearSelection();
  try { await deliver(peer.id, MARK + JSON.stringify({ t: "react", to: m.id, e: cur === e ? "" : e })); }
  catch (err) { alert("Reaction not sent: " + err.message); }
}
function paintMoreSelection(list) {
  const one = list.length === 1 ? list[0] : null, p = one && parse(one.text);
  const can = !!one && p?.t !== "deleted" && !p?.sys;
  const bar = $("reactBar");
  bar.hidden = !can;
  $("selEdit").hidden = !(one && editable(one));
  if (!can) return;
  bar.replaceChildren(...QUICK.map(e => {
    const b = el("button", e, one.reacts?.get(me.id) === e ? "on" : "");
    b.type = "button"; b.onclick = () => react(one, e);
    return b;
  }));
}
$("selEdit").onclick = () => {
  const m = chosen()[0];
  if (!m || !editable(m)) return;
  clearSelection();
  setReply(null);
  editing = m.id;
  $("replyBar").hidden = false;
  $("replyWho").textContent = "Edit message";
  $("replyText").replaceChildren(rich(preview(m.text)));
  $("text").value = copyable(m); composer(); $("text").focus();
};
async function finishEdit(body) {
  const id = editing, m = msgs.get(id), to = peer.id;
  editing = null; setReply(null); $("text").value = ""; composer();
  if (!m || copyable(m) === body) return;
  try { await deliver(to, MARK + JSON.stringify({ t: "edit", to: id, text: body })); }
  catch (err) { alert("Edit not sent: " + err.message); }
}

// ---- Blocking ----
let blocked = new Set(), blocksFor = null;
function isBlocked(id) { return blocked.has(id); }
async function loadBlocks() {
  if (!me) return;
  const who = me.id, { data, error } = await db.from("blocks").select("blocked");
  if (me?.id !== who || error) return;
  blocked = new Set((data || []).map(r => r.blocked)); blocksFor = who;
  updateBlocked(); drawBlocked();
}
async function setBlocked(id, on) {
  const r = on ? await db.from("blocks").insert({ blocked: id }) : await db.from("blocks").delete().eq("blocked", id);
  if (r.error) return alert(r.error.message);
  on ? blocked.add(id) : blocked.delete(id);
  updateBlocked(); drawBlocked();
}
function updateBlocked() {
  const on = !!peer && !peer.group && blocked.has(peer.id);
  $("blockedBar").hidden = !on;
  if (on) { $("send").hidden = true; $("blockedText").textContent = `You blocked @${peer.username}.`; }
  else if (peer) $("send").hidden = false;
}
$("unblockBtn").onclick = () => peer && setBlocked(peer.id, false);
async function drawBlocked() {
  const ids = [...blocked];
  $("blockedPanel").hidden = !ids.length;
  if (!ids.length) return $("blockedList").replaceChildren();
  const { data } = await db.from("profiles").select("id, username").in("id", ids);
  $("blockedList").replaceChildren(...(data || []).map(u => {
    const li = el("li"), b = el("button", "Unblock", "link");
    b.type = "button"; b.onclick = () => setBlocked(u.id, false);
    li.append(el("span", "@" + u.username), b);
    return li;
  }));
}

// ---- Pinned and archived chats ----
let flags = new Map(), flagsFor = null, archiveView = false;
function isPinned(id) { return !!flags.get(id)?.pinned; }
function isArchived(id) { return !!flags.get(id)?.archived; }
async function loadFlags() {
  if (!me) return;
  const who = me.id, { data } = await db.from("chat_flags").select("*");
  if (me?.id !== who) return;
  flags = new Map((data || []).map(r => [r.chat_id, r])); flagsFor = who;
  if (blocksFor !== who) loadBlocks();
}
async function setFlag(id, patch) {
  const next = { ...(flags.get(id) || { chat_id: id, pinned: false, archived: false }), ...patch };
  if (patch.archived) next.pinned = false;
  const { error } = await db.from("chat_flags").upsert({ chat_id: id, pinned: next.pinned, archived: next.archived }, { onConflict: "user_id,chat_id" });
  if (error) return alert(error.message);
  flags.set(id, next);
}
async function togglePin(id) {
  if (!isPinned(id) && [...flags.values()].filter(f => f.pinned).length >= 3) return alert("You can pin up to 3 chats.");
  await setFlag(id, { pinned: !isPinned(id), archived: false });
  loadList();
}
async function unarchive(id) {
  if (isArchived(id) && !mutedChats.has(id)) await setFlag(id, { archived: false });
}
function arrange(rows) {
  const arch = rows.filter(r => isArchived(r.user_id)), live = rows.filter(r => !isArchived(r.user_id));
  const list = archiveView ? arch : [...live.filter(r => isPinned(r.user_id)), ...live.filter(r => !isPinned(r.user_id))];
  if (archiveView && !arch.length) archiveView = false;
  return archiveView ? list : list;
}
function archiveRow(rows) {
  const n = rows.filter(r => isArchived(r.user_id)).length;
  if (!archiveView && !n) return [];
  const li = el("li", null, "archiverow");
  li.append(icon(archiveView ? "arrow-left" : "archive"), el("strong", archiveView ? "Back to chats" : "Archived"));
  if (!archiveView) li.append(el("span", String(n), "count"));
  li.onclick = () => { archiveView = !archiveView; loadList(); };
  return [li];
}
// Hold (or right-click) a chat in the list for pin / archive
function chatMenu(li, r) {
  let timer, fired = false, x = 0, y = 0;
  const open = () => {
    fired = true; navigator.vibrate?.(30);
    const id = r.user_id;
    $("chatMenuTitle").textContent = (r.group ? "" : "@") + r.username;
    $("cmPin").textContent = isPinned(id) ? "Unpin chat" : "Pin chat";
    $("cmPin").hidden = isArchived(id);
    $("cmArchive").textContent = isArchived(id) ? "Unarchive chat" : "Archive chat";
    $("cmPin").onclick = async () => { $("chatMenu").close(); await togglePin(id); };
    $("cmArchive").onclick = async () => { $("chatMenu").close(); await setFlag(id, { archived: !isArchived(id) }); loadList(); };
    $("chatMenu").showModal();
  };
  li.addEventListener("pointerdown", e => { fired = false; x = e.clientX; y = e.clientY; clearTimeout(timer); timer = setTimeout(open, 550); });
  li.addEventListener("pointermove", e => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) clearTimeout(timer); });
  for (const t of ["pointerup", "pointercancel", "pointerleave"]) li.addEventListener(t, () => clearTimeout(timer));
  li.addEventListener("contextmenu", e => { e.preventDefault(); clearTimeout(timer); if (!fired) open(); });
  li.addEventListener("click", e => { if (fired) { e.stopImmediatePropagation(); fired = false; } }, true);
}
$("cmClose").onclick = () => $("chatMenu").close();

// ---- Missed the ring? When the app opens, offer any group call that started in the last 45 seconds ----
async function checkRecentInvites() {
  if (!me || !keys) return;
  const who = me.id, since = new Date(Date.now() - 45000).toISOString();
  const { data } = await db.from("group_messages").select("*").eq("recipient_id", who).neq("sender_id", who).gt("created_at", since).limit(10);
  for (const r of data || []) {
    try { const text = await reveal(r, r.sender_id); if (me?.id === who) maybeInvite(r, text); } catch {}
  }
}
