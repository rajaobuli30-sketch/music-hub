const $ = (id) => document.getElementById(id);

/* ---------- Music rules ---------- */
const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], penta: [0, 2, 4, 7, 9] };
const MOODS = { happy: { scale: "major", bpm: 112 }, sad: { scale: "minor", bpm: 76 }, chill: { scale: "penta", bpm: 90 }, energetic: { scale: "major", bpm: 136 } };
const VOL = { triangle: 0.5, sine: 0.5, square: 0.22, sawtooth: 0.22 };
const WAVES = ["triangle", "sine", "square", "sawtooth"];
const MIC_ERR = {
  "not-allowed": "Microphone is blocked. Allow it in the browser address bar and try again.",
  "service-not-allowed": "Microphone is blocked. Allow it in the browser address bar and try again.",
  "no-speech": "I did not hear anything. Try again, closer to the microphone.",
  "audio-capture": "No microphone found.",
  "network": "Speech recognition needs an internet connection."
};
// Simple word lists (English, Tamil, Hindi). This is keyword matching, not a trained model.
const MOOD_WORDS = {
  happy: "love happy joy dance party sun smile beautiful wonderful great good celebrate fun super amazing bright shine laugh together friend friends மகிழ்ச்சி காதல் அன்பு சிரிப்பு खुश प्यार हंसी मज़ा".split(" "),
  sad: "sad cry crying alone miss lonely pain tears lost broken goodbye sorry dark hurt gone empty rain சோகம் அழு தனிமை வலி கண்ணீர் उदास दर्द आंसू अकेला".split(" "),
  energetic: "run fight fire power go fast rock jump wild shout hero strong win roar thunder energy ஓடு போராடு வெற்றி दौड़ ताकत जोश".split(" "),
  chill: "calm relax peace slow night dream moon sleep quiet soft breeze ocean sky stars அமைதி இரவு கனவு शांत रात सपना".split(" ")
};
function detectMood(text) {
  const ws = text.toLowerCase().split(/[^\p{L}\p{M}']+/u).filter(Boolean);
  let best = "chill", top = 0;
  for (const [m, list] of Object.entries(MOOD_WORDS)) {
    const n = ws.filter((w) => list.includes(w)).length;
    if (n > top) { top = n; best = m; }
  }
  return best;
}

let currentSong = null, actx = null, timers = [], raf = 0, tracks = [], queue = [], qi = -1, libItems = [], discItems = [];
const preview = new Audio();

function say(msg, isError) {
  $("status").textContent = msg || "";
  $("status").className = "status" + (isError ? " error" : "");
}
async function api(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || "Something went wrong");
  }
  return res.status === 204 ? null : res.json();
}
const post = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/* ---------- Words to melody ---------- */
function rng(str) {
  let h = 2166136261;
  for (const c of str) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
  return () => {
    h = (h + 0x6D2B79F5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function syl(w) {
  if (/[a-z]/i.test(w)) {
    const m = w.toLowerCase().match(/[aeiouy]+/g);
    return Math.min(5, Math.max(1, m ? m.length : 1));
  }
  return Math.min(5, Math.max(1, Math.ceil([...w].length / 2)));
}
// Same words and mood always give the same song
function compose(text, mood, bpm, wave) {
  const words = text.trim().split(/\s+/).filter(Boolean).slice(0, 60);
  if (!words.length) return null;
  const scale = MOODS[mood].scale, sc = SCALES[scale], N = sc.length, r = rng(words.join(" ") + mood);
  const pitch = (d) => 60 + sc[((d % N) + N) % N] + 12 * Math.floor(d / N);
  let deg = 0;
  const notes = [];
  words.forEach((w, wi) => {
    const s = syl(w);
    for (let k = 0; k < s; k++) {
      deg = Math.max(-2, Math.min(N + 2, deg + Math.round((r() - 0.5) * 4)));
      const end = wi % 4 === 3 && k === s - 1;
      if (end) deg = [0, 2, 4][Math.floor(r() * 3)] % N;
      notes.push({ midi: pitch(deg), beats: end ? 2 : (r() < 0.35 ? 0.5 : 1), word: wi });
    }
  });
  const last = notes[notes.length - 1];
  last.midi = pitch(0); last.beats = 4;
  return { lyrics: words.join(" "), bpm, wave, scale, notes };
}
const totalBeats = (song) => song.notes.reduce((a, n) => a + n.beats, 0);

/* ---------- Sound ---------- */
function tone(ctx, out, midi, t, dur, type, vol) {
  const len = Math.max(dur, 0.06), o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g); g.connect(out); o.start(t); o.stop(t + len + 0.05);
}
function kick(ctx, out, t) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.15);
  g.gain.setValueAtTime(0.6, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
  o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.2);
}
function hat(ctx, out, t) {
  const n = Math.floor(ctx.sampleRate * 0.05), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx.createBufferSource(), g = ctx.createGain();
  s.buffer = buf; g.gain.setValueAtTime(0.07, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
  s.connect(g); g.connect(out); s.start(t);
}
function schedule(ctx, out, song, t0) {
  const spb = 60 / song.bpm, sc = SCALES[song.scale] || SCALES.major, N = sc.length, vol = VOL[song.wave] || 0.4;
  let b = 0;
  song.notes.forEach((n) => { tone(ctx, out, n.midi, t0 + b * spb, n.beats * spb, song.wave, vol); b += n.beats; });
  const prog = [0, 4, 5, 3];
  for (let bar = 0; bar * 4 < b; bar++) {
    const d = prog[bar % 4] % N, t = t0 + bar * 4 * spb;
    [0, 2, 4].forEach((o) => { const x = d + o; tone(ctx, out, 48 + sc[x % N] + 12 * Math.floor(x / N), t, 4 * spb, "triangle", 0.1); });
    tone(ctx, out, 36 + sc[d], t, 2 * spb, "triangle", 0.35);
    tone(ctx, out, 36 + sc[d], t + 2 * spb, 2 * spb, "triangle", 0.35);
    for (let i = 0; i < 4; i++) { if (i % 2 === 0) kick(ctx, out, t + i * spb); hat(ctx, out, t + (i + 0.5) * spb); }
  }
  return b * spb;
}

/* ---------- Piano roll and karaoke words ---------- */
function draw(song, beat) {
  const c = $("roll"), g = c.getContext && c.getContext("2d");
  if (!g) return;
  const k = window.devicePixelRatio || 1, W = (c.width = c.clientWidth * k), H = (c.height = c.clientHeight * k);
  g.clearRect(0, 0, W, H);
  if (!song) return;
  const total = totalBeats(song), ms = song.notes.map((n) => n.midi), lo = Math.min(...ms) - 1, hi = Math.max(...ms) + 1, h = H / (hi - lo + 1);
  let b = 0;
  song.notes.forEach((n) => {
    g.fillStyle = beat >= b && beat < b + n.beats ? "#ffffff" : "#ffd23f";
    g.fillRect((b / total) * W, H - (n.midi - lo + 1) * h, Math.max(3, (n.beats / total) * W - 2), Math.max(4, h - 1));
    b += n.beats;
  });
  if (beat >= 0) { g.fillStyle = "rgba(255,255,255,.7)"; g.fillRect((beat / total) * W, 0, 2, H); }
}
function renderKaraoke(song) {
  const k = $("karaoke"); k.innerHTML = "";
  if (!song || !song.lyrics) return;
  song.lyrics.split(/\s+/).filter(Boolean).forEach((w) => {
    const s = document.createElement("span"); s.textContent = w;
    k.appendChild(s); k.appendChild(document.createTextNode(" "));
  });
}
function lit(i) {
  const sp = $("karaoke").querySelectorAll("span");
  sp.forEach((x) => x.classList.remove("on"));
  if (sp[i]) sp[i].classList.add("on");
}

/* ---------- Playing ---------- */
function syncNp() {
  const it = queue[qi];
  const on = it && it.url ? !preview.paused : !!actx;
  document.body.classList.toggle("playing", !!on || (!it && !!actx));
  $("npPlay").textContent = on ? "Pause" : "Play";
}
function stopAll() {
  timers.forEach(clearTimeout); timers = [];
  cancelAnimationFrame(raf);
  try { preview.pause(); } catch (e) { /* ignore */ }
  try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
  if (actx) { try { actx.close(); } catch (e) { /* ignore */ } actx = null; }
  lit(-1); draw(currentSong, -1); syncNp();
}
function play(song, sing, after) {
  stopAll();
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) { say("This browser cannot play audio. Try Chrome or Edge.", true); return false; }
  $("player").innerHTML = "";
  currentSong = song; renderKaraoke(song); draw(song, -1);
  actx = new AC();
  if (actx.resume) actx.resume();
  const out = actx.createGain(); out.gain.value = 0.8; out.connect(actx.destination);
  const secs = schedule(actx, out, song, actx.currentTime + 0.15), spb = 60 / song.bpm;

  if (song.lyrics) {
    const toks = song.lyrics.split(/\s+/).filter(Boolean), info = {};
    let b = 0;
    song.notes.forEach((n) => {
      if (n.word >= 0) { const o = info[n.word] || (info[n.word] = { s: b, d: 0, m: 0, c: 0 }); o.d += n.beats; o.m += n.midi; o.c++; }
      b += n.beats;
    });
    Object.keys(info).forEach((i) => {
      const o = info[i];
      timers.push(setTimeout(() => {
        if (!actx) return;
        lit(Number(i));
        if (sing && window.speechSynthesis && toks[i]) {
          const u = new SpeechSynthesisUtterance(toks[i]);
          u.lang = $("lang").value;
          u.pitch = Math.min(2, Math.max(0.5, 0.5 + (o.m / o.c - 52) / 20));
          u.rate = Math.min(1.5, Math.max(0.6, Math.max(0.35, 0.28 * syl(toks[i])) / (o.d * spb)));
          window.speechSynthesis.speak(u);
        }
      }, (0.15 + o.s * spb) * 1000));
    });
  }
  const start = performance.now() + 150, total = totalBeats(song);
  const tick = () => {
    if (!actx) return;
    const beat = (performance.now() - start) / 1000 / spb;
    draw(song, beat);
    const it = queue[qi];
    if (it && it.song === song) $("npSeek").value = Math.min(100, Math.max(0, (beat / total) * 100));
    raf = requestAnimationFrame(tick);
  };
  tick(); syncNp();
  timers.push(setTimeout(() => { stopAll(); if (after) after(); }, (secs + 0.8) * 1000));
  return true;
}

/* ---------- Queue and Now Playing bar ---------- */
function showNp(it) {
  $("np").hidden = false; document.body.classList.add("has-np");
  $("npTitle").textContent = it.title; $("npSub").textContent = it.sub || "";
  if (/^https:\/\//.test(it.art || "")) $("npArt").src = it.art; else $("npArt").removeAttribute("src");
  $("npSeek").disabled = !it.url; $("npSeek").value = 0;
}
function setQueue(items, i) { queue = items; playAt(i); }
function playAt(i) {
  if (i < 0 || i >= queue.length) return;
  qi = i;
  const it = queue[i];
  showNp(it);
  if (it.url) {
    stopAll(); $("player").innerHTML = ""; currentSong = null; renderKaraoke(null);
    preview.src = it.url;
    const p = preview.play();
    if (p && p.catch) p.catch(() => say("Could not play this preview.", true));
  } else {
    play(it.song, $("sing").checked, next);
  }
  syncNp();
}
function next() { if (qi + 1 < queue.length) playAt(qi + 1); else { stopAll(); say("End of the list."); } }
function prev() { if (qi > 0) playAt(qi - 1); }
preview.addEventListener("ended", next);
preview.addEventListener("play", syncNp);
preview.addEventListener("pause", syncNp);
preview.addEventListener("timeupdate", () => { if (preview.duration) $("npSeek").value = (preview.currentTime / preview.duration) * 100; });
preview.addEventListener("error", () => { if (preview.getAttribute("src")) say("This preview could not be loaded.", true); });
$("npNext").onclick = next;
$("npPrev").onclick = prev;
$("npSeek").oninput = () => {
  const it = queue[qi];
  if (it && it.url && preview.duration) preview.currentTime = (preview.duration * $("npSeek").value) / 100;
};
$("npPlay").onclick = () => {
  const it = queue[qi];
  if (!it) return;
  if (it.url) {
    if (preview.paused) { const p = preview.play(); if (p && p.catch) p.catch(() => say("Could not play this preview.", true)); }
    else preview.pause();
  } else if (actx) stopAll();
  else playAt(qi);
};
document.addEventListener("keydown", (e) => {
  if (e.code !== "Space" || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName || "")) return;
  e.preventDefault();
  if (queue[qi]) $("npPlay").click(); else if (currentSong) $("playBtn").click();
});

/* ---------- WAV download ---------- */
function toWav(data, sr) {
  const b = new ArrayBuffer(44 + data.length * 2), v = new DataView(b);
  const s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, "RIFF"); v.setUint32(4, 36 + data.length * 2, true); s(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  s(36, "data"); v.setUint32(40, data.length * 2, true);
  for (let i = 0; i < data.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, data[i])) * 32767, true);
  return new Blob([b], { type: "audio/wav" });
}
async function exportWav() {
  if (!currentSong) { say("Make a song first.", true); return; }
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OAC) { say("This browser cannot export audio.", true); return; }
  try {
    say("Preparing your WAV file…");
    const sr = 44100, secs = totalBeats(currentSong) * 60 / currentSong.bpm + 1;
    const oc = new OAC(1, Math.ceil(sr * secs), sr), out = oc.createGain();
    out.gain.value = 0.8; out.connect(oc.destination);
    schedule(oc, out, currentSong, 0.05);
    const buf = await oc.startRendering();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(toWav(buf.getChannelData(0), sr));
    a.download = (($("songTitle").value.trim() || "my-song").replace(/[^\w-]+/g, "-")) + ".wav";
    document.body.appendChild(a); a.click(); a.remove();
    say("WAV downloaded. It has the music only; the singing voice plays in the page.");
  } catch (e) { say("Could not create the WAV file.", true); }
}

/* ---------- Share link (the song lives inside the link) ---------- */
function b64e(s) { return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
function b64d(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return decodeURIComponent(escape(atob(s))); }
function packSong(song) { return b64e(JSON.stringify({ l: song.lyrics, b: song.bpm, w: song.wave, s: song.scale, n: song.notes.map((n) => [n.midi, n.beats, n.word]) })); }
function unpackSong(str) {
  try {
    const o = JSON.parse(b64d(str)), bpm = Number(o.b);
    if (!(bpm >= 40 && bpm <= 220) || !Array.isArray(o.n) || !o.n.length || o.n.length > 400) return null;
    const notes = [];
    for (const n of o.n) {
      const midi = Number(n[0]), beats = Number(n[1]);
      if (!(Number.isInteger(midi) && midi >= 24 && midi <= 108 && beats >= 0.125 && beats <= 8)) return null;
      notes.push({ midi, beats, word: Number.isInteger(n[2]) ? n[2] : -1 });
    }
    return { lyrics: String(o.l || "").slice(0, 600), bpm, notes, wave: WAVES.includes(o.w) ? o.w : "triangle", scale: SCALES[o.s] ? o.s : "major" };
  } catch (e) { return null; }
}
$("shareBtn").onclick = async () => {
  if (!currentSong || !currentSong.lyrics) { say("Make a song from your words first.", true); return; }
  const url = location.origin + location.pathname + "#s=" + packSong(currentSong);
  $("shareBox").hidden = false; $("shareUrl").value = url; $("shareUrl").select();
  try { await navigator.clipboard.writeText(url); say("Link copied. Anyone who opens it can hear your song."); }
  catch (e) { say("Copy the link from the box and send it to anyone."); }
};

/* ---------- Microphone ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false;
if (!SR) { $("micBtn").disabled = true; $("micBtn").textContent = "Microphone not supported here"; say("Your browser cannot listen. Type your words instead, or open this page in Chrome or Edge.", true); }
$("micBtn").onclick = () => {
  if (listening) { rec.stop(); return; }
  rec = new SR();
  rec.lang = $("lang").value; rec.continuous = true; rec.interimResults = true;
  const base = $("lyrics").value.trim();
  rec.onresult = (e) => {
    let t = "";
    for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript + " ";
    $("lyrics").value = (base + " " + t).trim().slice(0, 500);
  };
  rec.onerror = (e) => say(MIC_ERR[e.error] || "Microphone error: " + e.error, true);
  rec.onend = () => { listening = false; $("micBtn").textContent = "Start speaking"; if ($("lyrics").value.trim()) say("Got it. Press Make song."); };
  try { rec.start(); listening = true; $("micBtn").textContent = "Stop"; say("Listening… speak now."); }
  catch (e) { say("Could not start the microphone.", true); }
};

/* ---------- Studio buttons ---------- */
function setTempo(b) { $("tempo").value = b; $("tempoOut").textContent = b; }
$("mood").onchange = () => { if ($("mood").value !== "auto") setTempo(MOODS[$("mood").value].bpm); };
$("tempo").oninput = () => { $("tempoOut").textContent = $("tempo").value; };
let titleAuto = false;
$("songTitle").addEventListener("input", () => { titleAuto = false; });
$("makeBtn").onclick = () => {
  const text = $("lyrics").value;
  if (!text.trim()) { say("Speak or type a few words first.", true); return; }
  stopAll();
  let mood = $("mood").value, note = "";
  if (mood === "auto") { mood = detectMood(text); setTempo(MOODS[mood].bpm); note = " Mood read from your words: " + mood + "."; }
  currentSong = compose(text, mood, Number($("tempo").value), $("wave").value);
  // Suggest a name from the words, but never overwrite a name the person typed
  if (!$("songTitle").value.trim() || titleAuto) { $("songTitle").value = currentSong.lyrics.split(" ").slice(0, 3).join(" "); titleAuto = true; }
  renderKaraoke(currentSong); draw(currentSong, -1);
  say((text.trim().split(/\s+/).length > 60 ? "Song made from the first 60 words." : "Song ready.") + note + " Press Play.");
};
$("playBtn").onclick = () => {
  if (!currentSong) { say("Make a song first.", true); return; }
  say("");
  setQueue([{ title: $("songTitle").value.trim() || "My song", sub: "Voice to song", art: "", song: currentSong }], 0);
};
$("stopBtn").onclick = stopAll;
$("wavBtn").onclick = exportWav;
$("saveBtn").onclick = async () => {
  if (!currentSong) { say("Make a song first.", true); return; }
  const title = $("songTitle").value.trim();
  if (!title) { say("Give your song a name.", true); return; }
  try { await api("/api/tracks", post({ title, kind: "melody", data: currentSong })); await loadTracks(); say("Saved to library."); }
  catch (e) { say(e.message, true); }
};

/* ---------- Library ---------- */
function ytId(u) {
  try {
    const x = new URL(u);
    let id = null;
    if (x.hostname === "youtu.be") id = x.pathname.slice(1);
    else if (/(^|\.)youtube\.com$/.test(x.hostname)) {
      id = x.searchParams.get("v");
      const m = x.pathname.match(/^\/(?:embed|shorts)\/([\w-]{11})/);
      if (!id && m) id = m[1];
    }
    return id && /^[\w-]{11}/.test(id) ? id.slice(0, 11) : null;
  } catch (e) { return null; }
}
function showLink(url) {
  stopAll(); queue = []; qi = -1; $("np").hidden = true; document.body.classList.remove("has-np");
  const box = $("player"); box.innerHTML = "";
  const id = ytId(url);
  if (id) {
    const f = document.createElement("iframe");
    f.src = "https://www.youtube.com/embed/" + id + "?autoplay=1";
    f.allow = "autoplay; encrypted-media; picture-in-picture"; f.allowFullscreen = true; f.title = "YouTube player";
    box.appendChild(f);
  } else {
    const a = document.createElement("audio");
    a.controls = true; a.autoplay = true; a.src = url;
    a.onerror = () => say("This link is not a playable audio file. Use a YouTube link or a direct .mp3 link.", true);
    box.appendChild(a);
  }
}
function trackItem(t) {
  if (t.kind === "catalog") return { title: t.title, sub: t.data.artist, art: t.data.artwork, url: t.data.previewUrl };
  return { title: t.title, sub: "Melody", art: "", song: t.data };
}
function renderTracks() {
  const q = $("search").value.trim().toLowerCase(), ul = $("tracks"), favOnly = $("favOnly").checked;
  const rows = tracks.filter((t) => t.title.toLowerCase().includes(q) && (!favOnly || t.fav));
  const playable = rows.filter((t) => t.kind !== "link");
  libItems = playable.map(trackItem);
  ul.innerHTML = ""; $("empty").hidden = rows.length > 0;
  rows.forEach((t) => {
    const li = document.createElement("li"); li.className = "track";
    const name = document.createElement("span"); name.className = "name";
    name.textContent = t.kind === "catalog" && t.data.artist ? t.title + " - " + t.data.artist : t.title;
    const badge = document.createElement("span"); badge.className = "badge"; badge.textContent = { link: "Link", catalog: "Song" }[t.kind] || "Melody";
    const fav = document.createElement("button"); fav.className = "fav" + (t.fav ? " on" : "");
    fav.textContent = t.fav ? "♥" : "♡"; fav.setAttribute("aria-label", (t.fav ? "Remove from favourites: " : "Add to favourites: ") + t.title); fav.setAttribute("aria-pressed", String(!!t.fav));
    fav.onclick = async () => {
      try { const r = await api("/api/tracks/" + t.id + "/fav", { method: "PATCH" }); t.fav = r.fav; renderTracks(); } catch (e) { say(e.message, true); }
    };
    const go = document.createElement("button"); go.className = "go"; go.textContent = "Play";
    go.onclick = () => { say(""); if (t.kind === "link") showLink(t.data.url); else setQueue(libItems, playable.indexOf(t)); };
    const del = document.createElement("button"); del.className = "del"; del.textContent = "Delete"; del.setAttribute("aria-label", "Delete " + t.title);
    del.onclick = async () => {
      if (!window.confirm("Delete " + t.title + "?")) return;
      try { await api("/api/tracks/" + t.id, { method: "DELETE" }); await loadTracks(); } catch (e) { say(e.message, true); }
    };
    li.append(name, badge, fav, go, del); ul.appendChild(li);
  });
}
async function loadTracks() { tracks = await api("/api/tracks"); renderTracks(); }
$("search").oninput = renderTracks;
$("favOnly").onchange = renderTracks;
$("libAll").onclick = () => { if (!libItems.length) { say("No songs to play yet.", true); return; } setQueue(libItems, 0); };
$("addBtn").onclick = async () => {
  const title = $("linkTitle").value.trim(), url = $("linkUrl").value.trim();
  if (!title || !url) { say("Enter a song name and a link.", true); return; }
  try {
    await api("/api/tracks", post({ title, kind: "link", data: { url } }));
    $("linkTitle").value = ""; $("linkUrl").value = "";
    await loadTracks(); say("Song added.");
  } catch (e) { say(e.message, true); }
};
$("findBtn").onclick = () => {
  const q = $("linkTitle").value.trim();
  window.open("https://www.youtube.com/results?search_query=" + encodeURIComponent(q || "songs"), "_blank", "noopener");
};

/* ---------- Discover (catalog, newest first) ---------- */
const LANG_LIST = ["Tamil", "Hindi", "Telugu", "Malayalam", "Kannada", "Punjabi", "Bengali", "Marathi", "English", "Korean", "Spanish", "Japanese"];
let disc = [], discLang = "", shown = 50;
function markChips() { document.querySelectorAll(".chip").forEach((b) => b.classList.toggle("on", b.textContent.toLowerCase() === discLang)); }
LANG_LIST.forEach((n) => {
  const b = document.createElement("button"); b.className = "chip"; b.textContent = n;
  b.onclick = () => { discLang = n.toLowerCase(); markChips(); discover(); };
  $("chips").appendChild(b);
});
async function discover() {
  const q = $("discQ").value.trim();
  if (!q && !discLang) { say("Pick a language or type a song name.", true); return; }
  say(""); $("discStatus").textContent = "Loading songs…"; shown = 50;
  try {
    disc = await api("/api/discover?lang=" + encodeURIComponent(discLang) + "&q=" + encodeURIComponent(q));
    $("discStatus").textContent = disc.length ? disc.length + " songs, newest first" : "No songs found. Try another word.";
  } catch (e) { disc = []; $("discStatus").textContent = e.message; }
  discItems = disc.map((s) => ({ title: s.title, sub: s.artist, art: s.artwork, url: s.preview }));
  renderDisc();
}
function renderDisc() {
  const ul = $("discList"); ul.innerHTML = "";
  disc.slice(0, shown).forEach((s, i) => {
    const li = document.createElement("li"); li.className = "track";
    const img = document.createElement("img"); img.alt = ""; img.loading = "lazy";
    if (/^https:\/\//.test(s.artwork)) img.src = s.artwork;
    const info = document.createElement("div"); info.className = "info";
    const t = document.createElement("b"); t.textContent = s.title;
    const sub = document.createElement("span"); sub.textContent = [s.artist, s.released.slice(0, 4)].filter(Boolean).join(" - ");
    info.append(t, sub);
    const go = document.createElement("button"); go.className = "go"; go.textContent = "Preview";
    go.onclick = () => { if (queue === discItems && qi === i && !preview.paused) { preview.pause(); return; } setQueue(discItems, i); };
    const yt = document.createElement("button"); yt.className = "alt"; yt.textContent = "Full song";
    yt.onclick = () => window.open("https://www.youtube.com/results?search_query=" + encodeURIComponent(s.title + " " + s.artist), "_blank", "noopener");
    const save = document.createElement("button"); save.className = "alt"; save.textContent = "Save";
    save.onclick = async () => {
      try {
        await api("/api/tracks", post({ title: s.title.slice(0, 100), kind: "catalog", data: { previewUrl: s.preview, artist: s.artist, artwork: s.artwork, released: s.released, url: s.url } }));
        await loadTracks(); say("Saved to your library.");
      } catch (e) { say(e.message, true); }
    };
    li.append(img, info, go, yt, save); ul.appendChild(li);
  });
  $("moreBtn").hidden = disc.length <= shown;
}
$("moreBtn").onclick = () => { shown += 50; renderDisc(); };
$("discBtn").onclick = discover;
$("discAll").onclick = () => { if (!discItems.length) { say("Search for songs first.", true); return; } setQueue(discItems, 0); };
$("discQ").addEventListener("keydown", (e) => { if (e.key === "Enter") discover(); });

/* ---------- Theme ---------- */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  $("themeBtn").textContent = t === "dark" ? "Light mode" : "Dark mode";
  try { localStorage.setItem("mh-theme", t); } catch (e) { /* ignore */ }
}
$("themeBtn").onclick = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
(function () {
  let t = null;
  try { t = localStorage.getItem("mh-theme"); } catch (e) { /* ignore */ }
  setTheme(t || (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
})();

/* ---------- Start ---------- */
if (location.hash.startsWith("#s=")) {
  const song = unpackSong(location.hash.slice(3));
  if (song) {
    currentSong = song; $("lyrics").value = song.lyrics; $("songTitle").value = "Shared song";
    renderKaraoke(song); draw(song, -1); say("Shared song loaded. Press Play to listen.");
  } else say("This shared link is damaged.", true);
}
loadTracks().catch(() => say("Could not load the library. Is the server running?", true));
