// Hold a message to select it; tap more to add them. Actions sit in the bar at the top.
const selected = new Set();
let selectedIn = null;

const chosen = () => [...selected].map(id => msgs.get(id)).filter(Boolean).sort((a, b) => a.id - b.id);
const isGone = m => parse(m.text)?.t === "deleted";
const canForward = m => { const p = parse(m.text); return !p || (!p.call && !p.gcall && ["text", "image", "voice", "video", "file"].includes(p.t)); };

function paintSelection() {
  if (selectedIn !== peer?.id) selected.clear();
  for (const id of selected) if (!msgs.has(id)) selected.delete(id);
  for (const d of $("msgs").querySelectorAll(".msg")) d.classList.toggle("selected", selected.has(Number(d.dataset.id)));
  const list = chosen(), on = !!list.length;
  $("selectBar").hidden = !on;
  $("chat").classList.toggle("selecting", on);
  if (!on) { $("reactBar").hidden = true; return; }
  $("selectCount").textContent = list.length;
  $("selReply").hidden = list.length !== 1 || isGone(list[0]);
  $("selCopy").hidden = !list.some(m => !isGone(m) && copyable(m));
  $("selForward").hidden = !list.every(canForward);
  window.paintMoreSelection?.(list);
}
function clearSelection() { selected.clear(); paintSelection(); }
function toggle(id) {
  selectedIn = peer?.id;
  selected.has(id) ? selected.delete(id) : selected.add(id);
  paintSelection();
}

// ---- Long press (right-click on a computer) ----
let press = null, swallow = false;
const bubble = e => e.target.closest?.(".msg");
function hold(d) {
  clearTimeout(press?.timer); press = null;
  const id = Number(d.dataset.id);
  if (selected.has(id)) return;
  navigator.vibrate?.(30);
  toggle(id);
}
$("msgs").addEventListener("pointerdown", e => {
  swallow = false;
  const d = bubble(e);
  if (!d || e.button || selected.size) return;
  press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { swallow = true; hold(d); }, 450) };
});
$("msgs").addEventListener("pointermove", e => {
  if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) { clearTimeout(press.timer); press = null; } // scrolling
});
for (const type of ["pointerup", "pointercancel"]) $("msgs").addEventListener(type, () => { clearTimeout(press?.timer); press = null; });
$("msgs").addEventListener("contextmenu", e => {
  const d = bubble(e);
  if (!d) return;
  e.preventDefault();
  if (press) swallow = true;
  hold(d);
});
// While selecting, a tap only selects: it doesn't open photos, links or play anything
for (const type of ["click", "dblclick"]) $("msgs").addEventListener(type, e => {
  const d = bubble(e);
  if (swallow) { if (type === "click") swallow = false; }
  else if (!selected.size) return;
  else if (d && type === "click") toggle(Number(d.dataset.id));
  e.preventDefault(); e.stopPropagation();
}, true);

$("selClose").onclick = clearSelection;
document.addEventListener("keydown", e => { if (e.key === "Escape" && selected.size && !document.querySelector("dialog[open]")) clearSelection(); });
$("selReply").onclick = () => { const [m] = chosen(); clearSelection(); if (m) { setReply(m); $("text").focus(); } };
$("selCopy").onclick = () => {
  const text = chosen().filter(m => !isGone(m)).map(copyable).filter(Boolean).join("\n");
  clearSelection();
  copyText(text);
};

// ---- Delete ----
let deleting = [];
$("selDelete").onclick = () => {
  deleting = chosen();
  if (!deleting.length) return;
  $("deleteTitle").textContent = deleting.length === 1 ? "Delete message?" : `Delete ${deleting.length} messages?`;
  $("deleteEveryone").hidden = !deleting.every(m => m.sender_id === me.id && !isGone(m));
  $("deleteBox").showModal();
};
async function removeMessages(everyone) {
  const list = deleting, who = me?.id;
  $("deleteBox").close();
  clearSelection();
  let failed = null;
  for (const m of list) {
    if (me?.id !== who) return;
    const group = !!peer?.group, gid = peer?.id;
    const { error } = group
      ? (everyone ? await db.rpc("delete_group_message", { p_group: gid, p_mid: m.id })
          : await db.from("group_messages").delete().eq("group_id", gid).eq("mid", m.id).eq("recipient_id", me.id))
      : everyone
      ? await db.rpc("delete_for_everyone", { msg_id: m.id })
      : await db.from("hidden_messages").insert({ message_id: m.id });
    if (error && !(!everyone && error.code === "23505")) { failed = error; continue; }
    if (everyone) {
      const file = parse(m.text)?.file; // also remove the photo, voice note or file from storage
      if (file) db.storage.from("media").remove([file.path]).then(() => {}, () => {});
      if (msgs.has(m.id)) msgs.set(m.id, { ...msgs.get(m.id), text: MARK + JSON.stringify({ t: "deleted" }) });
    } else {
      if (!peer?.group) hiddenNow.add(m.id);
      msgs.delete(m.id);
    }
    if (replyTo === m.id) setReply(null);
  }
  if (peer) render();
  loadList();
  if (failed) alert("Some messages weren't deleted: " + failed.message);
}
$("deleteEveryone").onclick = () => removeMessages(true);
$("deleteMe").onclick = () => removeMessages(false);
$("deleteCancel").onclick = () => $("deleteBox").close();

// ---- Forward ----
let forwarding = [];
const picked = new Map();
$("selForward").onclick = async () => {
  forwarding = chosen();
  if (!forwarding.length) return;
  picked.clear();
  $("forwardSend").disabled = true;
  $("forwardSend").textContent = "Send";
  $("forwardList").replaceChildren(el("p", "Loading…", "help"));
  $("forwardBox").showModal();
  const [{ data: people, error }, groups] = await Promise.all([db.rpc("chat_list"), window.groupChoices ? window.groupChoices() : []]);
  if (!me) return;
  const data = [...groups, ...(people || [])];
  const rows = data.map(r => {
    const row = el("label", null, "crow"), box = el("input");
    box.type = "checkbox";
    box.onchange = () => {
      if (box.checked && picked.size >= 5) { box.checked = false; return alert("You can forward to 5 chats at a time."); }
      box.checked ? picked.set(r.user_id, r.username) : picked.delete(r.user_id);
      $("forwardSend").disabled = !picked.size;
    };
    row.append(r.group ? groupAvatar(r.username, r.user_id) : avatar(r.user_id, r.username), el("strong", (r.group ? "" : "@") + r.username, "info"), box);
    return row;
  });
  if (!rows.length) rows.push(el("p", error ? error.message : "No chats to forward to yet.", "help"));
  $("forwardList").replaceChildren(...rows);
};
$("forwardClose").onclick = () => $("forwardBox").close();

// Files are encrypted and uploaded again, because each one is only readable by its own chat
async function forwardOne(m, to) {
  const p = parse(m.text);
  if (!p || p.t === "text") return deliver(to, MARK + JSON.stringify({ t: "text", text: p ? String(p.text) : m.text, fwd: true }));
  const url = await fileUrl(p.file);
  const group = groupsById.has(to);
  if (!group) await chatKey(to);
  const file = await upload(group ? `${me.id}/g-${to}` : `${me.id}/${to}`, new Blob([blobs.get(url)], { type: p.file.mime }));
  return deliver(to, MARK + JSON.stringify({ t: p.t, file, name: p.name, size: p.size, fwd: true }));
}
$("forwardSend").onclick = async () => {
  const list = forwarding, people = [...picked], who = me.id;
  $("forwardSend").disabled = true;
  $("forwardSend").textContent = "Sending…";
  const failed = [];
  for (const [to, name] of people) {
    try {
      for (const m of list) {
        if (me?.id !== who) return;
        await forwardOne(m, to);
      }
    } catch (err) { failed.push(`${groupsById.has(to) ? "" : "@"}${name}: ${err.message}`); }
  }
  $("forwardBox").close();
  clearSelection();
  loadList();
  if (failed.length) alert("Some messages weren't forwarded.\n" + failed.join("\n"));
};

// ---- Swipe a message sideways to reply ----
let swipe = null;
function endSwipe(reply) {
  if (!swipe) return;
  const { d, far, active } = swipe;
  swipe = null;
  d.style.transition = "transform .15s";
  d.style.transform = "";
  d.classList.remove("will-reply");
  if (!active) return;
  swallow = true; // the swipe mustn't also open a photo or link
  const m = msgs.get(Number(d.dataset.id));
  if (reply && far && m) { setReply(m); $("text").focus(); }
}
$("msgs").addEventListener("pointerdown", e => {
  const d = bubble(e);
  // not on the voice note bars or a video's own controls, which use sideways dragging
  if (!d || e.pointerType === "mouse" || !e.isPrimary || selected.size || e.target.closest(".wave, video")) return;
  const m = msgs.get(Number(d.dataset.id));
  if (m && !isGone(m)) swipe = { d, x: e.clientX, y: e.clientY, active: false, far: false };
});
$("msgs").addEventListener("pointermove", e => {
  if (!swipe) return;
  const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
  if (!swipe.active) {
    if (selected.size || (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx))) return swipe = null; // selecting or scrolling
    if (Math.abs(dx) < 12) return;
    swipe.active = true;
  }
  const far = Math.abs(dx) > 55;
  if (far && !swipe.far) navigator.vibrate?.(15);
  swipe.far = far;
  swipe.d.style.transition = "none";
  swipe.d.style.transform = `translateX(${Math.max(-80, Math.min(80, dx))}px)`;
  swipe.d.classList.toggle("will-reply", far);
});
$("msgs").addEventListener("pointerup", () => endSwipe(true));
$("msgs").addEventListener("pointercancel", () => endSwipe(false));
