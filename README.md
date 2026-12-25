# WebFest

Run `node dev-server.mjs` from the workspace and open http://127.0.0.1:4173. The solo client requires no install or account.

Choose a track, an instrument, and a difficulty, then press or tap each lane as its notes cross the judgment line. The buttons below the highway show the active keys. Accurate hits earn more points, and consecutive hits build a multiplier. Three short synthesized tracks ship with the prototype. Audio and the note highway share the Web Audio clock.

## QUINT (Unreal Engine)

The native Windows version of the game is in [QUINT](QUINT/README.md).

## Multiplayer

Run `node online-server.mjs` with Node.js 24 or later and open http://localhost:4174 for the combined game and invite lobby. See [ONLINE.md](ONLINE.md) for LAN play and Google sign-in setup.

## Online integration

The game leaves `#online-root` mounted across scenes. Online rounds select a song from the server’s shared `.con` library and dispatch `webfest:start` on `window` with detail `{ fileId, songId, songTitle, instrument, difficulty, startAt }`. Pass `startAt` as epoch milliseconds corrected to the receiver’s clock, with enough lead time for clients to load the shared package and schedule audio. A click or tap primes Web Audio.

After a completed song, `window` receives `webfest:result` with `{ songId, instrument, difficulty, score, hits, perfect, totalNotes, bestStreak, accuracy }`. Accuracy ranges from 0 to 1. Leaving a song exits without emitting a result.

## Lane keys and chart editor

Use **Lane keys** from setup to assign the five colored slots. The keys are saved in this browser. Easy uses slots 1, 3, and 5, and Normal uses 1, 2, 4, and 5. The play screen always shows the active keys.

Open **Chart editor** from the song library, then import a supported audio file up to 30 MiB. Set the title, BPM, instrument, and difficulty for this chart. Slow playback to 25%, 50%, or 75%, drag the scrubber, and use the ±1 s buttons to find a beat. Click the highway or use a lane button to add a note. Drag an existing note to move it, or use its time and lane fields for an exact edit. Snap is optional and uses the BPM grid from the start of the track.

**Playtest chart** plays your notes with the imported audio. **Save chart project** downloads a .webfest file containing one chart and its audio. Open that file in the editor to resume editing or play it again. Custom charts are local playtests. They are excluded from multiplayer lobbies and account scores.

## Import a song package

Open **Import song** from the song library and choose a Rock Band–style Xbox 360 song package (`.con` / `_rb3con`). WebFest reads `songs.dta` and the MIDI chart and offers each guitar, bass, drums and keys part it finds. The five frets of each difficulty become 3, 4 or 5 lanes. For audio, use the package audio if it is unencrypted, or a local audio file, or a YouTube link. With a YouTube link, the video plays blended behind the highway and the chart follows the video's clock. If the audio does not line up, use **Audio offset** to shift it. Imported songs are local playtests: they are excluded from multiplayer lobbies and account scores.

## Shared music library

Place `.con` or `_rb3con` packages in the workspace’s `shared-music/` folder and restart WebFest or choose **Check for changes** in **Settings → Music folders**. The server scans this folder and makes its songs available to everyone using that WebFest server, including online lobbies. Cover art is extracted when available and cached under `~/.webfest-art-cache`; changing a package causes its artwork to be extracted again. Personal folders added in Settings remain local to the computer that added them. The three prototype songs have been removed; the shared package library supplies the selectable tracks.
