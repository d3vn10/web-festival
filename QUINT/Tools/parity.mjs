// Reads song packages with the browser game's own parser and writes what it found, for the
// Quint.Charts automation test to compare with the C++ port.
//   node Tools/parity.mjs <music folder> <output file> [every nth package]
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { difficulties } from "../../src/music.js";
import { readPackage } from "../../src/song-package.js";

difficulties.hard.lanes = 4; // QUINT plays Hard on four pads, where the browser game uses five

const [folder, output, step = "10"] = process.argv.slice(2);
const parts = ["lead", "bass", "drums", "keys"], levels = ["easy", "normal", "hard", "expert"];
const names = (await readdir(folder, { recursive: true })).filter(name => /con$/i.test(name)).sort();
const lines = [];
for (let i = 0; i < names.length; i += Number(step)) {
  const path = resolve(folder, names[i]); // Unreal runs in another folder
  let pack;
  try { pack = readPackage(new Uint8Array(await readFile(path))); } catch { lines.push(["BAD", path].join("\t")); continue; }
  for (const song of pack.songs) {
    const { charts, bpm } = pack.load(song, { audio: false });
    lines.push(["SONG", path, song.id, song.title, song.artist, song.year ?? 0, bpm].join("\t"));
    parts.forEach((part, p) => levels.forEach((level, l) => {
      const notes = charts[part]?.[level] ?? [];
      const sum = pick => notes.reduce((total, note, index) => total + pick(note) * (1 + index % 7), 0);
      lines.push(["CHART", p, l, notes.length, sum(n => n.time), sum(n => n.duration ?? 0), sum(n => n.lane)].join("\t"));
    }));
  }
}
await writeFile(output, lines.join("\n"));
console.log(`${lines.filter(line => line.startsWith("SONG")).length} songs, ${lines.filter(line => line.startsWith("BAD")).length} unreadable`);
