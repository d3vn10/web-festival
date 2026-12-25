// Reads Rock Band–style Xbox 360 song packages (STFS "CON"/"LIVE" files):
// songs.dta metadata, the MIDI chart and, when unencrypted, the multitrack mogg.
import { difficulties } from "./music.js";

const block = 0x1000;
const u24le = (bytes, at) => bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16;
const u24be = (bytes, at) => bytes[at] << 16 | bytes[at + 1] << 8 | bytes[at + 2];
const ascii = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, to));

export function readStfs(bytes) {
  if (!["CON ", "LIVE", "PIRS"].includes(ascii(bytes, 0, 4))) throw new Error("This file is not an Xbox 360 song package.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const firstHash = (view.getUint32(0x340) + 0xfff) & 0xfffff000;
  const sex = ~bytes[0x37b] & 1;
  const tableBlocks = view.getUint16(0x37c, true);
  const tableStart = u24le(bytes, 0x37e);

  // Data block number -> file offset, skipping the interleaved hash tables.
  function address(n) {
    let backing = (Math.floor((n + 0xaa) / 0xaa) << sex) + n;
    if (n >= 0xaa) backing += Math.floor((n + 0x70e4) / 0x70e4) << sex;
    if (n >= 0x70e4) backing += 1 << sex;
    return backing * block + firstHash;
  }
  function next(n) {
    let table = 0;
    if (n >= 0xaa) {
      table = Math.floor(n / 0xaa) * (sex ? 0xac : 0xab) + ((Math.floor(n / 0x70e4) + 1) << sex);
      if (n >= 0x70e4) table += 1 << sex;
    }
    return u24be(bytes, firstHash + table * block + (n % 0xaa) * 0x18 + 0x15);
  }
  function read(start, count, size, consecutive) {
    const out = new Uint8Array(size ?? count * block);
    for (let index = 0, n = start; index < count && index * block < out.length; index++) {
      const at = address(n);
      if (at + Math.min(block, out.length - index * block) > bytes.length) throw new Error("The song package is truncated.");
      out.set(bytes.subarray(at, at + Math.min(block, out.length - index * block)), index * block);
      n = consecutive ? n + 1 : next(n);
    }
    return out;
  }

  const table = read(tableStart, tableBlocks, undefined, tableBlocks === 1);
  const entries = [];
  for (let at = 0; at + 0x40 <= table.length; at += 0x40) {
    const flags = table[at + 0x28];
    if (!(flags & 0x3f)) break;
    entries.push({
      name: ascii(table, at, at + (flags & 0x3f)), directory: Boolean(flags & 0x80),
      consecutive: Boolean(flags & 0x40), blocks: u24le(table, at + 0x29), start: u24le(table, at + 0x2f),
      parent: (table[at + 0x32] << 8 | table[at + 0x33]), size: new DataView(table.buffer).getUint32(at + 0x34),
    });
  }
  const path = entry => {
    const parts = [entry.name];
    for (let parent = entry.parent, guard = 0; parent !== 0xffff && entries[parent] && guard < 64; parent = entries[parent].parent, guard++) {
      parts.unshift(entries[parent].name);
    }
    return parts.join("/").toLowerCase();
  };
  const files = new Map(entries.filter(entry => !entry.directory).map(entry => [path(entry), entry]));
  return {
    names: [...files.keys()],
    read: name => {
      const entry = files.get(name.toLowerCase());
      return entry && read(entry.start, entry.blocks, entry.size, entry.consecutive);
    },
  };
}

// songs.dta is a Lisp-like list file.
export function parseDta(text) {
  const stack = [[]];
  const pattern = /;[^\n]*|^#[^\n]*|"((?:[^"\\]|\\.)*)"|'([^']*)'|([(){}[\]])|([^\s(){}[\]"';]+)/gm;
  for (const [token, string, quoted, bracket, atom] of text.matchAll(pattern)) {
    if (token.startsWith(";") || token.startsWith("#")) continue;
    if (bracket) {
      if ("({[".includes(bracket)) stack.push([]);
      else if (stack.length > 1) { const list = stack.pop(); stack.at(-1).push(list); }
    } else if (string !== undefined || quoted !== undefined) {
      stack.at(-1).push(string?.replace(/\\(.)/g, "$1") ?? quoted);
    } else {
      stack.at(-1).push(/^-?\d+(\.\d+)?$/.test(atom) ? Number(atom) : atom);
    }
  }
  return stack[0];
}

const find = (list, key) => Array.isArray(list) ? list.find(item => Array.isArray(item) && item[0] === key) : undefined;
const numbers = value => (Array.isArray(value) ? value : [value]).flat(Infinity).filter(Number.isFinite);

export function parseMidi(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ascii(bytes, 0, 4) !== "MThd") throw new Error("The package chart is not a MIDI file.");
  const trackCount = view.getUint16(10);
  const division = view.getUint16(12);
  if (division & 0x8000) throw new Error("SMPTE-timed MIDI charts are not supported.");
  let at = 8 + view.getUint32(4);
  const tracks = [];
  const tempos = [];
  let lastTick = 0;
  for (let track = 0; track < trackCount && at + 8 <= bytes.length; track++) {
    if (ascii(bytes, at, at + 4) !== "MTrk") throw new Error("The package MIDI chart is damaged.");
    const end = at + 8 + view.getUint32(at + 4);
    at += 8;
    const varlen = () => { let value = 0, byte; do { byte = bytes[at++]; value = value * 128 + (byte & 0x7f); } while (byte & 0x80 && at < end); return value; };
    const current = { name: "", notes: [] };
    const activeNotes = new Map();
    let tick = 0, status = 0;
    while (at < end) {
      tick += varlen();
      let byte = bytes[at];
      if (byte >= 0x80) { at++; if (byte < 0xf0) status = byte; } else byte = status;
      if (byte === 0xff) {
        const type = bytes[at++];
        const length = varlen();
        if (type === 0x03) current.name = ascii(bytes, at, at + length);
        if (type === 0x51) tempos.push({ tick, perBeat: u24be(bytes, at) / 1e6 });
        at += length;
      } else if (byte === 0xf0 || byte === 0xf7) {
        at += varlen();
      } else {
        const kind = byte & 0xf0;
        const note = bytes[at];
        const velocity = bytes[at + 1];
        at += kind === 0xc0 || kind === 0xd0 ? 1 : 2;
        if (kind === 0x90 || kind === 0x80) {
          const key = (byte & 0x0f) * 128 + note;
          const active = activeNotes.get(key);
          if (active) active.endTick = tick;
          if (kind === 0x90 && velocity > 0) {
            const gem = { tick, note };
            current.notes.push(gem);
            activeNotes.set(key, gem);
          } else activeNotes.delete(key);
        }
      }
    }
    lastTick = Math.max(lastTick, tick);
    tracks.push(current);
    at = end;
  }
  tempos.sort((left, right) => left.tick - right.tick);
  if (!tempos.length || tempos[0].tick > 0) tempos.unshift({ tick: 0, perBeat: 0.5 });
  let seconds = 0;
  for (let index = 0; index < tempos.length; index++) {
    tempos[index].seconds = seconds;
    const following = tempos[index + 1];
    if (following) seconds += (following.tick - tempos[index].tick) / division * tempos[index].perBeat;
  }
  const time = tick => {
    let index = tempos.length - 1;
    while (tempos[index].tick > tick) index--;
    return tempos[index].seconds + (tick - tempos[index].tick) / division * tempos[index].perBeat;
  };
  return { tracks, time, division, length: time(lastTick), bpm: Math.round(6000 / tempos[0].perBeat) / 100 };
}

const parts = { lead: "PART GUITAR", bass: "PART BASS", drums: "PART DRUMS", keys: "PART KEYS" };
const lowestNote = { easy: 60, normal: 72, hard: 84, expert: 96 };

// Rock Band gems use five frets per difficulty; fold them onto WebFest's 3/4/5 lanes.
export function chartsFromMidi(midi) {
  const charts = {};
  for (const [instrument, trackName] of Object.entries(parts)) {
    const track = midi.tracks.find(candidate => candidate.name === trackName);
    if (!track) continue;
    for (const [difficulty, low] of Object.entries(lowestNote)) {
      const gems = track.notes.filter(({ note }) => note >= low && note <= low + 4);
      if (!gems.length) continue;
      const lanes = difficulties[difficulty].lanes;
      const fold = Math.max(...gems.map(({ note }) => note - low)) < lanes ? fret => fret : fret => Math.round(fret * (lanes - 1) / 4);
      const seen = new Set();
      const notes = [];
      for (const { tick, note, endTick } of gems) {
        const lane = fold(note - low);
        const key = `${tick}:${lane}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const time = midi.time(tick);
        const gem = { time, lane };
        if (instrument !== "drums" && endTick - tick >= midi.division / 4) {
          gem.duration = midi.time(endTick) - time;
        }
        notes.push(gem);
      }
      notes.sort((left, right) => left.time - right.time || left.lane - right.lane);
      (charts[instrument] ??= {})[difficulty] = notes;
    }
  }
  return charts;
}

function findArtwork(stfs, songBases = []) {
  for (const base of songBases) {
    const parts = base.split("/");
    const folder = parts.at(-2) || parts.at(-1);
    const stem = parts.at(-1);
    if (!folder) continue;
    const candidates = [
      `songs/${folder}/gen/${stem}_keep.png_xbox`,
      `songs/${folder}/gen/${folder}_keep.png_xbox`,
    ];
    for (const candidate of candidates) {
      if (stfs.names.includes(candidate)) return { name: candidate, format: "png_xbox" };
    }
  }
  const genXbox = stfs.names.find(name => /(?:^|\/)gen\/[^/]+_keep\.png_xbox$/i.test(name));
  if (genXbox) return { name: genXbox, format: "png_xbox" };
  const anyXbox = stfs.names.find(name => /_keep\.png_xbox$/i.test(name)) ??
    stfs.names.find(name => /\.png_xbox$/i.test(name));
  if (anyXbox) return { name: anyXbox, format: "png_xbox" };
  const imageNames = stfs.names.filter(name => /\.(?:png|jpe?g|webp)$/i.test(name) &&
    /(?:album|cover|art|thumbnail)/i.test(name.split("/").at(-1)));
  imageNames.sort((a, b) => {
    const rank = name => (/album[_-]?art/i.test(name) ? 0 : /cover/i.test(name) ? 1 : /album/i.test(name) ? 2 : 3) +
      (name.startsWith("gen/") ? 0 : 4);
    return rank(a) - rank(b);
  });
  return imageNames[0] ? { name: imageNames[0], format: "image" } : undefined;
}

const unpack565 = (color, out) => {
  const r = (color >> 11) & 0x1f;
  const g = (color >> 5) & 0x3f;
  const b = color & 0x1f;
  out[0] = (r << 3) | (r >> 2);
  out[1] = (g << 2) | (g >> 4);
  out[2] = (b << 3) | (b >> 2);
};

// Decodes Harmonix Xbox 360 .png_xbox textures (DXT1/BC1, DXT5/BC3, or RGBA) into RGBA pixels.
export function decodePngXbox(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 32) {
    throw new Error("Invalid .png_xbox texture data.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bpp = bytes[1];
  const encoding = view.getUint32(2, true);
  const width = view.getUint16(7, true);
  const height = view.getUint16(9, true);
  if (!width || !height || width > 4096 || height > 4096) {
    throw new Error(`Unsupported .png_xbox dimensions: ${width}x${height}`);
  }

  // Xbox 360 texture payload uses 16-bit big-endian byte-swapped words.
  const payload = bytes.slice(32);
  for (let i = 0; i + 1 < payload.length; i += 2) {
    const tmp = payload[i];
    payload[i] = payload[i + 1];
    payload[i + 1] = tmp;
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  const isDxt1 = encoding === 0x08 || (encoding === 0 && bpp === 4);
  const isDxt5 = encoding === 0x18 || (encoding === 0 && bpp === 8);
  const isRgba = encoding === 0x03 || bpp === 32;

  if (isDxt1 || isDxt5) {
    const blocksX = Math.max(1, Math.ceil(width / 4));
    const blocksY = Math.max(1, Math.ceil(height / 4));
    const blockSize = isDxt5 ? 16 : 8;
    const c0Rgb = [0, 0, 0];
    const c1Rgb = [0, 0, 0];
    const palette = new Uint8Array(16);
    const alphas = new Uint8Array(8);
    let offset = 0;

    for (let by = 0; by < blocksY; by++) {
      for (let bx = 0; bx < blocksX; bx++) {
        if (offset + blockSize > payload.length) {
          throw new Error("Truncated .png_xbox texture payload.");
        }
        let colorOffset = offset;
        let loAlpha = 0;
        let hiAlpha = 0;

        if (isDxt5) {
          const a0 = payload[offset];
          const a1 = payload[offset + 1];
          alphas[0] = a0;
          alphas[1] = a1;
          if (a0 > a1) {
            for (let i = 1; i <= 6; i++) alphas[i + 1] = Math.round(((7 - i) * a0 + i * a1) / 7);
          } else {
            for (let i = 1; i <= 4; i++) alphas[i + 1] = Math.round(((5 - i) * a0 + i * a1) / 5);
            alphas[6] = 0;
            alphas[7] = 255;
          }
          loAlpha = payload[offset + 2] | (payload[offset + 3] << 8) | (payload[offset + 4] << 16);
          hiAlpha = payload[offset + 5] | (payload[offset + 6] << 8) | (payload[offset + 7] << 16);
          colorOffset = offset + 8;
        }

        const c0 = payload[colorOffset] | (payload[colorOffset + 1] << 8);
        const c1 = payload[colorOffset + 2] | (payload[colorOffset + 3] << 8);
        unpack565(c0, c0Rgb);
        unpack565(c1, c1Rgb);

        palette[0] = c0Rgb[0]; palette[1] = c0Rgb[1]; palette[2] = c0Rgb[2]; palette[3] = 255;
        palette[4] = c1Rgb[0]; palette[5] = c1Rgb[1]; palette[6] = c1Rgb[2]; palette[7] = 255;

        if (isDxt5 || c0 > c1) {
          palette[8] = Math.round((2 * c0Rgb[0] + c1Rgb[0]) / 3);
          palette[9] = Math.round((2 * c0Rgb[1] + c1Rgb[1]) / 3);
          palette[10] = Math.round((2 * c0Rgb[2] + c1Rgb[2]) / 3);
          palette[11] = 255;
          palette[12] = Math.round((c0Rgb[0] + 2 * c1Rgb[0]) / 3);
          palette[13] = Math.round((c0Rgb[1] + 2 * c1Rgb[1]) / 3);
          palette[14] = Math.round((c0Rgb[2] + 2 * c1Rgb[2]) / 3);
          palette[15] = 255;
        } else {
          palette[8] = (c0Rgb[0] + c1Rgb[0]) >> 1;
          palette[9] = (c0Rgb[1] + c1Rgb[1]) >> 1;
          palette[10] = (c0Rgb[2] + c1Rgb[2]) >> 1;
          palette[11] = 255;
          palette[12] = 0; palette[13] = 0; palette[14] = 0; palette[15] = 0;
        }

        const colorIndices = payload[colorOffset + 4] |
          (payload[colorOffset + 5] << 8) |
          (payload[colorOffset + 6] << 16) |
          (payload[colorOffset + 7] << 24);

        for (let py = 0; py < 4; py++) {
          const y = by * 4 + py;
          if (y >= height) continue;
          for (let px = 0; px < 4; px++) {
            const x = bx * 4 + px;
            if (x >= width) continue;
            const p = py * 4 + px;
            const ci = ((colorIndices >>> (p * 2)) & 0x3) * 4;
            const dst = (y * width + x) * 4;
            rgba[dst] = palette[ci];
            rgba[dst + 1] = palette[ci + 1];
            rgba[dst + 2] = palette[ci + 2];
            rgba[dst + 3] = isDxt5
              ? alphas[p < 8 ? ((loAlpha >>> (p * 3)) & 0x7) : ((hiAlpha >>> ((p - 8) * 3)) & 0x7)]
              : palette[ci + 3];
          }
        }
        offset += blockSize;
      }
    }
  } else if (isRgba) {
    const needed = width * height * 4;
    if (payload.length < needed) throw new Error("Truncated RGBA .png_xbox texture payload.");
    rgba.set(payload.subarray(0, needed));
  } else {
    throw new Error(`Unsupported .png_xbox encoding: ${encoding} (${bpp} bpp)`);
  }

  return { width, height, encoding, bpp, rgba };
}

export function decodePngXboxToDataUrl(bytes) {
  const { width, height, rgba } = decodePngXbox(bytes);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable.");
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
  return canvas.toDataURL("image/png");
}

export const artUrlCache = new Map();
export const artPromiseCache = new Map();

export function detectImageMime(bytes) {
  if (bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "image/webp";
  }
  return "";
}

export function getCachedArtworkUrl(artId) {
  if (!artId) return undefined;
  return artUrlCache.get(artId);
}

export function cacheDecodedArtworkBytes(artId, bytes) {
  if (!artId || !(bytes instanceof Uint8Array)) return "";
  const existing = artUrlCache.get(artId);
  if (existing !== undefined) return existing;
  try {
    const mime = detectImageMime(bytes);
    const url = mime
      ? URL.createObjectURL(new Blob([bytes], { type: mime }))
      : decodePngXboxToDataUrl(bytes);
    artUrlCache.set(artId, url);
    return url;
  } catch {
    artUrlCache.set(artId, "");
    return "";
  }
}

export function loadDecodedArtwork(song) {
  const artId = song?.artId;
  if (!artId) return Promise.resolve("");
  const cached = artUrlCache.get(artId);
  if (cached !== undefined) return Promise.resolve(cached);
  const existing = artPromiseCache.get(artId);
  if (existing) return existing;
  const promise = fetch(`/api/library/art?id=${encodeURIComponent(artId)}`)
    .then(response => {
      if (!response.ok) throw new Error("Artwork unavailable.");
      return response.arrayBuffer();
    })
    .then(buffer => cacheDecodedArtworkBytes(artId, new Uint8Array(buffer)))
    .catch(() => {
      artUrlCache.set(artId, "");
      return "";
    })
    .finally(() => {
      artPromiseCache.delete(artId);
    });
  artPromiseCache.set(artId, promise);
  return promise;
}

const libraryHeaders = { "X-WebFest-Library": "1" };
const remotePackageUrls = new Map();
const remotePackageCache = new Map();

export function registerRemotePackageUrl(fileId, url) {
  if (fileId && url) remotePackageUrls.set(fileId, url);
}

export async function fetchRemotePackageBytes(url, fileId) {
  if (fileId && remotePackageCache.has(fileId)) return remotePackageCache.get(fileId);
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not download this song package.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (fileId) {
    remotePackageCache.set(fileId, bytes);
    if (remotePackageCache.size > 4) {
      const oldest = remotePackageCache.keys().next().value;
      remotePackageCache.delete(oldest);
    }
  }
  return bytes;
}

async function libraryRequest(action, body, binary = false) {
  const response = await fetch(`/api/library/${action}`, body === undefined ? { headers: libraryHeaders } : {
    method: "POST", headers: { ...libraryHeaders, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.json()).error || "The music library is unavailable.");
  return binary ? response.arrayBuffer() : response.json();
}

export function refreshMusicLibrary() {
  return libraryRequest("refresh", {}).catch(() => {});
}

const midiCache = new Map();

export async function fetchMidiChart(midiUrl) {
  if (!midiUrl) throw new Error("No MIDI chart URL provided.");
  if (midiCache.has(midiUrl)) return midiCache.get(midiUrl);
  const response = await fetch(midiUrl);
  if (!response.ok) throw new Error("Could not download the MIDI chart file.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const midi = parseMidi(bytes);
  const parsed = { charts: chartsFromMidi(midi), length: midi.length, bpm: midi.bpm };
  midiCache.set(midiUrl, parsed);
  if (midiCache.size > 16) {
    const oldest = midiCache.keys().next().value;
    midiCache.delete(oldest);
  }
  return parsed;
}

export async function fetchAndDecodeAudio(audioUrl, audio, mixMeta = {}) {
  if (!audioUrl) throw new Error("This song has no audio link yet. Add an audioUrl in Settings or import audio.");
  const response = await fetch(audioUrl);
  if (!response.ok) throw new Error("Could not download the song audio file.");
  const arrayBuffer = await response.arrayBuffer();
  const decoded = await audio.decodeAudioData(arrayBuffer);
  return downmix(audio, decoded, mixMeta);
}

export async function loadLibraryChart(entry, audio) {
  // Fast path: load extracted MIDI chart + audio directly from database URLs (no .con download).
  if (entry.midiUrl) {
    const [loaded, buffer] = await Promise.all([
      fetchMidiChart(entry.midiUrl),
      entry.audioUrl
        ? fetchAndDecodeAudio(entry.audioUrl, audio, {
            pans: entry.pans || [],
            vols: entry.vols || [],
            crowd: entry.crowd || [],
          })
        : Promise.resolve(null),
    ]);
    const notes = loaded.charts[entry.instrument]?.[entry.difficulty];
    if (!notes?.length) throw new Error("This chart is unavailable. Choose another instrument or difficulty.");
    if (!buffer) throw new Error("This song has no audio link configured yet.");
    return {
      origin: "song-library",
      docId: entry.docId || "",
      songId: entry.songId || entry.docId || "",
      title: entry.title,
      genre: entry.genre || "",
      bpm: loaded.bpm || entry.bpm || 120,
      instrument: entry.instrument,
      difficulty: entry.difficulty,
      notes,
      buffer,
      length: Math.max(buffer.duration, loaded.length, notes.at(-1).time + 1),
    };
  }

  // Legacy path: download and parse full .con package.
  const remoteUrl = entry.url || remotePackageUrls.get(entry.fileId);
  const packageBytes = remoteUrl
    ? await fetchRemotePackageBytes(remoteUrl, entry.fileId)
    : new Uint8Array(await libraryRequest(`package?id=${encodeURIComponent(entry.fileId)}`, undefined, true));
  const pack = readPackage(packageBytes);
  const song = pack.songs.find(song => song.id === entry.songId);
  if (!song) throw new Error("The song is missing from this package.");
  const loaded = pack.load(song);
  const notes = loaded.charts[entry.instrument]?.[entry.difficulty];
  if (!notes?.length) throw new Error("This chart is unavailable. Choose another instrument or difficulty.");
  const buffer = downmix(audio, await audio.decodeAudioData(oggFromMogg(loaded.mogg)), song);
  return { origin: "song-library", title: song.title, genre: song.genre || entry.genre || "", bpm: loaded.bpm, instrument: entry.instrument,
    difficulty: entry.difficulty, notes, buffer, length: Math.max(buffer.duration, loaded.length, notes.at(-1).time + 1) };
}

export function readPackage(bytes) {
  const stfs = readStfs(bytes);
  const dtaName = stfs.names.find(name => name.endsWith("songs/songs.dta"));
  if (!dtaName) throw new Error("The package has no songs/songs.dta.");
  const dta = stfs.read(dtaName);
  const utf8 = /\(\s*encoding\s+'?utf8/.test(new TextDecoder("latin1").decode(dta));
  const entries = parseDta(new TextDecoder(utf8 ? "utf-8" : "latin1").decode(dta)).filter(Array.isArray);
  const songs = entries.map(entry => {
    const song = find(entry, "song");
    const base = String(find(song, "name")?.[1] ?? `songs/${entry[0]}/${entry[0]}`).toLowerCase();
    return {
      id: String(entry[0]), title: String(find(entry, "name")?.[1] ?? entry[0]),
      artist: String(find(entry, "artist")?.[1] ?? ""), base,
      album: String(find(entry, "album_name")?.[1] ?? ""),
      genre: String(find(entry, "genre")?.[1] ?? ""),
      year: Number(find(entry, "year_released")?.[1]) || null,
      pans: numbers(find(song, "pans")?.slice(1)), vols: numbers(find(song, "vols")?.slice(1)),
      crowd: numbers(find(song, "crowd_channels")?.slice(1) ?? find(entry, "crowd_channels")?.slice(1)),
    };
  }).filter(song => stfs.names.includes(`${song.base}.mid`));
  if (!songs.length) throw new Error("The package has no playable song chart.");
  const artworkMatch = findArtwork(stfs, songs.map(song => song.base));
  const imageName = artworkMatch?.name;
  const imageType = artworkMatch?.format === "png_xbox"
    ? "application/octet-stream"
    : imageName?.toLowerCase().endsWith(".png") ? "image/png" :
      imageName?.toLowerCase().endsWith(".webp") ? "image/webp" : "image/jpeg";
  const artworkBytes = imageName ? stfs.read(imageName) : undefined;
  return {
    songs,
    artwork: artworkBytes?.length <= 16 * 1024 * 1024 ?
      (artworkBytes ? { name: imageName, type: imageType, format: artworkMatch.format, bytes: artworkBytes } : undefined) : undefined,
    load(song, { audio = true } = {}) {
      const midi = parseMidi(stfs.read(`${song.base}.mid`));
      return { charts: chartsFromMidi(midi), length: midi.length, bpm: midi.bpm,
        mogg: audio ? stfs.read(`${song.base}.mogg`) : undefined };
    },
  };
}

// Unencrypted moggs (version 0x0A) are an Ogg Vorbis stream after a small header.
export function oggFromMogg(mogg) {
  if (!mogg) throw new Error("The package has no audio. Choose an audio file or a YouTube link.");
  const view = new DataView(mogg.buffer, mogg.byteOffset, mogg.byteLength);
  const start = view.getUint32(4, true);
  if (view.getUint32(0, true) !== 0x0a || ascii(mogg, start, start + 4) !== "OggS") {
    throw new Error("The package audio is encrypted. Choose an audio file or a YouTube link.");
  }
  return mogg.slice(start).buffer;
}

// Mix the multitrack stems to stereo with the package pans and volumes; crowd stems stay silent.
export function downmix(audio, multitrack, song = {}) {
  const crowd = Array.isArray(song.crowd) ? song.crowd : [];
  const vols = Array.isArray(song.vols) ? song.vols : [];
  const pans = Array.isArray(song.pans) ? song.pans : [];
  if (multitrack.numberOfChannels <= 2 && !crowd.length && !vols.length && !pans.length) {
    return multitrack;
  }
  const out = audio.createBuffer(2, multitrack.length, multitrack.sampleRate);
  const left = out.getChannelData(0);
  const right = out.getChannelData(1);
  for (let channel = 0; channel < multitrack.numberOfChannels; channel++) {
    if (crowd.includes(channel)) continue;
    const gain = 10 ** ((vols[channel] ?? 0) / 20);
    const angle = ((pans[channel] ?? 0) + 1) * Math.PI / 4;
    const toLeft = gain * Math.cos(angle), toRight = gain * Math.sin(angle);
    const data = multitrack.getChannelData(channel);
    for (let index = 0; index < data.length; index++) {
      left[index] += data[index] * toLeft;
      right[index] += data[index] * toRight;
    }
  }
  let peak = 0;
  for (const data of [left, right]) for (let index = 0; index < data.length; index++) peak = Math.max(peak, Math.abs(data[index]));
  if (peak > 0.98) for (const data of [left, right]) for (let index = 0; index < data.length; index++) data[index] *= 0.98 / peak;
  return out;
}

export function youtubeId(text) {
  const value = text.trim();
  if (/^[\w-]{11}$/.test(value)) return value;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^(www|m|music)\./, "");
    const id = host === "youtu.be" ? url.pathname.slice(1)
      : host === "youtube.com" ? url.searchParams.get("v") ?? url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1]
      : undefined;
    return /^[\w-]{11}$/.test(id ?? "") ? id : undefined;
  } catch {
    return undefined;
  }
}

let youtubeApi;
export function loadYouTube() {
  youtubeApi ??= new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve(window.YT);
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { previous?.(); resolve(window.YT); };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.onerror = () => { youtubeApi = undefined; reject(new Error("YouTube could not load.")); };
    document.head.append(script);
  });
  return youtubeApi;
}
