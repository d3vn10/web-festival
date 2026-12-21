import { stageAssets } from './stage-assets.mjs';
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createMusicLibrary } from "./music-library-server.mjs";
const musicLibrary = createMusicLibrary();

const assets = new Map([
  ...stageAssets,
  ["/", ["index.html", "text/html"]],
  ["/index.html", ["index.html", "text/html"]],
  ["/src/game.css", ["src/game.css", "text/css"]],
  ["/src/chart-editor.js", ["src/chart-editor.js", "text/javascript"]],
  ["/src/song-package.js", ["src/song-package.js", "text/javascript"]],
  ["/src/game.js", ["src/game.js", "text/javascript"]],
  ["/src/music.js", ["src/music.js", "text/javascript"]],
  ["/src/training.js", ["src/training.js", "text/javascript"]],
  ["/src/training-panel.js", ["src/training-panel.js", "text/javascript"]],
  ["/src/audio-settings.js", ["src/audio-settings.js", "text/javascript"]],
  ["/src/home-view.js", ["src/home-view.js", "text/javascript"]],
]);

const port = Number(process.env.WEBFEST_CLIENT_PORT ?? 4173);
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  if (pathname.startsWith("/api/library/")) return musicLibrary(request, response, new URL(request.url, "http://localhost"));
  if (pathname === "/online.mjs") {
    // The online server supplies the real module on its own origin.
    response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }).end();
    return;
  }
  const asset = assets.get(pathname);
  if (!asset) {
    response.writeHead(404).end("Not found");
    return;
  }

  try {
    const [file, mediaType] = asset;
    const body = await readFile(new URL(file, import.meta.url));
    response.writeHead(200, {
      "Content-Type": `${mediaType}; charset=utf-8`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    }).end(body);
  } catch {
    response.writeHead(500).end("Unable to load WebFest");
  }
});
server.listen(port, "127.0.0.1", () => console.log(`WebFest client: http://127.0.0.1:${port}`));



