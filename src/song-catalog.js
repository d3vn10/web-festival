import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { db, handleFirestoreError, OperationType } from "./firebase.js";

export const SONGS_COLLECTION = "songs";
export const ADMINS_COLLECTION = "admins";
export const BOOTSTRAP_ADMIN_EMAIL = "devanferreira@gmail.com";

const ID_PATTERN = /^[a-zA-Z0-9_\-]+$/;
const URL_PATTERN = /^(https?:\/\/|\/)/;
const ALLOWED_PARTS = ["lead", "bass", "drums", "keys", "vocals"];
const ALLOWED_LEVELS = ["easy", "normal", "hard", "expert"];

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
    const raw = parts[part];
    if (!Array.isArray(raw)) continue;
    const valid = [...new Set(raw.map(item => String(item).toLowerCase()).filter(item => ALLOWED_LEVELS.includes(item)))];
    if (valid.length) out[part] = valid;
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
  const path = `${ADMINS_COLLECTION}/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, ADMINS_COLLECTION, user.uid));
    return snap.exists();
  } catch (error) {
    console.warn("Admin check failed:", error?.message || error);
    return false;
  }
}

export async function listCatalogSongs(maxResults = 1000) {
  const path = SONGS_COLLECTION;
  try {
    const q = query(
      collection(db, SONGS_COLLECTION),
      where("visibility", "==", "public"),
      limit(Math.min(Math.max(1, maxResults), 2000))
    );
    const snap = await getDocs(q);
    return snap.docs
      .map(item => ({ id: item.id, ...item.data() }))
      .sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")));
  } catch (error) {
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

  let succeeded = 0;
  let failed = 0;
  const errors = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    try {
      await upsertCatalogSong(entry, user);
      succeeded++;
    } catch (error) {
      failed++;
      errors.push(`${entry?.title || entry?.songId || `#${i + 1}`}: ${error.message}`);
    }
    if (onProgress) onProgress({ done: i + 1, total: entries.length, succeeded, failed });
  }

  return { succeeded, failed, total: entries.length, errors };
}
