// Videos and files, the full-screen photo viewer, the voice note player and copying messages
const MAX_FILE = 25 * 1024 * 1024;
const fileSize = n => !n ? "" : n < 1048576 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB";

// Some pictures (often HEIC "high efficiency" ones) can't be read by the browser
async function sendPhoto(to, f) {
  let small;
  try { small = await shrink(f, 1600); }
  catch {
    if (!f.size) throw new Error("The photo is empty. Download it to your phone first, then try again.");
    if (f.size > MAX_FILE) throw new Error("This browser can't read that photo, and it's over 25 MB.");
    // sent untouched, so any location saved inside the photo goes with it
    if (!confirm("This browser can't open that photo. Send it as a file instead? The original may include the location where it was taken.")) return;
    return sendFile(to, "file", f, { name: Array.from(f.name).slice(-100).join(""), size: f.size });
  }
  await sendFile(to, "image", small);
}

// ---- Sending videos and files ----
$("anyFile").onchange = async e => {
  const f = e.target.files[0], to = peer?.id;
  e.target.value = "";
  if (!f || !to) return;
  const kind = /^image\/(jpeg|png|webp|heic|heif)$/.test(f.type) ? "image" : /^video\/(mp4|webm|quicktime|3gpp)$/.test(f.type) ? "video" : "file";
  if (kind !== "image" && f.size > MAX_FILE) return alert(`That ${kind} is ${fileSize(f.size)}. The limit is 25 MB.`);
  $("clip").classList.add("busy");
  $("text").placeholder = "Sending…";
  try {
    if (kind === "image") await sendPhoto(to, f);
    else await sendFile(to, kind, f, { name: Array.from(f.name).slice(-100).join(""), size: f.size });
  } catch (err) { alert("Not sent: " + err.message); }
  $("clip").classList.remove("busy");
  $("text").placeholder = "Message";
};

// Videos and files download only when tapped, to save data
function attachmentCard(p) {
  const key = p.file.path;
  if (nodes.has(key)) return nodes.get(key);
  const video = p.t === "video", name = String(p.name || (video ? "video" : "file"));
  const box = el("div", null, "media"), card = el("button", null, "filecard"), info = el("span"), detail = el("small");
  card.type = "button";
  detail.textContent = `${fileSize(p.size)} · Tap to ${video ? "play" : "download"}`;
  info.append(el("strong", video ? "Video" : name), detail);
  card.append(icon(video ? "play" : "file"), info);
  box.append(card);
  nodes.set(key, box);
  card.onclick = async () => {
    card.disabled = true;
    detail.textContent = "Downloading…";
    try {
      const url = await fileUrl(p.file);
      if (video) {
        const v = el("video");
        v.controls = true; v.playsInline = true; v.src = url;
        v.onerror = () => box.replaceChildren(saveLink(url, name, "This video can't play here. Tap to save it"));
        box.replaceChildren(v);
        v.play().catch(() => {});
      } else {
        showDocument(box, url, name, p.file);
      }
    } catch { card.disabled = false; detail.textContent = "Couldn't download. Tap to retry"; }
  };
  return box;
}
// PDFs and text files can be opened; other documents are saved, then opened with an app on the device
function showDocument(box, url, name, file) {
  const pdf = /\.pdf$/i.test(name), text = /\.(txt|csv|md|log|json)$/i.test(name) && blobs.get(url).size <= 1048576;
  const save = saveLink(url, name, name);
  if (!pdf && !text) {
    box.replaceChildren(save);
    return save.click();
  }
  const open = el(pdf ? "a" : "button", "Open", "docOpen");
  if (pdf) {
    // shown by the browser's own PDF reader, whatever the file claims to be
    const view = URL.createObjectURL(new Blob([blobs.get(url)], { type: "application/pdf" }));
    urls.set(file.path + ":pdf", view);
    open.href = view; open.target = "_blank"; open.rel = "noopener";
  } else {
    open.type = "button";
    open.onclick = async () => {
      $("docName").textContent = name;
      $("docText").textContent = await blobs.get(url).text(); // plain text only, never run as a page
      $("docBox").showModal();
    };
  }
  box.replaceChildren(save, open);
}
$("docClose").onclick = () => $("docBox").close();
$("docBox").onclose = () => $("docText").textContent = "";

// Always saved to the device, never opened inside the app
function saveLink(url, name, label) {
  const a = el("a", null, "filecard"), info = el("span");
  a.href = url; a.download = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_");
  info.append(el("strong", label), el("small", "Tap to save"));
  a.append(icon("file"), info);
  return a;
}

// ---- Full-screen photo viewer ----
function openPhoto(url) {
  $("photoFull").src = url;
  $("photoFull").classList.remove("zoom");
  $("photoSave").href = url;
  $("photoBox").showModal();
}
$("photoClose").onclick = () => $("photoBox").close();
$("photoFull").onclick = () => $("photoFull").classList.toggle("zoom");
$("photoBox").onclose = () => $("photoFull").removeAttribute("src");

// ---- Voice note player ----
let playingNote = null;
const clockTime = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// Bar heights follow how loud the recording is
async function loudness(url, count) {
  // read the decrypted copy we already hold (the site's security rules block re-requesting it)
  const data = await blobs.get(url).arrayBuffer();
  const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(data);
  const samples = audio.getChannelData(0), step = Math.floor(samples.length / count);
  const peaks = Array.from({ length: count }, (_, i) => {
    let sum = 0;
    for (let j = i * step; j < (i + 1) * step; j += 20) sum += Math.abs(samples[j]);
    return sum;
  });
  const top = Math.max(...peaks) || 1;
  return { duration: audio.duration, bars: peaks.map(p => p / top) };
}

function voicePlayer(url) {
  const box = el("div", null, "vnote"), audio = el("audio"), play = el("button", null, "vplay");
  const wave = el("div", null, "wave"), time = el("small", "0:00"), speed = el("button", "1×", "speed"), middle = el("div");
  const bars = Array.from({ length: 32 }, (_, i) => {
    const b = el("i");
    b.style.height = 25 + (i * 37 % 60) + "%"; // placeholder until the real shape is read
    return b;
  });
  let length = 0, rate = 1;
  const total = () => Number.isFinite(audio.duration) ? audio.duration : length;
  const paint = () => {
    const done = total() ? audio.currentTime / total() : 0;
    bars.forEach((b, i) => b.classList.toggle("on", i / bars.length < done));
    time.textContent = clockTime(audio.currentTime || total());
  };
  const button = () => {
    play.replaceChildren(icon(audio.paused ? "play" : "pause"));
    play.setAttribute("aria-label", audio.paused ? "Play voice note" : "Pause voice note");
  };
  play.type = speed.type = "button";
  speed.setAttribute("aria-label", "Playback speed");
  audio.src = url; audio.preload = "metadata";
  audio.onplay = () => { if (playingNote && playingNote !== audio) playingNote.pause(); playingNote = audio; audio.playbackRate = rate; button(); };
  audio.onpause = button;
  audio.ontimeupdate = audio.onloadedmetadata = paint;
  audio.onended = () => { audio.currentTime = 0; paint(); button(); };
  play.onclick = () => audio.paused ? audio.play().catch(() => {}) : audio.pause();
  speed.onclick = () => { rate = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1; audio.playbackRate = rate; speed.textContent = rate + "×"; };
  wave.onclick = e => {
    const r = wave.getBoundingClientRect();
    if (total()) { audio.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * total(); paint(); }
  };
  box.ondblclick = e => e.stopPropagation(); // quick taps here shouldn't start a reply
  wave.append(...bars);
  middle.append(wave, time);
  button();
  box.append(play, middle, speed, audio);
  loudness(url, bars.length).then(r => {
    length = r.duration;
    r.bars.forEach((h, i) => bars[i].style.height = Math.max(12, h * 100) + "%");
    paint();
  }).catch(() => {});
  return box;
}

// ---- Copying messages ----
function copyable(m) {
  const p = parse(m.text);
  return !p ? m.text : p.t === "text" ? String(p.text) : "";
}
let noticeTimer;
async function copyText(text) {
  let ok = true;
  try { await navigator.clipboard.writeText(text); }
  catch {
    // older browsers
    const t = el("textarea");
    t.value = text; document.body.append(t); t.select();
    ok = document.execCommand("copy");
    t.remove();
  }
  $("notice").textContent = ok ? "Message copied" : "Couldn't copy";
  $("notice").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => $("notice").hidden = true, 1800);
}
