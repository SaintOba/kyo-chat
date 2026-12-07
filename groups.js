// Group chats. Each message is encrypted separately for every member (including you, so you can read it
// back), using the same pairwise keys as one-to-one chats. The server never sees the text.
const groupsById = new Map();
let groupChannel = null;
const GROUP_MAX = 20;

function groupAvatar(name) {
  const box = el("span", null, "avatar group");
  box.append(icon("users"));
  box.title = name || "";
  return box;
}
function flash(text) {
  const n = $("notice");
  n.textContent = text; n.hidden = false;
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => n.hidden = true, 4000);
}
const memberName = (gid, id) => id === me?.id ? me.username : groupsById.get(gid)?.members?.find(m => m.id === id)?.username || "member";
function senderTag(id) {
  const who = memberName(peer.id, id), hue = [...who].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);
  const tag = el("strong", "@" + who, "who");
  tag.style.color = `hsl(${hue} 60% 42%)`;
  return tag;
}
function groupLine() {
  const g = groupsById.get(peer.id);
  if (!g?.members?.length) return "";
  const names = g.members.map(m => m.id === me.id ? "You" : "@" + m.username);
  return names.length > 4 ? names.slice(0, 4).join(", ") + ` +${names.length - 4}` : names.join(", ");
}

async function loadGroup(gid) {
  const [g, m] = await Promise.all([
    db.from("groups").select("id, name, created_by").eq("id", gid).maybeSingle(),
    db.from("group_members").select("user_id, is_admin, added_at, profile:profiles!group_members_user_id_fkey(username)").eq("group_id", gid)
  ]);
  if (g.error) throw g.error;
  if (m.error) throw m.error;
  if (!g.data) throw new Error("This group no longer exists, or you're not in it");
  const members = m.data.map(r => ({ id: r.user_id, username: r.profile?.username || "unknown", is_admin: r.is_admin, added_at: r.added_at }))
    .sort((a, b) => a.username.localeCompare(b.username));
  const group = { id: gid, name: g.data.name, members };
  groupsById.set(gid, group);
  if (peer?.id === gid) { peer.username = group.name; $("peer").textContent = group.name; showStatus(); }
  return group;
}

// Called by openChat: makes sure we know the members before showing the thread
async function openGroupData(p) {
  try { await loadGroup(p.id); }
  catch (err) {
    if (peer?.id === p.id) { alert(err.message); groupsById.delete(p.id); $("back").click(); }
    return false;
  }
  if (peer?.id !== p.id) return false;
  showStatus(); render();
  return true;
}

// Rows for the chat list, shaped like one-to-one rows
async function groupRows(q) {
  const { data, error } = await db.rpc("group_list");
  if (error || !data || !me) return [];
  const out = [];
  for (const r of data) {
    const known = groupsById.get(r.group_id);
    groupsById.set(r.group_id, { members: [], ...known, id: r.group_id, name: r.name });
    if (q && !r.name.toLowerCase().replace(/[^a-z0-9_]/g, "").includes(q)) continue;
    out.push({ user_id: r.group_id, username: r.name, group: true, sender_id: r.sender_id, iv: r.iv, ciphertext: r.ciphertext,
      created_at: r.last_at || r.created_at, unread: Number(r.unread) });
  }
  await Promise.all(out.map(async r => { if (r.ciphertext) r.body = await reveal(r, r.sender_id); }));
  return out;
}
async function groupChoices() {
  const { data } = await db.rpc("group_list");
  return (data || []).map(r => { groupsById.set(r.group_id, { members: [], ...groupsById.get(r.group_id), id: r.group_id, name: r.name }); return { user_id: r.group_id, username: r.name, group: true }; });
}

// ---- Reading ----
const asMessage = (r, text) => ({ ...r, rowId: r.id, id: r.mid, text });

async function loadGroupThread() {
  const gid = peer.id;
  const { data, error } = await db.from("group_messages").select("*").eq("group_id", gid).eq("recipient_id", me.id)
    .order("mid", { ascending: false }).limit(100);
  if (peer?.id !== gid) return;
  if (error) return alert(error.message);
  const list = await Promise.all(data.map(async r => asMessage(r, await reveal(r, r.sender_id))));
  if (peer?.id !== gid) return;
  msgs.clear();
  list.forEach(m => msgs.set(m.id, m));
  render(); await markGroupRead();
}

async function groupIncoming(r, fresh) {
  if (!me || !keys) return;
  const inThread = peer?.id === r.group_id;
  const old = msgs.get(r.mid);
  const text = old && old.ciphertext === r.ciphertext ? old.text : await reveal(r, r.sender_id);
  if (!me) return;
  if (fresh && r.sender_id !== me.id) { notifyGroup(r, text); maybeInvite(r, text); }
  if (peer?.id === r.group_id && inThread) {
    msgs.set(r.mid, asMessage({ ...r, read_at: r.read_at || msgs.get(r.mid)?.read_at }, text));
    render(); markGroupRead();
  }
  loadList();
}

async function markGroupRead() {
  if (!peer?.group || document.hidden) return;
  if (matchMedia("(max-width:700px)").matches && !$("app").classList.contains("open")) return;
  const rows = [...msgs.values()].filter(m => m.sender_id !== me.id && !m.read_at).map(m => m.rowId);
  if (!rows.length) return;
  const now = new Date().toISOString();
  const { error } = await db.from("group_messages").update({ read_at: now }).in("id", rows);
  if (!error) { msgs.forEach(m => { if (rows.includes(m.rowId)) m.read_at = now; }); loadList(); }
}

// ---- Sending ----
async function deliverGroup(gid, body, retried) {
  const from = me.id;
  const g = await loadGroup(gid);
  const rows = [], skipped = [];
  for (const m of g.members) {
    try { rows.push({ recipient_id: m.id, ...await KC.seal((await chatKey(m.id)).key, body, from, m.id) }); }
    catch (err) { if (m.id === from) throw err; skipped.push("@" + m.username); }
  }
  if (me?.id !== from) return;
  const { data, error } = await db.rpc("send_group_message", { p_group: gid, p_rows: rows });
  if (error) {
    if (!retried && /no longer in this group/.test(error.message)) return deliverGroup(gid, body, true);
    if (/not in this group/.test(error.message)) groupGone(gid);
    throw error;
  }
  if (skipped.length) flash("Not delivered to " + skipped.join(", ") + " (they haven't set up encryption, or their key changed)");
  const mine = await db.from("group_messages").select("*").eq("id", data[0].out_row).maybeSingle();
  if (mine.data) groupIncoming(mine.data, false);
}

function groupGone(gid) {
  groupsById.delete(gid);
  if (peer?.id === gid) { flash("You're no longer in this group"); $("back").click(); }
  else loadList();
}

// ---- Alerts ----
async function notifyGroup(r, text) {
  const key = "g" + r.id;
  if (r.read_at || notified.has(key)) return;
  notified.add(key);
  if (!document.hidden && peer?.id === r.group_id) return;
  const id = me.id;
  let g = groupsById.get(r.group_id);
  if (!g?.members?.length) g = await loadGroup(r.group_id).catch(() => null);
  if (me?.id !== id || !g) return;
  const who = memberName(g.id, r.sender_id);
  const line = prefs.preview ? preview(text).replace(/:k_([a-z]+):/g, "($1)") : "New message";
  if (prefs.sound) beep();
  const target = { id: g.id, username: g.name, group: true };
  toast(`${g.name} · @${who}: ${line}`, target);
  if (!prefs.notify || !document.hidden || window.Notification?.permission !== "granted") return;
  if (pushOn && !prefs.preview) return;
  const options = { icon: "icons/icon-192.png", body: `@${who}: ${line}`, tag: g.id, data: target };
  const reg = await swReady && await navigator.serviceWorker.ready;
  if (reg) reg.showNotification(g.name, options); else new Notification(g.name, options);
}

// ---- Live updates ----
function listenGroups() {
  stopGroups();
  const mine = me.id;
  groupChannel = db.channel("groups-" + mine)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "group_messages", filter: `recipient_id=eq.${mine}` }, p => groupIncoming(p.new, true))
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "group_messages", filter: `recipient_id=eq.${mine}` }, p => groupIncoming(p.new, false))
    .on("postgres_changes", { event: "*", schema: "public", table: "group_members" }, membersChanged)
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "groups" }, p => {
      const g = groupsById.get(p.new.id);
      if (g) g.name = p.new.name;
      if (peer?.id === p.new.id) { peer.username = p.new.name; $("peer").textContent = p.new.name; }
      loadList();
    })
    .subscribe(s => { if (s === "SUBSCRIBED") { loadList(); if (peer?.group) loadGroupThread(); } });
}
function stopGroups() {
  if (groupChannel) db.removeChannel(groupChannel);
  groupChannel = null;
  groupsById.clear();
  for (const id of ["groupPickBox", "groupBox", "gcInvite"]) $(id).close();
}
function membersChanged(p) {
  const row = p.new?.group_id ? p.new : p.old;
  if (!row?.group_id) return;
  if (p.eventType === "DELETE" && row.user_id === me.id) return groupGone(row.group_id);
  if (peer?.id === row.group_id) loadGroup(row.group_id).then(() => { showStatus(); render(); if ($("groupBox").open) drawGroupInfo(); }).catch(() => {});
  loadList();
}

// ---- Making and changing groups ----
let pickMode = null;
async function openPicker(mode) {
  const g = mode === "add" ? groupsById.get(peer.id) : null;
  pickMode = { mode, picked: new Set(), room: mode === "add" ? GROUP_MAX - g.members.length : GROUP_MAX - 1 };
  $("gpTitle").textContent = mode === "add" ? "Add people" : "New group";
  $("gpName").hidden = mode === "add"; $("gpName").value = "";
  $("gpGo").textContent = mode === "add" ? "Add" : "Create group";
  $("gpGo").disabled = true;
  $("gpCount").textContent = "";
  $("gpList").replaceChildren(el("p", "Loading…", "help"));
  $("groupPickBox").showModal();
  const { data, error } = await db.rpc("chat_list");
  if (!me) return;
  const taken = new Set(g ? g.members.map(m => m.id) : []);
  const rows = (data || []).filter(r => !taken.has(r.user_id)).map(r => {
    const row = el("label", null, "crow"), box = el("input");
    box.type = "checkbox";
    box.onchange = () => {
      if (box.checked && pickMode.picked.size >= pickMode.room) { box.checked = false; return alert(`A group can have up to ${GROUP_MAX} people.`); }
      box.checked ? pickMode.picked.add(r.user_id) : pickMode.picked.delete(r.user_id);
      $("gpGo").disabled = !pickMode.picked.size;
      $("gpCount").textContent = pickMode.picked.size ? `${pickMode.picked.size} selected` : "";
    };
    row.append(avatar(r.user_id, r.username), el("strong", "@" + r.username, "info"), box);
    return row;
  });
  if (!rows.length) rows.push(el("p", error ? error.message : mode === "add" ? "Everyone you've chatted with is already here." : "Chat with someone first. You can only add people you've messaged.", "help"));
  $("gpList").replaceChildren(...rows);
}
$("newGroup").onclick = () => openPicker("new");
$("gpClose").onclick = () => $("groupPickBox").close();
$("gpGo").onclick = async () => {
  const { mode, picked } = pickMode, ids = [...picked];
  const name = $("gpName").value.trim();
  if (mode === "new" && !name) return $("gpName").focus();
  $("gpGo").disabled = true;
  try {
    if (mode === "new") {
      const { data, error } = await db.rpc("create_group", { p_name: name, p_members: ids });
      if (error) throw error;
      $("groupPickBox").close();
      tab("chats");
      openChat({ id: data, username: name, group: true });
    } else {
      const gid = peer.id;
      const { error } = await db.rpc("add_group_members", { p_group: gid, p_members: ids });
      if (error) throw error;
      $("groupPickBox").close();
      await loadGroup(gid);
      showStatus(); if ($("groupBox").open) drawGroupInfo();
    }
  } catch (err) { alert(err.message); $("gpGo").disabled = false; }
};

function showGroupInfo() {
  if (!peer?.group || !groupsById.get(peer.id)) return;
  drawGroupInfo();
  if (!$("groupBox").open) $("groupBox").showModal();
}
function drawGroupInfo() {
  const g = groupsById.get(peer?.id);
  if (!g) return;
  const admin = !!g.members.find(m => m.id === me.id)?.is_admin;
  $("giAvatar").replaceChildren(groupAvatar(g.name));
  $("giName").textContent = g.name;
  $("giCount").textContent = `${g.members.length} people`;
  $("giRename").hidden = $("giAdd").hidden = !admin;
  $("giAdd").disabled = g.members.length >= GROUP_MAX;
  $("giMembers").replaceChildren(...g.members.map(m => {
    const row = el("div", null, "crow"), info = el("span", null, "info");
    info.append(el("strong", m.id === me.id ? "You" : "@" + m.username));
    if (m.is_admin) info.append(el("small", "Group admin"));
    row.append(avatar(m.id, m.username), info);
    if (admin && m.id !== me.id) {
      const rm = el("button", "Remove", "danger");
      rm.type = "button";
      rm.onclick = async () => {
        if (!confirm(`Remove @${m.username} from ${g.name}?`)) return;
        const { error } = await db.rpc("remove_group_member", { p_group: g.id, p_user: m.id });
        if (error) return alert(error.message);
        await loadGroup(g.id).catch(() => {}); showStatus(); drawGroupInfo();
      };
      row.append(rm);
    }
    return row;
  }));
}
$("giClose").onclick = () => $("groupBox").close();
$("giAdd").onclick = () => openPicker("add");
$("giRename").onclick = async () => {
  const g = groupsById.get(peer?.id);
  const name = g && prompt("Group name", g.name)?.trim();
  if (!name || name === g.name) return;
  const { error } = await db.rpc("rename_group", { p_group: g.id, p_name: name });
  if (error) return alert(error.message);
  await loadGroup(g.id).catch(() => {}); drawGroupInfo(); loadList();
};
$("giLeave").onclick = async () => {
  const g = groupsById.get(peer?.id);
  if (!g || !confirm(`Leave ${g.name}? You won't get its messages any more.`)) return;
  const { error } = await db.rpc("leave_group", { p_group: g.id });
  if (error) return alert(error.message);
  $("groupBox").close();
  groupsById.delete(g.id);
  $("back").click();
};
