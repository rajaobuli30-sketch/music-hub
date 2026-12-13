# Music Hub

Single page website. Say a line out loud and it becomes a song. Discover songs in every
language and keep your favourites in a library.

- Frontend: HTML, CSS, JavaScript (`public/`)
- Backend: Node.js + Express (`server.js`)
- Database: SQLite (`music.db`, created automatically with 3 starter tunes)
- No API keys. Voice uses the browser's built-in speech tools (Chrome or Edge).

## Run locally
```
npm install
npm start
```
Open http://localhost:3000

## Features
- Voice to song: speak or type, pick a mood (or Auto, read from your words), tempo and sound.
- Piano roll, karaoke word highlighting, a voice that sings along, WAV download.
- Share link: the song is inside the link, no account needed.
- Library (database): save songs, favourites, search, add YouTube or audio links, Play all.
- Discover: songs in 12 languages from Apple's public iTunes catalog, newest first,
  30 second previews. Results are cached in the database for 6 hours.
- Now-playing bar with Prev, Next, seek, and Space bar to pause.
- Dark mode.

## How the song is made
Speech becomes text. Each word is split into syllables, each syllable becomes a note from a
scale chosen by the mood. Same words and mood give the same tune. The mood in Auto mode comes
from a keyword list (English, Tamil, Hindi), not a trained model. Chords, bass and a beat are added.

## API
- GET /api/tracks
- POST /api/tracks  { "title", "kind": "melody" | "link" | "catalog", "data": {...} }
- PATCH /api/tracks/:id/fav   (toggle favourite)
- DELETE /api/tracks/:id
- GET /api/discover?lang=tamil&q=...
- GET /healthz
