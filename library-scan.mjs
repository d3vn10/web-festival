import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { readPackage } from "./src/song-package.js";

try {
  const { path, cacheDir, cacheId } = workerData;
  const pack = readPackage(await readFile(path));
  await mkdir(cacheDir, { recursive: true });
  const artExtension = pack.artwork?.format === "png_xbox" ? ".png_xbox" :
    pack.artwork?.type === "image/png" ? ".png" :
    pack.artwork?.type === "image/webp" ? ".webp" : ".jpg";
  const songs = await Promise.all(pack.songs.map(async ({ id, title, artist, album, genre, year, ...song }) => {
    const { charts, length } = pack.load(song, { audio: false });
    const parts = Object.fromEntries(Object.entries(charts).map(([part, levels]) => [part, Object.keys(levels)]));
    const indexed = { id, title, artist, album, genre, year, length, parts };
    if (pack.artwork?.bytes) {
      const artId = createHash("sha256").update(`${cacheId}\0${id}`).digest("hex");
      await writeFile(join(cacheDir, `${artId}${artExtension}`), pack.artwork.bytes);
      Object.assign(indexed, { artId, artType: pack.artwork.type, artExtension, artFormat: pack.artwork.format });
    }
    return indexed;
  })).then(items => items.filter(song => Object.keys(song.parts).length));
  if (!songs.length) throw new Error("No supported instrument charts.");
  parentPort.postMessage({ songs, artworkScanned: true, artworkVersion: 2 });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
