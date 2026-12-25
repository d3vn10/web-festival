import { onAuthStateChanged } from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { auth, db, handleFirestoreError, logOut, OperationType, signInWithGoogle } from "./firebase.js";

export const PROFILES_COLLECTION = "profiles";
export const TOP_SCORES_COLLECTION = "topScores";
export const ROOMS_COLLECTION = "rooms";
export const SONGS_COLLECTION = "songs";

const ID_PATTERN = /^[a-zA-Z0-9_\-]+$/;
const URL_PATTERN = /^(https?:\/\/|\/)/;
const PRESET_PATTERN = /^preset:[a-z0-9_\-]{1,32}$/;
const ROOM_CODE_PATTERN = /^[A-Z0-9]{6}$/;
const ALLOWED_PARTS = ["lead", "bass", "drums", "keys", "vocals"];
const ALLOWED_LEVELS = ["easy", "normal", "hard", "expert"];

export const AVATAR_PRESETS = [
  { id: "preset:lime-guitar", label: "Volt Pick", icon: "music_note", bg: "#1E2D0F", fg: "#B8F146", border: "#B8F146" },
  { id: "preset:cyan-synth", label: "Neon Synth", icon: "piano", bg: "#0E2930", fg: "#56D6E8", border: "#56D6E8" },
  { id: "preset:coral-drums", label: "Ember Kit", icon: "album", bg: "#321A14", fg: "#F26444", border: "#F26444" },
  { id: "preset:gold-star", label: "Star Headliner", icon: "star", bg: "#2F2A11", fg: "#E8D24A", border: "#E8D24A" },
  { id: "preset:violet-bass", label: "Sub Pulse", icon: "graphic_eq", bg: "#221A36", fg: "#9B82F3", border: "#9B82F3" },
  { id: "preset:ice-mic", label: "Front Mic", icon: "mic", bg: "#16262B", fg: "#86EFFF", border: "#86EFFF" },
  { id: "preset:bolt-pro", label: "Hyper Bolt", icon: "bolt", bg: "#252B14", fg: "#F7FFE0", border: "#B8F146" },
  { id: "preset:crown-ace", label: "Crown Ace", icon: "workspace_premium", bg: "#2E2212", fg: "#FFB84D", border: "#FFB84D" },
];

const esc = value => String(value ?? "").replace(/[&<>"']/g, ch =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

export function sanitizeDisplayName(value, fallback = "Player") {
  const cleaned = String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 32);
  return cleaned || fallback;
}

export function sanitizeAvatarUrl(value) {
  const trimmed = String(value ?? "").trim().slice(0, 512);
  if (!trimmed) return "";
  if (PRESET_PATTERN.test(trimmed) || URL_PATTERN.test(trimmed)) return trimmed;
  return "";
}

export function renderAvatarHtml(avatarUrl, displayName = "Player", sizeClass = "w-8 h-8") {
  const safeName = sanitizeDisplayName(displayName);
  const initial = (safeName[0] || "P").toUpperCase();
  const preset = AVATAR_PRESETS.find(item => item.id === avatarUrl);
  if (preset) {
    return `<span class="${sizeClass} shrink-0 rounded-full inline-flex items-center justify-center border" style="background:${preset.bg};color:${preset.fg};border-color:${preset.border};" aria-hidden="true">
      <span class="material-symbols-outlined text-[18px] leading-none">${preset.icon}</span>
    </span>`;
  }
  const safeUrl = sanitizeAvatarUrl(avatarUrl);
  if (safeUrl && URL_PATTERN.test(safeUrl)) {
    return `<img src="${esc(safeUrl)}" alt="${esc(safeName)}" class="${sizeClass} shrink-0 rounded-full object-cover border border-electric-cyan/50 bg-dark-surface-container" referrerpolicy="no-referrer" loading="lazy">`;
  }
  return `<span class="${sizeClass} shrink-0 rounded-full inline-flex items-center justify-center border border-acid-lime/60 bg-dark-surface-container text-acid-lime font-display font-bold text-sm" aria-hidden="true">${esc(initial)}</span>`;
}

export function chartKeyFor(instrument, difficulty) {
  return `${instrument}_${difficulty}`;
}

export function topScoreKeyFor(songId, instrument, difficulty) {
  return `${songId}__${instrument}__${difficulty}`;
}

function isMissingIndexError(error) {
  const msg = String(error?.message || error || "");
  return error?.code === "failed-precondition" || msg.includes("requires an index");
}

// ----- Shared Auth + Profile State -----
const state = {
  ready: false,
  user: null,
  profile: null,
};
const listeners = new Set();
let authStarted = false;

function emit() {
  const snapshot = getAccountState();
  for (const fn of listeners) {
    try { fn(snapshot); } catch { /* ignore subscriber error */ }
  }
}

export function getAccountState() {
  return {
    ready: state.ready,
    user: state.user,
    profile: state.profile,
  };
}

export function getEffectiveDisplayName(user = state.user, profile = state.profile) {
  return sanitizeDisplayName(
    profile?.displayName || user?.displayName || (user?.email ? user.email.split("@")[0] : "Player")
  );
}

export function getEffectiveAvatarUrl(user = state.user, profile = state.profile) {
  if (profile && typeof profile.avatarUrl === "string" && profile.avatarUrl) {
    return sanitizeAvatarUrl(profile.avatarUrl);
  }
  if (user?.photoURL && URL_PATTERN.test(user.photoURL)) {
    return sanitizeAvatarUrl(user.photoURL);
  }
  return AVATAR_PRESETS[0].id;
}

export function ensureAuthListener() {
  if (authStarted) return;
  authStarted = true;
  onAuthStateChanged(auth, async user => {
    state.user = user || null;
    state.profile = null;
    state.ready = true;
    emit();
    if (!user) return;
    try {
      const profile = await loadUserProfile(user.uid);
      if (state.user?.uid === user.uid) {
        state.profile = profile || {
          userId: user.uid,
          displayName: getEffectiveDisplayName(user, null),
          avatarUrl: getEffectiveAvatarUrl(user, null),
          exists: false,
        };
        emit();
      }
    } catch (err) {
      console.warn("Could not load player profile:", err?.message || err);
    }
  });
}

export function subscribeAccount(fn) {
  ensureAuthListener();
  listeners.add(fn);
  fn(getAccountState());
  return () => listeners.delete(fn);
}

export { signInWithGoogle, logOut };

export async function loadUserProfile(userId) {
  if (!ID_PATTERN.test(userId || "")) return null;
  const path = `${PROFILES_COLLECTION}/${userId}`;
  try {
    const snap = await getDoc(doc(db, PROFILES_COLLECTION, userId));
    if (!snap.exists()) return null;
    return { ...snap.data(), exists: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveUserProfile(user, { displayName, avatarUrl }) {
  if (!user?.uid) throw new Error("Sign in with Google to update your profile.");
  const cleanName = sanitizeDisplayName(displayName, "");
  if (!cleanName) throw new Error("Display name is required.");
  const rawAvatar = String(avatarUrl ?? "").trim();
  const cleanAvatar = rawAvatar ? sanitizeAvatarUrl(rawAvatar) : "";
  if (rawAvatar && !cleanAvatar) {
    throw new Error("Avatar must be a preset choice or a valid http(s):// URL.");
  }

  const path = `${PROFILES_COLLECTION}/${user.uid}`;
  const ref = doc(db, PROFILES_COLLECTION, user.uid);
  let op = OperationType.GET;
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      op = OperationType.UPDATE;
      await updateDoc(ref, {
        displayName: cleanName,
        avatarUrl: cleanAvatar,
        updatedAt: serverTimestamp(),
      });
    } else {
      op = OperationType.CREATE;
      await setDoc(ref, {
        userId: user.uid,
        displayName: cleanName,
        avatarUrl: cleanAvatar,
        visibility: "public",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, op, path);
  }

  state.profile = {
    userId: user.uid,
    displayName: cleanName,
    avatarUrl: cleanAvatar,
    visibility: "public",
    exists: true,
  };
  emit();

  // Best-effort sync of display name & avatar on the user's current #1 topScores docs
  try {
    const held = await fetchUserTopScores(user.uid, 50);
    if (held.length) {
      const batch = writeBatch(db);
      for (const item of held) {
        batch.update(doc(db, TOP_SCORES_COLLECTION, item.id), {
          displayName: cleanName,
          avatarUrl: cleanAvatar,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (err) {
    console.warn("Could not sync profile onto #1 top scores:", err?.message || err);
  }

  return state.profile;
}

// ----- Scores & Leaderboards -----
export async function submitScore(raw) {
  const user = state.user;
  if (!user?.uid) return { saved: false, reason: "signed_out" };
  if (!user.emailVerified) return { saved: false, reason: "unverified" };

  const songId = String(raw.songId || "").trim();
  const instrument = String(raw.instrument || "").toLowerCase();
  const difficulty = String(raw.difficulty || "").toLowerCase();
  if (!songId || !ID_PATTERN.test(songId)) return { saved: false, reason: "no_db_song" };
  if (!ALLOWED_PARTS.includes(instrument) || !ALLOWED_LEVELS.includes(difficulty)) {
    return { saved: false, reason: "invalid_chart" };
  }

  const score = Math.max(0, Math.min(10000000, Math.round(Number(raw.score) || 0)));
  const totalNotes = Math.max(0, Math.min(100000, Math.round(Number(raw.totalNotes) || 0)));
  const hits = Math.max(0, Math.min(totalNotes, Math.round(Number(raw.hits) || 0)));
  const perfect = Math.max(0, Math.min(hits, Math.round(Number(raw.perfect) || 0)));
  const bestStreak = Math.max(0, Math.min(100000, Math.round(Number(raw.bestStreak) || 0)));
  const accuracy = totalNotes > 0 ? Math.max(0, Math.min(1, hits / totalNotes)) : 0;
  const songTitle = String(raw.songTitle || songId).trim().slice(0, 240) || songId;

  const displayName = getEffectiveDisplayName(user, state.profile);
  const avatarUrl = getEffectiveAvatarUrl(user, state.profile);
  const chartKey = chartKeyFor(instrument, difficulty);
  const scoreKey = topScoreKeyFor(songId, instrument, difficulty);

  const entryRef = doc(db, SONGS_COLLECTION, songId, "leaderboards", chartKey, "entries", user.uid);
  const topRef = doc(db, TOP_SCORES_COLLECTION, scoreKey);
  const entryPath = entryRef.path;

  let existingEntry = null;
  let existingTop = null;
  try {
    const [entrySnap, topSnap] = await Promise.all([getDoc(entryRef), getDoc(topRef)]);
    if (entrySnap.exists()) existingEntry = entrySnap.data();
    if (topSnap.exists()) existingTop = topSnap.data();
  } catch (error) {
    // Song might not exist in catalog or network issue
    console.warn("Score lookup failed:", error?.message || error);
    return { saved: false, reason: "lookup_failed" };
  }

  const isBetterThanExisting = !existingEntry ||
    score > existingEntry.score ||
    (score === existingEntry.score && accuracy > existingEntry.accuracy) ||
    (score === existingEntry.score && accuracy === existingEntry.accuracy && bestStreak > existingEntry.bestStreak);

  if (!isBetterThanExisting) {
    return {
      saved: false,
      reason: "not_better",
      score,
      previousBest: existingEntry.score,
      isNewTopScore: false,
    };
  }

  const claimsTopScore = !existingTop || score > existingTop.score;
  const batch = writeBatch(db);

  if (!existingEntry) {
    batch.set(entryRef, {
      userId: user.uid,
      songId,
      songTitle,
      instrument,
      difficulty,
      displayName,
      avatarUrl,
      score,
      accuracy,
      bestStreak,
      hits,
      perfect,
      totalNotes,
      visibility: "public",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } else {
    const updatePayload = {
      displayName,
      avatarUrl,
      songTitle,
      hits,
      perfect,
      totalNotes,
      updatedAt: serverTimestamp(),
    };
    if (score > existingEntry.score) {
      updatePayload.score = score;
      updatePayload.accuracy = accuracy;
      updatePayload.bestStreak = bestStreak;
    } else if (accuracy > existingEntry.accuracy) {
      updatePayload.accuracy = accuracy;
      updatePayload.bestStreak = bestStreak;
    } else {
      updatePayload.bestStreak = bestStreak;
    }
    batch.update(entryRef, updatePayload);
  }

  if (claimsTopScore) {
    if (!existingTop) {
      batch.set(topRef, {
        songId,
        songTitle,
        instrument,
        difficulty,
        holderId: user.uid,
        displayName,
        avatarUrl,
        score,
        accuracy,
        bestStreak,
        visibility: "public",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.update(topRef, {
        holderId: user.uid,
        displayName,
        avatarUrl,
        songTitle,
        score,
        accuracy,
        bestStreak,
        updatedAt: serverTimestamp(),
      });
    }
  }

  try {
    await batch.commit();
    return {
      saved: true,
      isNewBest: true,
      isNewTopScore: claimsTopScore,
      score,
      previousBest: existingEntry?.score ?? null,
    };
  } catch (error) {
    // Retry entry-only write if topScore raced with another player beating it
    if (claimsTopScore) {
      try {
        if (!existingEntry) {
          await setDoc(entryRef, {
            userId: user.uid,
            songId,
            songTitle,
            instrument,
            difficulty,
            displayName,
            avatarUrl,
            score,
            accuracy,
            bestStreak,
            hits,
            perfect,
            totalNotes,
            visibility: "public",
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          await updateDoc(entryRef, {
            displayName,
            avatarUrl,
            songTitle,
            score,
            accuracy,
            bestStreak,
            hits,
            perfect,
            totalNotes,
            updatedAt: serverTimestamp(),
          });
        }
        return { saved: true, isNewBest: true, isNewTopScore: false, score, previousBest: existingEntry?.score ?? null };
      } catch (retryErr) {
        handleFirestoreError(retryErr, existingEntry ? OperationType.UPDATE : OperationType.CREATE, entryPath);
      }
    }
    handleFirestoreError(error, existingEntry ? OperationType.UPDATE : OperationType.CREATE, entryPath);
  }
}

export async function fetchLeaderboard({ songId, instrument, difficulty, userId = null }) {
  if (!ID_PATTERN.test(songId || "")) {
    return { entries: [], userEntry: null, userRank: null, inTop100: false, pointsBehind100: null, pointsBehind1: null };
  }
  const chartKey = chartKeyFor(instrument, difficulty);
  const entriesCol = collection(db, SONGS_COLLECTION, songId, "leaderboards", chartKey, "entries");
  const path = `${SONGS_COLLECTION}/${songId}/leaderboards/${chartKey}/entries`;

  let entries = [];
  let fallbackAll = null;

  try {
    const topQuery = query(
      entriesCol,
      where("visibility", "==", "public"),
      orderBy("score", "desc"),
      limit(100)
    );
    const snap = await getDocs(topQuery);
    entries = snap.docs.map(item => ({ id: item.id, ...item.data() }));
  } catch (error) {
    if (!isMissingIndexError(error)) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
    // Fallback without composite index: fetch bounded set and sort client-side.
    try {
      const simpleSnap = await getDocs(query(entriesCol, where("visibility", "==", "public"), limit(500)));
      fallbackAll = simpleSnap.docs
        .map(item => ({ id: item.id, ...item.data() }))
        .sort((a, b) => (b.score - a.score) || ((b.accuracy || 0) - (a.accuracy || 0)) || ((b.bestStreak || 0) - (a.bestStreak || 0)));
      entries = fallbackAll.slice(0, 100);
    } catch (fallbackErr) {
      handleFirestoreError(fallbackErr, OperationType.LIST, path);
    }
  }

  let userEntry = null;
  let userRank = null;
  let inTop100 = false;

  if (userId && ID_PATTERN.test(userId)) {
    const idx = entries.findIndex(item => item.userId === userId || item.id === userId);
    if (idx >= 0) {
      userEntry = entries[idx];
      userRank = idx + 1;
      inTop100 = true;
    } else {
      try {
        const mySnap = await getDoc(doc(entriesCol, userId));
        if (mySnap.exists()) {
          userEntry = { id: mySnap.id, ...mySnap.data() };
          if (fallbackAll) {
            const fullIdx = fallbackAll.findIndex(item => item.userId === userId || item.id === userId);
            userRank = fullIdx >= 0 ? fullIdx + 1 : fallbackAll.filter(x => x.score > userEntry.score).length + 1;
          } else {
            try {
              const higherQ = query(
                entriesCol,
                where("visibility", "==", "public"),
                where("score", ">", userEntry.score)
              );
              const countSnap = await getCountFromServer(higherQ);
              userRank = countSnap.data().count + 1;
            } catch {
              userRank = entries.length >= 100 ? 101 : entries.length + 1;
            }
          }
        }
      } catch (err) {
        console.warn("Could not fetch user rank:", err?.message || err);
      }
    }
  }

  const score100 = entries.length >= 100 ? entries[99].score : null;
  const score1 = entries.length > 0 ? entries[0].score : null;
  const pointsBehind100 = userEntry && !inTop100 && score100 !== null ? Math.max(0, score100 - userEntry.score + 1) : null;
  const pointsBehind1 = userEntry && userRank && userRank > 1 && score1 !== null ? Math.max(0, score1 - userEntry.score + 1) : null;

  return { entries, userEntry, userRank, inTop100, pointsBehind100, pointsBehind1 };
}

export async function fetchUserTopScores(userId, maxResults = 100) {
  if (!ID_PATTERN.test(userId || "")) return [];
  const col = collection(db, TOP_SCORES_COLLECTION);
  try {
    const q = query(
      col,
      where("visibility", "==", "public"),
      where("holderId", "==", userId),
      limit(Math.min(Math.max(1, maxResults), 200))
    );
    const snap = await getDocs(q);
    return snap.docs
      .map(item => ({ id: item.id, ...item.data() }))
      .sort((a, b) => (b.score || 0) - (a.score || 0));
  } catch (error) {
    if (!isMissingIndexError(error)) {
      handleFirestoreError(error, OperationType.LIST, TOP_SCORES_COLLECTION);
    }
    try {
      const snap = await getDocs(query(col, where("visibility", "==", "public"), limit(500)));
      return snap.docs
        .map(item => ({ id: item.id, ...item.data() }))
        .filter(item => item.holderId === userId)
        .sort((a, b) => (b.score || 0) - (a.score || 0))
        .slice(0, maxResults);
    } catch (fallbackErr) {
      handleFirestoreError(fallbackErr, OperationType.LIST, TOP_SCORES_COLLECTION);
    }
  }
}

// ----- Multiplayer Rooms & Suggestions (Pure Firestore Sync) -----
export const ROOM_TRANSITION_MS = 30000;
const ROUND_START_BUFFER_MS = 4500;

function generateRoomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, b => alphabet[b % alphabet.length]).join("");
}

function generateShortId(prefix = "id") {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${Date.now()}_${hex}`.slice(0, 128);
}

function clampInt(val, min, max, fallback = 0) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizePart(val, fallback = "lead") {
  const clean = String(val || "").toLowerCase().trim();
  return ALLOWED_PARTS.includes(clean) ? clean : fallback;
}

function sanitizeLevel(val, fallback = "normal") {
  const clean = String(val || "").toLowerCase().trim();
  return ALLOWED_LEVELS.includes(clean) ? clean : fallback;
}

function buildRoomPlayerEntry(user, profile, existing = {}, overrides = {}) {
  const name = sanitizeDisplayName(overrides.name ?? existing.name ?? getEffectiveDisplayName(user, profile));
  const avatarUrl = sanitizeAvatarUrl(overrides.avatarUrl ?? existing.avatarUrl ?? getEffectiveAvatarUrl(user, profile));
  const ready = Boolean(overrides.ready ?? existing.ready ?? false);
  const readySeq = clampInt(overrides.readySeq ?? existing.readySeq ?? 0, 0, 1000000, 0);
  const instrument = sanitizePart(overrides.instrument ?? existing.instrument, "lead");
  const difficulty = sanitizeLevel(overrides.difficulty ?? existing.difficulty, "normal");
  const score = clampInt(overrides.score ?? existing.score ?? 0, 0, 10000000, 0);
  const accRaw = Number(overrides.accuracy ?? existing.accuracy ?? 1);
  const accuracy = Number.isFinite(accRaw) ? Math.max(0, Math.min(1, accRaw)) : 1;
  const streak = clampInt(overrides.streak ?? existing.streak ?? 0, 0, 100000, 0);
  const bestStreak = clampInt(overrides.bestStreak ?? existing.bestStreak ?? 0, 0, 100000, 0);
  const finished = Boolean(overrides.finished ?? existing.finished ?? false);
  const rawRound = String(overrides.scoreRoundId ?? existing.scoreRoundId ?? "").trim().slice(0, 128);
  const scoreRoundId = rawRound && ID_PATTERN.test(rawRound) ? rawRound : "";

  return {
    name,
    avatarUrl,
    ready,
    readySeq,
    instrument,
    difficulty,
    score,
    accuracy,
    streak,
    bestStreak,
    finished,
    scoreRoundId,
  };
}

export function isPlayerReadyForPhase(player, room) {
  if (!player || !room) return false;
  return Boolean(player.ready) && Number(player.readySeq || 0) === Number(room.phaseSeq || 1);
}

// Singleton active room session shared across header lobby, home catalog, and gameplay.
const roomSession = {
  code: "",
  room: null,
  suggestions: [],
  clockOffsetMs: 0,
  error: "",
};
const roomSessionListeners = new Set();
let activeRoomUnsub = null;
let activeSuggestionsUnsub = null;
let lastSyncWriteSentAt = 0;

function emitRoomSession() {
  const snap = getActiveRoomState();
  for (const fn of roomSessionListeners) {
    try { fn(snap); } catch { /* ignore subscriber error */ }
  }
}

export function getActiveRoomState() {
  return {
    code: roomSession.code,
    room: roomSession.room,
    suggestions: roomSession.suggestions,
    clockOffsetMs: roomSession.clockOffsetMs,
    error: roomSession.error,
  };
}

export function getRoomServerNow() {
  return Date.now() + (roomSession.clockOffsetMs || 0);
}

export function subscribeActiveRoom(fn) {
  roomSessionListeners.add(fn);
  fn(getActiveRoomState());
  return () => roomSessionListeners.delete(fn);
}

export function leaveRoomSession() {
  if (activeRoomUnsub) {
    activeRoomUnsub();
    activeRoomUnsub = null;
  }
  if (activeSuggestionsUnsub) {
    activeSuggestionsUnsub();
    activeSuggestionsUnsub = null;
  }
  roomSession.code = "";
  roomSession.room = null;
  roomSession.suggestions = [];
  roomSession.error = "";
  emitRoomSession();
}

export function enterRoomSession(code) {
  const cleanCode = String(code || "").trim().toUpperCase();
  if (!ROOM_CODE_PATTERN.test(cleanCode)) return;
  if (roomSession.code === cleanCode && activeRoomUnsub) return;

  leaveRoomSession();
  roomSession.code = cleanCode;
  roomSession.error = "";
  emitRoomSession();

  const roomRef = doc(db, ROOMS_COLLECTION, cleanCode);
  activeRoomUnsub = onSnapshot(
    roomRef,
    snap => {
      if (roomSession.code !== cleanCode) return;
      if (!snap.exists()) {
        leaveRoomSession();
        roomSession.error = "This room has been closed.";
        emitRoomSession();
        return;
      }
      const data = snap.data();
      if (!snap.metadata.hasPendingWrites && data?.updatedAt?.toMillis && lastSyncWriteSentAt > 0) {
        const rttMid = (lastSyncWriteSentAt + Date.now()) / 2;
        if (Date.now() - lastSyncWriteSentAt < 10000) {
          roomSession.clockOffsetMs = data.updatedAt.toMillis() - rttMid;
        }
        lastSyncWriteSentAt = 0;
      }
      roomSession.room = data;
      roomSession.error = "";
      emitRoomSession();
    },
    err => {
      if (roomSession.code !== cleanCode) return;
      roomSession.error = err?.message || "Lost connection to room.";
      emitRoomSession();
    }
  );

  const suggestionsCol = collection(db, ROOMS_COLLECTION, cleanCode, "suggestions");
  activeSuggestionsUnsub = onSnapshot(
    query(suggestionsCol, limit(100)),
    snap => {
      if (roomSession.code !== cleanCode) return;
      const items = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      const rankStatus = s => (s === "playing" ? 0 : s === "queued" ? 1 : 2);
      items.sort((a, b) => {
        const sr = rankStatus(a.status) - rankStatus(b.status);
        if (sr !== 0) return sr;
        const votesA = Array.isArray(a.upvoterIds) ? a.upvoterIds.length : 0;
        const votesB = Array.isArray(b.upvoterIds) ? b.upvoterIds.length : 0;
        if (a.status === "queued" && votesB !== votesA) return votesB - votesA;
        return (Number(a.order) || 0) - (Number(b.order) || 0);
      });
      roomSession.suggestions = items;
      emitRoomSession();
    },
    err => {
      console.warn("Room suggestions listener error:", err?.message || err);
    }
  );
}

// Clear room session cleanly if the user logs out.
subscribeAccount(({ user }) => {
  if (!user && roomSession.code) {
    leaveRoomSession();
  }
});

export async function createRoom(user, profile) {
  if (!user?.uid) throw new Error("Sign in with Google to create a room.");

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateRoomCode();
    const ref = doc(db, ROOMS_COLLECTION, code);
    const existing = await getDoc(ref);
    if (existing.exists()) continue;
    try {
      lastSyncWriteSentAt = Date.now();
      await setDoc(ref, {
        code,
        hostId: user.uid,
        status: "waiting",
        phaseSeq: 1,
        memberIds: [user.uid],
        players: {
          [user.uid]: buildRoomPlayerEntry(user, profile, {}, { ready: false, readySeq: 0 }),
        },
        selectedSongId: "",
        selectedSongTitle: "",
        selectedSongArtist: "",
        selectedSongCoverUrl: "",
        selectedInstrument: "lead",
        selectedDifficulty: "normal",
        roundId: "",
        roundStartAt: 0,
        transitionDeadline: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      enterRoomSession(code);
      return code;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `${ROOMS_COLLECTION}/${code}`);
    }
  }
  throw new Error("Could not generate an available room code. Please try again.");
}

export async function joinRoom(rawCode, user, profile) {
  if (!user?.uid) throw new Error("Sign in with Google to join a room.");
  const code = String(rawCode || "").trim().toUpperCase();
  if (!ROOM_CODE_PATTERN.test(code)) throw new Error("Enter a 6-character room code.");

  const ref = doc(db, ROOMS_COLLECTION, code);
  const path = `${ROOMS_COLLECTION}/${code}`;
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
  if (!snap.exists()) throw new Error(`Room "${code}" was not found.`);
  const data = snap.data();
  const memberIds = Array.isArray(data.memberIds) ? data.memberIds : [];
  if (memberIds.includes(user.uid)) {
    enterRoomSession(code);
    return code;
  }
  if (data.status === "playing") throw new Error("That room is currently playing a song. Join when the track finishes.");
  if (memberIds.length >= 4) throw new Error("That room is full (4/4 players).");

  try {
    lastSyncWriteSentAt = Date.now();
    await updateDoc(ref, {
      memberIds: [...memberIds, user.uid],
      [`players.${user.uid}`]: buildRoomPlayerEntry(user, profile, {}, {
        ready: false,
        readySeq: 0,
        instrument: data.selectedInstrument || "lead",
        difficulty: data.selectedDifficulty || "normal",
      }),
      updatedAt: serverTimestamp(),
    });
    enterRoomSession(code);
    return code;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function setRoomReady(code, user, profile, ready, overrides = {}) {
  if (!user?.uid || !ROOM_CODE_PATTERN.test(code || "")) return;
  const ref = doc(db, ROOMS_COLLECTION, code);
  const room = roomSession.code === code && roomSession.room
    ? roomSession.room
    : (await getDoc(ref)).data();
  if (!room) return;
  const phaseSeq = Number(room.phaseSeq || 1);
  const existing = room.players?.[user.uid] || {};
  const entry = buildRoomPlayerEntry(user, profile, existing, {
    ...overrides,
    ready: Boolean(ready),
    readySeq: ready ? phaseSeq : 0,
  });
  try {
    lastSyncWriteSentAt = Date.now();
    await updateDoc(ref, {
      [`players.${user.uid}`]: entry,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${ROOMS_COLLECTION}/${code}`);
  }
}

export async function setRoomMemberPart(code, user, profile, { instrument, difficulty }) {
  if (!user?.uid || !ROOM_CODE_PATTERN.test(code || "")) return;
  const ref = doc(db, ROOMS_COLLECTION, code);
  const room = roomSession.code === code ? roomSession.room : null;
  const existing = room?.players?.[user.uid] || {};
  const entry = buildRoomPlayerEntry(user, profile, existing, {
    instrument: instrument ?? existing.instrument,
    difficulty: difficulty ?? existing.difficulty,
  });
  try {
    await updateDoc(ref, {
      [`players.${user.uid}`]: entry,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${ROOMS_COLLECTION}/${code}`);
  }
}

export async function updateRoomLiveStats(code, user, profile, stats) {
  if (!user?.uid || !ROOM_CODE_PATTERN.test(code || "")) return;
  const room = roomSession.code === code ? roomSession.room : null;
  if (!room || !Array.isArray(room.memberIds) || !room.memberIds.includes(user.uid)) return;
  const existing = room.players?.[user.uid] || {};
  const entry = buildRoomPlayerEntry(user, profile, existing, {
    instrument: stats.instrument ?? existing.instrument,
    difficulty: stats.difficulty ?? existing.difficulty,
    score: stats.score,
    accuracy: stats.accuracy,
    streak: stats.streak,
    bestStreak: stats.bestStreak,
    finished: Boolean(stats.finished),
    scoreRoundId: stats.roundId || room.roundId || "",
  });
  try {
    await updateDoc(doc(db, ROOMS_COLLECTION, code), {
      [`players.${user.uid}`]: entry,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Ignore benign phase-change conflicts when round transitions concurrently.
  }
}

export async function suggestRoomSong(code, user, profile, track, { instrument = "lead", difficulty = "normal" } = {}) {
  if (!user?.uid) throw new Error("Sign in with Google to suggest a song.");
  if (!ROOM_CODE_PATTERN.test(code || "")) throw new Error("Join a multiplayer room first.");
  const songId = String(track?.docId || (track?.midiUrl ? track?.songId : "") || "").trim();
  if (!songId || !ID_PATTERN.test(songId)) {
    throw new Error("Only songs from the Firestore database catalog can be suggested.");
  }

  const suggestionId = generateShortId("sug");
  const ref = doc(db, ROOMS_COLLECTION, code, "suggestions", suggestionId);
  const name = getEffectiveDisplayName(user, profile);
  const avatarUrl = getEffectiveAvatarUrl(user, profile);
  const availParts = track?.parts ? Object.keys(track.parts).filter(p => ALLOWED_PARTS.includes(p)) : [];
  const cleanPart = availParts.length && !availParts.includes(instrument) ? availParts[0] : sanitizePart(instrument, "lead");
  const availLevels = track?.parts?.[cleanPart] || [];
  const cleanDiff = availLevels.length && !availLevels.includes(difficulty)
    ? (availLevels.includes("normal") ? "normal" : availLevels[0])
    : sanitizeLevel(difficulty, "normal");
  const coverArtUrl = track?.artUrl || track?.coverArtUrl || "";
  const safeCover = coverArtUrl && URL_PATTERN.test(coverArtUrl) ? coverArtUrl.slice(0, 1024) : "";

  try {
    await setDoc(ref, {
      suggestionId,
      songId,
      title: String(track.title || songId).trim().slice(0, 240) || songId,
      artist: String(track.artist || "").trim().slice(0, 240),
      coverArtUrl: safeCover,
      suggestedBy: user.uid,
      suggestedByName: name,
      suggestedByAvatar: avatarUrl,
      preferredInstrument: cleanPart,
      preferredDifficulty: cleanDiff,
      status: "queued",
      order: Date.now(),
      upvoterIds: [user.uid],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return suggestionId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, ref.path);
  }
}

export async function toggleRoomSuggestionUpvote(code, user, suggestion) {
  if (!user?.uid || !ROOM_CODE_PATTERN.test(code || "") || !suggestion?.suggestionId) return;
  const ref = doc(db, ROOMS_COLLECTION, code, "suggestions", suggestion.suggestionId);
  const current = Array.isArray(suggestion.upvoterIds) ? suggestion.upvoterIds.filter(id => typeof id === "string") : [];
  const has = current.includes(user.uid);
  const next = has ? current.filter(id => id !== user.uid) : [...current, user.uid].slice(0, 4);
  try {
    await updateDoc(ref, {
      upvoterIds: next,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, ref.path);
  }
}

export async function removeRoomSuggestion(code, suggestionId) {
  if (!ROOM_CODE_PATTERN.test(code || "") || !ID_PATTERN.test(suggestionId || "")) return;
  const ref = doc(db, ROOMS_COLLECTION, code, "suggestions", suggestionId);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, ref.path);
  }
}

export async function hostPrepareRoomCountdown(code, room, songMeta, { instrument = "lead", difficulty = "normal", deadlineMs = ROOM_TRANSITION_MS, suggestionId = "" } = {}) {
  if (!ROOM_CODE_PATTERN.test(code || "") || !room) return;
  const songId = String(songMeta?.docId || songMeta?.songId || "").trim();
  if (!songId || !ID_PATTERN.test(songId)) throw new Error("Choose a database catalog song first.");

  const cover = String(songMeta.artUrl || songMeta.coverArtUrl || "").trim().slice(0, 1024);
  const safeCover = cover && URL_PATTERN.test(cover) ? cover : "";
  const nextPhase = clampInt((room.phaseSeq || 1) + 1, 1, 1000000, 2);
  const deadline = deadlineMs > 0 ? Math.round(getRoomServerNow() + deadlineMs) : 0;

  try {
    lastSyncWriteSentAt = Date.now();
    await updateDoc(doc(db, ROOMS_COLLECTION, code), {
      status: deadline > 0 ? "countdown" : "waiting",
      phaseSeq: nextPhase,
      selectedSongId: songId,
      selectedSongTitle: String(songMeta.title || songId).trim().slice(0, 240),
      selectedSongArtist: String(songMeta.artist || "").trim().slice(0, 240),
      selectedSongCoverUrl: safeCover,
      selectedInstrument: sanitizePart(instrument, "lead"),
      selectedDifficulty: sanitizeLevel(difficulty, "normal"),
      roundId: "",
      roundStartAt: 0,
      transitionDeadline: deadline,
      updatedAt: serverTimestamp(),
    });
    if (suggestionId) {
      await updateDoc(doc(db, ROOMS_COLLECTION, code, "suggestions", suggestionId), {
        order: 0,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${ROOMS_COLLECTION}/${code}`);
  }
}

export async function launchRoomRound(code, room, { forceFallback = false, suggestionId = "" } = {}) {
  if (!ROOM_CODE_PATTERN.test(code || "") || !room?.selectedSongId) return null;
  const nextPhase = clampInt((room.phaseSeq || 1) + 1, 1, 1000000, 2);
  const roundId = generateShortId("rnd");
  const roundStartAt = Math.round(getRoomServerNow() + ROUND_START_BUFFER_MS);

  const payload = {
    status: "playing",
    phaseSeq: nextPhase,
    roundId,
    roundStartAt,
    transitionDeadline: 0,
    updatedAt: serverTimestamp(),
  };

  try {
    lastSyncWriteSentAt = Date.now();
    await updateDoc(doc(db, ROOMS_COLLECTION, code), payload);

    // Best-effort mark active suggestion playing and previously playing suggestions played (host only).
    if (!forceFallback) {
      const suggestions = roomSession.code === code ? roomSession.suggestions : [];
      for (const s of suggestions) {
        if (s.status === "playing") {
          await updateDoc(doc(db, ROOMS_COLLECTION, code, "suggestions", s.suggestionId), {
            status: "played",
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
      }
      const targetSug = suggestionId
        ? suggestions.find(s => s.suggestionId === suggestionId)
        : suggestions.find(s => s.status === "queued" && s.songId === room.selectedSongId);
      if (targetSug) {
        await updateDoc(doc(db, ROOMS_COLLECTION, code, "suggestions", targetSug.suggestionId), {
          status: "playing",
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }
    return roundId;
  } catch (error) {
    if (!forceFallback) handleFirestoreError(error, OperationType.UPDATE, `${ROOMS_COLLECTION}/${code}`);
    return null;
  }
}

export async function hostLaunchSongNow(code, room, songMeta, { instrument = "lead", difficulty = "normal", suggestionId = "" } = {}) {
  if (!ROOM_CODE_PATTERN.test(code || "") || !room) return null;
  const songId = String(songMeta?.docId || songMeta?.songId || room.selectedSongId || "").trim();
  if (!songId || !ID_PATTERN.test(songId)) throw new Error("Choose a database catalog song first.");

  const cover = String(songMeta?.artUrl || songMeta?.coverArtUrl || room.selectedSongCoverUrl || "").trim().slice(0, 1024);
  const safeCover = cover && URL_PATTERN.test(cover) ? cover : "";
  const nextPhase = clampInt((room.phaseSeq || 1) + 1, 1, 1000000, 2);
  const roundId = generateShortId("rnd");
  const roundStartAt = Math.round(getRoomServerNow() + ROUND_START_BUFFER_MS);

  try {
    lastSyncWriteSentAt = Date.now();
    await updateDoc(doc(db, ROOMS_COLLECTION, code), {
      status: "playing",
      phaseSeq: nextPhase,
      selectedSongId: songId,
      selectedSongTitle: String(songMeta?.title || room.selectedSongTitle || songId).trim().slice(0, 240),
      selectedSongArtist: String(songMeta?.artist ?? room.selectedSongArtist ?? "").trim().slice(0, 240),
      selectedSongCoverUrl: safeCover,
      selectedInstrument: sanitizePart(instrument, room.selectedInstrument || "lead"),
      selectedDifficulty: sanitizeLevel(difficulty, room.selectedDifficulty || "normal"),
      roundId,
      roundStartAt,
      transitionDeadline: 0,
      updatedAt: serverTimestamp(),
    });

    const suggestions = roomSession.code === code ? roomSession.suggestions : [];
    for (const s of suggestions) {
      if (s.status === "playing") {
        await updateDoc(doc(db, ROOMS_COLLECTION, code, "suggestions", s.suggestionId), {
          status: "played",
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }
    const targetSug = suggestionId
      ? suggestions.find(s => s.suggestionId === suggestionId)
      : suggestions.find(s => s.status === "queued" && s.songId === songId);
    if (targetSug) {
      await updateDoc(doc(db, ROOMS_COLLECTION, code, "suggestions", targetSug.suggestionId), {
        status: "playing",
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
    return roundId;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${ROOMS_COLLECTION}/${code}`);
  }
}

export async function fetchCatalogSongById(songId) {
  const cleanId = String(songId || "").trim();
  if (!cleanId || !ID_PATTERN.test(cleanId)) return null;
  try {
    const snap = await getDoc(doc(db, SONGS_COLLECTION, cleanId));
    return snap.exists() ? { id: snap.id, docId: snap.id, ...snap.data() } : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `${SONGS_COLLECTION}/${cleanId}`);
  }
}

export async function hostSetRoomStatus(code, room, status) {
  if (!ROOM_CODE_PATTERN.test(code || "") || !room) return;
  const nextPhase = clampInt((room.phaseSeq || 1) + 1, 1, 1000000, 2);
  try {
    lastSyncWriteSentAt = Date.now();
    await updateDoc(doc(db, ROOMS_COLLECTION, code), {
      status,
      phaseSeq: nextPhase,
      transitionDeadline: 0,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${ROOMS_COLLECTION}/${code}`);
  }
}

export async function leaveRoom(code, user, roomData) {
  if (!user?.uid || !ROOM_CODE_PATTERN.test(code || "")) return;
  const ref = doc(db, ROOMS_COLLECTION, code);
  const path = `${ROOMS_COLLECTION}/${code}`;
  leaveRoomSession();
  try {
    if (roomData?.hostId === user.uid) {
      await deleteDoc(ref);
      return;
    }
    const nextMembers = (roomData?.memberIds || []).filter(id => id !== user.uid);
    const nextPlayers = { ...(roomData?.players || {}) };
    delete nextPlayers[user.uid];
    await updateDoc(ref, {
      memberIds: nextMembers,
      players: nextPlayers,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, roomData?.hostId === user.uid ? OperationType.DELETE : OperationType.UPDATE, path);
  }
}

export function subscribeRoom(code, onData, onError) {
  if (!ROOM_CODE_PATTERN.test(code || "")) return () => {};
  const ref = doc(db, ROOMS_COLLECTION, code);
  return onSnapshot(
    ref,
    snap => onData(snap.exists() ? snap.data() : null),
    error => {
      if (onError) onError(error);
      else console.warn("Room listener error:", error?.message || error);
    }
  );
}
