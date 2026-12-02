// Kyo emojis, replies and the typing indicator
const EMOJIS = ["smile", "laugh", "love", "cool", "cry", "angry", "shock", "wink", "sleep", "think", "fire", "heart"];

// Turns codes like :k_laugh: into Kyo emoji pictures
function rich(text) {
  const out = document.createDocumentFragment();
  String(text).split(/(:k_[a-z]+:)/).forEach(part => {
    const name = /^:k_([a-z]+):$/.exec(part)?.[1];
    if (!EMOJIS.includes(name)) return out.append(part);
    const img = el("img", null, "emo");
    img.src = `emoji/${name}.svg`; img.alt = part;
    out.append(img);
  });
  return out;
}

EMOJIS.forEach(name => {
  const b = el("button"), img = el("img");
  b.type = "button"; b.title = name;
  img.src = `emoji/${name}.svg`; img.alt = name;
  b.append(img);
  b.onclick = () => {
    const t = $("text"), code = `:k_${name}:`;
    if (t.disabled || t.value.length + code.length > t.maxLength) return;
    t.setRangeText(code, t.selectionStart, t.selectionEnd, "end");
    t.focus(); composer(); sendTyping();
  };
  $("picker").append(b);
});
$("emojiBtn").onclick = () => $("picker").hidden = !$("picker").hidden;

// Replies point at the original message, so a quote can't be faked
let replyTo = null;
const author = m => m.sender_id === me.id ? "You" : "@" + peer.username;
function setReply(m) {
  replyTo = m ? m.id : null;
  $("replyBar").hidden = !m;
  if (!m) return;
  $("replyWho").textContent = author(m);
  $("replyText").replaceChildren(rich(preview(m.text)));
  $("text").focus();
}
$("replyCancel").onclick = () => setReply(null);

function quote(id) {
  const m = msgs.get(id), q = el("div", null, "quote"), line = el("span");
  if (m) line.append(rich(preview(m.text)));
  else line.textContent = "Earlier message";
  q.append(el("strong", m ? author(m) : "Reply"), line);
  q.onclick = () => $("msgs").querySelector(`[data-id="${Number(id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  return q;
}

// Typing signals are encrypted with the chat key, so others can't fake them
let typingChannel = null, typingFor = null, peerTyping = false, typingTimer, lastSent = 0;
function stopTypingWatch() {
  if (typingChannel) db.removeChannel(typingChannel);
  typingChannel = typingFor = null; lastSent = 0;
  clearTyping();
}
function clearTyping() {
  clearTimeout(typingTimer);
  if (!peerTyping) return;
  peerTyping = false; showStatus();
}
function watchTyping(other) {
  if (typingFor === other) return;
  stopTypingWatch();
  typingFor = other;
  const mine = me.id;
  typingChannel = db.channel("typing-" + [mine, other].sort().join("-"))
    .on("broadcast", { event: "typing" }, async ({ payload }) => {
      if (payload?.from !== other) return;
      try {
        const { key } = await chatKey(other);
        if (await KC.open(key, payload, other, mine) !== "typing") return;
      } catch { return; }
      if (typingFor !== other) return;
      peerTyping = true; showStatus();
      clearTimeout(typingTimer);
      typingTimer = setTimeout(clearTyping, 3500);
    });
  typingChannel.subscribe();
}
async function sendTyping() {
  const channel = typingChannel, other = typingFor;
  if (!channel || !$("text").value.trim() || Date.now() - lastSent < 2000) return;
  lastSent = Date.now();
  try {
    const sealed = await KC.seal((await chatKey(other)).key, "typing", me.id, other);
    if (typingChannel === channel) await channel.send({ type: "broadcast", event: "typing", payload: { from: me.id, ...sealed } });
  } catch {}
}

function resetExtras() {
  stopTypingWatch(); setReply(null);
  $("picker").hidden = true;
}
