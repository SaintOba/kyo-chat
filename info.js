// Full-page info for a person or a group: picture, calls, members, shared media and settings
let infoView = "main", infoTab = "photos", infoProfile = null;
const infoOpen = () => $("infoBox").open;
const URL_RE = /(?:https?:\/\/|\bwww\.)[^\s<>"]+/gi;

async function showInfo() {
  if (!peer) return;
  infoView = "main"; infoProfile = null;
  if (!infoOpen()) $("infoBox").showModal();
  drawInfo();
  if (!peer.group) {
    const p = peer, { data } = await db.from("profiles").select("display_name, about").eq("id", p.id).single();
    if (peer?.id !== p.id || !infoOpen()) return;
    infoProfile = data || {};
    drawInfo();
  }
}

function sharedMedia() {
  const out = { photos: [], videos: [], docs: [], links: [] };
  for (const m of [...msgs.values()].sort((a, b) => b.id - a.id)) {
    const p = parse(m.text);
    if (p?.t === "deleted") continue;
    if (p?.file && p.t === "image") out.photos.push(p);
    else if (p?.file && p.t === "video") out.videos.push(p);
    else if (p?.file && p.t === "file") out.docs.push(p);
    for (const u of (p ? (p.t === "text" ? String(p.text) : "") : m.text).match(URL_RE) || []) out.links.push(u);
  }
  return out;
}

const infoRow = (iconName, title, detail, onclick, cls) => {
  const row = el("button", null, "irow" + (cls ? " " + cls : "")), info = el("span");
  row.type = "button";
  info.append(el("strong", title));
  if (detail) info.append(el("small", detail));
  row.append(icon(iconName), info);
  if (onclick) row.onclick = onclick; else row.disabled = true;
  return row;
};
function infoAction(iconName, label, onclick) {
  const b = el("button", null, "iact");
  b.type = "button";
  b.append(icon(iconName), el("span", label));
  b.onclick = onclick;
  return b;
}
const thumb = p => {
  const b = el("button", null, "thumb"), img = el("img");
  b.type = "button"; b.setAttribute("aria-label", "Open photo");
  b.append(img);
  fileUrl(p.file).then(url => { img.src = url; b.onclick = () => openPhoto(url); }).catch(() => b.classList.add("bad"));
  return b;
};

function drawInfo() {
  if (!peer || !infoOpen()) return;
  const group = !!peer.group, g = group ? groupsById.get(peer.id) : null;
  if (group && !g) return;
  $("infoBack").onclick = () => { if (infoView === "main") $("infoBox").close(); else { infoView = "main"; drawInfo(); } };
  if (infoView === "media") return drawAllMedia();
  const admin = !!g?.members.find(m => m.id === me.id)?.is_admin, media = sharedMedia();
  $("infoTitle").textContent = group ? "Group info" : "Contact info";
  const body = [];

  const head = el("div", null, "ihead");
  if (group && admin) {
    const change = el("button", null, "avbtn"), cam = el("span", null, "cam");
    change.type = "button"; change.title = "Change group photo";
    cam.append(icon("camera"));
    change.append(groupAvatar(g.name, g.id), cam);
    change.onclick = () => $("groupPhotoFile").click();
    head.append(change);
  } else head.append(group ? groupAvatar(g.name, g.id) : avatar(peer.id, peer.username));
  head.append(el("h2", group ? g.name : infoProfile?.display_name || "@" + peer.username));
  head.append(el("small", group ? `Group · ${g.members.length} member${g.members.length === 1 ? "" : "s"}` : "@" + peer.username));
  if (!group && infoProfile?.about) head.append(el("p", infoProfile.about, "about"));
  body.push(head);

  const acts = el("div", null, "iacts");
  acts.append(infoAction("phone", "Voice call", () => { $("infoBox").close(); startCall(false); }),
    infoAction("video", "Video call", () => { $("infoBox").close(); startCall(true); }),
    infoAction("search", "Search", () => { $("infoBox").close(); searchChat(); }));
  body.push(acts);

  if (group) {
    const h = el("h4", `${g.members.length} members`);
    body.push(h);
    if (admin && g.members.length < GROUP_MAX) body.push(infoRow("user-plus", "Add members", null, () => openPicker("add")));
    for (const m of g.members) {
      const row = el("div", null, "mrow"), open = el("button", null, "info"), tag = el("small", m.is_admin ? "Group admin" : "");
      open.type = "button";
      open.append(el("strong", m.id === me.id ? "You" : "@" + m.username), tag);
      if (m.id !== me.id) open.onclick = () => { $("infoBox").close(); openChat({ id: m.id, username: m.username }); };
      else open.disabled = true;
      row.append(avatar(m.id, m.username), open);
      if (admin && m.id !== me.id) {
        const rm = el("button", "Remove", "danger");
        rm.type = "button";
        rm.onclick = async () => {
          if (!confirm(`Remove @${m.username} from ${g.name}?`)) return;
          const { error } = await db.rpc("remove_group_member", { p_group: g.id, p_user: m.id });
          if (error) return alert(error.message);
          groupNote(g.id, `@${me.username} removed @${m.username}`);
          await loadGroup(g.id).catch(() => {}); showStatus(); drawInfo();
        };
        row.append(rm);
      }
      body.push(row);
    }
  }

  const total = media.photos.length + media.videos.length + media.docs.length + media.links.length;
  const mh = el("button", null, "ihead2");
  mh.type = "button";
  mh.append(el("strong", "Media, links and docs"), el("span", String(total)), icon("chevron-right"));
  mh.onclick = () => { infoView = "media"; drawInfo(); };
  body.push(mh);
  if (media.photos.length) { const strip = el("div", null, "strip"); strip.append(...media.photos.slice(0, 6).map(thumb)); body.push(strip); }
  else body.push(el("p", total ? "Open to see videos, files and links." : "Nothing shared yet.", "help ipad"));

  body.push(el("h4", "Settings"));
  const muted = mutedChats.has(peer.id);
  body.push(infoRow(muted ? "bell-off" : "bell", "Mute notifications", muted ? "On. You won't be alerted for this chat." : "Off", async () => {
    await setMuted(peer.id, !mutedChats.has(peer.id)); drawInfo(); loadList();
  }));
  body.push(infoRow("lock", "Encryption", "Messages and calls are end-to-end encrypted.", null));
  if (!group) body.push(infoRow("shield-check", "Verify safety number", "Compare it with " + "@" + peer.username, () => $("verify").click()));
  if (group && admin) body.push(infoRow("camera", "Change group photo", null, () => $("groupPhotoFile").click()));
  if (group && admin) body.push(infoRow("pencil", "Rename group", null, async () => {
    const name = prompt("Group name", g.name)?.trim();
    if (!name || name === g.name) return;
    const { error } = await db.rpc("rename_group", { p_group: g.id, p_name: name });
    if (error) return alert(error.message);
    groupNote(g.id, `@${me.username} renamed the group to “${name}”`);
    await loadGroup(g.id).catch(() => {}); drawInfo(); loadList();
  }));
  body.push(infoRow("pin", isPinned(peer.id) ? "Unpin chat" : "Pin chat", "Pinned chats stay at the top.", async () => { await togglePin(peer.id); drawInfo(); }));
  body.push(infoRow("archive", isArchived(peer.id) ? "Unarchive chat" : "Archive chat", "Hide it from your list. It comes back when a new message arrives.", async () => {
    await setFlag(peer.id, { archived: !isArchived(peer.id) }); $("infoBox").close(); loadList();
  }));
  if (!group) body.push(infoRow("ban", isBlocked(peer.id) ? "Unblock @" + peer.username : "Block @" + peer.username,
    isBlocked(peer.id) ? "You can message and call each other again." : "They won't be able to message or call you.", async () => {
      if (!isBlocked(peer.id) && !confirm(`Block @${peer.username}? They won't be able to message or call you.`)) return;
      await setBlocked(peer.id, !isBlocked(peer.id)); drawInfo();
    }, "red"));
  body.push(infoRow("trash", "Clear chat", null, clearChat, "red"));
  if (group) body.push(infoRow("log-out", "Leave group", null, async () => {
    if (!confirm(`Leave ${g.name}? You won't get its messages any more.`)) return;
    await groupNote(g.id, `@${me.username} left`);
    const { error } = await db.rpc("leave_group", { p_group: g.id });
    if (error) return alert(error.message);
    $("infoBox").close(); groupsById.delete(g.id); $("back").click();
  }, "red"));
  $("infoBody").replaceChildren(...body);
}

function drawAllMedia() {
  $("infoTitle").textContent = "All media";
  const media = sharedMedia();
  const tabs = el("div", null, "itabs");
  for (const [key, label] of [["photos", "Photos"], ["videos", "Videos"], ["docs", "Docs"], ["links", "Links"]]) {
    const b = el("button", `${label} (${media[key].length})`, infoTab === key ? "on" : "");
    b.type = "button";
    b.onclick = () => { infoTab = key; drawAllMedia(); };
    tabs.append(b);
  }
  let list;
  if (!media[infoTab].length) list = el("p", "Nothing here yet.", "help ipad");
  else if (infoTab === "photos") { list = el("div", null, "grid3"); list.append(...media.photos.map(thumb)); }
  else {
    list = el("div");
    list.append(...media[infoTab].map(x => {
      if (infoTab === "links") {
        const url = /^www\./i.test(x) ? "https://" + x : x, a = el("a", x.replace(/[.,!?;:)]+$/, ""), "link-out");
        a.href = url.replace(/[.,!?;:)]+$/, ""); a.target = "_blank"; a.rel = "noopener noreferrer";
        const row = el("div", null, "irow"); row.append(icon("link"), a);
        return row;
      }
      const video = infoTab === "videos";
      return infoRow(video ? "play" : "file", video ? "Video" : String(x.name || "file"), fileSize(x.size) + " · Tap to " + (video ? "play" : "save"), async e => {
        const b = e.currentTarget;
        b.disabled = true;
        try {
          const url = await fileUrl(x.file);
          if (video) window.open(url, "_blank");
          else { const a = el("a"); a.href = url; a.download = String(x.name || "file"); document.body.append(a); a.click(); a.remove(); }
        } catch (err) { alert("Couldn't open it: " + err.message); }
        b.disabled = false;
      });
    }));
  }
  $("infoBody").replaceChildren(tabs, list);
}

async function clearChat() {
  const g = peer?.group, id = peer?.id;
  if (!confirm("Clear this chat? The messages are removed for you only.")) return;
  try {
    if (g) {
      const { error } = await db.from("group_messages").delete().eq("group_id", id).eq("recipient_id", me.id);
      if (error) throw error;
    } else {
      const { data, error } = await db.from("messages").select("id")
        .or(`and(sender_id.eq.${me.id},recipient_id.eq.${id}),and(sender_id.eq.${id},recipient_id.eq.${me.id})`).limit(2000);
      if (error) throw error;
      if (data.length) {
        const { error: e2 } = await db.from("hidden_messages").upsert(data.map(r => ({ message_id: r.id })), { ignoreDuplicates: true });
        if (e2) throw e2;
        data.forEach(r => hiddenNow.add(r.id));
      }
    }
    if (peer?.id !== id) return;
    msgs.clear(); window.clearSelection?.(); render(); loadList(); drawInfo();
  } catch (err) { alert("Couldn't clear the chat: " + err.message); }
}

// Search the messages shown in this chat: jumps to the first match and marks them all
function searchChat() {
  const q = prompt("Search this chat")?.trim().toLowerCase();
  if (!q || !peer) return;
  $("msgs").querySelectorAll(".found").forEach(n => n.classList.remove("found"));
  const hits = [...$("msgs").querySelectorAll(".msg")].filter(n => n.textContent.toLowerCase().includes(q));
  hits.forEach(n => n.classList.add("found"));
  if (!hits.length) return flash("No messages found");
  hits[0].scrollIntoView({ block: "center", behavior: "smooth" });
  flash(`${hits.length} found`);
}

$("groupPhotoFile").onchange = async e => {
  const f = e.target.files[0];
  e.target.value = "";
  const g = groupsById.get(peer?.id);
  if (!f || !g) return;
  try {
    const blob = await shrink(f, 256, true);
    check(await db.storage.from("avatars").upload("g-" + g.id, blob, { upsert: true, contentType: "image/jpeg" }));
    check(await db.rpc("set_group_photo", { p_group: g.id }));
    await loadGroup(g.id); drawInfo(); loadList();
    groupNote(g.id, `@${me.username} changed the group photo`);
  } catch (err) { alert("Photo not saved: " + err.message); }
};
