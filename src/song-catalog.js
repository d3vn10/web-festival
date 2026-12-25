import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { db, handleFirestoreError, OperationType } from "./firebase.js";

export const SONGS_COLLECTION = "songs";
export const ADMINS_COLLECTION = "admins";
export const BOOTSTRAP_ADMIN_EMAIL = "devanferreira@gmail.com";

const ID_PATTERN = /^[a-zA-Z0-9_\-]+$/;
const URL_PATTERN = /^(https?:\/\/|\/)/;
const ALLOWED_PARTS = ["lead", "bass", "drums", "keys", "vocals"];
const ALLOWED_LEVELS = ["easy", "normal", "hard", "expert"];
const PART_ALIASES = {
  lead: "lead",
  guitar: "lead",
  pro_guitar: "lead",
  real_guitar: "lead",
  bass: "bass",
  pro_bass: "bass",
  real_bass: "bass",
  drums: "drums",
  drum: "drums",
  pro_drums: "drums",
  real_drums: "drums",
  keys: "keys",
  key: "keys",
  pro_keys: "keys",
  real_keys: "keys",
  vocals: "vocals",
  vocal: "vocals",
};

export const MAX_LIMITS = {
  id: 128,
  title: 240,
  artist: 240,
  album: 240,
  genre: 120,
  url: 1024,
  sourcePackage: 240,
  numberList: 32,
};

export function slugifySongId(value, fallback = "song") {
  const cleaned = String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_\-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_LIMITS.id);
  if (cleaned && ID_PATTERN.test(cleaned)) return cleaned;
  return fallback;
}

function clampString(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

function normalizeUrl(value) {
  const trimmed = clampString(value, MAX_LIMITS.url);
  if (!trimmed) return "";
  if (!URL_PATTERN.test(trimmed)) {
    throw new Error(`Invalid URL "${trimmed}". Must start with http://, https://, or /.`);
  }
  return trimmed;
}

function normalizeNumberList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map(Number)
    .filter(Number.isFinite)
    .slice(0, MAX_LIMITS.numberList);
}

function normalizeParts(parts) {
  const out = {};
  if (!parts || typeof parts !== "object") return out;
  for (const part of ALLOWED_PARTS) {
    const rawEntry = parts[part];
    const raw = Array.isArray(rawEntry) ? rawEntry : (Array.isArray(rawEntry?.levels) ? rawEntry.levels : null);
    if (!raw) continue;
    const valid = [...new Set(raw.map(item => String(item).toLowerCase()).filter(item => ALLOWED_LEVELS.includes(item)))];
    if (valid.length) out[part] = valid;
  }
  return out;
}

export function parseDifficultyRating(value) {
  if (value === null || value === undefined || value === false || value === "") return null;
  if (typeof value === "string") {
    const cleaned = value.trim().toLowerCase();
    if (!cleaned || cleaned === "n/a" || cleaned === "na" || cleaned === "none" || cleaned === "null") return null;
    const slashMatch = /^([1-5])(?:\s*\/\s*5)?$/.exec(cleaned);
    if (slashMatch) return Number(slashMatch[1]);
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 1 || num > 5) return null;
  return Math.round(num);
}

export function normalizeSongDifficulties(input, parts = null) {
  const out = {};
  const srcObj =
    (input && typeof input === "object" && !Array.isArray(input)
      ? (input.difficulties ?? input.difficulty ?? input.ratings ?? input.partDifficulties ?? input.instrumentDifficulties ?? input.tiers ?? input.ranks ?? input)
      : null) || {};

  const mapped = {};
  if (srcObj && typeof srcObj === "object" && !Array.isArray(srcObj)) {
    for (const [rawKey, rawVal] of Object.entries(srcObj)) {
      const canonical = PART_ALIASES[String(rawKey).toLowerCase().trim()];
      if (!canonical) continue;
      if (mapped[canonical] === undefined) {
        mapped[canonical] = parseDifficultyRating(rawVal);
      }
    }
  }

  // Fallback for top-level per-instrument fields like leadDifficulty, drumsDifficulty, etc.
  if (input && typeof input === "object") {
    const topAliases = [
      ["lead", ["leadDifficulty", "guitarDifficulty", "leadRating", "guitarRating"]],
      ["bass", ["bassDifficulty", "bassRating"]],
      ["drums", ["drumsDifficulty", "drumDifficulty", "drumsRating", "drumRating"]],
      ["vocals", ["vocalsDifficulty", "vocalDifficulty", "vocalsRating"]],
    ];
    for (const [canonical, keys] of topAliases) {
      if (mapped[canonical] === undefined) {
        for (const k of keys) {
          if (input[k] !== undefined) {
            mapped[canonical] = parseDifficultyRating(input[k]);
            break;
          }
        }
      }
    }
    // Nested parts[part].difficulty / rating
    if (input.parts && typeof input.parts === "object") {
      for (const [rawKey, rawPart] of Object.entries(input.parts)) {
        const canonical = PART_ALIASES[String(rawKey).toLowerCase().trim()];
        if (canonical && mapped[canonical] === undefined && rawPart && typeof rawPart === "object" && !Array.isArray(rawPart)) {
          const nestedVal = rawPart.difficulty ?? rawPart.rating ?? rawPart.tier ?? rawPart.rank;
          if (nestedVal !== undefined) mapped[canonical] = parseDifficultyRating(nestedVal);
        }
      }
    }
  }

  const activeParts = parts && typeof parts === "object" ? Object.keys(parts) : [];
  const candidateParts = activeParts.length ? activeParts : Object.keys(mapped);
  for (const part of candidateParts) {
    if (!ALLOWED_PARTS.includes(part)) continue;
    // Per spec: keys always shows N/A (null); unrated parts also store null.
    out[part] = part === "keys" ? null : (mapped[part] ?? null);
  }
  return out;
}

export function sanitizeSongInput(input) {
  const docId = slugifySongId(input.id || input.docId || input.songId || `${input.artist || ""}-${input.title || ""}`);
  const songId = slugifySongId(input.songId || docId, docId);
  const title = clampString(input.title, MAX_LIMITS.title);
  if (!title) throw new Error("Song title is required.");

  const midiUrl = normalizeUrl(input.midiUrl);
  if (!midiUrl) throw new Error("A valid MIDI chart URL is required.");

  const coverArtUrl = input.coverArtUrl ? normalizeUrl(input.coverArtUrl) : "";
  const audioUrl = input.audioUrl ? normalizeUrl(input.audioUrl) : "";
  const previewUrl = input.previewUrl ? normalizeUrl(input.previewUrl) : "";
  const parts = normalizeParts(input.parts);
  if (!Object.keys(parts).length) {
    throw new Error("At least one instrument part (lead, bass, drums, keys, or vocals) is required.");
  }
  const difficulties = normalizeSongDifficulties(input, parts);

  const bpmRaw = Number(input.bpm);
  const bpm = Number.isFinite(bpmRaw) && bpmRaw > 0 && bpmRaw <= 1000 ? Math.round(bpmRaw * 100) / 100 : 120;
  const lenRaw = Number(input.length);
  const length = Number.isFinite(lenRaw) && lenRaw >= 0 && lenRaw <= 7200 ? Math.round(lenRaw * 100) / 100 : 0;

  let year = null;
  if (input.year !== undefined && input.year !== null && input.year !== "") {
    const parsed = Math.trunc(Number(input.year));
    if (Number.isInteger(parsed) && parsed >= 1900 && parsed <= 2100) year = parsed;
  }

  const payload = {
    songId,
    title,
    artist: clampString(input.artist, MAX_LIMITS.artist),
    album: clampString(input.album, MAX_LIMITS.album),
    genre: clampString(input.genre, MAX_LIMITS.genre),
    year,
    bpm,
    length,
    parts,
    difficulties,
    midiUrl,
    coverArtUrl,
    audioUrl,
    previewUrl,
    pans: normalizeNumberList(input.pans),
    vols: normalizeNumberList(input.vols),
    crowd: normalizeNumberList(input.crowd),
    sourcePackage: clampString(input.sourcePackage, MAX_LIMITS.sourcePackage),
    visibility: "public",
  };

  return { docId, payload };
}

export async function checkIsAdmin(user) {
  if (!user || !user.emailVerified) return false;
  if (user.email === BOOTSTRAP_ADMIN_EMAIL) return true;
  try {
    const snap = await getDoc(doc(db, ADMINS_COLLECTION, user.uid));
    return snap.exists();
  } catch (error) {
    console.warn("Admin check failed:", error?.message || error);
    return false;
  }
}

export async function listCatalogSongs(maxResults = 2500) {
  const path = SONGS_COLLECTION;
  try {
    const q = query(
      collection(db, SONGS_COLLECTION),
      where("visibility", "==", "public"),
      limit(Math.min(Math.max(1, maxResults), 5000))
    );
    const snap = await getDocs(q);
    return snap.docs
      .map(item => ({ id: item.id, ...item.data() }))
      .sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function streamCatalogSongs({
  firstBatchSize = 40,
  batchSize = 160,
  maxResults = 2500,
  onBatch,
  signal,
} = {}) {
  const path = SONGS_COLLECTION;
  const cappedMax = Math.min(Math.max(1, maxResults), 5000);
  const all = [];
  let cursor = null;
  let isFirst = true;

  try {
    while (all.length < cappedMax) {
      if (signal?.aborted) return all;
      const take = Math.min(isFirst ? firstBatchSize : batchSize, cappedMax - all.length);
      const q = cursor
        ? query(
            collection(db, SONGS_COLLECTION),
            where("visibility", "==", "public"),
            orderBy(documentId()),
            startAfter(cursor),
            limit(take)
          )
        : query(
            collection(db, SONGS_COLLECTION),
            where("visibility", "==", "public"),
            orderBy(documentId()),
            limit(take)
          );
      const snap = await getDocs(q);
      if (signal?.aborted) return all;

      if (snap.empty) {
        if (onBatch) onBatch({ batch: [], all: [...all], done: true });
        break;
      }

      const batchDocs = snap.docs.map(item => ({ id: item.id, ...item.data() }));
      all.push(...batchDocs);
      cursor = snap.docs[snap.docs.length - 1];
      isFirst = false;

      const done = snap.docs.length < take || all.length >= cappedMax;
      if (onBatch) onBatch({ batch: batchDocs, all: [...all], done });
      if (done) break;

      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    return all;
  } catch (error) {
    if (isFirst && (error?.code === "failed-precondition" || /index/i.test(error?.message || ""))) {
      const fallback = await listCatalogSongs(cappedMax);
      if (!signal?.aborted && onBatch) {
        onBatch({ batch: fallback, all: fallback, done: true });
      }
      return fallback;
    }
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function upsertCatalogSong(input, user) {
  if (!user?.uid) throw new Error("Sign in as an admin to modify the song database.");
  const { docId, payload } = sanitizeSongInput(input);
  const path = `${SONGS_COLLECTION}/${docId}`;
  const ref = doc(db, SONGS_COLLECTION, docId);
  let op = OperationType.GET;
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      op = OperationType.UPDATE;
      await updateDoc(ref, {
        ...payload,
        updatedAt: serverTimestamp(),
      });
    } else {
      op = OperationType.CREATE;
      await setDoc(ref, {
        ...payload,
        ownerId: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return docId;
  } catch (error) {
    handleFirestoreError(error, op, path);
  }
}

export async function updateSongDifficulties(docId, rawDifficulties, parts = null) {
  if (!ID_PATTERN.test(docId || "")) throw new Error("Invalid song ID.");
  const difficulties = normalizeSongDifficulties(rawDifficulties, parts);
  const path = `${SONGS_COLLECTION}/${docId}`;
  try {
    await updateDoc(doc(db, SONGS_COLLECTION, docId), {
      difficulties,
      updatedAt: serverTimestamp(),
    });
    return difficulties;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCatalogSong(docId) {
  if (!ID_PATTERN.test(docId || "")) throw new Error("Invalid song ID.");
  const path = `${SONGS_COLLECTION}/${docId}`;
  try {
    await deleteDoc(doc(db, SONGS_COLLECTION, docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function importSongsManifest(entries, user, onProgress) {
  if (!Array.isArray(entries) || !entries.length) {
    throw new Error("The manifest JSON must be a non-empty array of songs.");
  }
  if (!user?.uid) throw new Error("Sign in as an admin before importing songs.");

  let existingIds = new Set();
  try {
    const existingSnap = await getDocs(
      query(collection(db, SONGS_COLLECTION), where("visibility", "==", "public"), limit(5000))
    );
    existingIds = new Set(existingSnap.docs.map(d => d.id));
  } catch {
    // Fall back to empty set; chunk fallback handles collisions cleanly.
  }

  let succeeded = 0;
  let failed = 0;
  let done = 0;
  const errors = [];
  const CHUNK_SIZE = 200;

  for (let start = 0; start < entries.length; start += CHUNK_SIZE) {
    const slice = entries.slice(start, start + CHUNK_SIZE);
    const prepared = [];

    for (let j = 0; j < slice.length; j++) {
      const entry = slice[j];
      try {
        prepared.push({ entry, ...sanitizeSongInput(entry) });
      } catch (error) {
        failed++;
        done++;
        errors.push(`${entry?.title || entry?.songId || `#${start + j + 1}`}: ${error.message}`);
      }
    }

    if (prepared.length) {
      try {
        const batch = writeBatch(db);
        const batchSeen = new Set();
        for (const item of prepared) {
          const ref = doc(db, SONGS_COLLECTION, item.docId);
          const alreadyExists = existingIds.has(item.docId) || batchSeen.has(item.docId);
          if (alreadyExists) {
            batch.update(ref, {
              ...item.payload,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(ref, {
              ...item.payload,
              ownerId: user.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          batchSeen.add(item.docId);
        }
        await batch.commit();
        for (const id of batchSeen) existingIds.add(id);
        succeeded += prepared.length;
        done += prepared.length;
      } catch {
        // Retry sequentially if a batch write hits a stale assumption or per-doc rule issue.
        for (const item of prepared) {
          try {
            await upsertCatalogSong(item.entry, user);
            existingIds.add(item.docId);
            succeeded++;
          } catch (error) {
            failed++;
            errors.push(`${item.entry?.title || item.entry?.songId || item.docId}: ${error.message}`);
          }
          done++;
          if (onProgress) onProgress({ done, total: entries.length, succeeded, failed });
        }
        continue;
      }
    }

    if (onProgress) onProgress({ done, total: entries.length, succeeded, failed });
  }

  return { succeeded, failed, total: entries.length, errors };
}
