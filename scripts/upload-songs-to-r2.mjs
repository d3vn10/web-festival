#!/usr/bin/env node
/**
 * Extracts metadata, cover art (.png/.jpg/.webp), MIDI charts (.mid), and unencrypted
 * audio (.ogg) from a folder of Rock Band .con / _rb3con / .rb3con packages,
 * uploads the assets to Cloudflare R2, and writes songs-manifest.json for importing
 * into Firestore (Settings -> Database catalog -> Choose manifest JSON...).
 *
 * Usage:
 *   node scripts/upload-songs-to-r2.mjs <songs-folder> [--dry-run] [--skip-existing] [--manifest-out songs-manifest.json]
 *
 * Required env vars (unless --dry-run):
 *   R2_ACCOUNT_ID          Cloudflare account ID
 *   R2_ACCESS_KEY_ID       R2 S3 API access key ID
 *   R2_SECRET_ACCESS_KEY   R2 S3 API secret access key
 *   R2_BUCKET_NAME         Target R2 bucket name
 *   R2_PUBLIC_URL          Public bucket base URL (e.g. https://pub-xxxx.r2.dev)
 *
 * Optional env vars:
 *   R2_PREFIX              Key prefix inside bucket (default: "songs")
 */

import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  chartsFromMidi,
  decodePngXbox,
  detectImageMime,
  oggFromMogg,
  parseDta,
  parseMidi,
  readStfs,
} from "../src/song-package.js";

const SUPPORTED_EXT = new Set([".con", ".rb3con"]);
const isSupported = name => {
  const lower = name.toLowerCase();
  return SUPPORTED_EXT.has(extname(lower)) || lower.endsWith("_rb3con");
};

function parseArgs(argv) {
  const args = { folder: "./shared-music", dryRun: false, skipExisting: false, manifestOut: "songs-manifest.json" };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--dry-run") args.dryRun = true;
    else if (token === "--skip-existing") args.skipExisting = true;
    else if (token === "--manifest-out" && argv[i + 1]) args.manifestOut = argv[++i];
    else if (!token.startsWith("--")) args.folder = token;
  }
  return args;
}

function slugify(value, fallback = "song") {
  const cleaned = String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_\-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 128);
  return cleaned || fallback;
}

const find = (list, key) => (Array.isArray(list) ? list.find(item => Array.isArray(item) && item[0] === key) : undefined);
const numbers = value => (Array.isArray(value) ? value : [value]).flat(Infinity).filter(Number.isFinite);

// Minimal pure-JS RGBA -> PNG encoder (zero native dependencies).
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 6 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

function findArtworkEntry(stfs, songBases = []) {
  for (const base of songBases) {
    const parts = base.split("/");
    const folder = parts.at(-2) || parts.at(-1);
    const stem = parts.at(-1);
    if (!folder) continue;
    for (const candidate of [`songs/${folder}/gen/${stem}_keep.png_xbox`, `songs/${folder}/gen/${folder}_keep.png_xbox`]) {
      if (stfs.names.includes(candidate)) return { name: candidate, format: "png_xbox" };
    }
  }
  const genXbox = stfs.names.find(name => /(?:^|\/)gen\/[^/]+_keep\.png_xbox$/i.test(name));
  if (genXbox) return { name: genXbox, format: "png_xbox" };
  const anyXbox = stfs.names.find(name => /_keep\.png_xbox$/i.test(name)) ?? stfs.names.find(name => /\.png_xbox$/i.test(name));
  if (anyXbox) return { name: anyXbox, format: "png_xbox" };
  const imageNames = stfs.names.filter(
    name => /\.(?:png|jpe?g|webp)$/i.test(name) && /(?:album|cover|art|thumbnail)/i.test(name.split("/").at(-1))
  );
  return imageNames[0] ? { name: imageNames[0], format: "image" } : undefined;
}

function prepareArtwork(stfs, songBases) {
  const match = findArtworkEntry(stfs, songBases);
  if (!match) return null;
  const raw = stfs.read(match.name);
  if (!raw || raw.length > 16 * 1024 * 1024) return null;

  const mime = detectImageMime(raw);
  if (mime === "image/png") return { bytes: Buffer.from(raw), contentType: "image/png", ext: "png" };
  if (mime === "image/jpeg") return { bytes: Buffer.from(raw), contentType: "image/jpeg", ext: "jpg" };
  if (mime === "image/webp") return { bytes: Buffer.from(raw), contentType: "image/webp", ext: "webp" };

  if (match.format === "png_xbox") {
    const { width, height, rgba } = decodePngXbox(raw);
    return { bytes: encodePng(width, height, rgba), contentType: "image/png", ext: "png" };
  }
  return null;
}

async function collectPackages(dir) {
  const found = [];
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await collectPackages(fullPath)));
    else if (entry.isFile() && isSupported(entry.name)) found.push(fullPath);
  }
  return found;
}

function extractSongsFromPackage(bytes, sourcePackage) {
  const stfs = readStfs(bytes);
  const dtaName = stfs.names.find(name => name.endsWith("songs/songs.dta"));
  if (!dtaName) throw new Error("Missing songs/songs.dta");
  const dta = stfs.read(dtaName);
  const utf8 = /\(\s*encoding\s+'?utf8/.test(new TextDecoder("latin1").decode(dta));
  const entries = parseDta(new TextDecoder(utf8 ? "utf-8" : "latin1").decode(dta)).filter(Array.isArray);

  const songs = entries
    .map(entry => {
      const songNode = find(entry, "song");
      const base = String(find(songNode, "name")?.[1] ?? `songs/${entry[0]}/${entry[0]}`).toLowerCase();
      return {
        rawId: String(entry[0]),
        title: String(find(entry, "name")?.[1] ?? entry[0]),
        artist: String(find(entry, "artist")?.[1] ?? ""),
        album: String(find(entry, "album_name")?.[1] ?? ""),
        genre: String(find(entry, "genre")?.[1] ?? ""),
        year: Number(find(entry, "year_released")?.[1]) || null,
        base,
        pans: numbers(find(songNode, "pans")?.slice(1)).slice(0, 32),
        vols: numbers(find(songNode, "vols")?.slice(1)).slice(0, 32),
        crowd: numbers(find(songNode, "crowd_channels")?.slice(1) ?? find(entry, "crowd_channels")?.slice(1)).slice(0, 32),
      };
    })
    .filter(song => stfs.names.includes(`${song.base}.mid`));

  if (!songs.length) throw new Error("No playable songs with .mid charts found");

  let artwork = null;
  try {
    artwork = prepareArtwork(stfs, songs.map(s => s.base));
  } catch (err) {
    console.warn(`  ! Could not decode artwork in ${sourcePackage}: ${err.message}`);
  }

  const extracted = [];
  for (const song of songs) {
    const midiBytes = stfs.read(`${song.base}.mid`);
    const midi = parseMidi(midiBytes);
    const charts = chartsFromMidi(midi);
    const parts = Object.fromEntries(Object.entries(charts).map(([part, levels]) => [part, Object.keys(levels)]));
    if (!Object.keys(parts).length) continue;

    let audioBytes = null;
    try {
      const mogg = stfs.read(`${song.base}.mogg`);
      if (mogg) audioBytes = Buffer.from(oggFromMogg(mogg));
    } catch (err) {
      console.warn(`  ! Skipping audio for "${song.title}" (${err.message})`);
    }

    const docId = slugify(`${song.artist}-${song.title}`, slugify(song.rawId));
    extracted.push({
      docId,
      songId: slugify(song.rawId, docId),
      title: song.title.slice(0, 240),
      artist: song.artist.slice(0, 240),
      album: song.album.slice(0, 240),
      genre: song.genre.slice(0, 120),
      year: song.year && song.year >= 1900 && song.year <= 2100 ? Math.trunc(song.year) : null,
      bpm: Number.isFinite(midi.bpm) && midi.bpm > 0 ? midi.bpm : 120,
      length: Math.round(midi.length * 100) / 100,
      parts,
      pans: song.pans,
      vols: song.vols,
      crowd: song.crowd,
      sourcePackage: sourcePackage.slice(0, 240),
      midiBytes: Buffer.from(midiBytes),
      artwork,
      audioBytes,
    });
  }
  return extracted;
}

function createR2Client() {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = process.env.R2_BUCKET_NAME?.trim();
  const publicUrl = (process.env.R2_PUBLIC_URL || process.env.VITE_R2_PUBLIC_URL || "").trim().replace(/\/+$/, "");

  const missing = [
    ["R2_ACCOUNT_ID", accountId],
    ["R2_ACCESS_KEY_ID", accessKeyId],
    ["R2_SECRET_ACCESS_KEY", secretAccessKey],
    ["R2_BUCKET_NAME", bucket],
    ["R2_PUBLIC_URL", publicUrl],
  ].filter(([, v]) => !v).map(([k]) => k);

  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }

  const client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });

  return { client, bucket, publicUrl };
}

async function objectExists(client, bucket, key) {
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
}

async function uploadBuffer({ client, bucket, publicUrl }, key, body, contentType, skipExisting) {
  if (skipExisting && (await objectExists(client, bucket, key))) {
    console.log(`    = exists ${key}`);
    return `${publicUrl}/${key.split("/").map(encodeURIComponent).join("/")}`;
  }
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: "public, max-age=31536000, immutable",
    })
  );
  console.log(`    ↑ uploaded ${key} (${Math.round(body.length / 1024)} KiB)`);
  return `${publicUrl}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

function detectFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function createPreviewSnippet(audioBytes, durationSec) {
  const workDir = await mkdtemp(join(tmpdir(), "webfest-preview-"));
  const inPath = join(workDir, "input.ogg");
  const outOgg = join(workDir, "preview.ogg");
  const outMp3 = join(workDir, "preview.mp3");
  const startSec = Number.isFinite(durationSec) && durationSec > 16 ? Math.max(0, Math.round((durationSec / 2 - 5) * 10) / 10) : 0;
  const clipLen = 10;
  const fadeFilter = "afade=t=in:st=0:d=0.4,afade=t=out:st=8.8:d=1.2";

  try {
    await writeFile(inPath, audioBytes);
    try {
      execFileSync("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-ss", String(startSec),
        "-t", String(clipLen),
        "-i", inPath,
        "-ac", "2", "-ar", "44100",
        "-af", fadeFilter,
        "-c:a", "libvorbis", "-q:a", "2",
        outOgg,
      ]);
      const bytes = await readFile(outOgg);
      if (bytes.length > 0) return { bytes, ext: "ogg", contentType: "audio/ogg" };
    } catch {
      // Fallback to MP3 if libvorbis encoder is unavailable.
    }

    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-ss", String(startSec),
      "-t", String(clipLen),
      "-i", inPath,
      "-ac", "2", "-ar", "44100",
      "-af", fadeFilter,
      "-c:a", "libmp3lame", "-b:a", "96k",
      outMp3,
    ]);
    const mp3Bytes = await readFile(outMp3);
    if (mp3Bytes.length > 0) return { bytes: mp3Bytes, ext: "mp3", contentType: "audio/mpeg" };
    return null;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const folder = resolve(args.folder);
  const prefix = (process.env.R2_PREFIX || "songs").trim().replace(/^\/+|\/+$/g, "");
  const r2 = args.dryRun ? null : createR2Client();
  const basePublic = r2?.publicUrl || (process.env.R2_PUBLIC_URL || "https://YOUR_BUCKET.r2.dev").replace(/\/+$/, "");

  console.log(`Scanning ${folder}…`);
  const files = await collectPackages(folder);
  if (!files.length) {
    console.log("No .con or _rb3con files found.");
    return;
  }
  console.log(`Found ${files.length} package(s).${args.dryRun ? " [DRY RUN]" : ""}`);

  const hasFfmpeg = detectFfmpeg();
  if (!hasFfmpeg) {
    console.log("! ffmpeg not found — skipping 10s preview snippets (install ffmpeg for faster hover previews).");
  } else {
    console.log("✓ ffmpeg detected — generating 10s middle preview snippets.");
  }

  const usedIds = new Set();
  const manifest = [];
  let failed = 0;

  for (const filePath of files) {
    const fileName = filePath.split(/[\\/]/).pop();
    try {
      console.log(`\n• ${fileName}`);
      const bytes = new Uint8Array(await readFile(filePath));
      const songs = extractSongsFromPackage(bytes, fileName);

      for (const song of songs) {
        let docId = song.docId;
        let counter = 2;
        while (usedIds.has(docId)) {
          docId = `${song.docId.slice(0, 120)}-${counter++}`;
        }
        usedIds.add(docId);

        const midiKey = `${prefix}/${docId}/chart.mid`;
        const midiUrl = args.dryRun
          ? `${basePublic}/${midiKey}`
          : await uploadBuffer(r2, midiKey, song.midiBytes, "audio/midi", args.skipExisting);

        let coverArtUrl = "";
        if (song.artwork) {
          const artKey = `${prefix}/${docId}/cover.${song.artwork.ext}`;
          coverArtUrl = args.dryRun
            ? `${basePublic}/${artKey}`
            : await uploadBuffer(r2, artKey, song.artwork.bytes, song.artwork.contentType, args.skipExisting);
        }

        let audioUrl = "";
        let previewUrl = "";
        if (song.audioBytes) {
          const audioKey = `${prefix}/${docId}/audio.ogg`;
          audioUrl = args.dryRun
            ? `${basePublic}/${audioKey}`
            : await uploadBuffer(r2, audioKey, song.audioBytes, "audio/ogg", args.skipExisting);

          if (hasFfmpeg) {
            try {
              if (args.dryRun) {
                previewUrl = `${basePublic}/${prefix}/${docId}/preview.ogg`;
              } else {
                const snippet = await createPreviewSnippet(song.audioBytes, song.length);
                if (snippet) {
                  const previewKey = `${prefix}/${docId}/preview.${snippet.ext}`;
                  previewUrl = await uploadBuffer(r2, previewKey, snippet.bytes, snippet.contentType, args.skipExisting);
                }
              }
            } catch (previewErr) {
              console.warn(`  ! Could not generate preview for "${song.title}": ${previewErr.message}`);
            }
          }
        }

        manifest.push({
          id: docId,
          songId: song.songId,
          title: song.title,
          artist: song.artist,
          album: song.album,
          genre: song.genre,
          year: song.year,
          bpm: song.bpm,
          length: song.length,
          parts: song.parts,
          midiUrl,
          coverArtUrl,
          audioUrl,
          previewUrl,
          pans: song.pans,
          vols: song.vols,
          crowd: song.crowd,
          sourcePackage: song.sourcePackage,
        });
      }
    } catch (err) {
      failed++;
      console.error(`  ✗ Failed ${fileName}: ${err.message}`);
    }
  }

  const outPath = resolve(args.manifestOut);
  await writeFile(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`\nDone! Wrote ${manifest.length} song(s) to ${outPath}${failed ? ` (${failed} package(s) failed)` : ""}.`);
  console.log("Next step: Open WebFest → Settings → Database catalog → Sign in with Google → Choose manifest JSON…");
}

main().catch(err => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
