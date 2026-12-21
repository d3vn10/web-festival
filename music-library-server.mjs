import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, opendir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { Worker } from "node:worker_threads";
import { readPackage } from "./src/song-package.js";

const maxSize = 400 * 1024 * 1024;
const supported = /(?:\.con|_rb3con)$/i;
const inside = (folder, file) => {
  const path = relative(folder, file);
  return path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};

export function createMusicLibrary() {
  const storage = process.env.WEBFEST_LIBRARY_FILE || join(homedir(), ".webfest-library.json");
  const cacheDir = process.env.WEBFEST_ART_CACHE || join(homedir(), ".webfest-art-cache");
  const sharedFolder = { path: fileURLToPath(new URL("./shared-music", import.meta.url)), status: "checking", shared: true };
  const folders = new Map();
  folders.set(sharedFolder.path, sharedFolder);
  const files = new Map();
  const queue = new Set();
  let revision = 0;
  let refreshWork;
  let scanning = false;
  let priority;
  let saveWork = Promise.resolve();
  const ready = readFile(storage, "utf8").then(JSON.parse).then(saved => {
    for (const path of saved.folders ?? []) if (!folders.has(path)) folders.set(path, { path, status: "checking", shared: false });
    for (const file of saved.files ?? []) {
      if (!folders.has(file.folder)) continue;
      file.available = false;
      files.set(file.id, file);
    }
  }).catch(error => {
    if (error.code !== "ENOENT") console.warn("Could not read the music library index", error.message);
  });
  void ready.then(async () => {
    await Promise.all([mkdir(sharedFolder.path, { recursive: true }), mkdir(cacheDir, { recursive: true })]);
    refresh();
  });

  function save() {
    const data = JSON.stringify({ folders: [...folders.values()].filter(folder => !folder.shared).map(folder => folder.path),
      files: [...files.values()].filter(file => file.status === "ready" || file.status === "error") });
    saveWork = saveWork.catch(() => {}).then(async () => {
      const temp = `${storage}.${randomUUID()}.tmp`;
      await writeFile(temp, data);
      await rename(temp, storage);
    });
    return saveWork;
  }

  function indexFile(file) {
    return new Promise(resolve => {
      const cacheId = createHash("sha256").update(`${file.id}\0${file.mtime}\0${file.size}`).digest("hex");
      const worker = new Worker(new URL("./library-scan.mjs", import.meta.url), {
        workerData: { path: file.path, cacheDir, cacheId },
      });
      worker.once("message", resolve);
      worker.once("error", error => resolve({ error: error.message }));
      worker.once("exit", () => resolve({ error: "The scan ended before returning metadata." }));
    });
  }

  async function drain() {
    if (scanning) return;
    scanning = true;
    try {
      while (queue.size) {
        const id = queue.has(priority) ? priority : queue.values().next().value;
        if (priority === id) priority = undefined;
        queue.delete(id);
        const file = files.get(id);
        if (!file?.available) continue;
        file.status = "scanning";
        revision++;
        let result;
        try {
          const actual = await realpath(file.path);
          if (actual !== file.path || !inside(file.folder, actual)) throw new Error("The package moved.");
          result = await indexFile(file);
        } catch (error) {
          result = { error: error.message };
        }
        if (files.get(id) !== file) continue;
        Object.assign(file, result, { status: result.error ? "error" : "ready" });
        revision++;
        save().catch(error => console.warn("Could not save the music index", error.message));
      }
    } finally {
      scanning = false;
    }
  }

  async function enumerate(folder) {
    const known = new Set();
    async function walk(path) {
      for await (const entry of await opendir(path)) {
        if (folders.get(folder.path) !== folder) return;
        const filePath = join(path, entry.name);
        if (entry.isDirectory()) { await walk(filePath); continue; }
        if (!entry.isFile() || !supported.test(entry.name)) continue;
        let info;
        try { info = await stat(filePath); } catch (error) {
          if (error.code === "ENOENT") continue;
          throw error;
        }
        const id = createHash("sha256").update(`${folder.path}\0${filePath}`).digest("hex");
        known.add(id);
        const old = files.get(id);
        if (old?.mtime === info.mtimeMs && old.size === info.size && old.artworkVersion === 2) {
          old.available = true;
          old.shared = folder.shared;
          if (old.status === "pending") queue.add(id);
          revision++;
          continue;
        }
        const error = info.size > maxSize ? "The package exceeds 400 MiB." : undefined;
        files.set(id, { id, folder: folder.path, path: filePath, name: basename(filePath), shared: folder.shared,
          mtime: info.mtimeMs, size: info.size, available: true, status: error ? "error" : "pending", error });
        if (!error) queue.add(id);
        revision++;
        void drain();
      }
    }
    folder.status = "checking";
    revision++;
    try {
      if (await realpath(folder.path) !== folder.path) throw new Error("The folder moved.");
      await walk(folder.path);
      if (folders.get(folder.path) !== folder) return;
      for (const [id, file] of files) if (file.folder === folder.path && !known.has(id)) files.delete(id);
      folder.status = "ready";
    } catch {
      if (folders.get(folder.path) !== folder) return;
      folder.status = "unavailable";
      for (const file of files.values()) if (file.folder === folder.path && !known.has(file.id)) file.available = false;
    }
    revision++;
    void drain();
  }

  function refresh(sharedOnly = false) {
    const selectedFolders = [...folders.values()].filter(folder => !sharedOnly || folder.shared);
    refreshWork ??= Promise.all(selectedFolders.map(enumerate))
      .then(save).catch(error => console.warn("Could not refresh the music library", error.message))
      .finally(() => { refreshWork = undefined; revision++; });
  }

  function json(res, status, data) {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
  }

  const library = async function library(req, res, url) {
    const action = url.pathname.slice("/api/library/".length);
    const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
    const host = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? "");
    const localAccess = loopback && host && (req.headers["x-webfest-library"] === "1" || action === "art");
    await ready;
    try {
      if (action !== "art" && req.headers["x-webfest-library"] !== "1") {
        return json(res, 403, { error: "This library endpoint requires the WebFest client." });
      }
      if (req.method === "GET" && action === "index") {
        const visibleFolders = [...folders.values()].filter(folder => localAccess || folder.shared);
        const visibleFiles = [...files.values()].filter(file => file.available && (localAccess || file.shared));
        return json(res, 200, {
          revision, refreshing: Boolean(refreshWork), canManageLocal: localAccess,
          folders: visibleFolders.map(folder => localAccess ? folder : { path: "Shared music", status: folder.status, shared: true }),
          files: visibleFiles.map(({ path, mtime, size, available, folder, ...file }) => ({
            ...file, folder: localAccess ? folder : "Shared music",
          })),
        });
      }
      if (req.method === "GET" && action === "art") {
        const artId = url.searchParams.get("id");
        const file = [...files.values()].find(item => item.available && item.status === "ready" &&
          (localAccess || item.shared) && item.songs?.some(song => song.artId === artId));
        if (!file || !/^[a-f0-9]{64}$/.test(artId ?? "")) return json(res, 404, { error: "Cover art is unavailable." });
        const song = file.songs.find(song => song.artId === artId);
        const image = await readFile(join(cacheDir, `${artId}${song.artExtension}`));
        res.writeHead(200, { "Content-Type": song.artType, "Content-Length": image.length,
          "Cache-Control": "public, max-age=31536000, immutable" });
        res.end(image);
        return;
      }
      if (req.method === "GET" && action === "package") {
        const file = files.get(url.searchParams.get("id"));
        if (!file?.available || file.status !== "ready" || (!localAccess && !file.shared)) {
          return json(res, 404, { error: "This package is unavailable." });
        }
        const actual = await realpath(file.path);
        const info = await stat(actual);
        if (actual !== file.path || !inside(file.folder, actual) || !info.isFile() ||
            info.size !== file.size || info.mtimeMs !== file.mtime) {
          refresh();
          return json(res, 409, { error: "This package changed. Refreshing its library entry." });
        }
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": info.size, "Cache-Control": "no-store" });
        await pipeline(createReadStream(actual), res);
        return;
      }
      if (req.method !== "POST") return json(res, 404, { error: "Unknown music library request." });
      if (!localAccess) {
        if (action === "refresh") { refresh(true); return json(res, 202, {}); }
        if (action === "prioritize") {
          let requestBody = "";
          for await (const chunk of req) {
            requestBody += chunk;
            if (requestBody.length > 8192) return json(res, 413, { error: "The request is too long." });
          }
          const { id } = JSON.parse(requestBody);
          if (!files.get(id)?.shared) return json(res, 404, { error: "This package is unavailable." });
          if (queue.has(id)) priority = id;
          return json(res, 200, {});
        }
        return json(res, 403, { error: "Only this computer can manage personal music folders." });
      }
      if (action === "refresh") { refresh(); return json(res, 202, {}); }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8192) return json(res, 413, { error: "The folder request is too long." });
      }
      const { path, id } = JSON.parse(body);
      if (action === "add") {
        if (typeof path !== "string" || !isAbsolute(path)) throw new Error("Enter an absolute folder path.");
        const actual = await realpath(path);
        if (!(await stat(actual)).isDirectory()) throw new Error("Choose a folder.");
        if (!folders.has(actual)) {
          const folder = { path: actual, status: "checking" };
          folders.set(actual, folder);
          revision++;
          await save();
          void enumerate(folder).then(save).catch(error => console.warn(error.message));
        }
      } else if (action === "remove") {
        folders.delete(path);
        for (const [id, file] of files) if (file.folder === path) { files.delete(id); queue.delete(id); }
        revision++;
        await save();
      } else if (action === "prioritize") {
        if (queue.has(id)) priority = id;
      } else return json(res, 404, { error: "Unknown music library request." });
      json(res, 200, {});
    } catch (error) {
      if (!res.headersSent) json(res, 400, { error: error.code === "ENOENT" ? "The folder or package no longer exists." : error.message });
      else res.destroy();
    }
  };
  library.loadSharedChart = async (fileId, songId, instrument, difficulty) => {
    const file = files.get(fileId);
    if (!file?.shared || !file.available || file.status !== "ready") throw new Error("The shared song is unavailable.");
    const actual = await realpath(file.path);
    const info = await stat(actual);
    if (actual !== file.path || !inside(file.folder, actual) || !info.isFile() ||
        info.size !== file.size || info.mtimeMs !== file.mtime) {
      refresh(true);
      throw new Error("The shared song changed. Refreshing its library entry.");
    }
    const pack = readPackage(await readFile(actual));
    const song = pack.songs.find(item => item.id === songId);
    if (!song) throw new Error("The song is missing from its package.");
    const loaded = pack.load(song, { audio: false });
    const notes = loaded.charts[instrument]?.[difficulty];
    if (!Array.isArray(notes) || !notes.length) throw new Error("This chart is unavailable for the chosen instrument or difficulty.");
    return { id: song.id, title: song.title, notes, length: loaded.length, bpm: loaded.bpm };
  };
  return library;
}
