// Profile, notifications and appearance
const DEFAULTS = { theme: "light", accent: "#d3121b", wallpaper: "plain", photo: "", size: "16", shape: "round", notify: false, preview: false, sound: true };
let prefs = { ...DEFAULTS };
const prefKey = () => "kyo-prefs:" + me.id;
const swReady = navigator.serviceWorker?.register("sw.js").catch(() => null);

function applyPrefs() {
  const root = document.documentElement;
  root.dataset.theme = prefs.theme;
  root.dataset.shape = prefs.shape;
  root.dataset.wallpaper = prefs.wallpaper;
  root.style.setProperty("--red", prefs.accent);
  root.style.setProperty("--size", prefs.size + "px");
  root.style.setProperty("--photo", prefs.photo.startsWith("data:image/jpeg;base64,") ? `url("${prefs.photo}")` : "none");
}
// Appearance and notification choices are saved on this device
function setPref(name, value) {
  const next = { ...prefs, [name]: value };
  try { localStorage.setItem(prefKey(), JSON.stringify(next)); }
  catch { if (name === "photo") return alert("That photo couldn't be saved on this device"); }
  prefs = next;
  applyPrefs(); showPrefs();
  if (name === "notify") syncPush();
}
function showPrefs() {
  document.querySelectorAll("[data-pref]").forEach(n => {
    if (n.type === "checkbox") n.checked = prefs[n.dataset.pref];
    else n.value = prefs[n.dataset.pref];
  });
}
document.querySelectorAll("[data-pref]").forEach(n => n.onchange = async () => {
  const name = n.dataset.pref;
  if (name === "notify" && n.checked) {
    const allowed = "Notification" in window && await Notification.requestPermission() === "granted";
    if (!allowed) { n.checked = false; return alert("Notifications are blocked or not supported in this browser."); }
  }
  setPref(name, n.type === "checkbox" ? n.checked : n.value);
});
$("wallPhoto").onchange = async e => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f || !me) return;
  try {
    const blob = await shrink(f, 1280);
    const reader = new FileReader();
    reader.onload = () => { if (!me) return; setPref("photo", reader.result); setPref("wallpaper", "photo"); };
    reader.readAsDataURL(blob);
  } catch (err) { alert(err.message); }
};
$("resetLook").onclick = () => ["theme", "accent", "wallpaper", "photo", "size", "shape"].forEach(k => setPref(k, DEFAULTS[k]));

async function loadSettings() {
  try { prefs = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(prefKey())) }; } catch { prefs = { ...DEFAULTS }; }
  applyPrefs(); showPrefs();
  syncPush();
  const id = me.id;
  const { data, error } = await db.from("profiles").select("display_name, about").eq("id", id).single();
  if (me?.id !== id) return;
  $("profileMsg").textContent = error ? "To use profiles, run schema-profile.sql in Supabase." : "";
  $("displayName").value = data?.display_name || "";
  $("about").value = data?.about || "";
}
$("profileForm").onsubmit = async e => {
  e.preventDefault();
  const { error } = await db.from("profiles")
    .update({ display_name: $("displayName").value.trim() || null, about: $("about").value.trim() || null })
    .eq("id", me.id).select("id").single();
  $("profileMsg").textContent = error ? "Not saved: " + error.message : "Saved";
};

// Another person's profile
async function showPeer(p) {
  const { data } = await db.from("profiles").select("display_name, about").eq("id", p.id).single();
  if (peer?.id !== p.id || !data?.display_name) return;
  $("peer").textContent = data.display_name;
}
$("peerInfo").onclick = async () => {
  if (!peer) return;
  if (peer.group) return showGroupInfo();
  const p = peer;
  const { data } = await db.from("profiles").select("display_name, about").eq("id", p.id).single();
  if (peer?.id !== p.id) return;
  $("pAvatar").replaceChildren(avatar(p.id, p.username));
  $("pName").textContent = data?.display_name || "@" + p.username;
  $("pUser").textContent = "@" + p.username;
  $("pAbout").textContent = data?.about || "No about yet";
  $("profileBox").showModal();
};
$("closeProfile").onclick = () => $("profileBox").close();

// In-app alerts while the app is open or in a background tab (see push.js for closed-app alerts)
const notified = new Set();
let audio;
function beep() {
  try {
    audio ||= new AudioContext();
    audio.resume();
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
    o.frequency.value = 880;
    g.gain.setValueAtTime(.12, t); g.gain.exponentialRampToValueAtTime(.001, t + .25);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + .25);
  } catch {}
}
async function notify(m) {
  if (m.sender_id === me.id || m.read_at || notified.has(m.id)) return;
  notified.add(m.id);
  if (!document.hidden && peer?.id === m.sender_id) return;
  const id = me.id;
  const { data } = await db.from("profiles").select("username").eq("id", m.sender_id).single();
  const text = prefs.preview ? preview(await reveal(m, m.sender_id)).replace(/:k_([a-z]+):/g, "($1)") : "New message";
  if (me?.id !== id || !data) return;
  if (prefs.sound) beep();
  toast("@" + data.username + ": " + text, { id: m.sender_id, username: data.username });
  if (!prefs.notify || !document.hidden || window.Notification?.permission !== "granted") return;
  if (pushOn && !prefs.preview) return; // the push alert already covers it
  const options = { icon: "icons/icon-192.png", body: text, tag: m.sender_id, data: { id: m.sender_id, username: data.username } };
  const reg = await swReady && await navigator.serviceWorker.ready;
  if (reg) reg.showNotification("@" + data.username, options);
  else new Notification("@" + data.username, options);
}
let toastTimer;
function toast(text, who) {
  const t = $("toast");
  t.replaceChildren(icon("bell"), el("span", text));
  t.hidden = false;
  t.onclick = () => { t.hidden = true; tab("chats"); openChat(who); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidden = true, 5000);
}
navigator.serviceWorker?.addEventListener("message", e => { if (me && keys && e.data?.open) openChat(e.data.open); });

function resetSettings() {
  stopPush();
  prefs = { ...DEFAULTS }; applyPrefs(); notified.clear();
  $("profileForm").reset(); $("toast").hidden = true; $("profileBox").close();
  document.title = "Kyo Chat";
  swReady?.then(r => r?.getNotifications()).then(list => list?.forEach(n => n.close()));
}

// Install as an app
let installEvent = null;
const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
function showInstall() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  $("install").hidden = !installEvent || installed();
  $("installHelp").textContent = installed() ? "Kyo Chat is installed."
    : installEvent ? "Adds Kyo Chat to your home screen."
    : ios ? "On iPhone: open this site in Safari, tap Share, then Add to Home Screen."
    : "Open your browser menu and choose Install app or Add to Home screen.";
}
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvent = e; showInstall(); });
window.addEventListener("appinstalled", () => { installEvent = null; $("install").hidden = true; $("installHelp").textContent = "Kyo Chat is installed."; });
$("install").onclick = async () => {
  const event = installEvent;
  if (!event) return;
  installEvent = null;
  await event.prompt();
  await event.userChoice;
  showInstall();
};
showInstall();
