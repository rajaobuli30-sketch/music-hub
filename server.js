const express = require("express");
const Database = require("better-sqlite3");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const db = new Database(path.join(__dirname, "music.db"));
db.exec(`CREATE TABLE IF NOT EXISTS tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);

// Favorites column (older databases get it added once)
try { db.exec("ALTER TABLE tracks ADD COLUMN fav INTEGER NOT NULL DEFAULT 0"); } catch (e) { /* already there */ }

// Starter tunes (our own melodies), added only when the table is empty.
// On free hosting the file can reset, so the library never starts blank.
function demo(title, bpm, wave, scale, midis) {
  return { title, kind: "melody", data: { lyrics: "", bpm, wave, scale,
    notes: midis.map((m, i) => ({ midi: m, beats: i % 4 === 3 ? 2 : 1, word: -1 })) } };
}
if (db.prepare("SELECT COUNT(*) AS n FROM tracks").get().n === 0) {
  const ins = db.prepare("INSERT INTO tracks (title, kind, data) VALUES (?, ?, ?)");
  [
    demo("Sunrise Arpeggio", 112, "triangle", "major", [60,64,67,72,67,64,60,64,67,72,76,72,67,64,60,60]),
    demo("Midnight Minor", 76, "sine", "minor", [57,60,64,69,64,60,57,60,64,67,72,67,64,60,57,57]),
    demo("Pocket Pentatonic", 126, "square", "penta", [60,62,64,67,69,67,64,62,60,64,67,69,72,69,67,60])
  ].forEach((t) => ins.run(t.title, t.kind, JSON.stringify(t.data)));
}

db.exec(`CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
)`);

// Public music catalog (Apple iTunes Search). Free, no API key. Gives 30 second previews.
const ITUNES = process.env.ITUNES_BASE || "https://itunes.apple.com/search";
const LANGS = {};
[["tamil", "IN"], ["hindi", "IN"], ["telugu", "IN"], ["malayalam", "IN"], ["kannada", "IN"], ["punjabi", "IN"],
 ["bengali", "IN"], ["marathi", "IN"], ["english", "US"], ["korean", "KR"], ["spanish", "ES"], ["japanese", "JP"]]
  .forEach(([n, c]) => { LANGS[n] = [c, [n, n + " hits", n + " new songs", n + " love songs"]]; });

async function itunes(term, country) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const url = `${ITUNES}?term=${encodeURIComponent(term)}&media=music&entity=song&limit=200&country=${country}`;
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error("status " + r.status);
    const j = await r.json();
    return Array.isArray(j.results) ? j.results : [];
  } finally { clearTimeout(timer); }
}
const shape = (r) => ({
  id: r.trackId, title: String(r.trackName || ""), artist: String(r.artistName || ""),
  artwork: String(r.artworkUrl100 || "").replace("100x100", "200x200"),
  preview: r.previewUrl, released: String(r.releaseDate || ""), url: String(r.trackViewUrl || "")
});

app.use((req, res, next) => { res.setHeader("X-Content-Type-Options", "nosniff"); next(); });
app.use(express.json({ limit: "200kb" }));
app.get("/healthz", (req, res) => res.type("text").send("ok"));
app.use(express.static(path.join(__dirname, "public")));

// Checks everything the browser sends, returns clean data or an error text
function clean(b) {
  b = b || {};
  const title = String(b.title || "").trim().slice(0, 100);
  if (!title) return "Title is required";
  const d = b.data;
  if (!d || typeof d !== "object") return "Data is required";
  if (b.kind === "link") {
    const u = String(d.url || "").trim();
    if (!/^https?:\/\/\S+$/i.test(u) || u.length > 500) return "Enter a valid http(s) link";
    return { title, kind: "link", data: { url: u } };
  }
  if (b.kind === "melody") {
    const bpm = Number(d.bpm);
    if (!(bpm >= 40 && bpm <= 220)) return "Tempo must be between 40 and 220";
    if (!Array.isArray(d.notes) || !d.notes.length || d.notes.length > 400) return "A song needs 1 to 400 notes";
    const notes = [];
    for (const n of d.notes) {
      const midi = Number(n.midi), beats = Number(n.beats);
      if (!(Number.isInteger(midi) && midi >= 24 && midi <= 108 && beats >= 0.125 && beats <= 8)) return "Invalid note";
      notes.push({ midi, beats, word: Number.isInteger(n.word) ? n.word : -1 });
    }
    return { title, kind: "melody", data: {
      lyrics: String(d.lyrics || "").slice(0, 600), bpm, notes,
      wave: ["triangle", "sine", "square", "sawtooth"].includes(d.wave) ? d.wave : "triangle",
      scale: ["major", "minor", "penta"].includes(d.scale) ? d.scale : "major" } };
  }
  if (b.kind === "catalog") {
    const https = (v) => /^https:\/\/\S+$/i.test(String(v || "")) && String(v).length <= 500;
    if (!https(d.previewUrl)) return "Invalid preview link";
    return { title, kind: "catalog", data: {
      previewUrl: String(d.previewUrl), artist: String(d.artist || "").slice(0, 100),
      artwork: https(d.artwork) ? String(d.artwork) : "", released: String(d.released || "").slice(0, 10),
      url: https(d.url) ? String(d.url) : "" } };
  }
  return "Unknown song type";
}

// Songs of one language (or a search), newest first. Results are kept in the database for 6 hours.
app.get("/api/discover", async (req, res) => {
  const lang = String(req.query.lang || "").toLowerCase();
  const q = String(req.query.q || "").trim().slice(0, 60);
  if (!q && !LANGS[lang]) return res.status(400).json({ error: "Pick a language or type a search" });
  const country = LANGS[lang] ? LANGS[lang][0] : "IN";
  const terms = q ? [(LANGS[lang] ? lang + " " : "") + q] : LANGS[lang][1];
  const key = lang + "|" + q.toLowerCase();
  const hit = db.prepare("SELECT json, fetched_at FROM cache WHERE key = ?").get(key);
  if (hit && Date.now() - hit.fetched_at < 6 * 3600 * 1000) return res.json(JSON.parse(hit.json));
  try {
    const done = (await Promise.allSettled(terms.map((t) => itunes(t, country)))).filter((x) => x.status === "fulfilled");
    if (!done.length) throw new Error("catalog unreachable");
    const seen = new Map();
    done.flatMap((x) => x.value).forEach((r) => {
      if (r.kind === "song" && r.previewUrl && r.trackId && !seen.has(r.trackId)) seen.set(r.trackId, shape(r));
    });
    const songs = [...seen.values()].sort((a, b) => b.released.localeCompare(a.released)).slice(0, 300);
    if (songs.length) db.prepare("INSERT OR REPLACE INTO cache (key, json, fetched_at) VALUES (?, ?, ?)").run(key, JSON.stringify(songs), Date.now());
    res.json(songs);
  } catch (e) {
    if (hit) return res.json(JSON.parse(hit.json));  // old copy is better than nothing
    res.status(502).json({ error: "Could not reach the music catalog. Check your internet and try again." });
  }
});

app.get("/api/tracks", (req, res) => {
  const rows = db.prepare("SELECT id, title, kind, data, fav FROM tracks ORDER BY id DESC").all();
  res.json(rows.map((r) => ({ id: r.id, title: r.title, kind: r.kind, data: JSON.parse(r.data), fav: !!r.fav })));
});

app.post("/api/tracks", (req, res) => {
  const c = clean(req.body);
  if (typeof c === "string") return res.status(400).json({ error: c });
  const info = db.prepare("INSERT INTO tracks (title, kind, data) VALUES (?, ?, ?)").run(c.title, c.kind, JSON.stringify(c.data));
  res.status(201).json({ id: info.lastInsertRowid });
});

// Heart / un-heart a song
app.patch("/api/tracks/:id/fav", (req, res) => {
  const row = db.prepare("SELECT fav FROM tracks WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Song not found" });
  const fav = row.fav ? 0 : 1;
  db.prepare("UPDATE tracks SET fav = ? WHERE id = ?").run(fav, req.params.id);
  res.json({ fav: !!fav });
});

app.delete("/api/tracks/:id", (req, res) => {
  db.prepare("DELETE FROM tracks WHERE id = ?").run(req.params.id);
  res.status(204).end();
});

app.use((err, req, res, next) => {
  if (err.type === "entity.too.large") return res.status(413).json({ error: "Song is too large" });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid data sent" });
  console.error(err);
  res.status(500).json({ error: "Server error" });
});

app.listen(PORT, () => console.log(`Music Hub running on port ${PORT}`));
