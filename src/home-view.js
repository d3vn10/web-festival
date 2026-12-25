import { instruments, difficulties } from "./music.js";
import {
  readPackage, oggFromMogg, downmix, youtubeId, loadYouTube,
  loadDecodedArtwork, getCachedArtworkUrl, cacheDecodedArtworkBytes,
  registerRemotePackageUrl, fetchRemotePackageBytes, fetchAndDecodeAudio,
} from "./song-package.js";
import { getEffectiveVolume, subscribeMasterVolume } from "./audio-settings.js";
import { onAuthStateChanged } from "firebase/auth";
import { auth, signInWithGoogle, logOut } from "./firebase.js";
import {
  streamCatalogSongs, checkIsAdmin, importSongsManifest, upsertCatalogSong, deleteCatalogSong, updateSongDifficulties,
} from "./song-catalog.js";
import {
  fetchLeaderboard, getAccountState, getActiveRoomState, renderAvatarHtml, subscribeAccount, subscribeActiveRoom, suggestRoomSong,
} from "./account-service.js";

const PLAYLIST_STORAGE_KEY = "webfest.playlists";
const AUTOSTART_KEY = "webfest.autoStartQueue";
const LIB_HEADERS = { "X-WebFest-Library": "1" };
const MAX_PACKAGE_BYTES = 400 * 1024 * 1024;
const MAX_AUDIO_BYTES = 60 * 1024 * 1024;

const PART_NAMES = { lead: "Lead", bass: "Bass", drums: "Drums", keys: "Keys", vocals: "Vocals" };
const DIFF_ORDER = ["expert", "hard", "normal", "easy"];
const LANE_BORDER = ["border-b-lane-1", "border-b-lane-2", "border-b-lane-3", "border-b-lane-4", "border-b-lane-5"];
const INST_ICONS = { lead: "music_note", bass: "graphic_eq", drums: "album", keys: "piano", vocals: "mic" };

const esc = value => String(value ?? "").replace(/[&<>"']/g, ch =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

const fmtTime = seconds => {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

async function libRequest(action, body, binary = false) {
  const res = await fetch(`/api/library/${action}`, body === undefined ? { headers: LIB_HEADERS } : {
    method: "POST",
    headers: { ...LIB_HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = "The music library is unavailable.";
    try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return binary ? res.arrayBuffer() : res.json();
}

export function loadPlaylists() {
  try {
    const raw = JSON.parse(localStorage.getItem(PLAYLIST_STORAGE_KEY));
    return Array.isArray(raw) ? raw.filter(list => list && typeof list.id === "string" && Array.isArray(list.entries)) : [];
  } catch {
    return [];
  }
}

export function savePlaylists(lists) {
  try {
    localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(lists));
  } catch {
    // Session-only fallback.
  }
}

export function getAutoStartQueue() {
  try {
    const raw = localStorage.getItem(AUTOSTART_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

export function setAutoStartQueue(enabled) {
  try {
    localStorage.setItem(AUTOSTART_KEY, String(Boolean(enabled)));
  } catch {
    // ignore
  }
}

function placeholderArtSvg(title) {
  const initial = (String(title || "?").trim()[0] || "?").toUpperCase();
  return `<svg viewBox="0 0 240 240" class="w-full h-full" aria-hidden="true">
    <rect width="240" height="240" fill="#161C20"/>
    <rect x="34" y="34" width="172" height="172" rx="12" stroke="#56D6E8" stroke-opacity="0.45" stroke-width="5" fill="none"/>
    <circle cx="120" cy="120" r="46" stroke="#B8F146" stroke-opacity="0.5" stroke-width="5" fill="none"/>
    <text x="120" y="136" text-anchor="middle" fill="#DDE3E9" font-family="Wix Madefor Display, sans-serif" font-size="48" font-weight="800">${esc(initial)}</text>
  </svg>`;
}

function renderArtwork(artUrl, title, cls = "w-full h-full object-cover") {
  if (artUrl) {
    return `<img src="${esc(artUrl)}" alt="Cover art for ${esc(title)}" class="${cls}" loading="lazy">`;
  }
  return placeholderArtSvg(title);
}

const RATING_PARTS = ["lead", "bass", "drums"];

function getTrackPartRating(track, part) {
  if (!track || part === "keys") return null;
  const raw = track.difficulties?.[part];
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

function formatPartRating(track, part) {
  const n = getTrackPartRating(track, part);
  return n ? `${n}/5` : "N/A";
}

function trackNeedsRating(track) {
  if (!track?.parts) return false;
  return RATING_PARTS.some(part => Boolean(track.parts[part]) && getTrackPartRating(track, part) === null);
}

// Persistent session state so returning from Gameplay/Editor preserves selection & queue.
const homeState = {
  source: "all",
  search: "",
  artist: "all",
  album: "all",
  year: "all",
  genre: "all",
  instrument: "all",
  rating: "all",
  selectedId: "",
  selectedPart: "lead",
  selectedDifficulty: "normal",
  queue: [],
  activePlaylistId: "",
};

const previewAudioCache = new Map(); // key -> AudioBuffer
const CATALOG_PAGE_SIZE = 40;
const CATALOG_CACHE_DB = "webfest-catalog-cache";
const CATALOG_CACHE_STORE = "catalog";
const CATALOG_CACHE_KEY = "songs-v1";

function openCatalogCacheDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"));
    const req = indexedDB.open(CATALOG_CACHE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CATALOG_CACHE_STORE)) {
        db.createObjectStore(CATALOG_CACHE_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Could not open cache"));
  });
}

async function readCatalogCache() {
  try {
    const cacheDb = await openCatalogCacheDb();
    return await new Promise(resolve => {
      const tx = cacheDb.transaction(CATALOG_CACHE_STORE, "readonly");
      const req = tx.objectStore(CATALOG_CACHE_STORE).get(CATALOG_CACHE_KEY);
      req.onsuccess = () => resolve(Array.isArray(req.result?.tracks) ? req.result.tracks : null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => cacheDb.close();
    });
  } catch {
    return null;
  }
}

async function writeCatalogCache(items) {
  try {
    const cacheDb = await openCatalogCacheDb();
    await new Promise(resolve => {
      const tx = cacheDb.transaction(CATALOG_CACHE_STORE, "readwrite");
      tx.objectStore(CATALOG_CACHE_STORE).put({ savedAt: Date.now(), tracks: items }, CATALOG_CACHE_KEY);
      tx.oncomplete = () => { cacheDb.close(); resolve(); };
      tx.onerror = () => { cacheDb.close(); resolve(); };
    });
  } catch {
    // Ignore storage failures in private browsing.
  }
}

export function mountHomeView(root, {
  audio,
  unlockAudio,
  getLaneKeys,
  setLaneKeys,
  defaultLaneKeys,
  allowedKey,
  keyLabel,
  colors,
  onPlayEntries,
  onPlayCustom,
  onOpenEditor,
  initialModal = null,
}) {
  let closed = false;
  let refreshTimer;
  let libraryIndex = { revision: -1, folders: [], files: [], canManageLocal: false };
  let tracks = [];
  let isCatalogLoading = true;
  let isCatalogStreaming = false;
  let streamedLoadedCount = 0;
  let renderedLimit = CATALOG_PAGE_SIZE;
  let renderedTrackItems = [];
  let catalogAbort = null;
  let sentinelObserver = null;
  let playlists = loadPlaylists();
  if (!homeState.activePlaylistId && playlists.length) homeState.activePlaylistId = playlists[0].id;

  // Hover audio preview controller (with debounce + loading/playing visual state)
  let previewToken = 0;
  let previewSource = null;
  let previewGain = null;
  let previewTrackId = null;
  let previewState = "idle"; // "idle" | "loading" | "playing"
  let previewFadeTimer = null;
  let previewStopTimer = null;
  let previewHoverTimer = null;

  function updatePreviewVisuals() {
    const icon = root.querySelector("#inspector-preview-icon");
    const btn = root.querySelector("#inspector-preview-btn");
    if (btn) {
      const isSelected = Boolean(previewTrackId && previewTrackId === homeState.selectedId);
      const isLoading = isSelected && previewState === "loading";
      const isPlaying = isSelected && previewState === "playing";
      if (icon) {
        if (isLoading) {
          icon.className = "wf-spinner wf-spinner-sm";
          icon.textContent = "";
        } else {
          icon.className = "material-symbols-outlined text-title-lg";
          icon.textContent = isPlaying ? "stop" : "play_arrow";
        }
      }
      btn.setAttribute("aria-busy", String(isLoading));
    }

    const list = root.querySelector("#track-list");
    if (list) {
      list.querySelectorAll(".track-row").forEach(row => {
        const overlay = row.querySelector(".wf-row-preview-overlay");
        if (!overlay) return;
        const active = row.dataset.trackId === previewTrackId && previewState !== "idle";
        if (!active) {
          overlay.hidden = true;
          overlay.innerHTML = "";
          return;
        }
        overlay.hidden = false;
        if (previewState === "loading") {
          overlay.innerHTML = `<span class="wf-spinner" aria-hidden="true"></span><span class="font-label text-[11px] uppercase tracking-wider text-electric-cyan">Loading</span>`;
        } else if (previewState === "playing") {
          overlay.innerHTML = `<span class="wf-eq" aria-hidden="true"><span></span><span></span><span></span></span><span class="font-label text-[11px] uppercase tracking-wider text-acid-lime">Preview</span>`;
        }
      });
    }
  }

  function updatePreviewButtonIcon() {
    updatePreviewVisuals();
  }

  function stopPreviewImmediate() {
    clearTimeout(previewHoverTimer);
    clearTimeout(previewFadeTimer);
    clearTimeout(previewStopTimer);
    if (previewSource) {
      try { previewSource.stop(); } catch { /* already stopped */ }
      try { previewSource.disconnect(); } catch { /* ignore */ }
      previewSource = null;
    }
    if (previewGain) {
      try { previewGain.disconnect(); } catch { /* ignore */ }
      previewGain = null;
    }
    previewTrackId = null;
    previewState = "idle";
    updatePreviewVisuals();
  }

  function fadeOutPreview(durationSec = 0.25) {
    previewToken++;
    clearTimeout(previewHoverTimer);
    clearTimeout(previewFadeTimer);
    clearTimeout(previewStopTimer);
    const src = previewSource;
    const gain = previewGain;
    const ctx = audio();
    if (!src || !gain || !ctx) {
      stopPreviewImmediate();
      return;
    }
    const now = ctx.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0, now + durationSec);
    } catch { /* ignore */ }
    previewFadeTimer = setTimeout(() => {
      if (previewSource === src) stopPreviewImmediate();
    }, durationSec * 1000 + 40);
  }

  const unsubVolume = subscribeMasterVolume(({ effective }) => {
    const ctx = audio();
    if (previewGain && ctx && previewTrackId) {
      const now = ctx.currentTime;
      previewGain.gain.cancelScheduledValues(now);
      previewGain.gain.setTargetAtTime(effective * 0.85, now, 0.03);
    }
  });

  function scheduleHoverPreview(track, delayMs = 150) {
    clearTimeout(previewHoverTimer);
    if (!track || closed) return;
    if (previewTrackId === track.id && previewState === "playing") return;
    previewHoverTimer = setTimeout(() => {
      if (!closed) void startHoverPreview(track);
    }, delayMs);
  }

  async function startHoverPreview(track) {
    if (!track || closed) return;
    if (previewTrackId === track.id && previewSource) return;
    const token = ++previewToken;
    stopPreviewImmediate();
    previewTrackId = track.id;
    previewState = "loading";
    updatePreviewVisuals();

    try {
      const ctx = await unlockAudio();
      if (closed || token !== previewToken) return;

      const usingSnippet = Boolean(track.previewUrl);
      const cacheKey = usingSnippet ? `preview:${track.id}` : `full:${track.id}`;
      let buffer = previewAudioCache.get(cacheKey);
      if (!buffer) {
        if (track.previewUrl) {
          buffer = await fetchAndDecodeAudio(track.previewUrl, ctx, {});
        } else if (track.audioUrl) {
          buffer = await fetchAndDecodeAudio(track.audioUrl, ctx, {
            pans: track.pans || [],
            vols: track.vols || [],
            crowd: track.crowd || [],
          });
        } else if (track.url || track.fileId) {
          const packageBytes = track.url
            ? await fetchRemotePackageBytes(track.url, track.fileId)
            : new Uint8Array(await libRequest(`package?id=${encodeURIComponent(track.fileId)}`, undefined, true));
          if (closed || token !== previewToken) return;
          const pack = readPackage(packageBytes);
          const song = pack.songs.find(s => s.id === track.songId);
          if (!song) return;
          const loaded = pack.load(song);
          const decoded = await ctx.decodeAudioData(oggFromMogg(loaded.mogg));
          buffer = downmix(ctx, decoded, song);
        } else {
          stopPreviewImmediate();
          return;
        }
        if (closed || token !== previewToken) return;
        previewAudioCache.set(cacheKey, buffer);
        // Limit cache size so memory stays modest.
        if (previewAudioCache.size > (usingSnippet ? 18 : 6)) {
          const oldest = previewAudioCache.keys().next().value;
          previewAudioCache.delete(oldest);
        }
      }
      if (closed || token !== previewToken) return;

      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      src.buffer = buffer;
      const startOffset = usingSnippet ? 0 : Math.max(0, buffer.duration * 0.5);
      const maxPlaySec = usingSnippet ? Math.min(12, buffer.duration) : Math.min(10, Math.max(2, buffer.duration - startOffset));
      const targetVol = getEffectiveVolume() * 0.85;
      const now = ctx.currentTime;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(targetVol, now + 0.35);
      src.connect(gain);
      gain.connect(ctx.destination);
      src.onended = () => {
        if (previewSource === src) stopPreviewImmediate();
      };
      src.start(now, startOffset);
      previewSource = src;
      previewGain = gain;
      previewTrackId = track.id;
      previewState = "playing";
      updatePreviewVisuals();

      // Automatically fade out after 10s for full audio fallbacks
      if (!usingSnippet && maxPlaySec > 1) {
        previewStopTimer = setTimeout(() => {
          if (previewSource === src) fadeOutPreview(0.6);
        }, Math.max(800, (maxPlaySec - 0.6) * 1000));
      }
    } catch {
      if (token === previewToken) {
        previewTrackId = null;
        previewState = "idle";
        updatePreviewVisuals();
      }
    }
  }

  // Render shell matching webfest-home.jpg / webfest-home.html
  root.className = "wf-home-view flex-1 w-full";
  root.innerHTML = `
    <div class="w-full max-w-7xl mx-auto px-page-margin py-section flex flex-col gap-gutter-xl">
      <!-- Sub-Navigation Tabs -->
      <nav aria-label="Workspace sections" class="flex flex-wrap items-center gap-gutter-sm">
        <button id="nav-home-btn" type="button" class="px-gutter-lg py-gutter-sm bg-dark-surface-container-low text-acid-lime border-2 border-acid-lime rounded-sm cyber-glow-lime font-label text-label-lg transition-colors duration-state-change ease-state-change">
          HOME
        </button>
        <button id="nav-import-song-btn" type="button" class="px-gutter-lg py-gutter-sm bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:bg-dark-surface-container-high hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
          Import song
        </button>
        <button id="nav-editor-btn" type="button" class="px-gutter-lg py-gutter-sm bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:bg-dark-surface-container-high hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
          Chart editor
        </button>
        <button id="nav-settings-btn" type="button" class="px-gutter-lg py-gutter-sm bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:bg-dark-surface-container-high hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
          Settings
        </button>
      </nav>

      <!-- Page Header + Source Filter Pills -->
      <div class="flex flex-col lg:flex-row lg:items-end justify-between gap-gutter-lg">
        <div class="flex flex-col gap-gutter-xs">
          <h1 class="font-display text-display-lg-mobile md:text-display-lg text-dark-on-surface cyber-text-glow m-0">Pick a track<span class="text-acid-lime">.</span></h1>
        </div>
        <div role="group" aria-label="Track source filter" class="inline-flex flex-wrap items-center gap-gutter-xs p-gutter-xs bg-dark-surface-container-low border border-electric-cyan/30 rounded-md cyber-panel self-start lg:self-auto">
          <button type="button" data-source-filter="all" class="source-pill px-gutter-lg py-gutter-sm bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-label-lg transition-colors duration-state-change ease-state-change">All (0)</button>
          <button type="button" data-source-filter="server" class="source-pill px-gutter-lg py-gutter-sm bg-transparent text-dark-on-surface hover:bg-dark-surface-container-high rounded-sm font-label text-label-lg transition-colors duration-state-change ease-state-change">Server (0)</button>
          <button type="button" data-source-filter="local" class="source-pill px-gutter-lg py-gutter-sm bg-transparent text-dark-on-surface hover:bg-dark-surface-container-high rounded-sm font-label text-label-lg transition-colors duration-state-change ease-state-change">Local PC (0)</button>
        </div>
      </div>

      <!-- Filter Bar -->
      <section aria-label="Catalog filters" class="bg-dark-surface-container-low border border-electric-cyan/30 rounded-md p-gutter-lg cyber-panel">
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-gutter-md items-end">
          <label class="lg:col-span-3 flex flex-col gap-gutter-xs">
            <span class="font-label text-label-lg text-dark-on-surface-variant">Search</span>
            <div class="relative flex items-center">
              <span aria-hidden="true" class="material-symbols-outlined text-headline-md text-dark-on-surface-variant absolute left-3 pointer-events-none">search</span>
              <input id="filter-search" type="search" placeholder="Title, artist, or .con" class="w-full pl-11 pr-gutter-md py-gutter-md bg-dark-surface-container text-dark-on-surface placeholder-dark-outline border border-border-subtle rounded-sm font-body text-title-md focus:border-acid-lime focus:ring-0 focus:outline-none">
            </div>
          </label>
          <label class="lg:col-span-2 flex flex-col gap-gutter-xs">
            <span class="font-label text-label-lg text-dark-on-surface-variant">Artist</span>
            <select id="filter-artist" class="w-full px-gutter-md py-gutter-md bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-body text-title-md focus:border-acid-lime focus:ring-0 focus:outline-none">
              <option value="all">All artists</option>
            </select>
          </label>
          <label class="lg:col-span-2 flex flex-col gap-gutter-xs">
            <span class="font-label text-label-lg text-dark-on-surface-variant">Album</span>
            <select id="filter-album" class="w-full px-gutter-md py-gutter-md bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-body text-title-md focus:border-acid-lime focus:ring-0 focus:outline-none">
              <option value="all">All albums</option>
            </select>
          </label>
          <label class="lg:col-span-1 flex flex-col gap-gutter-xs">
            <span class="font-label text-label-lg text-dark-on-surface-variant">Year</span>
            <select id="filter-year" class="w-full px-gutter-sm py-gutter-md bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-body text-title-md focus:border-acid-lime focus:ring-0 focus:outline-none">
              <option value="all">All</option>
            </select>
          </label>
          <label class="lg:col-span-2 flex flex-col gap-gutter-xs">
            <span class="font-label text-label-lg text-dark-on-surface-variant">Genre</span>
            <select id="filter-genre" class="w-full px-gutter-md py-gutter-md bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-body text-title-md focus:border-acid-lime focus:ring-0 focus:outline-none">
              <option value="all">All genres</option>
            </select>
          </label>
          <div class="lg:col-span-2 flex items-end gap-gutter-sm">
            <label class="flex-1 flex flex-col gap-gutter-xs min-w-0">
              <span class="font-label text-label-lg text-dark-on-surface-variant">Instrument</span>
              <select id="filter-instrument" class="w-full px-gutter-md py-gutter-md bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-body text-title-md focus:border-acid-lime focus:ring-0 focus:outline-none">
                <option value="all">Any</option>
                <option value="lead">Lead</option>
                <option value="bass">Bass</option>
                <option value="drums">Drums</option>
                <option value="keys">Keys</option>
                <option value="vocals">Vocals</option>
              </select>
            </label>
            <button id="reset-filters-btn" type="button" aria-label="Reset all filters" title="Reset filters" class="px-gutter-md py-gutter-md bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:border-acid-lime hover:text-acid-lime transition-colors duration-state-change ease-state-change">
              <span class="material-symbols-outlined text-title-lg" aria-hidden="true">filter_alt_off</span>
            </button>
          </div>
        </div>
        <div class="mt-gutter-md pt-gutter-md border-t border-border-subtle/60 flex flex-wrap items-center justify-between gap-gutter-sm">
          <div class="flex flex-wrap items-center gap-gutter-sm">
            <label class="flex items-center gap-gutter-xs">
              <span class="font-label text-label-md text-dark-on-surface-variant whitespace-nowrap">Rating</span>
              <select id="filter-rating" class="px-gutter-md py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-body text-body-md focus:border-acid-lime focus:ring-0 focus:outline-none">
                <option value="all">All ratings</option>
                <option value="unrated">Needs rating (N/A)</option>
                <option value="rated">Rated (1–5)</option>
                <option value="1">1 / 5</option>
                <option value="2">2 / 5</option>
                <option value="3">3 / 5</option>
                <option value="4">4 / 5</option>
                <option value="5">5 / 5</option>
              </select>
            </label>
            <button id="filter-unrated-btn" type="button" class="px-gutter-md py-1.5 bg-dark-surface-container text-electric-cyan border border-electric-cyan/40 rounded-sm font-label text-label-md hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
              Needs rating (<span id="unrated-count" class="tabular-nums">0</span>)
            </button>
          </div>
          <span class="font-body text-body-sm text-dark-on-surface-variant">Ratings scale: 1–5 (Keys = N/A)</span>
        </div>
      </section>

      <!-- 2-Column Layout: Track List | Sticky Compact Sidebar (Song Details + Side-by-Side Queue & Playlists) -->
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
        <!-- Left: Track List -->
        <section aria-label="Available tracks" class="lg:col-span-7 flex flex-col gap-gutter-md min-w-0">
          <div class="flex items-center justify-between gap-gutter-sm">
            <span class="font-title text-title-md text-dark-on-surface-variant">
              <strong id="visible-count" class="text-dark-on-surface tabular-nums">0</strong> tracks available
            </span>
            <span id="library-scan-pill" role="status" class="font-label text-label-sm text-electric-cyan inline-flex items-center gap-1.5"></span>
          </div>

          <div id="catalog-loading-state" class="p-section bg-dark-surface-container-low border border-electric-cyan/30 rounded-md text-center flex flex-col items-center justify-center gap-gutter-md">
            <span class="wf-spinner" aria-hidden="true"></span>
            <p class="font-headline text-headline-md text-dark-on-surface m-0">Loading song catalog…</p>
            <p id="catalog-loading-sub" class="font-body text-title-md text-dark-on-surface-variant m-0">Fetching tracks from the database.</p>
          </div>

          <div id="track-list" class="flex flex-col gap-gutter-md"></div>

          <div id="track-list-sentinel" hidden class="py-gutter-md flex flex-wrap items-center justify-center gap-gutter-sm text-dark-on-surface-variant font-label text-label-md"></div>

          <div id="empty-state" hidden class="p-section bg-dark-surface-container-low border border-border-subtle rounded-md text-center flex flex-col items-center gap-gutter-md">
            <span class="material-symbols-outlined text-display-md text-dark-on-surface-variant" aria-hidden="true">music_off</span>
            <p class="font-headline text-headline-md text-dark-on-surface m-0">No tracks found</p>
            <p id="empty-state-msg" class="font-body text-title-md text-dark-on-surface-variant m-0">Add a .con folder in Settings or import a song to get started.</p>
          </div>
        </section>

        <!-- Right: Skinnier Sticky Panels (All 3 Always Visible) -->
        <aside class="lg:col-span-5 lg:sticky lg:top-3 flex flex-col gap-gutter-md min-w-0">
          <!-- Hero Selected Track Card -->
          <article id="track-inspector" hidden class="bg-dark-surface-container-low border border-electric-cyan/40 rounded-md p-gutter-md flex flex-col gap-gutter-sm relative cyber-panel">
            <!-- Add to Playlist (+) button + popover -->
            <div class="absolute top-3 right-3 z-20">
              <button id="inspector-add-playlist-btn" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Add to playlist" title="Add to playlist" class="w-8 h-8 inline-flex items-center justify-center bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm hover:border-acid-lime hover:text-acid-lime transition-colors duration-state-change ease-state-change">
                <span class="material-symbols-outlined text-title-lg" aria-hidden="true">add</span>
              </button>
              <div id="playlist-popover" role="menu" aria-label="Add song to playlist" hidden class="absolute right-0 top-full mt-2 w-60 bg-dark-surface-container-lowest border border-electric-cyan/50 rounded-md p-gutter-sm flex flex-col gap-gutter-xs cyber-panel z-30">
                <span class="font-label text-label-sm uppercase tracking-wider text-dark-on-surface-variant">Add to playlist</span>
                <div id="playlist-popover-list" class="flex flex-col gap-1 max-h-36 overflow-y-auto"></div>
                <form id="playlist-popover-create" class="flex items-center gap-1 pt-2 border-t border-border-subtle">
                  <input type="text" id="playlist-popover-name" maxlength="80" placeholder="New playlist…" class="flex-1 min-w-0 px-2 py-1 bg-dark-surface-container text-dark-on-surface placeholder-dark-outline border border-border-subtle rounded-xs text-body-sm focus:border-acid-lime focus:ring-0">
                  <button type="submit" class="px-2 py-1 bg-acid-lime text-dark-background rounded-xs font-label text-label-sm shrink-0">Add</button>
                </form>
              </div>
            </div>

            <!-- Compact Header: Square Cover + Metadata -->
            <div class="flex items-center gap-gutter-md min-w-0">
              <div id="inspector-artwork" class="w-24 h-24 sm:w-28 sm:h-28 shrink-0 bg-dark-surface-container-lowest border border-electric-cyan/30 relative overflow-hidden rounded-sm">
                <div id="inspector-artwork-media" class="w-full h-full"></div>
              </div>
              <header class="flex-1 min-w-0 flex flex-col gap-1 pr-9">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span id="inspector-source-badge" class="px-1.5 py-0.5 bg-dark-surface-container-lowest border border-electric-cyan/30 rounded-xs font-label text-label-sm uppercase text-electric-cyan">SERVER</span>
                  <span id="inspector-duration" class="px-1.5 py-0.5 bg-dark-surface-container-lowest border border-border-subtle rounded-xs font-mono text-label-sm tabular-nums text-dark-on-surface">0:00</span>
                </div>
                <span id="inspector-eyebrow" class="font-label text-label-sm uppercase text-ember-coral truncate"></span>
                <h2 id="inspector-title" class="font-display text-headline-md text-dark-on-surface cyber-text-glow truncate m-0"></h2>
                <p id="inspector-subtitle" class="font-body text-body-md text-dark-on-surface-variant truncate m-0"></p>
              </header>
            </div>

            <!-- Supported Instruments & Admin Difficulty Block -->
            <div class="flex flex-col gap-1.5 p-gutter-sm px-gutter-md bg-dark-surface-container border border-border-subtle rounded-sm">
              <span class="font-label text-label-sm uppercase text-dark-on-surface-variant">Supported instruments &amp; difficulty</span>
              <div id="inspector-instruments" class="flex flex-wrap gap-1.5"></div>
              <div id="inspector-admin-ratings" hidden class="flex flex-col gap-1.5 mt-1 pt-1.5 border-t border-border-subtle"></div>
            </div>

            <!-- Instrument & Difficulty Dropdown Buttons -->
            <div class="grid grid-cols-2 gap-gutter-sm">
              <div class="relative">
                <button id="inspector-instrument-btn" type="button" aria-haspopup="menu" aria-expanded="false" class="w-full h-11 inline-flex items-center justify-between gap-gutter-xs px-gutter-md bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm font-label text-title-md hover:border-acid-lime hover:bg-dark-surface-container-high transition-colors duration-state-change ease-state-change">
                  <span class="inline-flex items-center gap-gutter-xs min-w-0">
                    <span id="inspector-instrument-icon" class="material-symbols-outlined text-title-lg shrink-0" aria-hidden="true">music_note</span>
                    <span id="inspector-instrument-label" class="truncate">Lead</span>
                  </span>
                  <span class="material-symbols-outlined text-title-md text-dark-on-surface-variant shrink-0" aria-hidden="true">expand_more</span>
                </button>
                <div id="instrument-dropdown-menu" role="menu" hidden class="absolute left-0 top-full mt-1 z-30 w-full min-w-[12rem] bg-dark-surface-container-lowest border-2 border-acid-lime rounded-md p-gutter-xs flex flex-col gap-gutter-xs"></div>
              </div>
              <div class="relative">
                <button id="inspector-difficulty-btn" type="button" aria-haspopup="menu" aria-expanded="false" class="w-full h-11 inline-flex items-center justify-between gap-gutter-xs px-gutter-md bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm font-label text-title-md hover:border-acid-lime hover:bg-dark-surface-container-high transition-colors duration-state-change ease-state-change">
                  <span class="inline-flex items-center gap-gutter-xs min-w-0">
                    <span class="material-symbols-outlined text-title-lg shrink-0" aria-hidden="true">signal_cellular_alt</span>
                    <span id="inspector-difficulty-label" class="truncate">Normal</span>
                  </span>
                  <span class="material-symbols-outlined text-title-md text-dark-on-surface-variant shrink-0" aria-hidden="true">expand_more</span>
                </button>
                <div id="difficulty-dropdown-menu" role="menu" hidden class="absolute left-0 top-full mt-1 z-30 w-full min-w-[13rem] bg-dark-surface-container-lowest border-2 border-acid-lime rounded-md p-gutter-xs flex flex-col gap-gutter-xs"></div>
              </div>
            </div>

            <!-- Action Row -->
            <footer class="flex items-stretch gap-1.5">
              <button id="inspector-preview-btn" type="button" aria-label="Preview song" title="Preview song snippet" class="w-11 h-11 shrink-0 inline-flex items-center justify-center bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm hover:bg-dark-surface-container-high hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
                <span id="inspector-preview-icon" class="material-symbols-outlined text-title-lg" aria-hidden="true">play_arrow</span>
              </button>
              <button id="inspector-highscores-btn" type="button" aria-label="View highscores" title="Highscores (Top 100)" class="w-11 h-11 shrink-0 inline-flex items-center justify-center bg-dark-surface-container-low text-acid-lime border border-border-subtle rounded-sm hover:bg-dark-surface-container-high hover:border-acid-lime transition-colors duration-state-change ease-state-change">
                <span class="material-symbols-outlined text-title-lg" aria-hidden="true">emoji_events</span>
              </button>
              <button id="inspector-edit-btn" type="button" aria-label="Open chart editor" title="Chart editor" class="w-11 h-11 shrink-0 inline-flex items-center justify-center bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm hover:bg-dark-surface-container-high hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
                <span class="material-symbols-outlined text-title-lg" aria-hidden="true">edit</span>
              </button>
              <button id="inspector-queue-btn" type="button" aria-label="Add to queue" title="Add to queue" class="w-11 h-11 shrink-0 inline-flex items-center justify-center bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm hover:border-acid-lime hover:text-acid-lime transition-colors duration-state-change ease-state-change">
                <span class="material-symbols-outlined text-title-lg" aria-hidden="true">playlist_add</span>
              </button>
              <button id="inspector-suggest-room-btn" type="button" hidden aria-label="Suggest to multiplayer room" title="Suggest song to room" class="w-11 h-11 shrink-0 inline-flex items-center justify-center bg-dark-surface-container-low text-electric-cyan border border-electric-cyan/50 rounded-sm hover:bg-electric-cyan hover:text-dark-background transition-colors duration-state-change ease-state-change">
                <span class="material-symbols-outlined text-title-lg" aria-hidden="true">group_add</span>
              </button>
              <button id="inspector-play-btn" type="button" class="flex-1 min-w-0 h-11 inline-flex items-center justify-center gap-1 px-gutter-md bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-title-md hover:bg-dark-primary transition-colors duration-state-change ease-state-change">
                <span class="truncate">Play song →</span>
              </button>
            </footer>
            <p id="inspector-status" role="status" class="font-body text-body-sm text-electric-cyan m-0 empty:hidden"></p>
          </article>

          <!-- Bottom 2 Panels Side-by-Side: Up Next + Playlists -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md items-stretch">
            <!-- Up Next Session Queue Panel -->
            <section aria-label="Play queue" class="min-w-0 bg-dark-surface-container-low border border-electric-cyan/30 rounded-md p-gutter-md flex flex-col gap-gutter-sm cyber-panel">
              <header class="flex items-center justify-between gap-1.5">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="material-symbols-outlined text-title-lg text-acid-lime shrink-0" aria-hidden="true">queue_music</span>
                  <h2 class="font-headline text-title-md text-dark-on-surface truncate m-0">
                    Up next (<span id="queue-count" class="tabular-nums">0</span>)
                  </h2>
                </div>
                <button id="clear-queue-btn" type="button" class="px-2 py-0.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-label text-label-sm hover:border-dark-error hover:text-dark-error transition-colors duration-state-change ease-state-change shrink-0">
                  Clear
                </button>
              </header>

              <div class="flex items-center justify-between gap-2 px-gutter-sm py-1.5 bg-dark-surface-container border border-border-subtle rounded-sm">
                <span class="font-label text-body-sm text-dark-on-surface truncate" title="Launch next queued track after results">Auto-start next</span>
                <button id="autostart-toggle" type="button" role="switch" aria-checked="true" aria-label="Auto-start next song" class="relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border border-border-subtle bg-acid-lime transition-colors duration-state-change ease-state-change">
                  <span id="autostart-knob" class="pointer-events-none inline-block h-5 w-5 translate-x-5 rounded-full bg-dark-background transition-transform duration-state-change ease-state-change"></span>
                </button>
              </div>

              <div id="queue-list" class="flex flex-col gap-1.5 max-h-36 overflow-y-auto pr-0.5"></div>
              <div id="queue-empty" class="flex-1 flex items-center justify-center p-gutter-sm border border-dashed border-border-subtle rounded-sm text-center">
                <p class="font-body text-body-sm text-dark-on-surface-variant m-0">Queue is empty.</p>
              </div>

              <footer class="mt-auto flex items-center justify-between gap-2 pt-1">
                <span id="queue-total-duration" class="font-mono text-body-sm tabular-nums text-dark-on-surface-variant shrink-0">0:00</span>
                <button id="play-queue-btn" type="button" class="inline-flex items-center justify-center gap-1 px-gutter-md py-1.5 bg-acid-lime text-dark-background rounded-sm font-label text-label-md hover:bg-dark-primary transition-colors duration-state-change ease-state-change shrink-0">
                  Play queue →
                </button>
              </footer>
            </section>

            <!-- Saved Playlists Panel -->
            <section aria-label="Saved playlists" class="min-w-0 bg-dark-surface-container-low border border-electric-cyan/30 rounded-md p-gutter-md flex flex-col gap-gutter-sm cyber-panel">
              <header class="flex items-center justify-between gap-1.5">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="material-symbols-outlined text-title-lg text-electric-cyan shrink-0" aria-hidden="true">library_music</span>
                  <h2 class="font-headline text-title-md text-dark-on-surface truncate m-0">
                    Playlists (<span id="playlists-count" class="tabular-nums">0</span>)
                  </h2>
                </div>
              </header>

              <form id="home-playlist-create-form" class="flex items-center gap-1">
                <input id="home-playlist-name" type="text" maxlength="80" placeholder="New playlist" class="flex-1 min-w-0 px-gutter-sm py-1 bg-dark-surface-container text-dark-on-surface placeholder-dark-outline border border-border-subtle rounded-sm font-body text-body-sm focus:border-acid-lime focus:ring-0">
                <button type="submit" class="px-2 py-1 bg-dark-surface-container text-acid-lime border border-acid-lime/60 rounded-sm font-label text-label-sm hover:bg-dark-surface-container-high transition-colors duration-state-change ease-state-change shrink-0">Create</button>
              </form>

              <div class="flex items-center gap-1">
                <select id="home-playlist-select" aria-label="Select playlist" class="flex-1 min-w-0 px-gutter-sm py-1 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-body text-body-sm focus:border-acid-lime focus:ring-0"></select>
                <button id="home-playlist-delete-btn" type="button" aria-label="Delete selected playlist" title="Delete playlist" class="px-2 py-1 bg-dark-surface-container text-dark-on-surface-variant border border-border-subtle rounded-sm font-label text-label-sm hover:border-dark-error hover:text-dark-error transition-colors duration-state-change ease-state-change shrink-0">Del</button>
              </div>

              <div id="home-playlist-tracks" class="flex flex-col gap-1.5 max-h-36 overflow-y-auto pr-0.5"></div>
              <div id="home-playlist-empty" class="flex-1 flex items-center justify-center p-gutter-sm border border-dashed border-border-subtle rounded-sm text-center">
                <p class="font-body text-body-sm text-dark-on-surface-variant m-0">Create a playlist or click + above.</p>
              </div>

              <footer class="mt-auto flex items-center justify-end pt-1">
                <button id="home-playlist-play-btn" type="button" class="w-full inline-flex items-center justify-center gap-1 px-gutter-md py-1.5 bg-electric-cyan text-dark-background rounded-sm font-label text-label-md hover:bg-dark-tertiary-container transition-colors duration-state-change ease-state-change">
                  Play playlist →
                </button>
              </footer>
            </section>
          </div>
        </aside>
      </div>
    </div>

    <!-- Floating Jump to Top Button -->
    <button id="jump-to-top-btn" type="button" hidden aria-label="Jump to top" title="Jump to top"
      class="fixed bottom-5 left-5 z-40 inline-flex items-center gap-1.5 px-gutter-md py-gutter-sm bg-dark-surface-container-lowest/95 text-acid-lime border border-acid-lime/70 rounded-sm cyber-glow-lime font-label text-label-md hover:bg-acid-lime hover:text-dark-background transition-colors duration-state-change ease-state-change">
      <span class="material-symbols-outlined text-title-md" aria-hidden="true">arrow_upward</span>
      <span>Jump to top</span>
    </button>

    <!-- Import Song Modal -->
    <dialog id="import-song-modal" aria-labelledby="import-song-modal-title" class="w-full max-w-2xl bg-dark-surface-container-low text-dark-on-surface border border-electric-cyan/40 rounded-md p-gutter-xl cyber-panel backdrop:bg-dark-scrim/80">
      <header class="flex items-start justify-between gap-gutter-md mb-gutter-lg">
        <h2 id="import-song-modal-title" class="font-display text-display-md text-dark-on-surface cyber-text-glow m-0">
          Import song<span class="text-acid-lime">.</span>
        </h2>
        <button id="import-song-close-btn" type="button" aria-label="Close import song dialog" class="inline-flex items-center justify-center w-9 h-9 bg-dark-surface-container text-dark-on-surface-variant border border-border-subtle rounded-sm hover:text-dark-on-surface hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
          <span class="material-symbols-outlined text-title-lg" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="flex flex-col gap-gutter-lg">
        <div class="flex flex-col gap-gutter-xs">
          <label for="import-package-input" class="font-label text-label-md text-dark-on-surface-variant">Song package (.con, _rb3con)</label>
          <div class="flex items-center gap-gutter-sm px-gutter-md py-gutter-sm bg-dark-surface-container-lowest border border-border-subtle rounded-sm">
            <label for="import-package-input" class="cursor-pointer px-gutter-md py-gutter-xs bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-label text-label-md hover:border-acid-lime transition-colors duration-state-change ease-state-change">Browse…</label>
            <input id="import-package-input" type="file" accept=".con,_rb3con" class="sr-only">
            <span id="import-package-name" class="font-body text-body-md text-dark-on-surface-variant truncate">No file selected.</span>
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-md">
          <div class="flex flex-col gap-gutter-xs">
            <label for="import-song-select" class="font-label text-label-md text-dark-on-surface-variant">Song</label>
            <select id="import-song-select" class="w-full px-gutter-md py-gutter-sm bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-body text-body-md focus:border-electric-cyan focus:ring-0"></select>
          </div>
          <div class="flex flex-col gap-gutter-xs">
            <label for="import-audio-select" class="font-label text-label-md text-dark-on-surface-variant">Audio</label>
            <select id="import-audio-select" class="w-full px-gutter-md py-gutter-sm bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-body text-body-md focus:border-electric-cyan focus:ring-0">
              <option value="package">Package audio</option>
              <option value="file">Audio file</option>
              <option value="youtube">YouTube link</option>
            </select>
          </div>
          <div class="flex flex-col gap-gutter-xs">
            <label for="import-instrument-select" class="font-label text-label-md text-dark-on-surface-variant">Instrument</label>
            <select id="import-instrument-select" class="w-full px-gutter-md py-gutter-sm bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-body text-body-md focus:border-electric-cyan focus:ring-0"></select>
          </div>
          <div class="flex flex-col gap-gutter-xs">
            <label for="import-difficulty-select" class="font-label text-label-md text-dark-on-surface-variant">Difficulty</label>
            <select id="import-difficulty-select" class="w-full px-gutter-md py-gutter-sm bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-body text-body-md focus:border-electric-cyan focus:ring-0"></select>
          </div>
        </div>
        <div id="import-audio-file-wrap" hidden class="flex flex-col gap-gutter-xs">
          <label for="import-audio-file" class="font-label text-label-md text-dark-on-surface-variant">Audio file</label>
          <input id="import-audio-file" type="file" accept="audio/*,.ogg,.mp3,.wav,.m4a,.flac,.opus" class="text-body-sm text-dark-on-surface-variant">
        </div>
        <div id="import-youtube-wrap" hidden class="flex flex-col gap-gutter-xs">
          <label for="import-youtube-link" class="font-label text-label-md text-dark-on-surface-variant">YouTube link</label>
          <input id="import-youtube-link" type="url" placeholder="https://youtu.be/…" class="w-full px-gutter-md py-gutter-sm bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-body text-body-md focus:border-electric-cyan focus:ring-0">
        </div>
        <div id="import-offset-wrap" hidden class="flex items-center gap-gutter-sm">
          <label for="import-offset-input" class="font-label text-label-md text-dark-on-surface-variant">Audio offset (s)</label>
          <input id="import-offset-input" type="number" step="0.01" min="-30" max="30" value="0" class="w-28 px-gutter-md py-gutter-sm bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-mono text-mono-sm">
        </div>
        <p id="import-song-status" role="status" class="font-body text-body-md text-dark-on-surface m-0">Choose a song package (.con or _rb3con).</p>
        <p class="font-body text-body-sm text-dark-on-surface-variant m-0">The offset shifts the audio against the chart: positive when the song starts later in the audio than in the chart. A YouTube video also plays behind the highway.</p>
      </div>
      <footer class="flex flex-wrap items-center justify-end gap-gutter-sm mt-gutter-xl pt-gutter-md border-t border-border-subtle">
        <button id="import-song-cancel-btn" type="button" class="px-gutter-lg py-gutter-sm bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:bg-dark-surface-container-high transition-colors duration-state-change ease-state-change">Cancel</button>
        <button id="import-song-play-btn" type="button" disabled class="inline-flex items-center justify-center gap-gutter-xs px-gutter-xl py-gutter-sm bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-label-lg hover:bg-dark-primary transition-colors duration-state-change ease-state-change">Play song →</button>
      </footer>
    </dialog>

    <!-- Settings Modal (Merged Lane Keys + Music Folders) -->
    <dialog id="settings-modal" aria-labelledby="settings-modal-title" class="w-full max-w-2xl bg-dark-surface-container-low text-dark-on-surface border border-electric-cyan/40 rounded-md p-gutter-xl cyber-panel backdrop:bg-dark-scrim/80">
      <header class="flex items-start justify-between gap-gutter-md mb-gutter-lg">
        <div class="flex flex-col gap-gutter-sm">
          <h2 id="settings-modal-title" class="font-display text-display-md text-dark-on-surface cyber-text-glow m-0">
            Settings<span class="text-acid-lime">.</span>
          </h2>
          <div role="tablist" aria-label="Settings sections" class="flex flex-wrap items-center gap-gutter-xs">
            <button id="settings-tab-controls" type="button" role="tab" aria-selected="true" aria-controls="settings-panel-controls" class="px-gutter-md py-gutter-xs bg-dark-surface-container text-acid-lime border border-acid-lime rounded-sm font-label text-label-md transition-colors duration-state-change ease-state-change">Lane keys</button>
            <button id="settings-tab-catalog" type="button" role="tab" aria-selected="false" aria-controls="settings-panel-catalog" class="px-gutter-md py-gutter-xs bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-md hover:border-electric-cyan transition-colors duration-state-change ease-state-change">Database catalog</button>
            <button id="settings-tab-folders" type="button" role="tab" aria-selected="false" aria-controls="settings-panel-folders" class="px-gutter-md py-gutter-xs bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-md hover:border-electric-cyan transition-colors duration-state-change ease-state-change">Music folders</button>
          </div>
        </div>
        <button id="settings-close-btn" type="button" aria-label="Close settings dialog" class="inline-flex items-center justify-center w-9 h-9 bg-dark-surface-container text-dark-on-surface-variant border border-border-subtle rounded-sm hover:text-dark-on-surface hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
          <span class="material-symbols-outlined text-title-lg" aria-hidden="true">close</span>
        </button>
      </header>

      <section id="settings-panel-controls" role="tabpanel" aria-labelledby="settings-tab-controls" class="flex flex-col gap-gutter-lg mb-gutter-xl">
        <div class="flex flex-col gap-gutter-xs">
          <h3 class="font-headline text-headline-md text-dark-on-surface m-0">Lane keys</h3>
          <p class="font-body text-body-sm text-dark-on-surface-variant m-0">Choose a slot, then press a key. Assigning a key already in use swaps the two slots.</p>
        </div>
        <div id="settings-lane-slots" class="flex flex-wrap gap-gutter-sm"></div>
        <p id="settings-keys-status" role="status" class="font-body text-body-sm text-electric-cyan m-0 empty:hidden"></p>
      </section>

      <section id="settings-panel-catalog" role="tabpanel" aria-labelledby="settings-tab-catalog" hidden class="flex flex-col gap-gutter-md mb-gutter-xl">
        <div class="flex flex-wrap items-center justify-between gap-gutter-sm">
          <div class="flex flex-col gap-gutter-xs">
            <h3 class="font-headline text-headline-md text-dark-on-surface m-0">Database catalog</h3>
            <p id="catalog-auth-status" class="font-body text-body-sm text-dark-on-surface-variant m-0">Sign in as admin to import or manage songs in Firestore.</p>
          </div>
          <div class="flex items-center gap-gutter-xs">
            <button id="btn-catalog-refresh" type="button" class="px-gutter-md py-gutter-xs bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-md hover:border-electric-cyan">Refresh</button>
            <button id="btn-catalog-signin" type="button" class="px-gutter-md py-gutter-xs bg-acid-lime text-dark-background rounded-sm font-label text-label-md hover:bg-dark-primary">Sign in with Google</button>
            <button id="btn-catalog-signout" type="button" hidden class="px-gutter-md py-gutter-xs bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-md hover:border-dark-error hover:text-dark-error">Sign out</button>
          </div>
        </div>

        <div id="catalog-admin-controls" hidden class="flex flex-col gap-gutter-md pt-gutter-sm border-t border-border-subtle">
          <div class="flex flex-col gap-gutter-xs">
            <label for="catalog-manifest-input" class="font-label text-label-md text-dark-on-surface-variant">Import songs-manifest.json (generated by scripts/upload-songs-to-r2.mjs)</label>
            <div class="flex flex-wrap items-center gap-gutter-sm">
              <label for="catalog-manifest-input" class="cursor-pointer px-gutter-md py-gutter-sm bg-dark-surface-container text-acid-lime border border-acid-lime/60 rounded-sm font-label text-label-md hover:bg-dark-surface-container-high">Choose manifest JSON…</label>
              <input id="catalog-manifest-input" type="file" accept="application/json,.json" class="sr-only">
              <span id="catalog-import-status" role="status" class="font-body text-body-sm text-electric-cyan"></span>
            </div>
          </div>

          <form id="catalog-add-form" class="flex flex-col gap-gutter-sm p-gutter-md bg-dark-surface-container-lowest border border-border-subtle rounded-sm">
            <span class="font-label text-label-md text-dark-on-surface">Add or update a single song</span>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-gutter-xs">
              <input name="title" type="text" required maxlength="240" placeholder="Title *" class="px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs text-body-sm focus:border-acid-lime focus:ring-0">
              <input name="artist" type="text" maxlength="240" placeholder="Artist" class="px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs text-body-sm focus:border-acid-lime focus:ring-0">
              <input name="album" type="text" maxlength="240" placeholder="Album" class="px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs text-body-sm focus:border-acid-lime focus:ring-0">
              <input name="genre" type="text" maxlength="120" placeholder="Genre" class="px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs text-body-sm focus:border-acid-lime focus:ring-0">
              <input name="bpm" type="number" step="0.01" min="1" max="1000" value="120" placeholder="BPM" class="px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-mono text-body-sm focus:border-acid-lime focus:ring-0">
              <input name="year" type="number" min="1900" max="2100" placeholder="Year" class="px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-mono text-body-sm focus:border-acid-lime focus:ring-0">
            </div>
            <input name="midiUrl" type="url" required maxlength="1024" placeholder="MIDI chart URL (https://.../chart.mid) *" class="px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-mono text-body-sm focus:border-acid-lime focus:ring-0">
            <input name="coverArtUrl" type="url" maxlength="1024" placeholder="Cover art URL (https://.../cover.png)" class="px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-mono text-body-sm focus:border-acid-lime focus:ring-0">
            <input name="audioUrl" type="url" maxlength="1024" placeholder="Audio URL (https://.../audio.ogg)" class="px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-mono text-body-sm focus:border-acid-lime focus:ring-0">
            <input name="previewUrl" type="url" maxlength="1024" placeholder="Preview 10s snippet URL (https://.../preview.ogg)" class="px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-mono text-body-sm focus:border-acid-lime focus:ring-0">
            <div class="flex flex-wrap items-center justify-between gap-gutter-sm">
              <span class="font-body text-body-sm text-dark-on-surface-variant">Parts:
                <label class="ml-2"><input type="checkbox" name="part_lead" checked> Lead</label>
                <label class="ml-2"><input type="checkbox" name="part_bass" checked> Bass</label>
                <label class="ml-2"><input type="checkbox" name="part_drums" checked> Drums</label>
                <label class="ml-2"><input type="checkbox" name="part_keys"> Keys (N/A)</label>
              </span>
              <button type="submit" class="px-gutter-md py-1.5 bg-electric-cyan text-dark-background rounded-xs font-label text-label-md hover:bg-dark-tertiary-container">Save song</button>
            </div>
            <div class="grid grid-cols-3 gap-gutter-xs pt-gutter-xs border-t border-border-subtle/50">
              <label class="flex items-center justify-between gap-1 text-body-sm text-dark-on-surface-variant">
                <span>Lead diff</span>
                <select name="diff_lead" class="px-1.5 py-1 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-mono text-body-sm">
                  <option value="">N/A</option><option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5</option>
                </select>
              </label>
              <label class="flex items-center justify-between gap-1 text-body-sm text-dark-on-surface-variant">
                <span>Bass diff</span>
                <select name="diff_bass" class="px-1.5 py-1 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-mono text-body-sm">
                  <option value="">N/A</option><option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5</option>
                </select>
              </label>
              <label class="flex items-center justify-between gap-1 text-body-sm text-dark-on-surface-variant">
                <span>Drums diff</span>
                <select name="diff_drums" class="px-1.5 py-1 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-mono text-body-sm">
                  <option value="">N/A</option><option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5</option>
                </select>
              </label>
            </div>
          </form>
        </div>

        <p id="catalog-status-msg" role="status" class="font-body text-body-sm text-dark-on-surface-variant m-0"></p>
      </section>

      <section id="settings-panel-folders" role="tabpanel" aria-labelledby="settings-tab-folders" hidden class="flex flex-col gap-gutter-md mb-gutter-xl">
        <div class="flex flex-col gap-gutter-xs">
          <h3 class="font-headline text-headline-md text-dark-on-surface m-0">Music folders</h3>
          <label for="folder-path-input" class="font-label text-label-md text-dark-on-surface-variant">Folder path</label>
          <div class="flex flex-wrap items-center gap-gutter-sm">
            <input id="folder-path-input" type="text" placeholder="C:\\Music\\Rock Band" class="flex-1 min-w-[14rem] px-gutter-md py-gutter-sm bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-mono text-mono-sm placeholder:text-dark-outline focus:border-electric-cyan focus:ring-0">
            <button id="btn-add-folder" type="button" class="px-gutter-md py-gutter-sm bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-md hover:border-acid-lime transition-colors duration-state-change ease-state-change">Add folder</button>
            <button id="btn-check-folders" type="button" class="px-gutter-md py-gutter-sm bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-md hover:border-electric-cyan transition-colors duration-state-change ease-state-change">Check for changes</button>
          </div>
          <p id="folder-scan-status" role="status" class="font-body text-body-sm text-dark-on-surface-variant m-0">WebFest scans .con and _rb3con files in these folders and their subfolders.</p>
        </div>
        <ul id="music-folders-list" class="flex flex-col gap-gutter-sm list-none p-0 m-0"></ul>
      </section>

      <footer class="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-md border-t border-border-subtle">
        <button id="settings-reset-btn" type="button" class="px-gutter-lg py-gutter-sm bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:bg-dark-surface-container-high transition-colors duration-state-change ease-state-change">Reset defaults</button>
        <button id="settings-done-btn" type="button" class="px-gutter-lg py-gutter-sm bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-label-lg hover:bg-dark-primary transition-colors duration-state-change ease-state-change">Done</button>
      </footer>
    </dialog>
  `;

  const el = sel => root.querySelector(sel);

  function buildTracksFromIndex(idx) {
    const out = [];
    for (const file of idx.files || []) {
      if (file.status !== "ready") continue;
      for (const song of file.songs || []) {
        const seconds = Math.round(song.length || 0);
        const parts = song.parts || {};
        out.push({
          id: `${file.id}/${song.id}`,
          key: `${file.id}/${song.id}`,
          fileId: file.id,
          songId: song.id,
          title: song.title || file.name,
          artist: song.artist || "Unknown artist",
          album: song.album || "Unknown album",
          year: song.year ? String(song.year) : "",
          genre: song.genre || "Unknown",
          bpm: song.bpm || 120,
          seconds,
          duration: fmtTime(seconds),
          source: file.shared ? "server" : "local",
          packageName: file.name,
          parts,
          artId: song.artId || "",
          artUrl: song.artId ? (getCachedArtworkUrl(song.artId) || "") : "",
        });
      }
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }

  function populateFilters() {
    const artists = [...new Set(tracks.map(t => t.artist))].sort();
    const years = [...new Set(tracks.map(t => t.year).filter(Boolean))].sort((a, b) => b.localeCompare(a));
    const genres = [...new Set(tracks.map(t => t.genre))].sort();
    const setOpts = (select, label, items, current) => {
      select.innerHTML = `<option value="all">${label}</option>` + items.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
      select.value = items.includes(current) ? current : "all";
    };
    setOpts(el("#filter-artist"), "All artists", artists, homeState.artist);
    setOpts(el("#filter-year"), "All", years, homeState.year);
    setOpts(el("#filter-genre"), "All genres", genres, homeState.genre);
    updateAlbumFilter();
  }

  function updateAlbumFilter() {
    const relevant = homeState.artist === "all" ? tracks : tracks.filter(t => t.artist === homeState.artist);
    const albums = [...new Set(relevant.map(t => t.album))].sort();
    const albumSel = el("#filter-album");
    albumSel.innerHTML = `<option value="all">${homeState.artist === "all" ? "All albums" : "All by " + esc(homeState.artist)}</option>` +
      albums.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join("");
    if (albums.includes(homeState.album)) albumSel.value = homeState.album;
    else { homeState.album = "all"; albumSel.value = "all"; }
  }

  function filteredTracks() {
    const q = homeState.search.trim().toLowerCase();
    return tracks.filter(t => {
      if (homeState.source !== "all" && t.source !== homeState.source) return false;
      if (homeState.artist !== "all" && t.artist !== homeState.artist) return false;
      if (homeState.album !== "all" && t.album !== homeState.album) return false;
      if (homeState.year !== "all" && t.year !== homeState.year) return false;
      if (homeState.genre !== "all" && t.genre !== homeState.genre) return false;
      if (homeState.instrument !== "all" && !t.parts[homeState.instrument]) return false;
      if (homeState.rating !== "all") {
        const checkParts = homeState.instrument !== "all"
          ? [homeState.instrument]
          : RATING_PARTS.filter(p => Boolean(t.parts[p]));
        if (homeState.rating === "unrated") {
          if (!trackNeedsRating(t)) return false;
        } else if (homeState.rating === "rated") {
          if (!checkParts.some(p => getTrackPartRating(t, p) !== null)) return false;
        } else {
          const targetRating = Number(homeState.rating);
          if (!checkParts.some(p => getTrackPartRating(t, p) === targetRating)) return false;
        }
      }
      if (q && !`${t.title} ${t.artist} ${t.album} ${t.genre} ${t.packageName}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderSourceCounts() {
    const serverCount = tracks.filter(t => t.source === "server").length;
    const localCount = tracks.length - serverCount;
    const unratedCount = tracks.filter(trackNeedsRating).length;
    const unratedEl = el("#unrated-count");
    if (unratedEl) unratedEl.textContent = String(unratedCount);
    const unratedBtn = el("#filter-unrated-btn");
    if (unratedBtn) {
      const active = homeState.rating === "unrated";
      unratedBtn.className = active
        ? "px-gutter-md py-1.5 bg-electric-cyan text-dark-background border border-electric-cyan rounded-sm font-label text-label-md transition-colors duration-state-change ease-state-change"
        : "px-gutter-md py-1.5 bg-dark-surface-container text-electric-cyan border border-electric-cyan/40 rounded-sm font-label text-label-md hover:border-electric-cyan transition-colors duration-state-change ease-state-change";
    }
    const map = { all: `All (${tracks.length})`, server: `Server (${serverCount})`, local: `Local PC (${localCount})` };
    root.querySelectorAll(".source-pill").forEach(pill => {
      const key = pill.dataset.sourceFilter;
      pill.textContent = map[key];
      const active = key === homeState.source;
      pill.className = active
        ? "source-pill px-gutter-lg py-gutter-sm bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-label-lg transition-colors duration-state-change ease-state-change"
        : "source-pill px-gutter-lg py-gutter-sm bg-transparent text-dark-on-surface hover:bg-dark-surface-container-high rounded-sm font-label text-label-lg transition-colors duration-state-change ease-state-change";
    });
  }

  function getSelectedTrack() {
    return tracks.find(t => t.id === homeState.selectedId) || null;
  }

  function ensureValidPartAndDiff(track) {
    if (!track) return { part: "lead", level: "normal" };
    const partIds = Object.keys(track.parts || {});
    const part = partIds.includes(homeState.selectedPart) ? homeState.selectedPart : (partIds[0] || "lead");
    const levels = track.parts?.[part] || [];
    const level = levels.includes(homeState.selectedDifficulty)
      ? homeState.selectedDifficulty
      : (levels.includes("normal") ? "normal" : (levels[0] || "normal"));
    homeState.selectedPart = part;
    homeState.selectedDifficulty = level;
    return { part, level };
  }

  function ensureArtworkLoaded(track) {
    if (track?.coverArtUrl) return;
    const artId = track?.artId;
    if (!artId || getCachedArtworkUrl(artId) !== undefined) return;
    void loadDecodedArtwork(track).then(url => {
      for (const item of tracks) {
        if (item.artId === artId) item.artUrl = url;
      }
      if (closed || !url) return;
      const list = el("#track-list");
      if (list) {
        for (const slot of list.querySelectorAll(`[data-art-slot="${CSS.escape(artId)}"]`)) {
          const existingImg = slot.querySelector("img");
          if (existingImg) {
            existingImg.src = url;
          } else {
            const title = slot.dataset.artTitle || track.title;
            slot.innerHTML = renderArtwork(url, title);
          }
        }
      }
      const selected = getSelectedTrack();
      if (selected && selected.artId === artId) {
        const heroMedia = el("#inspector-artwork-media");
        if (heroMedia) {
          const existingImg = heroMedia.querySelector("img");
          if (existingImg) existingImg.src = url;
          else heroMedia.innerHTML = renderArtwork(url, selected.title);
        }
      }
    });
  }

  function buildTrackRowHtml(t) {
    const selected = t.id === homeState.selectedId;
    const borderClass = selected
      ? "border-2 border-ember-coral bg-dark-surface-container"
      : "border border-border-subtle bg-dark-surface-container-low hover:bg-dark-surface-container hover:border-dark-outline";
    const badge = t.midiUrl
      ? `<span class="px-gutter-sm py-0.5 bg-dark-surface-container-lowest border border-border-subtle rounded-xs font-label text-label-sm uppercase text-electric-cyan shrink-0">DB</span>`
      : t.source === "server"
        ? `<span class="px-gutter-sm py-0.5 bg-dark-surface-container-lowest border border-border-subtle rounded-xs font-label text-label-sm uppercase text-electric-cyan shrink-0">SERVER</span>`
        : `<span class="px-gutter-sm py-0.5 bg-dark-surface-container-lowest border border-border-subtle rounded-xs font-label text-label-sm uppercase text-acid-lime shrink-0">.CON</span>`;
    const partBadges = Object.keys(t.parts).map((part, i) => {
      const rating = getTrackPartRating(t, part);
      const ratingText = formatPartRating(t, part);
      const ratingCls = rating ? "text-dark-on-surface" : "text-dark-on-surface-variant";
      return `<span class="px-2 py-0.5 bg-dark-surface-container-lowest border border-border-subtle border-b-2 ${LANE_BORDER[i % 5]} rounded-xs font-label text-label-md text-dark-on-surface whitespace-nowrap shrink-0">${esc(PART_NAMES[part] || part)} · <span class="${ratingCls}">${ratingText}</span></span>`;
    }).join("");

    const currentArt = t.coverArtUrl || (t.artId ? (getCachedArtworkUrl(t.artId) || "") : "");
    const artSlotAttr = !t.coverArtUrl && t.artId ? ` data-art-slot="${esc(t.artId)}" data-art-title="${esc(t.title)}"` : "";
    return `
      <div role="button" tabindex="0" data-track-id="${esc(t.id)}"
        class="track-row group relative flex items-stretch justify-between ${borderClass} rounded-md overflow-hidden transition-colors duration-state-change ease-state-change cursor-pointer">
        <div${artSlotAttr} class="relative w-28 sm:w-32 shrink-0 self-stretch bg-dark-surface-container-lowest border-r border-border-subtle flex items-center justify-center overflow-hidden">
          ${renderArtwork(currentArt, t.title)}
          <div class="wf-row-preview-overlay wf-preview-overlay" hidden></div>
        </div>
        <div class="flex-1 min-w-0 flex flex-col justify-between gap-2 p-gutter-md pr-24">
          <div class="flex items-start justify-between gap-2 min-w-0">
            <div class="flex items-center gap-2 min-w-0">
              <h3 class="font-title text-title-lg text-dark-on-surface truncate m-0">${esc(t.title)}</h3>
              ${badge}
            </div>
            <span class="font-mono text-title-md tabular-nums text-dark-on-surface-variant shrink-0">${esc(t.duration)}</span>
          </div>
          <p class="font-body text-body-md text-dark-on-surface-variant truncate m-0">${esc([t.artist, t.album, t.year].filter(Boolean).join(" · "))}</p>
          <div class="flex flex-nowrap items-center gap-1.5 overflow-x-auto wf-no-scrollbar">
            ${partBadges}
          </div>
        </div>
        <div class="absolute bottom-2 right-2 flex items-center gap-1.5">
          <button type="button" data-highscores="${esc(t.id)}" aria-label="Highscores for ${esc(t.title)}" title="Highscores"
            class="w-9 h-9 inline-flex items-center justify-center bg-dark-surface-container-lowest/90 text-electric-cyan border border-electric-cyan/40 rounded-sm hover:bg-electric-cyan hover:text-dark-background transition-all duration-150">
            <span class="material-symbols-outlined text-title-lg" aria-hidden="true">emoji_events</span>
          </button>
          <button type="button" data-queue-add="${esc(t.id)}" aria-label="Add ${esc(t.title)} to queue" title="Add to queue"
            class="wf-card-queue-btn w-9 h-9 inline-flex items-center justify-center bg-dark-surface-container-lowest/90 text-acid-lime border border-acid-lime/50 rounded-sm hover:bg-acid-lime hover:text-dark-background transition-all duration-150">
            <span class="material-symbols-outlined text-title-lg" aria-hidden="true">playlist_add</span>
          </button>
        </div>
      </div>
    `;
  }

  function bindTrackRows(container) {
    container.forEach(row => {
      const track = tracks.find(t => t.id === row.dataset.trackId);
      row.addEventListener("click", e => {
        if (e.target.closest("[data-queue-add]") || e.target.closest("[data-highscores]")) return;
        const prevSelected = el("#track-list .track-row.border-ember-coral");
        if (prevSelected && prevSelected !== row) {
          prevSelected.classList.remove("border-2", "border-ember-coral", "bg-dark-surface-container");
          prevSelected.classList.add("border", "border-border-subtle", "bg-dark-surface-container-low", "hover:bg-dark-surface-container", "hover:border-dark-outline");
        }
        homeState.selectedId = row.dataset.trackId;
        row.classList.remove("border", "border-border-subtle", "bg-dark-surface-container-low", "hover:bg-dark-surface-container", "hover:border-dark-outline");
        row.classList.add("border-2", "border-ember-coral", "bg-dark-surface-container");
        renderInspector();
      });
      row.addEventListener("mouseenter", () => {
        if (track) scheduleHoverPreview(track, 150);
      });
      row.addEventListener("mouseleave", () => {
        fadeOutPreview(0.25);
      });
    });

    container.forEach(row => {
      const qBtn = row.querySelector("[data-queue-add]");
      qBtn?.addEventListener("click", e => {
        e.stopPropagation();
        addToQueue(qBtn.dataset.queueAdd);
      });
      const hsBtn = row.querySelector("[data-highscores]");
      hsBtn?.addEventListener("click", e => {
        e.stopPropagation();
        const track = tracks.find(t => t.id === hsBtn.dataset.highscores);
        if (track) openHighscoresModal(track);
      });
    });
  }

  function updateSentinelUI(totalFiltered, shownCount) {
    const sentinel = el("#track-list-sentinel");
    if (!sentinel) return;
    const hasMoreLocal = shownCount < totalFiltered;
    if (!hasMoreLocal && !isCatalogStreaming) {
      sentinel.hidden = true;
      sentinel.innerHTML = "";
      return;
    }
    sentinel.hidden = false;
    if (isCatalogStreaming) {
      sentinel.innerHTML = `
        <span class="wf-spinner wf-spinner-sm" aria-hidden="true"></span>
        <span>${hasMoreLocal ? `Showing ${shownCount} of ${totalFiltered} · loading more from database (${streamedLoadedCount} fetched)…` : `Loading more songs from database (${streamedLoadedCount} fetched)…`}</span>
      `;
    } else if (hasMoreLocal) {
      sentinel.innerHTML = `
        <span class="wf-spinner wf-spinner-sm" aria-hidden="true"></span>
        <span>Showing ${shownCount} of ${totalFiltered} tracks</span>
        <button type="button" id="track-list-load-more-btn" class="px-gutter-md py-1 bg-dark-surface-container text-electric-cyan border border-electric-cyan/40 rounded-xs font-label text-label-sm hover:border-electric-cyan">Load more</button>
      `;
      sentinel.querySelector("#track-list-load-more-btn")?.addEventListener("click", appendMoreTracks);
    }
  }

  function appendMoreTracks() {
    if (closed) return;
    const list = el("#track-list");
    if (!list || !renderedTrackItems.length) return;
    const currentRows = list.querySelectorAll(".track-row").length;
    if (currentRows >= renderedTrackItems.length) return;
    const nextLimit = Math.min(renderedTrackItems.length, currentRows + CATALOG_PAGE_SIZE);
    renderedLimit = nextLimit;
    const slice = renderedTrackItems.slice(currentRows, nextLimit);
    if (!slice.length) return;
    const startIdx = currentRows;
    list.insertAdjacentHTML("beforeend", slice.map(buildTrackRowHtml).join(""));
    const allRows = [...list.querySelectorAll(".track-row")];
    const newRows = allRows.slice(startIdx);
    bindTrackRows(newRows);
    updatePreviewVisuals();
    for (const t of slice) ensureArtworkLoaded(t);
    updateSentinelUI(renderedTrackItems.length, allRows.length);
  }

  function ensureSentinelObserver() {
    const sentinel = el("#track-list-sentinel");
    if (!sentinel || sentinelObserver || typeof IntersectionObserver === "undefined") return;
    sentinelObserver = new IntersectionObserver(entries => {
      if (closed) return;
      if (entries.some(entry => entry.isIntersecting)) {
        appendMoreTracks();
      }
    }, { rootMargin: "320px 0px" });
    sentinelObserver.observe(sentinel);
  }

  function renderTrackList({ ensureSelectedVisible = false } = {}) {
    const list = el("#track-list");
    const empty = el("#empty-state");
    const loadingBox = el("#catalog-loading-state");
    const items = filteredTracks();
    renderedTrackItems = items;
    el("#visible-count").textContent = String(items.length);

    if (!items.length) {
      list.innerHTML = "";
      if (isCatalogLoading) {
        if (loadingBox) loadingBox.hidden = false;
        empty.hidden = true;
      } else {
        if (loadingBox) loadingBox.hidden = true;
        empty.hidden = false;
        el("#empty-state-msg").textContent = tracks.length
          ? "Clear your filters to see all available tracks."
          : "No songs in the database yet. Run scripts/upload-songs-to-r2.mjs and import songs-manifest.json under Settings → Database catalog, or click Import song for a local .con file.";
      }
      updateSentinelUI(0, 0);
      return;
    }

    if (loadingBox) loadingBox.hidden = true;
    empty.hidden = true;

    let selIdx = items.findIndex(t => t.id === homeState.selectedId);
    if (selIdx < 0) {
      homeState.selectedId = items[0].id;
      selIdx = 0;
    }
    if (ensureSelectedVisible && selIdx >= renderedLimit) {
      renderedLimit = Math.min(items.length, selIdx + 10);
    }

    const visibleSlice = items.slice(0, renderedLimit);
    list.innerHTML = visibleSlice.map(buildTrackRowHtml).join("");
    bindTrackRows([...list.querySelectorAll(".track-row")]);
    updatePreviewVisuals();
    for (const t of visibleSlice) ensureArtworkLoaded(t);
    updateSentinelUI(items.length, visibleSlice.length);
    ensureSentinelObserver();
  }

  function closeInspectorMenus() {
    el("#instrument-dropdown-menu").hidden = true;
    el("#inspector-instrument-btn").setAttribute("aria-expanded", "false");
    el("#difficulty-dropdown-menu").hidden = true;
    el("#inspector-difficulty-btn").setAttribute("aria-expanded", "false");
    el("#playlist-popover").hidden = true;
    el("#inspector-add-playlist-btn").setAttribute("aria-expanded", "false");
  }

  function renderInspector() {
    const inspector = el("#track-inspector");
    const t = getSelectedTrack();
    if (!t) {
      inspector.hidden = true;
      return;
    }
    inspector.hidden = false;
    const heroArt = t.coverArtUrl || (t.artId ? (getCachedArtworkUrl(t.artId) || "") : "");
    el("#inspector-artwork-media").innerHTML = renderArtwork(heroArt, t.title);
    ensureArtworkLoaded(t);
    const srcBadge = el("#inspector-source-badge");
    srcBadge.textContent = t.midiUrl ? "DATABASE CATALOG" : t.source === "server" ? "SERVER CATALOG" : "LOCAL PC FOLDER";
    srcBadge.className = t.source === "server" || t.midiUrl
      ? "font-label text-label-lg uppercase text-electric-cyan"
      : "font-label text-label-lg uppercase text-acid-lime";
    el("#inspector-duration").textContent = t.duration;
    el("#inspector-eyebrow").textContent = [t.genre.toUpperCase(), `${t.bpm} BPM`, t.year].filter(Boolean).join(" / ");
    el("#inspector-title").textContent = t.title;
    el("#inspector-subtitle").textContent = `${t.artist} · ${t.album}`;
    el("#inspector-instruments").innerHTML = Object.keys(t.parts).map((part, i) => {
      const rating = getTrackPartRating(t, part);
      const ratingText = formatPartRating(t, part);
      const ratingCls = rating ? "text-acid-lime" : "text-dark-on-surface-variant";
      return `<span class="px-gutter-md py-gutter-xs bg-dark-surface-container-lowest border border-border-subtle border-b-2 ${LANE_BORDER[i % 5]} rounded-xs font-label text-label-lg text-dark-on-surface whitespace-nowrap">${esc(PART_NAMES[part] || part)} · <span class="${ratingCls}">${ratingText}</span></span>`;
    }).join("");

    renderAdminRatingsEditor(t);

    const { part, level } = ensureValidPartAndDiff(t);
    el("#inspector-instrument-icon").textContent = INST_ICONS[part] || "music_note";
    el("#inspector-instrument-label").textContent = PART_NAMES[part] || part;
    el("#inspector-difficulty-label").textContent = difficulties[level]?.label || level;

    const instMenu = el("#instrument-dropdown-menu");
    instMenu.innerHTML = Object.keys(t.parts).map(p => {
      const active = p === part;
      return `<button type="button" role="menuitemradio" aria-checked="${active}" data-part="${esc(p)}"
        class="w-full text-left px-gutter-md py-gutter-sm rounded-sm font-label text-title-md ${active ? "bg-acid-lime text-dark-background" : "text-dark-on-surface hover:bg-dark-surface-container-high"}">${esc(PART_NAMES[p] || p)}</button>`;
    }).join("");
    instMenu.querySelectorAll("[data-part]").forEach(btn => {
      btn.addEventListener("click", () => {
        homeState.selectedPart = btn.dataset.part;
        renderInspector();
        closeInspectorMenus();
        el("#inspector-instrument-btn").focus();
      });
    });

    const levels = (t.parts[part] || []).slice().sort((a, b) => DIFF_ORDER.indexOf(a) - DIFF_ORDER.indexOf(b));
    const diffMenu = el("#difficulty-dropdown-menu");
    diffMenu.innerHTML = levels.map(l => {
      const active = l === level;
      const d = difficulties[l];
      const text = d ? `${d.label} · ${d.lanes} lanes` : l;
      return `<button type="button" role="menuitemradio" aria-checked="${active}" data-level="${esc(l)}"
        class="w-full text-left px-gutter-md py-gutter-sm rounded-sm font-label text-title-md ${active ? "bg-acid-lime text-dark-background" : "text-dark-on-surface hover:bg-dark-surface-container-high"}">${esc(text)}</button>`;
    }).join("");
    diffMenu.querySelectorAll("[data-level]").forEach(btn => {
      btn.addEventListener("click", () => {
        homeState.selectedDifficulty = btn.dataset.level;
        renderInspector();
        closeInspectorMenus();
        el("#inspector-difficulty-btn").focus();
      });
    });
    updatePreviewButtonIcon();
  }

  function renderAdminRatingsEditor(t) {
    const box = el("#inspector-admin-ratings");
    if (!box) return;
    if (!isAdminUser || !t?.docId) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    const editableParts = RATING_PARTS.filter(p => Boolean(t.parts[p]));
    const hasKeys = Boolean(t.parts.keys);
    const hasNextUnrated = tracks.some(x => x.id !== t.id && trackNeedsRating(x));
    box.hidden = false;
    box.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <span class="font-label text-label-sm uppercase tracking-wider text-electric-cyan">Admin · Set difficulties (1–5)</span>
        ${hasNextUnrated ? `<button type="button" id="admin-next-unrated-btn" class="px-2 py-0.5 bg-dark-surface-container-lowest text-acid-lime border border-acid-lime/50 rounded-xs font-label text-label-sm hover:bg-acid-lime hover:text-dark-background transition-colors">Next N/A →</button>` : ""}
      </div>
      <div class="flex flex-col gap-1.5">
        ${editableParts.map(p => {
          const cur = getTrackPartRating(t, p);
          const choices = [null, 1, 2, 3, 4, 5];
          return `
            <div class="flex items-center justify-between gap-2">
              <span class="font-label text-body-sm text-dark-on-surface w-16">${esc(PART_NAMES[p] || p)}</span>
              <div class="flex items-center gap-1">
                ${choices.map(val => {
                  const active = val === cur;
                  const label = val === null ? "N/A" : String(val);
                  return `<button type="button" data-set-part="${esc(p)}" data-set-val="${val === null ? "" : val}"
                    class="min-w-[2rem] px-1.5 py-0.5 rounded-xs font-mono text-label-sm border transition-colors ${active ? "bg-acid-lime text-dark-background border-acid-lime font-bold" : "bg-dark-surface-container-lowest text-dark-on-surface-variant border-border-subtle hover:border-electric-cyan hover:text-dark-on-surface"}">${label}</button>`;
                }).join("")}
              </div>
            </div>
          `;
        }).join("")}
        ${hasKeys ? `<div class="flex items-center justify-between gap-2 opacity-75"><span class="font-label text-body-sm text-dark-on-surface-variant w-16">Keys</span><span class="font-mono text-label-sm text-dark-on-surface-variant">N/A (not rated)</span></div>` : ""}
      </div>
      <span id="admin-rating-status" role="status" class="font-body text-body-sm text-acid-lime empty:hidden"></span>
    `;

    const nextBtn = box.querySelector("#admin-next-unrated-btn");
    if (nextBtn) {
      nextBtn.addEventListener("click", () => {
        const idx = tracks.findIndex(x => x.id === t.id);
        const ordered = [...tracks.slice(idx + 1), ...tracks.slice(0, Math.max(0, idx))];
        const nextTrack = ordered.find(trackNeedsRating);
        if (!nextTrack) return;
        homeState.selectedId = nextTrack.id;
        renderTrackList({ ensureSelectedVisible: true });
        renderInspector();
        const row = el(`#track-list [data-track-id="${CSS.escape(nextTrack.id)}"]`);
        row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
    }

    box.querySelectorAll("[data-set-part]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const part = btn.dataset.setPart;
        const val = btn.dataset.setVal ? Number(btn.dataset.setVal) : null;
        const nextDiffs = { ...(t.difficulties || {}), [part]: val };
        if (t.parts.keys) nextDiffs.keys = null;
        const statusEl = box.querySelector("#admin-rating-status");
        if (statusEl) statusEl.textContent = `Saving ${PART_NAMES[part] || part}…`;
        try {
          const saved = await updateSongDifficulties(t.docId, nextDiffs, t.parts);
          if (closed) return;
          t.difficulties = saved;
          void writeCatalogCache(tracks);
          const prevScroll = el("#track-list")?.parentElement?.scrollTop || window.scrollY;
          renderSourceCounts();
          renderTrackList({ ensureSelectedVisible: true });
          renderInspector();
          const refreshedStatus = el("#admin-rating-status");
          if (refreshedStatus) refreshedStatus.textContent = `Saved ${PART_NAMES[part] || part}: ${val ? `${val}/5` : "N/A"}`;
          if (typeof prevScroll === "number") window.scrollTo({ top: prevScroll });
        } catch (err) {
          if (statusEl) statusEl.textContent = err?.message || "Could not save difficulty rating.";
        }
      });
    });
  }

  function makeEntry(track, part, level) {
    return {
      key: track.key,
      docId: track.docId || undefined,
      title: track.title,
      artist: track.artist || "",
      genre: track.genre || "",
      bpm: track.bpm || 120,
      fileId: track.fileId,
      songId: track.songId,
      url: track.url || undefined,
      midiUrl: track.midiUrl || undefined,
      coverArtUrl: track.coverArtUrl || undefined,
      audioUrl: track.audioUrl || undefined,
      previewUrl: track.previewUrl || undefined,
      pans: track.pans || undefined,
      vols: track.vols || undefined,
      crowd: track.crowd || undefined,
      instrument: part,
      difficulty: level,
      seconds: track.seconds,
      duration: track.duration,
    };
  }

  function addToQueue(trackId) {
    const t = tracks.find(x => x.id === trackId);
    if (!t) return;
    const partIds = Object.keys(t.parts);
    const part = trackId === homeState.selectedId && t.parts[homeState.selectedPart]
      ? homeState.selectedPart : (partIds[0] || "lead");
    const levels = t.parts[part] || [];
    const level = trackId === homeState.selectedId && levels.includes(homeState.selectedDifficulty)
      ? homeState.selectedDifficulty : (levels.includes("normal") ? "normal" : (levels[0] || "normal"));
    homeState.queue.push(makeEntry(t, part, level));
    renderQueue();
  }

  function renderQueue() {
    const list = el("#queue-list");
    const empty = el("#queue-empty");
    el("#queue-count").textContent = String(homeState.queue.length);
    const auto = getAutoStartQueue();
    const toggle = el("#autostart-toggle");
    const knob = el("#autostart-knob");
    toggle.setAttribute("aria-checked", String(auto));
    toggle.classList.toggle("bg-acid-lime", auto);
    toggle.classList.toggle("bg-dark-surface-container-high", !auto);
    knob.classList.toggle("translate-x-5", auto);
    knob.classList.toggle("translate-x-0", !auto);

    if (!homeState.queue.length) {
      list.innerHTML = "";
      empty.hidden = false;
      el("#queue-total-duration").textContent = "0:00";
      el("#play-queue-btn").disabled = true;
      return;
    }
    empty.hidden = true;
    el("#play-queue-btn").disabled = false;
    let totalSec = 0;
    list.innerHTML = homeState.queue.map((item, idx) => {
      totalSec += Number(item.seconds) || 0;
      const diffLabel = difficulties[item.difficulty]?.label || item.difficulty;
      const partLabel = PART_NAMES[item.instrument] || item.instrument;
      return `
        <div class="flex items-center justify-between gap-1.5 p-2 bg-dark-surface-container border border-border-subtle rounded-sm">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="font-mono text-body-sm tabular-nums text-acid-lime">${idx + 1}.</span>
            <div class="flex flex-col min-w-0">
              <span class="font-label text-body-sm text-dark-on-surface truncate">${esc(item.title)}</span>
              <span class="font-body text-label-sm text-dark-on-surface-variant truncate">${esc(partLabel)} · ${esc(diffLabel)}</span>
            </div>
          </div>
          <div class="flex items-center gap-0.5 shrink-0">
            <button type="button" data-q-up="${idx}" ${idx === 0 ? "disabled" : ""} aria-label="Move up" class="w-6 h-6 inline-flex items-center justify-center bg-dark-surface-container-low border border-border-subtle rounded-xs hover:border-acid-lime disabled:opacity-35">
              <span class="material-symbols-outlined text-title-md" aria-hidden="true">keyboard_arrow_up</span>
            </button>
            <button type="button" data-q-down="${idx}" ${idx === homeState.queue.length - 1 ? "disabled" : ""} aria-label="Move down" class="w-6 h-6 inline-flex items-center justify-center bg-dark-surface-container-low border border-border-subtle rounded-xs hover:border-acid-lime disabled:opacity-35">
              <span class="material-symbols-outlined text-title-md" aria-hidden="true">keyboard_arrow_down</span>
            </button>
            <button type="button" data-q-rm="${idx}" aria-label="Remove from queue" class="w-6 h-6 inline-flex items-center justify-center bg-dark-surface-container-low border border-border-subtle rounded-xs hover:border-dark-error hover:text-dark-error">
              <span class="material-symbols-outlined text-title-md" aria-hidden="true">close</span>
            </button>
          </div>
        </div>
      `;
    }).join("");
    el("#queue-total-duration").textContent = fmtTime(totalSec);

    list.querySelectorAll("[data-q-up]").forEach(btn => btn.addEventListener("click", () => {
      const i = Number(btn.dataset.qUp);
      if (i <= 0) return;
      [homeState.queue[i - 1], homeState.queue[i]] = [homeState.queue[i], homeState.queue[i - 1]];
      renderQueue();
    }));
    list.querySelectorAll("[data-q-down]").forEach(btn => btn.addEventListener("click", () => {
      const i = Number(btn.dataset.qDown);
      if (i >= homeState.queue.length - 1) return;
      [homeState.queue[i + 1], homeState.queue[i]] = [homeState.queue[i], homeState.queue[i + 1]];
      renderQueue();
    }));
    list.querySelectorAll("[data-q-rm]").forEach(btn => btn.addEventListener("click", () => {
      homeState.queue.splice(Number(btn.dataset.qRm), 1);
      renderQueue();
    }));
  }

  function renderPlaylists() {
    el("#playlists-count").textContent = String(playlists.length);
    const select = el("#home-playlist-select");
    const listWrap = el("#home-playlist-tracks");
    const empty = el("#home-playlist-empty");
    const delBtn = el("#home-playlist-delete-btn");
    const playBtn = el("#home-playlist-play-btn");

    if (!playlists.length) {
      select.innerHTML = `<option value="">No playlists yet</option>`;
      select.disabled = delBtn.disabled = playBtn.disabled = true;
      listWrap.innerHTML = "";
      empty.hidden = false;
      return;
    }
    if (!playlists.some(p => p.id === homeState.activePlaylistId)) {
      homeState.activePlaylistId = playlists[0].id;
    }
    select.disabled = delBtn.disabled = false;
    select.innerHTML = playlists.map(p =>
      `<option value="${esc(p.id)}"${p.id === homeState.activePlaylistId ? " selected" : ""}>${esc(p.name)} (${p.entries.length})</option>`
    ).join("");
    const active = playlists.find(p => p.id === homeState.activePlaylistId);
    playBtn.disabled = !active?.entries.length;
    if (!active?.entries.length) {
      listWrap.innerHTML = "";
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    listWrap.innerHTML = active.entries.map((entry, idx) => `
      <div class="flex items-center justify-between gap-1.5 p-2 bg-dark-surface-container border border-border-subtle rounded-sm">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="font-mono text-body-sm text-electric-cyan">${idx + 1}.</span>
          <div class="flex flex-col min-w-0">
            <span class="font-label text-body-sm text-dark-on-surface truncate">${esc(entry.title)}</span>
            <span class="font-body text-label-sm text-dark-on-surface-variant truncate">${esc(PART_NAMES[entry.instrument] || entry.instrument)} · ${esc(difficulties[entry.difficulty]?.label || entry.difficulty)}</span>
          </div>
        </div>
        <div class="flex items-center gap-0.5 shrink-0">
          <button type="button" data-pl-up="${idx}" ${idx === 0 ? "disabled" : ""} aria-label="Move up" class="w-6 h-6 inline-flex items-center justify-center bg-dark-surface-container-low border border-border-subtle rounded-xs hover:border-acid-lime disabled:opacity-35">
            <span class="material-symbols-outlined text-title-md" aria-hidden="true">keyboard_arrow_up</span>
          </button>
          <button type="button" data-pl-down="${idx}" ${idx === active.entries.length - 1 ? "disabled" : ""} aria-label="Move down" class="w-6 h-6 inline-flex items-center justify-center bg-dark-surface-container-low border border-border-subtle rounded-xs hover:border-acid-lime disabled:opacity-35">
            <span class="material-symbols-outlined text-title-md" aria-hidden="true">keyboard_arrow_down</span>
          </button>
          <button type="button" data-pl-rm="${idx}" aria-label="Remove from playlist" class="w-6 h-6 inline-flex items-center justify-center bg-dark-surface-container-low border border-border-subtle rounded-xs hover:border-dark-error hover:text-dark-error">
            <span class="material-symbols-outlined text-title-md" aria-hidden="true">close</span>
          </button>
        </div>
      </div>
    `).join("");

    listWrap.querySelectorAll("[data-pl-up]").forEach(btn => btn.addEventListener("click", () => {
      const i = Number(btn.dataset.plUp);
      if (i <= 0) return;
      [active.entries[i - 1], active.entries[i]] = [active.entries[i], active.entries[i - 1]];
      savePlaylists(playlists);
      renderPlaylists();
    }));
    listWrap.querySelectorAll("[data-pl-down]").forEach(btn => btn.addEventListener("click", () => {
      const i = Number(btn.dataset.plDown);
      if (i >= active.entries.length - 1) return;
      [active.entries[i + 1], active.entries[i]] = [active.entries[i], active.entries[i + 1]];
      savePlaylists(playlists);
      renderPlaylists();
    }));
    listWrap.querySelectorAll("[data-pl-rm]").forEach(btn => btn.addEventListener("click", () => {
      active.entries.splice(Number(btn.dataset.plRm), 1);
      savePlaylists(playlists);
      renderPlaylists();
    }));
  }

  function renderPlaylistPopover() {
    const t = getSelectedTrack();
    const listWrap = el("#playlist-popover-list");
    if (!t) return;
    if (!playlists.length) {
      listWrap.innerHTML = `<span class="font-body text-body-sm text-dark-on-surface-variant">No playlists yet. Create one below.</span>`;
      return;
    }
    listWrap.innerHTML = playlists.map(p =>
      `<button type="button" role="menuitem" data-add-to-pl="${esc(p.id)}" class="w-full text-left px-2 py-1.5 rounded-xs font-body text-body-sm text-dark-on-surface hover:bg-dark-surface-container-high flex items-center justify-between gap-2">
        <span class="truncate">${esc(p.name)}</span>
        <span class="text-dark-on-surface-variant font-mono text-xs">${p.entries.length}</span>
      </button>`
    ).join("");
    listWrap.querySelectorAll("[data-add-to-pl]").forEach(btn => {
      btn.addEventListener("click", () => {
        const pl = playlists.find(p => p.id === btn.dataset.addToPl);
        if (!pl) return;
        const { part, level } = ensureValidPartAndDiff(t);
        pl.entries.push(makeEntry(t, part, level));
        homeState.activePlaylistId = pl.id;
        savePlaylists(playlists);
        renderPlaylists();
        closeInspectorMenus();
        const st = el("#inspector-status");
        st.textContent = `Added to "${pl.name}".`;
        setTimeout(() => { if (!closed && st.isConnected && st.textContent === `Added to "${pl.name}".`) st.textContent = ""; }, 2200);
      });
    });
  }

  // Filters & actions wiring
  const onFilterChange = () => {
    renderedLimit = CATALOG_PAGE_SIZE;
    renderTrackList();
    renderInspector();
  };
  root.querySelectorAll(".source-pill").forEach(pill => pill.addEventListener("click", () => {
    homeState.source = pill.dataset.sourceFilter;
    renderSourceCounts();
    onFilterChange();
  }));
  el("#filter-search").value = homeState.search;
  el("#filter-search").addEventListener("input", e => { homeState.search = e.target.value; onFilterChange(); });
  el("#filter-artist").addEventListener("change", e => { homeState.artist = e.target.value; updateAlbumFilter(); onFilterChange(); });
  el("#filter-album").addEventListener("change", e => { homeState.album = e.target.value; onFilterChange(); });
  el("#filter-year").addEventListener("change", e => { homeState.year = e.target.value; onFilterChange(); });
  el("#filter-genre").addEventListener("change", e => { homeState.genre = e.target.value; onFilterChange(); });
  el("#filter-instrument").addEventListener("change", e => { homeState.instrument = e.target.value; onFilterChange(); });
  el("#filter-rating").value = homeState.rating;
  el("#filter-rating").addEventListener("change", e => { homeState.rating = e.target.value; renderSourceCounts(); onFilterChange(); });
  el("#filter-unrated-btn").addEventListener("click", () => {
    homeState.rating = homeState.rating === "unrated" ? "all" : "unrated";
    el("#filter-rating").value = homeState.rating;
    renderSourceCounts();
    onFilterChange();
  });
  el("#reset-filters-btn").addEventListener("click", () => {
    Object.assign(homeState, { source: "all", search: "", artist: "all", album: "all", year: "all", genre: "all", instrument: "all", rating: "all" });
    el("#filter-search").value = "";
    populateFilters();
    el("#filter-instrument").value = "all";
    el("#filter-rating").value = "all";
    renderSourceCounts();
    onFilterChange();
  });

  el("#inspector-instrument-btn").addEventListener("click", e => {
    e.stopPropagation();
    const menu = el("#instrument-dropdown-menu");
    const open = menu.hidden;
    closeInspectorMenus();
    if (open) { menu.hidden = false; e.currentTarget.setAttribute("aria-expanded", "true"); }
  });
  el("#inspector-difficulty-btn").addEventListener("click", e => {
    e.stopPropagation();
    const menu = el("#difficulty-dropdown-menu");
    const open = menu.hidden;
    closeInspectorMenus();
    if (open) { menu.hidden = false; e.currentTarget.setAttribute("aria-expanded", "true"); }
  });
  el("#inspector-add-playlist-btn").addEventListener("click", e => {
    e.stopPropagation();
    const pop = el("#playlist-popover");
    const open = pop.hidden;
    closeInspectorMenus();
    if (open) {
      renderPlaylistPopover();
      pop.hidden = false;
      e.currentTarget.setAttribute("aria-expanded", "true");
    }
  });
  el("#playlist-popover-create").addEventListener("submit", e => {
    e.preventDefault();
    const input = el("#playlist-popover-name");
    const name = input.value.trim();
    const t = getSelectedTrack();
    if (!name || !t) return;
    const { part, level } = ensureValidPartAndDiff(t);
    const pl = { id: crypto.randomUUID(), name, entries: [makeEntry(t, part, level)] };
    playlists.push(pl);
    homeState.activePlaylistId = pl.id;
    savePlaylists(playlists);
    input.value = "";
    renderPlaylists();
    closeInspectorMenus();
    el("#inspector-status").textContent = `Created "${pl.name}" and added song.`;
  });

  el("#inspector-preview-btn").addEventListener("click", () => {
    const t = getSelectedTrack();
    if (!t) return;
    if (previewTrackId === t.id && (previewSource || previewState === "loading")) fadeOutPreview(0.2);
    else void startHoverPreview(t);
  });
  el("#inspector-highscores-btn").addEventListener("click", () => {
    const t = getSelectedTrack();
    if (t) openHighscoresModal(t);
  });
  el("#inspector-edit-btn").addEventListener("click", () => { stopPreviewImmediate(); onOpenEditor(); });
  el("#inspector-queue-btn").addEventListener("click", () => addToQueue(homeState.selectedId));
  const suggestRoomBtn = el("#inspector-suggest-room-btn");
  const unsubRoomSuggest = subscribeActiveRoom(({ code, room }) => {
    if (suggestRoomBtn && !closed) {
      suggestRoomBtn.hidden = !(code && room);
    }
  });
  suggestRoomBtn?.addEventListener("click", async () => {
    const t = getSelectedTrack();
    const { code } = getActiveRoomState();
    const { user, profile } = getAccountState();
    if (!t || !code || !user) return;
    const { part, level } = ensureValidPartAndDiff(t);
    suggestRoomBtn.disabled = true;
    try {
      await suggestRoomSong(code, user, profile, t, { instrument: part, difficulty: level });
      const st = el("#inspector-status");
      st.textContent = `Suggested "${t.title}" to room ${code}!`;
      setTimeout(() => { if (!closed && st.isConnected && st.textContent.includes(code)) st.textContent = ""; }, 2600);
    } catch (err) {
      if (!closed) el("#inspector-status").textContent = err?.message || "Could not suggest song to room.";
    } finally {
      suggestRoomBtn.disabled = false;
    }
  });
  el("#inspector-play-btn").addEventListener("click", async () => {
    const t = getSelectedTrack();
    if (!t) return;
    stopPreviewImmediate();
    const { part, level } = ensureValidPartAndDiff(t);
    el("#inspector-status").textContent = `Loading ${t.title}…`;
    try { await onPlayEntries([makeEntry(t, part, level)]); }
    catch (err) { if (!closed) el("#inspector-status").textContent = err.message; }
  });

  el("#clear-queue-btn").addEventListener("click", () => { homeState.queue = []; renderQueue(); });
  el("#autostart-toggle").addEventListener("click", () => { setAutoStartQueue(!getAutoStartQueue()); renderQueue(); });
  el("#play-queue-btn").addEventListener("click", async () => {
    if (!homeState.queue.length) return;
    stopPreviewImmediate();
    const entries = homeState.queue.map(e => ({ ...e }));
    homeState.queue = [];
    renderQueue();
    try { await onPlayEntries(entries); }
    catch (err) { if (!closed) el("#inspector-status").textContent = err.message; }
  });

  el("#home-playlist-create-form").addEventListener("submit", e => {
    e.preventDefault();
    const input = el("#home-playlist-name");
    const name = input.value.trim();
    if (!name) return;
    const pl = { id: crypto.randomUUID(), name, entries: [] };
    playlists.push(pl);
    homeState.activePlaylistId = pl.id;
    savePlaylists(playlists);
    input.value = "";
    renderPlaylists();
  });
  el("#home-playlist-select").addEventListener("change", e => { homeState.activePlaylistId = e.target.value; renderPlaylists(); });
  el("#home-playlist-delete-btn").addEventListener("click", () => {
    if (!homeState.activePlaylistId) return;
    playlists = playlists.filter(p => p.id !== homeState.activePlaylistId);
    homeState.activePlaylistId = playlists[0]?.id || "";
    savePlaylists(playlists);
    renderPlaylists();
  });
  el("#home-playlist-play-btn").addEventListener("click", async () => {
    const active = playlists.find(p => p.id === homeState.activePlaylistId);
    if (!active?.entries.length) return;
    stopPreviewImmediate();
    try { await onPlayEntries(active.entries.map(e => ({ ...e }))); }
    catch (err) { if (!closed) el("#inspector-status").textContent = err.message; }
  });

  el("#nav-editor-btn").addEventListener("click", () => { stopPreviewImmediate(); onOpenEditor(); });
  el("#nav-home-btn").addEventListener("click", () => { closeInspectorMenus(); });

  const docClickHandler = e => {
    if (!e.target.closest("#inspector-instrument-btn") && !e.target.closest("#instrument-dropdown-menu") &&
        !e.target.closest("#inspector-difficulty-btn") && !e.target.closest("#difficulty-dropdown-menu") &&
        !e.target.closest("#inspector-add-playlist-btn") && !e.target.closest("#playlist-popover")) {
      closeInspectorMenus();
    }
  };
  document.addEventListener("click", docClickHandler);

  // ----- Import Song Modal (Real .CON parsing) -----
  const importModal = el("#import-song-modal");
  const importState = { pack: null, song: null, loaded: null, source: "package", buffer: null, audioName: "", link: "", offset: 0, instrument: "", difficulty: "" };
  const impStatus = msg => { el("#import-song-status").textContent = msg; };

  function syncImportModal() {
    const songs = importState.pack?.songs || [];
    const songSel = el("#import-song-select");
    songSel.innerHTML = songs.map((s, i) => `<option value="${i}">${esc(s.artist ? `${s.artist} – ${s.title}` : s.title)}</option>`).join("");
    songSel.value = String(Math.max(0, songs.indexOf(importState.song)));
    songSel.disabled = songs.length < 2;
    el("#import-audio-select").value = importState.source;
    el("#import-audio-file-wrap").hidden = importState.source !== "file";
    el("#import-youtube-wrap").hidden = importState.source !== "youtube";
    el("#import-offset-wrap").hidden = importState.source === "package";
    const charts = importState.loaded?.charts || {};
    const parts = Object.keys(instruments).filter(id => charts[id]);
    if (!parts.includes(importState.instrument)) importState.instrument = parts[0] || "";
    const instSel = el("#import-instrument-select");
    instSel.innerHTML = parts.map(id => `<option value="${id}">${instruments[id]}</option>`).join("");
    instSel.value = importState.instrument;
    const levels = Object.keys(difficulties).filter(id => charts[importState.instrument]?.[id]);
    if (!levels.includes(importState.difficulty)) importState.difficulty = levels.includes("normal") ? "normal" : (levels[0] || "");
    const diffSel = el("#import-difficulty-select");
    diffSel.innerHTML = levels.map(id => `<option value="${id}">${difficulties[id].label} · ${difficulties[id].lanes} lanes</option>`).join("");
    diffSel.value = importState.difficulty;
    el("#import-song-play-btn").disabled = !importState.difficulty || !importState.loaded;
  }

  function describeImport() {
    if (!importState.loaded) return "Choose a song package (.con or _rb3con).";
    const count = Object.values(importState.loaded.charts).reduce((s, p) => s + Object.keys(p).length, 0);
    const audioText = importState.source === "package"
      ? (importState.buffer ? "package audio ready" : "package audio unavailable")
      : importState.source === "file"
        ? (importState.buffer ? importState.audioName : "no audio file selected")
        : (youtubeId(importState.link) ? "YouTube video ready" : "no YouTube link entered");
    return `${importState.song.title}: ${count} charts, ${audioText}.`;
  }

  async function selectImportSong(song) {
    importState.song = song;
    importState.loaded = importState.pack.load(song);
    importState.buffer = null;
    if (!Object.keys(importState.loaded.charts).length) throw new Error("No guitar, bass, drums, or keys chart found.");
    if (importState.source === "package") {
      impStatus("Decoding package audio…");
      const ctx = await unlockAudio();
      const multi = await ctx.decodeAudioData(oggFromMogg(importState.loaded.mogg));
      importState.buffer = downmix(ctx, multi, song);
    }
    syncImportModal();
    impStatus(describeImport());
  }

  const openImport = () => { stopPreviewImmediate(); syncImportModal(); importModal.showModal(); };
  el("#nav-import-song-btn").addEventListener("click", openImport);
  el("#import-song-close-btn").addEventListener("click", () => importModal.close());
  el("#import-song-cancel-btn").addEventListener("click", () => importModal.close());
  importModal.addEventListener("click", e => { if (e.target === importModal) importModal.close(); });

  el("#import-package-input").addEventListener("change", async e => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    el("#import-package-name").textContent = file.name;
    impStatus("Reading package…");
    try {
      if (file.size > MAX_PACKAGE_BYTES) throw new Error("Song packages must be 400 MiB or smaller.");
      importState.pack = readPackage(new Uint8Array(await file.arrayBuffer()));
      await selectImportSong(importState.pack.songs[0]);
    } catch (err) {
      impStatus(err.message || "Could not read song package.");
      syncImportModal();
    }
  });
  el("#import-song-select").addEventListener("change", async e => {
    const song = importState.pack?.songs[Number(e.target.value)];
    if (!song) return;
    try { await selectImportSong(song); } catch (err) { impStatus(err.message); }
  });
  el("#import-audio-select").addEventListener("change", async e => {
    importState.source = e.target.value;
    importState.buffer = null;
    syncImportModal();
    if (importState.source === "package" && importState.loaded) {
      try {
        const ctx = await unlockAudio();
        const multi = await ctx.decodeAudioData(oggFromMogg(importState.loaded.mogg));
        importState.buffer = downmix(ctx, multi, importState.song);
      } catch (err) { impStatus(err.message); return; }
    } else if (importState.source === "youtube") {
      loadYouTube().catch(() => impStatus("YouTube could not load. Check the connection."));
    }
    impStatus(describeImport());
  });
  el("#import-audio-file").addEventListener("change", async e => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_AUDIO_BYTES) { impStatus("Audio files must be 60 MiB or smaller."); return; }
    try {
      const ctx = await unlockAudio();
      importState.buffer = await ctx.decodeAudioData(await file.arrayBuffer());
      importState.audioName = file.name;
      impStatus(describeImport());
    } catch { impStatus("This audio file could not be decoded."); }
  });
  el("#import-youtube-link").addEventListener("change", e => { importState.link = e.target.value; impStatus(describeImport()); });
  el("#import-offset-input").addEventListener("change", e => {
    const v = e.target.valueAsNumber;
    if (Number.isFinite(v) && Math.abs(v) <= 30) importState.offset = v;
  });
  el("#import-instrument-select").addEventListener("change", e => { importState.instrument = e.target.value; syncImportModal(); });
  el("#import-difficulty-select").addEventListener("change", e => { importState.difficulty = e.target.value; });
  el("#import-song-play-btn").addEventListener("click", () => {
    const { song, loaded, source, buffer, instrument, difficulty } = importState;
    const notes = loaded?.charts[instrument]?.[difficulty];
    if (!notes?.length) return impStatus("Choose a song package first.");
    const yt = source === "youtube" ? youtubeId(importState.link) : undefined;
    if (source === "youtube" && !yt) return impStatus("Enter a valid YouTube link.");
    if (source !== "youtube" && !buffer) return impStatus(source === "file" ? "Choose an audio file." : "Package audio is unavailable.");
    const offset = source === "package" ? 0 : importState.offset;
    const length = Math.max(notes.at(-1).time + 1, buffer ? buffer.duration - offset : loaded.length);
    importModal.close();
    onPlayCustom({
      origin: "import",
      title: song.title,
      artist: song.artist || "",
      genre: song.genre || "",
      bpm: loaded.bpm,
      instrument,
      difficulty,
      notes: notes.map(n => ({ ...n })),
      buffer,
      offset,
      length,
      youtube: yt,
    });
  });

  // ----- Settings Modal (Lane Keys + Database Catalog + Music Folders) -----
  const settingsModal = el("#settings-modal");
  const tabControls = el("#settings-tab-controls");
  const tabCatalog = el("#settings-tab-catalog");
  const tabFolders = el("#settings-tab-folders");
  const panelControls = el("#settings-panel-controls");
  const panelCatalog = el("#settings-panel-catalog");
  const panelFolders = el("#settings-panel-folders");
  const resetBtn = el("#settings-reset-btn");
  let pendingSlot = -1;

  function setSettingsTab(name) {
    const activeCls = "px-gutter-md py-gutter-xs bg-dark-surface-container text-acid-lime border border-acid-lime rounded-sm font-label text-label-md";
    const idleCls = "px-gutter-md py-gutter-xs bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-md hover:border-electric-cyan";
    const tabs = [
      ["controls", tabControls, panelControls],
      ["catalog", tabCatalog, panelCatalog],
      ["folders", tabFolders, panelFolders],
    ];
    for (const [key, tab, panel] of tabs) {
      const on = key === name;
      tab.setAttribute("aria-selected", String(on));
      tab.className = on ? activeCls : idleCls;
      panel.hidden = !on;
    }
    resetBtn.hidden = name !== "controls";
  }

  function renderLaneSlots() {
    const current = getLaneKeys();
    const wrap = el("#settings-lane-slots");
    wrap.innerHTML = current.map((code, i) => {
      const listening = pendingSlot === i;
      return `<button type="button" data-slot="${i}" style="border-bottom: 3px solid ${colors[i]}"
        class="px-gutter-md py-gutter-sm bg-dark-surface-container text-dark-on-surface border ${listening ? "border-electric-cyan cyber-glow-cyan" : "border-border-subtle"} rounded-sm font-label text-label-md hover:bg-dark-surface-container-high">
        ${listening ? `Lane ${i + 1} · Press key…` : `Lane ${i + 1} · ${keyLabel(code)}`}
      </button>`;
    }).join("");
    wrap.querySelectorAll("[data-slot]").forEach(btn => {
      btn.addEventListener("click", () => {
        const s = Number(btn.dataset.slot);
        pendingSlot = pendingSlot === s ? -1 : s;
        el("#settings-keys-status").textContent = pendingSlot >= 0 ? `Press a key for lane ${pendingSlot + 1}.` : "";
        renderLaneSlots();
      });
    });
  }

  function renderFolders() {
    const list = el("#music-folders-list");
    const folders = libraryIndex.folders || [];
    if (!folders.length) {
      list.innerHTML = `<li class="text-body-sm text-dark-on-surface-variant">No music folders configured.</li>`;
      return;
    }
    list.innerHTML = folders.map(f => `
      <li class="flex items-center justify-between gap-gutter-md px-gutter-md py-gutter-sm bg-dark-surface-container-lowest border border-border-subtle rounded-sm">
        <span class="font-mono text-mono-sm text-dark-on-surface truncate">${esc(f.shared ? "Shared music · shared-music/" : f.path)}
          <small class="text-dark-on-surface-variant ml-2">${f.status === "ready" ? "" : f.status === "checking" ? "Checking…" : "Unavailable"}</small>
        </span>
        ${f.shared ? "" : `<button type="button" data-rm-folder="${esc(f.path)}" class="px-gutter-md py-1 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-label text-label-sm hover:border-dark-error hover:text-dark-error">Remove</button>`}
      </li>
    `).join("");
    list.querySelectorAll("[data-rm-folder]").forEach(btn => {
      btn.addEventListener("click", async () => {
        try {
          await libRequest("remove", { path: btn.dataset.rmFolder });
          el("#folder-scan-status").textContent = "Folder removed. Refreshing library…";
        } catch (err) {
          el("#folder-scan-status").textContent = err.message;
        }
      });
    });
  }

  const openSettings = (tab = "controls") => {
    stopPreviewImmediate();
    pendingSlot = -1;
    el("#settings-keys-status").textContent = "";
    setSettingsTab(tab);
    renderLaneSlots();
    renderFolders();
    settingsModal.showModal();
  };
  el("#nav-settings-btn").addEventListener("click", () => openSettings("controls"));
  el("#settings-close-btn").addEventListener("click", () => settingsModal.close());
  el("#settings-done-btn").addEventListener("click", () => settingsModal.close());
  settingsModal.addEventListener("click", e => { if (e.target === settingsModal) settingsModal.close(); });
  tabControls.addEventListener("click", () => setSettingsTab("controls"));
  tabCatalog.addEventListener("click", () => setSettingsTab("catalog"));
  tabFolders.addEventListener("click", () => setSettingsTab("folders"));
  resetBtn.addEventListener("click", () => {
    pendingSlot = -1;
    setLaneKeys([...defaultLaneKeys]);
    el("#settings-keys-status").textContent = "Reset to default lane keys.";
    renderLaneSlots();
  });

  const rebindKeyHandler = e => {
    if (pendingSlot < 0 || !settingsModal.open) return;
    if (e.code === "Escape") { pendingSlot = -1; el("#settings-keys-status").textContent = ""; renderLaneSlots(); return; }
    if (e.code === "Tab") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || !allowedKey.test(e.code)) {
      el("#settings-keys-status").textContent = "Choose a letter, digit, arrow, space, or punctuation key.";
      return;
    }
    const next = [...getLaneKeys()];
    const existing = next.indexOf(e.code);
    if (existing >= 0) next[existing] = next[pendingSlot];
    next[pendingSlot] = e.code;
    pendingSlot = -1;
    setLaneKeys(next);
    el("#settings-keys-status").textContent = "Lane keys saved.";
    renderLaneSlots();
  };
  document.addEventListener("keydown", rebindKeyHandler, true);

  el("#btn-add-folder").addEventListener("click", async () => {
    const input = el("#folder-path-input");
    const path = input.value.trim();
    if (!path) return;
    try {
      await libRequest("add", { path });
      input.value = "";
      el("#folder-scan-status").textContent = "Checking the folder…";
    } catch (err) {
      el("#folder-scan-status").textContent = err.message;
    }
  });
  el("#btn-check-folders").addEventListener("click", async () => {
    try {
      await libRequest("refresh", {});
      el("#folder-scan-status").textContent = "Scanning music folders for changes…";
    } catch (err) {
      el("#folder-scan-status").textContent = err.message;
    }
  });

  let staticCatalogLoaded = false;

  async function loadStaticCatalog() {
    if (staticCatalogLoaded || closed) return;
    staticCatalogLoaded = true;
    const scanPill = el("#library-scan-pill");
    let urls = [];
    try {
      const res = await fetch("/shared-music/catalog.json");
      if (!res.ok) return;
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("json")) return;
      const data = await res.json();
      if (Array.isArray(data)) urls = data.filter(item => typeof item === "string" && item.trim());
    } catch {
      return;
    }
    if (!urls.length || closed) return;

    const loadedTracks = [];
    let cursor = 0;
    let remaining = urls.length;
    const updateScanPill = () => {
      if (scanPill && !closed) scanPill.textContent = remaining > 0 ? `Loading ${remaining} track${remaining === 1 ? "" : "s"}…` : "";
    };
    const commitTracks = () => {
      if (closed) return;
      tracks = [...loadedTracks].sort((a, b) => a.title.localeCompare(b.title));
      populateFilters();
      renderSourceCounts();
      renderTrackList();
      renderInspector();
    };
    updateScanPill();

    async function worker() {
      while (!closed && cursor < urls.length) {
        const url = urls[cursor++];
        try {
          const fileId = `remote:${url}`;
          const bytes = await fetchRemotePackageBytes(url, fileId);
          if (closed) return;
          const pack = readPackage(bytes);
          registerRemotePackageUrl(fileId, url);
          const packageName = url.split("/").pop()?.split("?")[0] || url;
          for (const song of pack.songs) {
            let loaded;
            try { loaded = pack.load(song, { audio: false }); } catch { continue; }
            const parts = Object.fromEntries(Object.entries(loaded.charts || {}).map(([part, levels]) => [part, Object.keys(levels)]));
            if (!Object.keys(parts).length) continue;
            const artId = pack.artwork?.bytes ? `remote-art:${fileId}:${song.id}` : "";
            const artUrl = artId ? cacheDecodedArtworkBytes(artId, pack.artwork.bytes) : "";
            const seconds = Math.round(loaded.length || 0);
            loadedTracks.push({
              id: `${fileId}/${song.id}`,
              key: `${fileId}/${song.id}`,
              fileId,
              songId: song.id,
              url,
              title: song.title || packageName,
              artist: song.artist || "Unknown artist",
              album: song.album || "Unknown album",
              year: song.year ? String(song.year) : "",
              genre: song.genre || "Unknown",
              bpm: loaded.bpm || 120,
              seconds,
              duration: fmtTime(seconds),
              source: "server",
              packageName: decodeURIComponent(packageName),
              parts,
              artId,
              artUrl,
            });
          }
          commitTracks();
        } catch {
          // Silently skip unreachable or unsupported packages in static mode.
        } finally {
          remaining--;
          updateScanPill();
        }
      }
    }

    const workers = Array.from({ length: Math.min(3, urls.length) }, () => worker());
    await Promise.all(workers);
  }

  async function pollLibrary() {
    if (closed || staticCatalogLoaded) return;
    let shouldContinuePolling = true;
    try {
      const next = await libRequest("index");
      if (closed) return;
      const scanPill = el("#library-scan-pill");
      const scanningCount = (next.files || []).filter(f => f.status === "scanning" || f.status === "pending").length;
      if (scanPill) scanPill.textContent = scanningCount ? `Scanning ${scanningCount} package${scanningCount === 1 ? "" : "s"}…` : "";

      if (next.revision !== libraryIndex.revision) {
        libraryIndex = next;
        tracks = buildTracksFromIndex(next);
        populateFilters();
        renderSourceCounts();
        renderTrackList();
        renderInspector();
        renderFolders();
      }
    } catch {
      // Local library server is unreachable; fall back silently to static/R2 catalog.json.
      shouldContinuePolling = false;
      void loadStaticCatalog();
    } finally {
      if (!closed && shouldContinuePolling) refreshTimer = setTimeout(pollLibrary, 1500);
    }
  }

  // ----- Firestore Database Catalog -----
  let currentUser = null;
  let isAdminUser = false;

  function mapFirestoreSong(docData) {
    const seconds = Math.round(Number(docData.length) || 0);
    return {
      id: `db:${docData.id}`,
      key: `db:${docData.id}`,
      docId: docData.id,
      fileId: "",
      songId: docData.songId || docData.id,
      title: docData.title || docData.songId || docData.id,
      artist: docData.artist || "Unknown artist",
      album: docData.album || "Unknown album",
      year: docData.year ? String(docData.year) : "",
      genre: docData.genre || "Unknown",
      bpm: Number(docData.bpm) || 120,
      seconds,
      duration: fmtTime(seconds),
      source: "server",
      packageName: docData.sourcePackage || "",
      parts: docData.parts || {},
      difficulties: docData.difficulties || {},
      midiUrl: docData.midiUrl || "",
      coverArtUrl: docData.coverArtUrl || "",
      audioUrl: docData.audioUrl || "",
      previewUrl: docData.previewUrl || "",
      pans: Array.isArray(docData.pans) ? docData.pans : [],
      vols: Array.isArray(docData.vols) ? docData.vols : [],
      crowd: Array.isArray(docData.crowd) ? docData.crowd : [],
      artId: "",
      artUrl: docData.coverArtUrl || "",
    };
  }

  function updateCatalogAuthUI() {
    const authStatus = el("#catalog-auth-status");
    const signInBtn = el("#btn-catalog-signin");
    const signOutBtn = el("#btn-catalog-signout");
    const adminControls = el("#catalog-admin-controls");
    if (!currentUser) {
      authStatus.textContent = "Sign in as admin to import or manage songs in Firestore.";
      signInBtn.hidden = false;
      signOutBtn.hidden = true;
      adminControls.hidden = true;
    } else if (isAdminUser) {
      authStatus.textContent = `Signed in as ${currentUser.email} (Admin).`;
      signInBtn.hidden = true;
      signOutBtn.hidden = false;
      adminControls.hidden = false;
    } else {
      authStatus.textContent = `Signed in as ${currentUser.email} (read-only access).`;
      signInBtn.hidden = true;
      signOutBtn.hidden = false;
      adminControls.hidden = true;
    }
    const sel = getSelectedTrack();
    if (sel) renderAdminRatingsEditor(sel);
  }

  const unsubAuth = onAuthStateChanged(auth, async user => {
    currentUser = user || null;
    isAdminUser = user ? await checkIsAdmin(user) : false;
    if (!closed) {
      updateCatalogAuthUI();
      syncAdminDeleteVisibility();
    }
  });

  el("#btn-catalog-signin").addEventListener("click", async () => {
    const msg = el("#catalog-status-msg");
    msg.textContent = "";
    try {
      await signInWithGoogle();
    } catch (err) {
      msg.textContent = err.message || "Google sign-in failed.";
    }
  });
  el("#btn-catalog-signout").addEventListener("click", async () => {
    try { await logOut(); } catch { /* ignore */ }
  });
  el("#btn-catalog-refresh").addEventListener("click", () => {
    void loadFirestoreCatalog();
  });

  el("#catalog-manifest-input").addEventListener("change", async e => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !currentUser) return;
    const status = el("#catalog-import-status");
    status.textContent = "Reading manifest…";
    try {
      const parsed = JSON.parse(await file.text());
      const entries = Array.isArray(parsed) ? parsed : parsed?.songs;
      const result = await importSongsManifest(entries, currentUser, ({ done, total, failed }) => {
        if (!closed) status.textContent = `Importing ${done}/${total}${failed ? ` (${failed} failed)` : ""}…`;
      });
      if (!closed) {
        status.textContent = `Imported ${result.succeeded}/${result.total} song${result.total === 1 ? "" : "s"}.${result.failed ? ` Failed: ${result.failed}` : ""}`;
        if (result.errors.length) {
          el("#catalog-status-msg").textContent = result.errors.slice(0, 3).join(" | ");
        }
        await loadFirestoreCatalog();
      }
    } catch (err) {
      if (!closed) status.textContent = err.message || "Manifest import failed.";
    }
  });

  el("#catalog-add-form").addEventListener("submit", async e => {
    e.preventDefault();
    if (!currentUser) return;
    const form = e.currentTarget;
    const msg = el("#catalog-status-msg");
    const fd = new FormData(form);
    const parts = {};
    const diffs = {};
    for (const part of ["lead", "bass", "drums", "keys"]) {
      if (fd.get(`part_${part}`)) {
        parts[part] = ["easy", "normal", "hard", "expert"];
        const rawDiff = fd.get(`diff_${part}`);
        diffs[part] = part === "keys" ? null : (rawDiff ? Number(rawDiff) : null);
      }
    }
    msg.textContent = "Saving song…";
    try {
      await upsertCatalogSong({
        title: fd.get("title"),
        artist: fd.get("artist"),
        album: fd.get("album"),
        genre: fd.get("genre"),
        year: fd.get("year") || null,
        bpm: Number(fd.get("bpm")) || 120,
        length: 0,
        midiUrl: fd.get("midiUrl"),
        coverArtUrl: fd.get("coverArtUrl"),
        audioUrl: fd.get("audioUrl"),
        previewUrl: fd.get("previewUrl"),
        parts,
        difficulties: diffs,
      }, currentUser);
      form.reset();
      msg.textContent = "Song saved to database.";
      await loadFirestoreCatalog();
    } catch (err) {
      msg.textContent = err.message || "Could not save song.";
    }
  });

  function setScanPill(text, spinning = false) {
    const scanPill = el("#library-scan-pill");
    if (!scanPill || closed) return;
    if (!text) {
      scanPill.innerHTML = "";
      return;
    }
    scanPill.innerHTML = spinning
      ? `<span class="wf-spinner wf-spinner-sm" aria-hidden="true"></span><span>${esc(text)}</span>`
      : esc(text);
  }

  // Expose admin delete shortcut cleanly inside inspector status if needed
  async function loadFirestoreCatalog({ useCache = false } = {}) {
    if (closed) return false;
    catalogAbort?.abort();
    catalogAbort = new AbortController();
    const { signal } = catalogAbort;

    let hadCachedTracks = false;
    if (useCache) {
      const cached = await readCatalogCache();
      if (closed || signal.aborted) return false;
      if (cached && cached.length) {
        hadCachedTracks = true;
        tracks = cached;
        isCatalogLoading = false;
        isCatalogStreaming = true;
        streamedLoadedCount = 0;
        populateFilters();
        renderSourceCounts();
        renderTrackList({ ensureSelectedVisible: Boolean(homeState.selectedId) });
        renderInspector();
        setScanPill("Syncing catalog…", true);
      }
    }

    if (!hadCachedTracks) {
      isCatalogLoading = tracks.length === 0;
      isCatalogStreaming = true;
      streamedLoadedCount = tracks.length;
      setScanPill("Loading catalog…", true);
      renderTrackList();
    }

    let firstBatchCommitted = false;
    try {
      await streamCatalogSongs({
        firstBatchSize: CATALOG_PAGE_SIZE,
        batchSize: 160,
        maxResults: 2500,
        signal,
        onBatch: ({ batch, all, done }) => {
          if (closed || signal.aborted) return;
          streamedLoadedCount = all.length;

          if (!hadCachedTracks) {
            const mappedBatch = batch.map(mapFirestoreSong);
            if (!firstBatchCommitted) {
              firstBatchCommitted = true;
              tracks = mappedBatch.sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")));
              isCatalogLoading = false;
              isCatalogStreaming = !done;
              populateFilters();
              renderSourceCounts();
              renderTrackList({ ensureSelectedVisible: Boolean(homeState.selectedId) });
              renderInspector();
            } else if (!done) {
              // Keep currently displayed top rows stable while appending newly fetched tracks & updating counts.
              tracks = [...tracks, ...mappedBatch];
              populateFilters();
              renderSourceCounts();
              const loadingSub = el("#catalog-loading-sub");
              if (loadingSub) loadingSub.textContent = `${streamedLoadedCount} tracks fetched…`;
              updateSentinelUI(filteredTracks().length, el("#track-list")?.querySelectorAll(".track-row").length || 0);
            }
          }

          if (done) {
            const finalTracks = all
              .map(mapFirestoreSong)
              .sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")));
            tracks = finalTracks;
            isCatalogLoading = false;
            isCatalogStreaming = false;
            void writeCatalogCache(finalTracks);
            populateFilters();
            renderSourceCounts();
            renderTrackList({ ensureSelectedVisible: Boolean(homeState.selectedId) });
            renderInspector();
            setScanPill("");
            const msg = el("#catalog-status-msg");
            if (msg && (!msg.textContent || /loaded from Firestore\.$/.test(msg.textContent))) {
              msg.textContent = `${tracks.length} song${tracks.length === 1 ? "" : "s"} loaded from Firestore.`;
            }
          } else {
            setScanPill(`${hadCachedTracks ? "Syncing" : "Loading"} catalog… (${streamedLoadedCount})`, true);
          }
        },
      });
      return true;
    } catch (err) {
      if (signal.aborted) return false;
      console.warn("Firestore catalog unavailable:", err?.message || err);
      isCatalogLoading = false;
      isCatalogStreaming = false;
      setScanPill("");
      renderTrackList();
      return hadCachedTracks;
    }
  }

  async function initCatalog() {
    const ok = await loadFirestoreCatalog({ useCache: true });
    if (closed) return;
    if (!ok) {
      void pollLibrary();
    }
  }

  // Keep deleteCatalogSong imported & usable from inspector delete if admin is signed in.
  const inspectorStatus = el("#inspector-status");
  if (inspectorStatus) {
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.id = "inspector-delete-db-btn";
    delBtn.hidden = true;
    delBtn.className = "self-start px-gutter-md py-1 bg-dark-surface-container text-dark-error border border-dark-error/40 rounded-xs font-label text-label-sm hover:bg-dark-error-container";
    delBtn.textContent = "Delete from database";
    delBtn.addEventListener("click", async () => {
      const t = getSelectedTrack();
      if (!t?.docId || !isAdminUser) return;
      try {
        await deleteCatalogSong(t.docId);
        await loadFirestoreCatalog();
      } catch (err) {
        inspectorStatus.textContent = err.message || "Delete failed.";
      }
    });
    inspectorStatus.after(delBtn);
  }

  const origRenderInspector = renderInspector;
  function syncAdminDeleteVisibility() {
    const delBtn = el("#inspector-delete-db-btn");
    const t = getSelectedTrack();
    if (delBtn) delBtn.hidden = !(isAdminUser && t?.docId);
  }
  const patchedAuthCheck = onAuthStateChanged(auth, () => {
    queueMicrotask(syncAdminDeleteVisibility);
  });
  root.addEventListener("click", () => queueMicrotask(syncAdminDeleteVisibility));
  void origRenderInspector;

  // ----- Highscores Modal (Top 100 per instrument/difficulty + user placement) -----
  const hsDialog = document.createElement("dialog");
  hsDialog.id = "highscores-modal";
  hsDialog.setAttribute("aria-labelledby", "hs-modal-title");
  hsDialog.className = "w-full max-w-3xl bg-dark-surface-container-low text-dark-on-surface border border-electric-cyan/40 rounded-md p-gutter-xl cyber-panel backdrop:bg-dark-scrim/80";
  hsDialog.innerHTML = `
    <header class="flex items-start justify-between gap-gutter-md mb-gutter-md">
      <div class="min-w-0">
        <span id="hs-modal-eyebrow" class="font-label text-label-sm uppercase tracking-widest text-ember-coral block"></span>
        <h2 id="hs-modal-title" class="font-display text-headline-lg text-dark-on-surface cyber-text-glow truncate m-0">Highscores<span class="text-acid-lime">.</span></h2>
      </div>
      <button type="button" id="hs-close-btn" aria-label="Close highscores dialog" class="inline-flex items-center justify-center w-9 h-9 bg-dark-surface-container text-dark-on-surface-variant border border-border-subtle rounded-sm hover:text-dark-on-surface hover:border-electric-cyan shrink-0">
        <span class="material-symbols-outlined text-title-lg" aria-hidden="true">close</span>
      </button>
    </header>

    <div class="flex flex-wrap items-center justify-between gap-gutter-sm pb-gutter-md border-b border-border-subtle">
      <div id="hs-instrument-tabs" role="tablist" aria-label="Instrument" class="flex flex-wrap items-center gap-gutter-xs"></div>
      <div id="hs-difficulty-tabs" role="tablist" aria-label="Difficulty" class="flex flex-wrap items-center gap-gutter-xs"></div>
    </div>

    <div id="hs-body" class="flex flex-col gap-gutter-xs py-gutter-md max-h-[52vh] overflow-y-auto pr-1"></div>

    <div id="hs-user-footer" hidden class="mt-gutter-sm pt-gutter-md border-t-2 border-acid-lime/50"></div>
  `;
  root.append(hsDialog);

  let hsState = { track: null, instrument: "lead", difficulty: "normal", reqId: 0 };
  hsDialog.querySelector("#hs-close-btn").addEventListener("click", () => hsDialog.close());
  hsDialog.addEventListener("click", e => { if (e.target === hsDialog) hsDialog.close(); });

  function renderHsTabs() {
    const t = hsState.track;
    const partIds = t ? Object.keys(t.parts || {}) : ["lead"];
    if (!partIds.includes(hsState.instrument)) hsState.instrument = partIds[0] || "lead";
    const levels = (t?.parts?.[hsState.instrument] || DIFF_ORDER).slice().sort((a, b) => DIFF_ORDER.indexOf(a) - DIFF_ORDER.indexOf(b));
    if (!levels.includes(hsState.difficulty)) {
      hsState.difficulty = levels.includes("normal") ? "normal" : (levels[0] || "normal");
    }

    const instWrap = hsDialog.querySelector("#hs-instrument-tabs");
    instWrap.innerHTML = partIds.map(p => {
      const active = p === hsState.instrument;
      return `<button type="button" role="tab" aria-selected="${active}" data-hs-part="${esc(p)}"
        class="px-gutter-md py-1 rounded-sm font-label text-label-md border ${active ? "bg-electric-cyan text-dark-background border-electric-cyan" : "bg-dark-surface-container text-dark-on-surface border-border-subtle hover:border-electric-cyan"}">${esc(PART_NAMES[p] || p)}</button>`;
    }).join("");
    instWrap.querySelectorAll("[data-hs-part]").forEach(btn => {
      btn.addEventListener("click", () => {
        hsState.instrument = btn.dataset.hsPart;
        renderHsTabs();
        void refreshHighscoresBoard();
      });
    });

    const diffWrap = hsDialog.querySelector("#hs-difficulty-tabs");
    diffWrap.innerHTML = levels.map(l => {
      const active = l === hsState.difficulty;
      return `<button type="button" role="tab" aria-selected="${active}" data-hs-diff="${esc(l)}"
        class="px-gutter-md py-1 rounded-sm font-label text-label-md border ${active ? "bg-acid-lime text-dark-background border-acid-lime" : "bg-dark-surface-container text-dark-on-surface border-border-subtle hover:border-acid-lime"}">${esc(difficulties[l]?.label || l)}</button>`;
    }).join("");
    diffWrap.querySelectorAll("[data-hs-diff]").forEach(btn => {
      btn.addEventListener("click", () => {
        hsState.difficulty = btn.dataset.hsDiff;
        renderHsTabs();
        void refreshHighscoresBoard();
      });
    });
  }

  async function refreshHighscoresBoard() {
    const t = hsState.track;
    const body = hsDialog.querySelector("#hs-body");
    const footer = hsDialog.querySelector("#hs-user-footer");
    if (!t) return;

    if (!t.docId) {
      body.innerHTML = `<div class="p-gutter-lg text-center bg-dark-surface-container-lowest border border-dashed border-border-subtle rounded-sm">
        <p class="font-body text-body-md text-dark-on-surface-variant m-0">Leaderboards are tracked for Database Catalog songs. Import songs into Firestore to compete on the Top 100!</p>
      </div>`;
      footer.hidden = true;
      return;
    }

    const reqId = ++hsState.reqId;
    body.innerHTML = `<div class="flex items-center justify-center gap-gutter-sm py-gutter-xl text-electric-cyan"><span class="wf-spinner"></span><span class="font-body text-body-md">Loading Top 100…</span></div>`;
    footer.hidden = true;

    const { user } = getAccountState();
    try {
      const data = await fetchLeaderboard({
        songId: t.docId,
        instrument: hsState.instrument,
        difficulty: hsState.difficulty,
        userId: user?.uid || null,
      });
      if (closed || reqId !== hsState.reqId) return;

      if (!data.entries.length) {
        body.innerHTML = `<div class="p-gutter-lg text-center bg-dark-surface-container-lowest border border-dashed border-border-subtle rounded-sm">
          <p class="font-body text-body-md text-dark-on-surface-variant m-0">No scores recorded yet for ${esc(PART_NAMES[hsState.instrument] || hsState.instrument)} · ${esc(difficulties[hsState.difficulty]?.label || hsState.difficulty)}. Play this song to claim #1!</p>
        </div>`;
      } else {
        body.innerHTML = `
          <div class="grid grid-cols-[3rem_1fr_auto_auto_auto] gap-gutter-sm px-gutter-md py-1 text-label-sm font-label uppercase text-dark-on-surface-variant">
            <span>Rank</span><span>Player</span><span class="text-right">Score</span><span class="text-right hidden sm:block w-14">Acc</span><span class="text-right hidden sm:block w-16">Streak</span>
          </div>
          ${data.entries.map((entry, idx) => {
            const rank = idx + 1;
            const isYou = user?.uid && entry.userId === user.uid;
            const rowCls = isYou
              ? "bg-acid-lime/15 border border-acid-lime"
              : rank === 1
                ? "bg-dark-surface-container border border-acid-lime/50"
                : "bg-dark-surface-container-lowest border border-border-subtle";
            const rankColor = rank === 1 ? "text-acid-lime" : rank <= 3 ? "text-electric-cyan" : "text-dark-on-surface-variant";
            return `
              <div class="grid grid-cols-[3rem_1fr_auto_auto_auto] items-center gap-gutter-sm px-gutter-md py-gutter-sm rounded-sm ${rowCls}">
                <span class="font-mono text-title-md tabular-nums ${rankColor}">#${rank}</span>
                <div class="flex items-center gap-gutter-sm min-w-0">
                  ${renderAvatarHtml(entry.avatarUrl, entry.displayName, "w-7 h-7")}
                  <span class="font-label text-body-md text-dark-on-surface truncate">${esc(entry.displayName || "Player")}${isYou ? ' <span class="text-acid-lime text-label-sm">(You)</span>' : ""}</span>
                </div>
                <span class="font-mono text-title-md tabular-nums text-dark-on-surface text-right">${Number(entry.score || 0).toLocaleString()}</span>
                <span class="font-mono text-body-sm tabular-nums text-electric-cyan text-right hidden sm:block w-14">${Math.round((Number(entry.accuracy) || 0) * 100)}%</span>
                <span class="font-mono text-body-sm tabular-nums text-dark-on-surface-variant text-right hidden sm:block w-16">${Number(entry.bestStreak || 0)}</span>
              </div>
            `;
          }).join("")}
        `;
      }

      // Show pinned footer if signed out, unranked, or outside Top 100
      if (!user) {
        footer.hidden = false;
        footer.innerHTML = `<p class="font-body text-body-sm text-dark-on-surface-variant m-0 text-center">Sign in with Google to save your scores and see your placement.</p>`;
      } else if (!data.inTop100 && data.userEntry) {
        const behindText = data.pointsBehind100 !== null
          ? `${data.pointsBehind100.toLocaleString()} pts behind Top 100`
          : data.pointsBehind1 !== null
            ? `${data.pointsBehind1.toLocaleString()} pts behind #1`
            : "";
        footer.hidden = false;
        footer.innerHTML = `
          <div class="flex flex-col gap-1">
            <span class="font-label text-label-sm uppercase text-electric-cyan">Your placement</span>
            <div class="grid grid-cols-[3.5rem_1fr_auto_auto] items-center gap-gutter-sm px-gutter-md py-gutter-sm rounded-sm bg-acid-lime/10 border border-acid-lime/60">
              <span class="font-mono text-title-md tabular-nums text-acid-lime">#${data.userRank}</span>
              <div class="flex items-center gap-gutter-sm min-w-0">
                ${renderAvatarHtml(data.userEntry.avatarUrl, data.userEntry.displayName, "w-7 h-7")}
                <div class="min-w-0">
                  <div class="font-label text-body-md text-dark-on-surface truncate">${esc(data.userEntry.displayName || "You")}</div>
                  ${behindText ? `<div class="font-body text-body-sm text-dark-on-surface-variant">${esc(behindText)}</div>` : ""}
                </div>
              </div>
              <span class="font-mono text-title-md tabular-nums text-dark-on-surface text-right">${Number(data.userEntry.score || 0).toLocaleString()}</span>
              <span class="font-mono text-body-sm tabular-nums text-electric-cyan text-right">${Math.round((Number(data.userEntry.accuracy) || 0) * 100)}%</span>
            </div>
          </div>
        `;
      } else if (!data.userEntry) {
        footer.hidden = false;
        footer.innerHTML = `<p class="font-body text-body-sm text-dark-on-surface-variant m-0 text-center">You haven't set a score on this chart yet. Play it to claim your spot!</p>`;
      } else {
        footer.hidden = false;
        footer.innerHTML = `<p class="font-label text-label-md text-acid-lime m-0 text-center">You are currently ranked #${data.userRank} on this chart!</p>`;
      }
    } catch (err) {
      if (closed || reqId !== hsState.reqId) return;
      body.innerHTML = `<p class="font-body text-body-sm text-dark-error m-0 py-4 text-center">Could not load leaderboard: ${esc(err?.message || err)}</p>`;
    }
  }

  function openHighscoresModal(track, preferredPart, preferredDiff) {
    if (!track) return;
    stopPreviewImmediate();
    hsState = {
      track,
      instrument: preferredPart || homeState.selectedPart || Object.keys(track.parts || {})[0] || "lead",
      difficulty: preferredDiff || homeState.selectedDifficulty || "normal",
      reqId: hsState.reqId + 1,
    };
    hsDialog.querySelector("#hs-modal-eyebrow").textContent = track.artist || "";
    hsDialog.querySelector("#hs-modal-title").textContent = `${track.title} — Highscores`;
    renderHsTabs();
    if (!hsDialog.open) hsDialog.showModal();
    void refreshHighscoresBoard();
  }

  const openHsEventHandler = e => {
    const { docId, instrument, difficulty } = e.detail || {};
    if (!docId) return;
    const track = tracks.find(t => t.docId === docId || t.songId === docId);
    if (track) openHighscoresModal(track, instrument, difficulty);
  };
  window.addEventListener("webfest:open-highscores", openHsEventHandler);

  const unsubProfileSync = subscribeAccount(() => {
    if (!closed && hsDialog.open && hsState.track) {
      void refreshHighscoresBoard();
    }
  });

  const jumpTopBtn = el("#jump-to-top-btn");
  const onWindowScroll = () => {
    if (!closed && jumpTopBtn) jumpTopBtn.hidden = window.scrollY < 240;
  };
  if (jumpTopBtn) {
    jumpTopBtn.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    window.addEventListener("scroll", onWindowScroll, { passive: true });
    onWindowScroll();
  }

  renderSourceCounts();
  renderQueue();
  renderPlaylists();
  void initCatalog();

  if (initialModal === "import") openImport();
  if (initialModal === "settings") openSettings("controls");
  if (initialModal === "catalog") openSettings("catalog");

  return () => {
    closed = true;
    catalogAbort?.abort();
    sentinelObserver?.disconnect();
    clearTimeout(refreshTimer);
    stopPreviewImmediate();
    unsubVolume();
    unsubAuth();
    unsubProfileSync();
    unsubRoomSuggest();
    patchedAuthCheck();
    window.removeEventListener("scroll", onWindowScroll);
    window.removeEventListener("webfest:open-highscores", openHsEventHandler);
    document.removeEventListener("click", docClickHandler);
    document.removeEventListener("keydown", rebindKeyHandler, true);
  };
}
