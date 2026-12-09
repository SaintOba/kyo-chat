// Emojis, replies and the typing indicator
const EMOJIS = ["smile", "laugh", "love", "cool", "cry", "angry", "shock", "wink", "sleep", "think", "fire", "heart"];

// Turns codes like :k_laugh: into Kyo emoji pictures
// Web addresses become links. The link always shows the real address it opens.
function linked(text) {
  const out = document.createDocumentFragment();
  text.split(/((?:https?:\/\/|\bwww\.)[^\s<>"]+)/i).forEach((part, i) => {
    if (!(i % 2)) return out.append(part);
    const address = part.replace(/[.,!?;:'\u2019)\]}]+$/, "");
    let url;
    try { url = new URL(/^www\./i.test(address) ? "https://" + address : address); } catch { return out.append(part); }
    const a = el("a", address, "link-out");
    a.href = url.href; a.target = "_blank"; a.rel = "noopener noreferrer";
    // opening a link shouldn't also reply, or skip the status being viewed
    for (const type of ["click", "dblclick", "pointerdown", "pointerup"]) a.addEventListener(type, e => e.stopPropagation());
    out.append(a, part.slice(address.length));
  });
  return out;
}

function rich(text) {
  const out = document.createDocumentFragment();
  String(text).split(/(:k_[a-z]+:)/).forEach(part => {
    const name = /^:k_([a-z]+):$/.exec(part)?.[1];
    if (!EMOJIS.includes(name)) return out.append(linked(part));
    const img = el("img", null, "emo");
    img.src = `emoji/${name}.svg`; img.alt = part;
    out.append(img);
  });
  return out;
}

// Emoji picker: standard emojis, drawn by the phone or computer's own emoji font
const GROUPS = [
  ["😀", "Smileys", "😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 ☺️ 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 🤖 🙈 🙉 🙊"],
  ["👋", "People", "👋 🤚 🖐️ ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 👂 👃 🧠 👀 👁️ 👅 👄 👶 🧒 👦 👧 🧑 👨 👩 🧓 👴 👵 🙍 🙎 🙅 🙆 💁 🙋 🙇 🤦 🤷 👮 👷 🤴 👸 👰 🤵 🤰 👼 🎅 💃 🕺 🚶 🏃 👫 👭 👬 💏 💑 👪"],
  ["❤️", "Hearts", "❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 💋 💌 💐 🌹 💯 💢 💥 💫 💦 💨 💬 💭 💤 ✨ ⭐ 🌟 🔥 🎉 🎊 ✅ ❌ ❓ ❗ ‼️ ⚠️"],
  ["🐶", "Animals and nature", "🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🐺 🐗 🐴 🦄 🐝 🐛 🦋 🐌 🐞 🐜 🐢 🐍 🦎 🐙 🦐 🦀 🐠 🐟 🐬 🐳 🦈 🐊 🐅 🦓 🦍 🐘 🐪 🦒 🐐 🐑 🐓 🌵 🌲 🌴 🌱 🍀 🍁 🌸 🌺 🌻 🌞 🌙 🌍 ⚡ 🌈 ☀️ ☁️ 🌧️ ❄️ 🌊"],
  ["🍔", "Food and drink", "🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🍆 🥔 🥕 🌽 🌶️ 🥒 🥬 🧅 🍄 🥜 🍞 🥐 🧀 🍳 🥞 🥓 🥩 🍗 🍖 🌭 🍔 🍟 🍕 🥪 🌮 🌯 🥗 🍝 🍜 🍲 🍛 🍣 🍤 🍚 🍦 🍩 🍪 🎂 🍰 🧁 🍫 🍬 🍭 🍯 🥛 ☕ 🍵 🥤 🍺 🍻 🥂 🍷 🍹"],
  ["⚽", "Activities", "⚽ 🏀 🏈 ⚾ 🎾 🏐 🏉 🎱 🏓 🏸 🥅 ⛳ 🥊 🥋 🎽 🛹 ⛸️ 🏆 🥇 🥈 🥉 🏅 🎖️ 🎫 🎪 🎭 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🎷 🎺 🎸 🎻 🎲 ♟️ 🎯 🎳 🎮 🎰 🧩 🏋️ 🤸 ⛹️ 🏊 🚴 🧘"],
  ["🚗", "Travel and places", "🚗 🚕 🚙 🚌 🏎️ 🚓 🚑 🚒 🚚 🚜 🛵 🏍️ 🛺 🚲 🛴 🚨 🚆 🚇 ✈️ 🛫 🛬 🚀 🛸 🚁 ⛵ 🚤 🛳️ ⚓ ⛽ 🚧 🚦 🗺️ 🗽 🗼 🏰 🎡 🎢 ⛲ 🏖️ 🏝️ 🏜️ 🌋 ⛰️ 🏕️ 🏠 🏡 🏢 🏥 🏦 🏨 🏪 🏫 ⛪ 🕌 🌅 🌄 🌃 🌉"],
  ["💡", "Objects", "⌚ 📱 💻 ⌨️ 🖥️ 🖨️ 📷 📸 📹 🎥 📞 ☎️ 📺 📻 ⏰ ⏳ 🔋 🔌 💡 🔦 🕯️ 💸 💵 💰 💳 💎 🔧 🔨 🛠️ 🔩 ⚙️ 🔫 💣 🔪 🛡️ 🚬 💊 💉 🩺 🚪 🛏️ 🛋️ 🚽 🚿 🛁 🔑 🎁 🎈 🎀 📦 ✉️ 📧 📝 📚 📖 🔖 📎 ✂️ 📌 📍 🔒 🔓 🔔 🔍 👑 👒 🎓 👓 🕶️ 👔 👕 👖 👗 👟 👠 👜 🎒 💄 💍"]
];

// Older computers (like Windows 7) draw emojis as outlines or empty boxes. Only they download our font.
function hasColourEmoji() {
  const c = document.createElement("canvas");
  c.width = c.height = 24;
  const g = c.getContext("2d");
  g.font = "18px sans-serif"; g.textBaseline = "top";
  g.fillText("\u{1F972}", 0, 0);
  const d = g.getImageData(0, 0, 24, 24).data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 200 && Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 60) return true;
  }
  return false;
}
if (!hasColourEmoji()) document.documentElement.dataset.emoji = "font";

function recent() {
  try { return JSON.parse(localStorage.getItem("recentEmoji")) || []; } catch { return []; }
}
function remember(emoji) {
  try { localStorage.setItem("recentEmoji", JSON.stringify([emoji, ...recent().filter(e => e !== emoji)].slice(0, 32))); } catch {}
}

const emojiTabs = el("div", null, "tabs"), emojiGrid = el("div", null, "grid");

function showGroup(i) {
  const list = i < 0 ? recent() : GROUPS[i][2].split(" ");
  emojiGrid.replaceChildren(...list.map(emoji => {
    const b = el("button", emoji);
    b.type = "button";
    b.onclick = () => addEmoji(emoji);
    return b;
  }));
  if (!list.length) emojiGrid.append(el("small", "Emojis you use will show here"));
  emojiGrid.scrollTop = 0;
  [...emojiTabs.children].forEach((t, n) => t.classList.toggle("on", n === i + 1));
}

// The message box isn't focused here, so the phone keyboard doesn't jump up over the picker
function addEmoji(emoji) {
  const t = $("text");
  const length = t.value.length - (t.selectionEnd - t.selectionStart) + emoji.length;
  if (t.disabled || length > t.maxLength) return;
  t.setRangeText(emoji, t.selectionStart, t.selectionEnd, "end");
  remember(emoji); composer(); sendTyping();
}

// Deletes one whole emoji or letter before the cursor
function erase() {
  const t = $("text"), end = t.selectionEnd;
  let start = t.selectionStart;
  if (t.disabled || !end) return;
  if (start === end) {
    const before = t.value.slice(0, end);
    const parts = window.Intl?.Segmenter ? [...new Intl.Segmenter().segment(before)].map(p => p.segment) : Array.from(before);
    start = end - parts.pop().length;
  }
  t.setRangeText("", start, end, "end");
  composer(); sendTyping();
}

[["🕘", "Recent"], ...GROUPS].forEach(([icon, name], n) => {
  const b = el("button", icon);
  b.type = "button"; b.title = name; b.setAttribute("aria-label", name);
  b.onclick = () => showGroup(n - 1);
  emojiTabs.append(b);
});
const eraseBtn = el("button", "⌫", "erase");
eraseBtn.type = "button"; eraseBtn.setAttribute("aria-label", "Delete");
eraseBtn.onclick = erase;
emojiTabs.append(eraseBtn);
$("picker").append(emojiGrid, emojiTabs);

$("emojiBtn").onclick = () => {
  const open = $("picker").hidden;
  $("picker").hidden = !open;
  if (!open) return $("text").focus();
  $("text").blur();
  showGroup(recent().length ? -1 : 0);
};
$("text").addEventListener("focus", () => $("picker").hidden = true);

// Replies point at the original message, so a quote can't be faked
let replyTo = null, editing = null;
const author = m => m.sender_id === me.id ? "You" : "@" + (peer.group ? memberName(peer.id, m.sender_id) : peer.username);
function setReply(m) {
  replyTo = m ? m.id : null; editing = null;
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
  window.stopGroupTyping?.();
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
  if (peer?.group) return sendGroupTyping();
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
