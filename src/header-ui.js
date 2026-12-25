import {
  AVATAR_PRESETS,
  ROOM_TRANSITION_MS,
  createRoom,
  enterRoomSession,
  fetchUserTopScores,
  getAccountState,
  getActiveRoomState,
  getEffectiveAvatarUrl,
  getEffectiveDisplayName,
  getRoomServerNow,
  hostLaunchSongNow,
  hostPrepareRoomCountdown,
  hostSetRoomStatus,
  isPlayerReadyForPhase,
  joinRoom,
  launchRoomRound,
  leaveRoom,
  logOut,
  removeRoomSuggestion,
  renderAvatarHtml,
  saveUserProfile,
  setRoomMemberPart,
  setRoomReady,
  signInWithGoogle,
  subscribeAccount,
  subscribeActiveRoom,
  suggestRoomSong,
  toggleRoomSuggestionUpvote,
} from "./account-service.js";
import { difficulties, instruments } from "./music.js";
import { listCatalogSongs } from "./song-catalog.js";

const PART_NAMES = { lead: "Lead", bass: "Bass", drums: "Drums", keys: "Keys", vocals: "Vocals" };
const ALL_PARTS = ["lead", "bass", "drums", "keys", "vocals"];
const ALL_LEVELS = ["easy", "normal", "hard", "expert"];

const esc = value => String(value ?? "").replace(/[&<>"']/g, ch =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

export function mountHeaderAuth(container, { onOpenHighscores } = {}) {
  if (!container) return () => {};

  container.className = "flex items-center gap-gutter-sm";
  container.innerHTML = `
    <button type="button" id="wf-signin-btn" class="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-label-lg hover:bg-dark-primary transition-colors duration-state-change ease-state-change whitespace-nowrap">
      <span class="material-symbols-outlined text-title-lg" aria-hidden="true">login</span>
      <span>Sign in with Google</span>
    </button>

    <button type="button" id="wf-multiplayer-btn" hidden class="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm bg-dark-surface-container-low border border-electric-cyan/30 rounded-sm cyber-panel font-label text-label-lg text-dark-on-surface hover:border-acid-lime transition-colors duration-state-change ease-state-change whitespace-nowrap">
      <span class="material-symbols-outlined text-title-lg text-acid-lime" aria-hidden="true">groups</span>
      <span id="wf-multiplayer-btn-label">Multiplayer</span>
    </button>

    <button type="button" id="wf-profile-btn" hidden class="inline-flex items-center gap-gutter-xs pl-1.5 pr-gutter-md py-1 bg-dark-surface-container-low border border-electric-cyan/30 rounded-sm cyber-panel font-label text-label-lg text-dark-on-surface hover:border-acid-lime transition-colors duration-state-change ease-state-change max-w-[13rem]">
      <span id="wf-profile-btn-avatar" class="inline-flex shrink-0"></span>
      <span id="wf-profile-btn-name" class="truncate">Profile</span>
    </button>

    <!-- Multiplayer Room Modal (Pure Firestore Real-Time Lobby) -->
    <dialog id="wf-room-modal" aria-labelledby="wf-room-modal-title" class="w-full max-w-4xl bg-dark-surface-container-low text-dark-on-surface border border-electric-cyan/40 rounded-md p-gutter-xl cyber-panel backdrop:bg-dark-scrim/80">
      <header class="flex items-start justify-between gap-gutter-md mb-gutter-lg">
        <div>
          <h2 id="wf-room-modal-title" class="font-display text-headline-lg text-dark-on-surface cyber-text-glow m-0">
            Multiplayer<span class="text-acid-lime">.</span>
          </h2>
          <p class="font-body text-body-sm text-dark-on-surface-variant m-0 mt-1">Real-time 4-player rooms via Firestore. Suggest songs, vote on the queue, and transition on Ready or 30s countdown.</p>
        </div>
        <button type="button" id="wf-room-close-btn" aria-label="Close multiplayer dialog" class="inline-flex items-center justify-center w-9 h-9 bg-dark-surface-container text-dark-on-surface-variant border border-border-subtle rounded-sm hover:text-dark-on-surface hover:border-electric-cyan">
          <span class="material-symbols-outlined text-title-lg" aria-hidden="true">close</span>
        </button>
      </header>

      <div id="wf-room-lobby-view" class="flex flex-col gap-gutter-md max-w-md mx-auto py-gutter-md">
        <button type="button" id="wf-room-create-btn" class="w-full py-gutter-md bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-title-md hover:bg-dark-primary transition-colors">
          Create new room
        </button>

        <div class="flex items-center gap-gutter-sm text-body-sm text-dark-on-surface-variant">
          <span class="h-px flex-1 bg-border-subtle"></span>
          <span>or join an existing room</span>
          <span class="h-px flex-1 bg-border-subtle"></span>
        </div>

        <form id="wf-room-join-form" class="flex items-center gap-gutter-sm">
          <input id="wf-room-code-input" type="text" maxlength="6" placeholder="ABC123" autocomplete="off" class="flex-1 min-w-0 px-gutter-md py-gutter-sm bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-mono text-title-md uppercase tracking-widest focus:border-acid-lime focus:ring-0">
          <button type="submit" class="px-gutter-lg py-gutter-sm bg-electric-cyan text-dark-background rounded-sm font-label text-label-lg hover:bg-dark-tertiary-container">Join</button>
        </form>
      </div>

      <div id="wf-room-active-view" hidden class="flex flex-col gap-gutter-lg">
        <!-- Top Room Code + Active Song / 30s Countdown Banner -->
        <div class="grid grid-cols-1 md:grid-cols-12 gap-gutter-md items-stretch">
          <div class="md:col-span-4 flex items-center justify-between gap-gutter-sm p-gutter-md bg-dark-surface-container-lowest border border-electric-cyan/40 rounded-sm">
            <div>
              <span class="font-label text-label-sm uppercase text-dark-on-surface-variant block">Room code</span>
              <span id="wf-room-active-code" class="font-mono text-headline-md text-acid-lime tracking-widest">------</span>
            </div>
            <button type="button" id="wf-room-copy-btn" class="inline-flex items-center gap-1 px-gutter-sm py-1.5 bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-sm hover:border-electric-cyan">
              <span class="material-symbols-outlined text-title-md" aria-hidden="true">content_copy</span>
              <span>Invite</span>
            </button>
          </div>

          <div id="wf-room-stage-banner" class="md:col-span-8 flex flex-col justify-center gap-1.5 p-gutter-md bg-dark-surface-container-lowest border border-border-subtle rounded-sm">
            <div class="flex flex-wrap items-center justify-between gap-gutter-sm">
              <div class="min-w-0">
                <span id="wf-room-stage-label" class="font-label text-label-sm uppercase tracking-wider text-electric-cyan block">Lobby</span>
                <div id="wf-room-stage-song" class="font-label text-title-md text-dark-on-surface truncate">Pick or suggest a song below</div>
              </div>
              <span id="wf-room-countdown-badge" hidden class="px-gutter-md py-1 bg-acid-lime/15 border border-acid-lime text-acid-lime rounded-sm font-mono text-title-md tabular-nums">30s</span>
            </div>
            <div id="wf-room-countdown-track" hidden class="w-full h-1.5 bg-dark-surface-container rounded-xs overflow-hidden">
              <div id="wf-room-countdown-fill" class="h-full bg-acid-lime transition-[width] duration-300" style="width: 100%;"></div>
            </div>
          </div>
        </div>

        <!-- Two-Column Workspace: Players & Controls | Suggestions & Song Picker -->
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg">
          <!-- Left: Players + Self Instrument/Difficulty + Ready / Host Launch -->
          <div class="lg:col-span-5 flex flex-col gap-gutter-md">
            <div class="flex flex-col gap-gutter-xs">
              <div class="flex items-center justify-between">
                <span class="font-label text-label-sm uppercase text-dark-on-surface-variant">Players (<span id="wf-room-player-count">0</span>/4)</span>
                <span id="wf-room-ready-summary" class="font-mono text-mono-sm text-acid-lime"></span>
              </div>
              <ul id="wf-room-players-list" class="flex flex-col gap-gutter-xs list-none p-0 m-0"></ul>
            </div>

            <div class="p-gutter-md bg-dark-surface-container-lowest border border-border-subtle rounded-sm flex flex-col gap-gutter-sm">
              <span class="font-label text-label-sm uppercase text-electric-cyan">Your instrument &amp; difficulty</span>
              <div class="grid grid-cols-2 gap-gutter-sm">
                <select id="wf-room-part-select" aria-label="Your instrument" class="px-gutter-sm py-gutter-xs bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-label text-label-md focus:border-acid-lime focus:ring-0"></select>
                <select id="wf-room-diff-select" aria-label="Your difficulty" class="px-gutter-sm py-gutter-xs bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-xs font-label text-label-md focus:border-acid-lime focus:ring-0"></select>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-gutter-sm pt-gutter-xs">
              <button type="button" id="wf-room-ready-btn" class="flex-1 min-w-[7rem] px-gutter-lg py-gutter-sm bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-label-lg hover:bg-dark-primary">Ready</button>
              <button type="button" id="wf-room-host-countdown-btn" hidden class="px-gutter-md py-gutter-sm bg-electric-cyan/15 text-electric-cyan border border-electric-cyan/50 rounded-sm font-label text-label-md hover:border-electric-cyan">30s Ready</button>
              <button type="button" id="wf-room-host-start-btn" hidden class="px-gutter-md py-gutter-sm bg-electric-cyan text-dark-background rounded-sm font-label text-label-lg hover:bg-dark-tertiary-container">Start Now</button>
            </div>

            <button type="button" id="wf-room-leave-btn" class="self-start px-gutter-md py-1.5 bg-dark-surface-container text-dark-error border border-dark-error/40 rounded-sm font-label text-label-sm hover:bg-dark-error-container">Leave room</button>
          </div>

          <!-- Right: Queued Suggestions + Catalog Search to Suggest -->
          <div class="lg:col-span-7 flex flex-col gap-gutter-md">
            <div class="flex flex-col gap-gutter-xs">
              <div class="flex items-center justify-between gap-gutter-sm">
                <span class="font-label text-label-sm uppercase text-dark-on-surface-variant">Room queue &amp; suggestions (<span id="wf-room-sug-count">0</span>)</span>
                <span class="font-body text-body-sm text-dark-on-surface-variant">Anyone can suggest songs</span>
              </div>
              <div id="wf-room-suggestions-list" class="flex flex-col gap-gutter-xs max-h-48 overflow-y-auto pr-1"></div>
            </div>

            <div class="flex flex-col gap-gutter-xs p-gutter-md bg-dark-surface-container-lowest border border-border-subtle rounded-sm">
              <div class="flex items-center justify-between gap-gutter-sm">
                <span class="font-label text-label-sm uppercase text-electric-cyan">Suggest a catalog song</span>
                <span id="wf-room-catalog-count" class="font-mono text-mono-sm text-dark-on-surface-variant"></span>
              </div>
              <input id="wf-room-suggest-search" type="search" placeholder="Search title, artist, or genre…" autocomplete="off" class="w-full px-gutter-md py-gutter-xs bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-body text-body-md focus:border-acid-lime focus:ring-0">
              <div id="wf-room-catalog-results" class="flex flex-col gap-1 max-h-44 overflow-y-auto pr-1 mt-1"></div>
            </div>
          </div>
        </div>
      </div>

      <p id="wf-room-status" role="status" class="font-body text-body-sm text-electric-cyan m-0 mt-gutter-md empty:hidden"></p>
    </dialog>

    <!-- Player Profile Modal -->
    <dialog id="wf-profile-modal" aria-labelledby="wf-profile-modal-title" class="w-full max-w-2xl bg-dark-surface-container-low text-dark-on-surface border border-electric-cyan/40 rounded-md p-gutter-xl cyber-panel backdrop:bg-dark-scrim/80">
      <header class="flex items-start justify-between gap-gutter-md mb-gutter-lg">
        <div class="flex items-center gap-gutter-md min-w-0">
          <div id="wf-profile-modal-avatar" class="shrink-0"></div>
          <div class="min-w-0">
            <h2 id="wf-profile-modal-title" class="font-display text-headline-lg text-dark-on-surface cyber-text-glow truncate m-0">Your profile<span class="text-acid-lime">.</span></h2>
            <p id="wf-profile-email" class="font-body text-body-sm text-dark-on-surface-variant truncate m-0"></p>
          </div>
        </div>
        <button type="button" id="wf-profile-close-btn" aria-label="Close profile dialog" class="inline-flex items-center justify-center w-9 h-9 bg-dark-surface-container text-dark-on-surface-variant border border-border-subtle rounded-sm hover:text-dark-on-surface hover:border-electric-cyan">
          <span class="material-symbols-outlined text-title-lg" aria-hidden="true">close</span>
        </button>
      </header>

      <form id="wf-profile-form" class="flex flex-col gap-gutter-md pb-gutter-lg border-b border-border-subtle">
        <label class="flex flex-col gap-gutter-xs">
          <span class="font-label text-label-md text-dark-on-surface-variant">Display name</span>
          <input id="wf-profile-name-input" type="text" required maxlength="32" placeholder="Your arcade name" class="px-gutter-md py-gutter-sm bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-body text-title-md focus:border-acid-lime focus:ring-0">
        </label>

        <div class="flex flex-col gap-gutter-xs">
          <span class="font-label text-label-md text-dark-on-surface-variant">Choose an avatar</span>
          <div id="wf-profile-presets" class="grid grid-cols-4 sm:grid-cols-8 gap-gutter-sm"></div>
        </div>

        <div class="flex flex-wrap items-end gap-gutter-sm">
          <label class="flex-1 min-w-[14rem] flex flex-col gap-gutter-xs">
            <span class="font-label text-label-sm text-dark-on-surface-variant">Or custom image URL (https://)</span>
            <input id="wf-profile-avatar-url" type="url" maxlength="512" placeholder="https://..." class="px-gutter-md py-gutter-xs bg-dark-surface-container-lowest text-dark-on-surface border border-border-subtle rounded-sm font-mono text-body-sm focus:border-acid-lime focus:ring-0">
          </label>
          <button type="button" id="wf-profile-use-google-photo" hidden class="px-gutter-md py-gutter-xs bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-sm hover:border-electric-cyan">Use Google photo</button>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-gutter-sm">
          <p id="wf-profile-status" role="status" class="font-body text-body-sm text-electric-cyan m-0"></p>
          <button type="submit" class="px-gutter-xl py-gutter-sm bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-label-lg hover:bg-dark-primary">Save profile</button>
        </div>
      </form>

      <section aria-label="Songs you hold the top score on" class="flex flex-col gap-gutter-sm pt-gutter-lg">
        <div class="flex items-center justify-between gap-gutter-sm">
          <h3 class="font-headline text-headline-md text-dark-on-surface m-0 inline-flex items-center gap-gutter-xs">
            <span class="material-symbols-outlined text-title-lg text-acid-lime" aria-hidden="true">emoji_events</span>
            <span>#1 Top Scores (<span id="wf-profile-top-count" class="tabular-nums">0</span>)</span>
          </h3>
          <button type="button" id="wf-profile-refresh-top" class="px-gutter-sm py-1 bg-dark-surface-container text-dark-on-surface-variant border border-border-subtle rounded-xs font-label text-label-sm hover:border-electric-cyan hover:text-dark-on-surface">Refresh</button>
        </div>
        <div id="wf-profile-top-list" class="flex flex-col gap-gutter-xs max-h-60 overflow-y-auto pr-1"></div>
      </section>

      <footer class="flex items-center justify-between gap-gutter-sm mt-gutter-lg pt-gutter-md border-t border-border-subtle">
        <button type="button" id="wf-profile-signout-btn" class="px-gutter-lg py-gutter-sm bg-dark-surface-container text-dark-error border border-dark-error/40 rounded-sm font-label text-label-md hover:bg-dark-error-container">Sign out</button>
        <button type="button" id="wf-profile-done-btn" class="px-gutter-lg py-gutter-sm bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:border-electric-cyan">Done</button>
      </footer>
    </dialog>
  `;

  const el = sel => container.querySelector(sel);
  const signInBtn = el("#wf-signin-btn");
  const mpBtn = el("#wf-multiplayer-btn");
  const mpBtnLabel = el("#wf-multiplayer-btn-label");
  const profileBtn = el("#wf-profile-btn");
  const roomModal = el("#wf-room-modal");
  const profileModal = el("#wf-profile-modal");

  let selectedAvatar = AVATAR_PRESETS[0].id;
  let catalogSongs = [];
  let catalogLoading = false;
  let catalogLoaded = false;

  // Coordinator tracking for synced launches & 30s auto-transitions
  let lastLaunchedRoundId = "";
  let lastPreloadedKey = "";
  let launchedCountdownPhase = 0;
  let fallbackTriggeredPhase = 0;
  let firstFinishRoundId = "";
  let firstFinishAt = 0;
  let transitionedOutOfRoundId = "";

  async function ensureCatalogSongs(force = false) {
    if (catalogLoading || (catalogLoaded && !force)) return;
    catalogLoading = true;
    renderCatalogSearch();
    try {
      const songs = await listCatalogSongs(2500);
      catalogSongs = songs.map(s => ({ ...s, docId: s.id }));
      catalogLoaded = true;
    } catch (err) {
      el("#wf-room-status").textContent = err?.message || "Could not load catalog songs.";
    } finally {
      catalogLoading = false;
      renderCatalogSearch();
    }
  }

  function renderPresets() {
    const wrap = el("#wf-profile-presets");
    wrap.innerHTML = AVATAR_PRESETS.map(p => {
      const active = selectedAvatar === p.id;
      return `<button type="button" data-preset="${esc(p.id)}" title="${esc(p.label)}" aria-label="${esc(p.label)}" aria-pressed="${active}"
        class="aspect-square rounded-full flex items-center justify-center border-2 transition-transform ${active ? "scale-110 ring-2 ring-acid-lime/70" : "opacity-80 hover:opacity-100"}"
        style="background:${p.bg};color:${p.fg};border-color:${p.border};">
        <span class="material-symbols-outlined text-title-lg" aria-hidden="true">${p.icon}</span>
      </button>`;
    }).join("");
    wrap.querySelectorAll("[data-preset]").forEach(btn => {
      btn.addEventListener("click", () => {
        selectedAvatar = btn.dataset.preset;
        el("#wf-profile-avatar-url").value = "";
        renderPresets();
        el("#wf-profile-modal-avatar").innerHTML = renderAvatarHtml(selectedAvatar, el("#wf-profile-name-input").value || "Player", "w-14 h-14");
      });
    });
  }

  async function loadTopScoresUI(user) {
    const list = el("#wf-profile-top-list");
    const count = el("#wf-profile-top-count");
    if (!user?.uid) return;
    list.innerHTML = `<p class="font-body text-body-sm text-dark-on-surface-variant m-0 py-2">Loading your #1 records…</p>`;
    try {
      const items = await fetchUserTopScores(user.uid, 100);
      count.textContent = String(items.length);
      if (!items.length) {
        list.innerHTML = `<p class="font-body text-body-sm text-dark-on-surface-variant m-0 p-gutter-md bg-dark-surface-container-lowest border border-dashed border-border-subtle rounded-sm text-center">No #1 top scores yet. Play songs from the catalog to claim the crown!</p>`;
        return;
      }
      list.innerHTML = items.map(item => `
        <div class="flex items-center justify-between gap-gutter-md px-gutter-md py-gutter-sm bg-dark-surface-container border border-border-subtle rounded-sm">
          <div class="min-w-0 flex items-center gap-gutter-sm">
            <span class="material-symbols-outlined text-title-lg text-acid-lime shrink-0" aria-hidden="true">emoji_events</span>
            <div class="min-w-0">
              <div class="font-label text-title-md text-dark-on-surface truncate">${esc(item.songTitle || item.songId)}</div>
              <div class="font-body text-body-sm text-dark-on-surface-variant">${esc(PART_NAMES[item.instrument] || item.instrument)} · ${esc(difficulties[item.difficulty]?.label || item.difficulty)}</div>
            </div>
          </div>
          <div class="flex items-center gap-gutter-sm shrink-0">
            <div class="text-right">
              <div class="font-mono text-title-md tabular-nums text-acid-lime">${Number(item.score || 0).toLocaleString()}</div>
              <div class="font-mono text-body-sm tabular-nums text-electric-cyan">${Math.round((Number(item.accuracy) || 0) * 100)}%</div>
            </div>
            <button type="button" data-open-hs="${esc(item.songId)}" data-open-part="${esc(item.instrument)}" data-open-diff="${esc(item.difficulty)}"
              class="px-2 py-1 bg-dark-surface-container-low border border-border-subtle rounded-xs font-label text-label-sm text-dark-on-surface hover:border-acid-lime hover:text-acid-lime" title="View leaderboard">
              Board
            </button>
          </div>
        </div>
      `).join("");
      list.querySelectorAll("[data-open-hs]").forEach(btn => {
        btn.addEventListener("click", () => {
          profileModal.close();
          if (onOpenHighscores) {
            onOpenHighscores({
              docId: btn.dataset.openHs,
              instrument: btn.dataset.openPart,
              difficulty: btn.dataset.openDiff,
            });
          } else {
            window.dispatchEvent(new CustomEvent("webfest:open-highscores", {
              detail: {
                docId: btn.dataset.openHs,
                instrument: btn.dataset.openPart,
                difficulty: btn.dataset.openDiff,
              },
            }));
          }
        });
      });
    } catch (err) {
      count.textContent = "0";
      list.innerHTML = `<p class="font-body text-body-sm text-dark-error m-0">Could not load top scores: ${esc(err?.message || err)}</p>`;
    }
  }

  function openProfileModal() {
    const { user, profile } = getAccountState();
    if (!user) return;
    const name = getEffectiveDisplayName(user, profile);
    const avatar = getEffectiveAvatarUrl(user, profile);
    selectedAvatar = avatar;
    el("#wf-profile-name-input").value = name;
    el("#wf-profile-email").textContent = user.email || "";
    el("#wf-profile-avatar-url").value = avatar && !avatar.startsWith("preset:") ? avatar : "";
    el("#wf-profile-use-google-photo").hidden = !user.photoURL;
    el("#wf-profile-status").textContent = "";
    el("#wf-profile-modal-avatar").innerHTML = renderAvatarHtml(avatar, name, "w-14 h-14");
    renderPresets();
    if (!profileModal.open) profileModal.showModal();
    void loadTopScoresUI(user);
  }

  function renderPartSelectors(room, user) {
    const partSel = el("#wf-room-part-select");
    const diffSel = el("#wf-room-diff-select");
    const self = user?.uid ? room?.players?.[user.uid] : null;
    const activeSong = catalogSongs.find(s => s.docId === room?.selectedSongId || s.songId === room?.selectedSongId);
    const validParts = activeSong?.parts
      ? ALL_PARTS.filter(p => Array.isArray(activeSong.parts[p]) && activeSong.parts[p].length > 0)
      : ALL_PARTS;

    const currentPart = validParts.includes(self?.instrument)
      ? self.instrument
      : (validParts.includes(room?.selectedInstrument) ? room.selectedInstrument : validParts[0] || "lead");

    partSel.innerHTML = validParts.map(p => `<option value="${esc(p)}">${esc(PART_NAMES[p] || instruments[p] || p)}</option>`).join("");
    partSel.value = currentPart;

    const validDiffs = activeSong?.parts?.[currentPart]?.length
      ? ALL_LEVELS.filter(l => activeSong.parts[currentPart].includes(l))
      : ALL_LEVELS;
    const currentDiff = validDiffs.includes(self?.difficulty)
      ? self.difficulty
      : (validDiffs.includes(room?.selectedDifficulty) ? room.selectedDifficulty : (validDiffs.includes("normal") ? "normal" : validDiffs[0] || "normal"));

    diffSel.innerHTML = validDiffs.map(l => `<option value="${esc(l)}">${esc(difficulties[l]?.label || l)}</option>`).join("");
    diffSel.value = currentDiff;
  }

  function renderCatalogSearch() {
    const wrap = el("#wf-room-catalog-results");
    const countEl = el("#wf-room-catalog-count");
    if (!wrap) return;
    if (catalogLoading && !catalogSongs.length) {
      wrap.innerHTML = `<p class="font-body text-body-sm text-dark-on-surface-variant m-0 py-2">Loading catalog songs…</p>`;
      return;
    }
    if (!catalogSongs.length) {
      countEl.textContent = "0 songs";
      wrap.innerHTML = `<p class="font-body text-body-sm text-dark-on-surface-variant m-0 py-2">No songs in Firestore catalog yet.</p>`;
      return;
    }
    countEl.textContent = `${catalogSongs.length} songs`;
    const q = el("#wf-room-suggest-search").value.trim().toLowerCase();
    const matches = q
      ? catalogSongs.filter(s => `${s.title || ""} ${s.artist || ""} ${s.genre || ""}`.toLowerCase().includes(q))
      : catalogSongs;
    const slice = matches.slice(0, 24);
    if (!slice.length) {
      wrap.innerHTML = `<p class="font-body text-body-sm text-dark-on-surface-variant m-0 py-2">No songs match "${esc(q)}".</p>`;
      return;
    }
    wrap.innerHTML = slice.map(song => `
      <div class="flex items-center justify-between gap-gutter-sm px-gutter-sm py-1.5 bg-dark-surface-container border border-border-subtle rounded-xs hover:border-electric-cyan/50">
        <div class="min-w-0">
          <div class="font-label text-body-md text-dark-on-surface truncate">${esc(song.title)}</div>
          <div class="font-body text-body-sm text-dark-on-surface-variant truncate">${esc(song.artist || "Unknown artist")}</div>
        </div>
        <button type="button" data-suggest-song="${esc(song.docId)}" class="shrink-0 inline-flex items-center gap-1 px-gutter-sm py-1 bg-electric-cyan/15 text-electric-cyan border border-electric-cyan/50 rounded-xs font-label text-label-sm hover:bg-electric-cyan hover:text-dark-background">
          <span class="material-symbols-outlined text-[15px]" aria-hidden="true">playlist_add</span>
          <span>Suggest</span>
        </button>
      </div>
    `).join("");
  }

  function renderCountdownVisuals(room) {
    const labelEl = el("#wf-room-stage-label");
    const songEl = el("#wf-room-stage-song");
    const badgeEl = el("#wf-room-countdown-badge");
    const trackEl = el("#wf-room-countdown-track");
    const fillEl = el("#wf-room-countdown-fill");
    const bannerEl = el("#wf-room-stage-banner");
    if (!room) return;

    const status = room.status || "waiting";
    const songText = room.selectedSongTitle
      ? `${room.selectedSongTitle}${room.selectedSongArtist ? ` — ${room.selectedSongArtist}` : ""}`
      : "No song selected yet — suggest or pick a song";

    songEl.textContent = songText;
    bannerEl.classList.toggle("border-acid-lime/60", status === "countdown" || status === "playing");
    bannerEl.classList.toggle("border-border-subtle", status !== "countdown" && status !== "playing");

    if (status === "countdown" && Number(room.transitionDeadline) > 0) {
      const remMs = Math.max(0, Number(room.transitionDeadline) - getRoomServerNow());
      const remSec = Math.ceil(remMs / 1000);
      const pct = Math.max(0, Math.min(100, (remMs / ROOM_TRANSITION_MS) * 100));
      labelEl.textContent = "Up next · Ready check (auto-starts at 0)";
      badgeEl.hidden = false;
      badgeEl.textContent = `${remSec}s`;
      trackEl.hidden = false;
      fillEl.style.width = `${pct.toFixed(1)}%`;
    } else if (status === "playing") {
      labelEl.textContent = "Now playing live";
      badgeEl.hidden = false;
      badgeEl.textContent = "LIVE";
      trackEl.hidden = true;
    } else if (status === "results") {
      labelEl.textContent = "Round complete · Queue next track";
      badgeEl.hidden = true;
      trackEl.hidden = true;
    } else {
      labelEl.textContent = room.selectedSongId ? "Selected track · Ready up" : "Lobby waiting";
      badgeEl.hidden = true;
      trackEl.hidden = true;
    }
  }

  function renderRoomState(session) {
    const { code, room, suggestions, error } = session || getActiveRoomState();
    const { user } = getAccountState();

    if (mpBtnLabel) {
      const count = Array.isArray(room?.memberIds) ? room.memberIds.length : 0;
      mpBtnLabel.textContent = code && room ? `Room ${code} (${count}/4)` : "Multiplayer";
      mpBtn.classList.toggle("border-acid-lime", Boolean(code && room));
    }

    if (error && !room) {
      el("#wf-room-status").textContent = error;
    }

    const lobbyView = el("#wf-room-lobby-view");
    const activeView = el("#wf-room-active-view");
    if (!room || !code) {
      lobbyView.hidden = false;
      activeView.hidden = true;
      return;
    }

    lobbyView.hidden = true;
    activeView.hidden = false;
    el("#wf-room-active-code").textContent = room.code || code;

    const members = Array.isArray(room.memberIds) ? room.memberIds : [];
    const players = room.players || {};
    const isHost = user?.uid === room.hostId;
    const readyCount = members.filter(uid => isPlayerReadyForPhase(players[uid], room)).length;

    el("#wf-room-player-count").textContent = String(members.length);
    el("#wf-room-ready-summary").textContent = `${readyCount}/${members.length} ready`;

    el("#wf-room-players-list").innerHTML = members.map(uid => {
      const p = players[uid] || { name: "Player", avatarUrl: "" };
      const playerHost = uid === room.hostId;
      const isYou = uid === user?.uid;
      const isReady = isPlayerReadyForPhase(p, room);
      const partLabel = `${PART_NAMES[p.instrument] || "Lead"} · ${difficulties[p.difficulty]?.label || "Normal"}`;
      const showScore = (room.status === "playing" || room.status === "results") && p.scoreRoundId === room.roundId;
      const rightLabel = showScore
        ? `${Number(p.score || 0).toLocaleString()} pts${p.finished ? " · DONE" : ""}`
        : isReady ? "Ready" : "Waiting";
      const rightCls = showScore
        ? (p.finished ? "text-acid-lime" : "text-electric-cyan")
        : (isReady ? "text-acid-lime" : "text-dark-on-surface-variant");

      return `
        <li class="flex items-center justify-between gap-gutter-sm px-gutter-sm py-2 bg-dark-surface-container border ${isYou ? "border-electric-cyan/50" : "border-border-subtle"} rounded-sm">
          <div class="flex items-center gap-gutter-sm min-w-0">
            ${renderAvatarHtml(p.avatarUrl, p.name, "w-8 h-8")}
            <div class="min-w-0">
              <div class="flex items-center gap-1 min-w-0">
                <span class="font-label text-body-md text-dark-on-surface truncate">${esc(p.name)}${isYou ? " (you)" : ""}</span>
                ${playerHost ? `<span class="px-1 py-0.5 bg-electric-cyan/15 border border-electric-cyan/40 text-electric-cyan rounded-xs font-label text-[10px] uppercase shrink-0">Host</span>` : ""}
              </div>
              <div class="font-mono text-mono-sm text-dark-on-surface-variant">${esc(partLabel)}</div>
            </div>
          </div>
          <span class="font-mono text-label-sm uppercase shrink-0 ${rightCls}">${esc(rightLabel)}</span>
        </li>
      `;
    }).join("");

    renderPartSelectors(room, user);
    renderCountdownVisuals(room);

    const selfEntry = user?.uid ? players[user.uid] : null;
    const selfReady = isPlayerReadyForPhase(selfEntry, room);
    const readyBtn = el("#wf-room-ready-btn");
    readyBtn.textContent = selfReady ? "Unready" : "Ready";
    readyBtn.className = selfReady
      ? "flex-1 min-w-[7rem] px-gutter-lg py-gutter-sm bg-dark-surface-container text-acid-lime border border-acid-lime rounded-sm font-label text-label-lg"
      : "flex-1 min-w-[7rem] px-gutter-lg py-gutter-sm bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-label-lg hover:bg-dark-primary";

    const nextQueued = (suggestions || []).find(s => s.status === "queued");
    const hasRunnableSong = Boolean(room.selectedSongId || nextQueued?.songId);

    const hostCountdownBtn = el("#wf-room-host-countdown-btn");
    const hostStartBtn = el("#wf-room-host-start-btn");
    hostCountdownBtn.hidden = !isHost;
    hostStartBtn.hidden = !isHost;
    hostCountdownBtn.disabled = !hasRunnableSong || room.status === "playing";
    hostStartBtn.disabled = !hasRunnableSong || room.status === "playing";

    el("#wf-room-leave-btn").textContent = isHost ? "Close room" : "Leave room";

    // Render room queue & suggestions
    const sugCountEl = el("#wf-room-sug-count");
    const sugListEl = el("#wf-room-suggestions-list");
    sugCountEl.textContent = String((suggestions || []).length);
    if (!suggestions || !suggestions.length) {
      sugListEl.innerHTML = `<p class="font-body text-body-sm text-dark-on-surface-variant m-0 p-gutter-md bg-dark-surface-container-lowest border border-dashed border-border-subtle rounded-sm text-center">No songs suggested yet. Search below or use Suggest to Room from the Home catalog!</p>`;
    } else {
      sugListEl.innerHTML = suggestions.map(sug => {
        const votes = Array.isArray(sug.upvoterIds) ? sug.upvoterIds : [];
        const voted = Boolean(user?.uid && votes.includes(user.uid));
        const canDelete = isHost || user?.uid === sug.suggestedBy;
        const statusTag = sug.status === "playing"
          ? `<span class="px-1.5 py-0.5 bg-acid-lime/20 text-acid-lime rounded-xs font-label text-[10px] uppercase">Playing</span>`
          : sug.status === "played"
            ? `<span class="px-1.5 py-0.5 bg-dark-surface-container-high text-dark-on-surface-variant rounded-xs font-label text-[10px] uppercase">Played</span>`
            : `<span class="px-1.5 py-0.5 bg-electric-cyan/15 text-electric-cyan rounded-xs font-label text-[10px] uppercase">Queued</span>`;

        return `
          <div class="flex items-center justify-between gap-gutter-sm px-gutter-sm py-2 bg-dark-surface-container border border-border-subtle rounded-sm">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 min-w-0">
                ${statusTag}
                <span class="font-label text-body-md text-dark-on-surface truncate">${esc(sug.title)}</span>
              </div>
              <div class="font-body text-body-sm text-dark-on-surface-variant truncate">
                ${esc(sug.artist || "Unknown")} · Suggested by <span class="text-dark-on-surface">${esc(sug.suggestedByName || "Player")}</span>
              </div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" data-sug-vote="${esc(sug.suggestionId)}" aria-pressed="${voted}" title="Upvote suggestion"
                class="inline-flex items-center gap-1 px-2 py-1 rounded-xs border font-mono text-label-sm ${voted ? "bg-acid-lime/15 border-acid-lime text-acid-lime" : "bg-dark-surface-container-low border-border-subtle text-dark-on-surface-variant hover:border-electric-cyan"}">
                <span class="material-symbols-outlined text-[14px]" aria-hidden="true">thumb_up</span>
                <span>${votes.length}</span>
              </button>
              ${isHost ? `
                <button type="button" data-sug-queue="${esc(sug.suggestionId)}" title="Start 30s Ready countdown for this song"
                  class="px-2 py-1 bg-electric-cyan/15 text-electric-cyan border border-electric-cyan/40 rounded-xs font-label text-label-sm hover:border-electric-cyan">
                  30s
                </button>
                <button type="button" data-sug-play="${esc(sug.suggestionId)}" title="Start this song now"
                  class="px-2 py-1 bg-acid-lime text-dark-background rounded-xs font-label text-label-sm hover:bg-dark-primary">
                  Play
                </button>
              ` : ""}
              ${canDelete ? `
                <button type="button" data-sug-del="${esc(sug.suggestionId)}" aria-label="Remove suggestion"
                  class="inline-flex items-center justify-center w-7 h-7 bg-dark-surface-container-low text-dark-on-surface-variant border border-border-subtle rounded-xs hover:text-dark-error hover:border-dark-error/50">
                  <span class="material-symbols-outlined text-[16px]" aria-hidden="true">close</span>
                </button>
              ` : ""}
            </div>
          </div>
        `;
      }).join("");
    }
  }

  // ----- Multiplayer Round & 30s Auto-Transition Coordinator -----
  function evaluateRoomCoordinator() {
    const { code, room, suggestions } = getActiveRoomState();
    const { user } = getAccountState();
    if (!code || !room || !user?.uid) return;

    const isHost = room.hostId === user.uid;
    const members = Array.isArray(room.memberIds) ? room.memberIds : [];
    const players = room.players || {};
    const phaseSeq = Number(room.phaseSeq || 1);

    // 1. Preload audio/MIDI during countdown so all players start cleanly
    if ((room.status === "countdown" || room.status === "waiting") && room.selectedSongId) {
      const preloadKey = `${code}:${room.selectedSongId}:${phaseSeq}`;
      if (preloadKey !== lastPreloadedKey) {
        lastPreloadedKey = preloadKey;
        window.dispatchEvent(new CustomEvent("webfest:room-preload", {
          detail: { songId: room.selectedSongId },
        }));
      }
    }

    // 2. Countdown transition: launch when ALL players hit Ready OR 30s countdown reaches 0
    if (room.status === "countdown" && room.selectedSongId) {
      if (roomModal.open) renderCountdownVisuals(room);
      const allReady = members.length > 0 && members.every(uid => isPlayerReadyForPhase(players[uid], room));
      const deadline = Number(room.transitionDeadline || 0);
      const nowServer = getRoomServerNow();
      const timedOut = deadline > 0 && nowServer >= deadline;
      const fallbackTimedOut = deadline > 0 && nowServer >= deadline + 1500;

      if (isHost && (allReady || timedOut) && launchedCountdownPhase !== phaseSeq) {
        launchedCountdownPhase = phaseSeq;
        void launchRoomRound(code, room);
      } else if (!isHost && fallbackTimedOut && fallbackTriggeredPhase !== phaseSeq) {
        fallbackTriggeredPhase = phaseSeq;
        void launchRoomRound(code, room, { forceFallback: true });
      }
    }

    // 3. Round launch detector (runs on ALL clients!)
    if (room.status === "playing" && room.roundId && room.roundId !== lastLaunchedRoundId && room.selectedSongId) {
      lastLaunchedRoundId = room.roundId;
      firstFinishRoundId = "";
      firstFinishAt = 0;
      if (roomModal.open) roomModal.close();

      const self = players[user.uid] || {};
      const startAtLocalMs = Number(room.roundStartAt || 0) - (getActiveRoomState().clockOffsetMs || 0);
      window.dispatchEvent(new CustomEvent("webfest:room-start", {
        detail: {
          code,
          roundId: room.roundId,
          songId: room.selectedSongId,
          songTitle: room.selectedSongTitle || room.selectedSongId,
          instrument: self.instrument || room.selectedInstrument || "lead",
          difficulty: self.difficulty || room.selectedDifficulty || "normal",
          startAt: Number.isFinite(startAtLocalMs) && startAtLocalMs > 0 ? startAtLocalMs : Date.now() + 3500,
        },
      }));
    }

    // 4. Host end-of-song transition: wait for all players to finish (or 8s grace), then queue next suggestion with 30s ready check!
    if (isHost && room.status === "playing" && room.roundId && transitionedOutOfRoundId !== room.roundId) {
      const roundEntries = members.map(uid => players[uid]).filter(Boolean);
      const finishedCount = roundEntries.filter(p => p.scoreRoundId === room.roundId && p.finished).length;
      if (finishedCount > 0) {
        if (firstFinishRoundId !== room.roundId) {
          firstFinishRoundId = room.roundId;
          firstFinishAt = Date.now();
        }
        const allFinished = members.length > 0 && finishedCount >= members.length;
        const graceElapsed = Date.now() - firstFinishAt >= 8000;
        if (allFinished || graceElapsed) {
          transitionedOutOfRoundId = room.roundId;
          const nextSug = (suggestions || []).find(s => s.status === "queued" && s.songId);
          if (nextSug) {
            void hostPrepareRoomCountdown(code, room, {
              docId: nextSug.songId,
              title: nextSug.title,
              artist: nextSug.artist,
              coverArtUrl: nextSug.coverArtUrl,
            }, {
              instrument: nextSug.preferredInstrument || "lead",
              difficulty: nextSug.preferredDifficulty || "normal",
              deadlineMs: ROOM_TRANSITION_MS,
              suggestionId: nextSug.suggestionId,
            });
          } else {
            void hostSetRoomStatus(code, room, "results");
          }
        }
      }
    }
  }

  let coordinatorInterval = null;
  function syncCoordinatorTimer(session) {
    const needsTick = Boolean(session?.code && (session?.room?.status === "countdown" || session?.room?.status === "playing"));
    if (needsTick && !coordinatorInterval) {
      coordinatorInterval = setInterval(evaluateRoomCoordinator, 500);
    } else if (!needsTick && coordinatorInterval) {
      clearInterval(coordinatorInterval);
      coordinatorInterval = null;
    }
  }

  const unsubActiveRoom = subscribeActiveRoom(session => {
    renderRoomState(session);
    syncCoordinatorTimer(session);
    evaluateRoomCoordinator();
  });

  function openRoomModal() {
    el("#wf-room-status").textContent = "";
    renderRoomState(getActiveRoomState());
    if (!roomModal.open) roomModal.showModal();
    void ensureCatalogSongs();
  }

  const onOpenRoomEvent = () => openRoomModal();
  window.addEventListener("webfest:open-room", onOpenRoomEvent);

  // Wire header buttons
  signInBtn.addEventListener("click", async () => {
    signInBtn.disabled = true;
    try {
      await signInWithGoogle();
    } catch (err) {
      if (err?.code !== "auth/popup-closed-by-user") {
        console.warn("Google sign-in failed:", err?.message || err);
      }
    } finally {
      signInBtn.disabled = false;
    }
  });
  mpBtn.addEventListener("click", openRoomModal);
  profileBtn.addEventListener("click", openProfileModal);

  // Wire Room modal
  el("#wf-room-close-btn").addEventListener("click", () => roomModal.close());
  roomModal.addEventListener("click", e => { if (e.target === roomModal) roomModal.close(); });
  el("#wf-room-create-btn").addEventListener("click", async () => {
    const { user, profile } = getAccountState();
    const status = el("#wf-room-status");
    status.textContent = "Creating room…";
    try {
      const code = await createRoom(user, profile);
      status.textContent = `Room ${code} created! Share the code or invite link with friends.`;
      void ensureCatalogSongs();
    } catch (err) {
      status.textContent = err?.message || "Could not create room.";
    }
  });
  el("#wf-room-join-form").addEventListener("submit", async e => {
    e.preventDefault();
    const { user, profile } = getAccountState();
    const input = el("#wf-room-code-input");
    const status = el("#wf-room-status");
    const code = input.value.trim().toUpperCase();
    status.textContent = `Joining ${code}…`;
    try {
      await joinRoom(code, user, profile);
      input.value = "";
      status.textContent = "";
      void ensureCatalogSongs();
    } catch (err) {
      status.textContent = err?.message || "Could not join room.";
    }
  });
  el("#wf-room-copy-btn").addEventListener("click", async () => {
    const { code } = getActiveRoomState();
    if (!code) return;
    const url = new URL(location.pathname, location.origin);
    url.searchParams.set("room", code);
    try {
      await navigator.clipboard.writeText(url.href);
      el("#wf-room-status").textContent = "Invite link copied!";
    } catch {
      el("#wf-room-status").textContent = `Room code: ${code}`;
    }
  });
  el("#wf-room-part-select").addEventListener("change", async e => {
    const { code } = getActiveRoomState();
    const { user, profile } = getAccountState();
    if (!code || !user) return;
    const instrument = e.target.value;
    renderPartSelectors({ ...getActiveRoomState().room, players: { ...getActiveRoomState().room?.players, [user.uid]: { ...getActiveRoomState().room?.players?.[user.uid], instrument } } }, user);
    const difficulty = el("#wf-room-diff-select").value;
    try {
      await setRoomMemberPart(code, user, profile, { instrument, difficulty });
    } catch (err) {
      el("#wf-room-status").textContent = err?.message || "Could not update instrument.";
    }
  });
  el("#wf-room-diff-select").addEventListener("change", async e => {
    const { code } = getActiveRoomState();
    const { user, profile } = getAccountState();
    if (!code || !user) return;
    const instrument = el("#wf-room-part-select").value;
    const difficulty = e.target.value;
    try {
      await setRoomMemberPart(code, user, profile, { instrument, difficulty });
    } catch (err) {
      el("#wf-room-status").textContent = err?.message || "Could not update difficulty.";
    }
  });
  el("#wf-room-ready-btn").addEventListener("click", async () => {
    const { code, room } = getActiveRoomState();
    const { user, profile } = getAccountState();
    if (!code || !room || !user) return;
    window.dispatchEvent(new Event("webfest:prepare"));
    const isReady = isPlayerReadyForPhase(room.players?.[user.uid], room);
    try {
      await setRoomReady(code, user, profile, !isReady, {
        instrument: el("#wf-room-part-select").value,
        difficulty: el("#wf-room-diff-select").value,
      });
    } catch (err) {
      el("#wf-room-status").textContent = err?.message || "Could not update ready state.";
    }
  });
  el("#wf-room-host-countdown-btn").addEventListener("click", async () => {
    const { code, room, suggestions } = getActiveRoomState();
    if (!code || !room) return;
    window.dispatchEvent(new Event("webfest:prepare"));
    const status = el("#wf-room-status");
    try {
      const nextSug = (suggestions || []).find(s => s.status === "queued" && s.songId);
      const songMeta = (nextSug && (!room.selectedSongId || room.status === "results"))
        ? { docId: nextSug.songId, title: nextSug.title, artist: nextSug.artist, coverArtUrl: nextSug.coverArtUrl }
        : room.selectedSongId
          ? { docId: room.selectedSongId, title: room.selectedSongTitle, artist: room.selectedSongArtist, coverArtUrl: room.selectedSongCoverUrl }
          : null;
      if (!songMeta) throw new Error("Suggest or select a song first.");
      await hostPrepareRoomCountdown(code, room, songMeta, {
        instrument: el("#wf-room-part-select").value || "lead",
        difficulty: el("#wf-room-diff-select").value || "normal",
        deadlineMs: ROOM_TRANSITION_MS,
        suggestionId: nextSug?.songId === songMeta.docId ? nextSug.suggestionId : "",
      });
      status.textContent = "30-second ready check started!";
    } catch (err) {
      status.textContent = err?.message || "Could not start ready check.";
    }
  });
  el("#wf-room-host-start-btn").addEventListener("click", async () => {
    const { code, room, suggestions } = getActiveRoomState();
    if (!code || !room) return;
    window.dispatchEvent(new Event("webfest:prepare"));
    const status = el("#wf-room-status");
    try {
      const nextSug = (suggestions || []).find(s => s.status === "queued" && s.songId);
      const songMeta = (nextSug && (!room.selectedSongId || room.status === "results"))
        ? { docId: nextSug.songId, title: nextSug.title, artist: nextSug.artist, coverArtUrl: nextSug.coverArtUrl }
        : room.selectedSongId
          ? { docId: room.selectedSongId, title: room.selectedSongTitle, artist: room.selectedSongArtist, coverArtUrl: room.selectedSongCoverUrl }
          : null;
      if (!songMeta) throw new Error("Suggest or select a song first.");
      await hostLaunchSongNow(code, room, songMeta, {
        instrument: el("#wf-room-part-select").value || "lead",
        difficulty: el("#wf-room-diff-select").value || "normal",
        suggestionId: nextSug?.songId === songMeta.docId ? nextSug.suggestionId : "",
      });
    } catch (err) {
      status.textContent = err?.message || "Could not launch round.";
    }
  });
  el("#wf-room-suggest-search").addEventListener("input", renderCatalogSearch);
  el("#wf-room-catalog-results").addEventListener("click", async e => {
    const btn = e.target.closest("[data-suggest-song]");
    if (!btn) return;
    const { code, room } = getActiveRoomState();
    const { user, profile } = getAccountState();
    const song = catalogSongs.find(s => s.docId === btn.dataset.suggestSong);
    if (!code || !user || !song) return;
    btn.disabled = true;
    try {
      await suggestRoomSong(code, user, profile, song, {
        instrument: el("#wf-room-part-select").value || "lead",
        difficulty: el("#wf-room-diff-select").value || "normal",
      });
      // If no song is selected in waiting/results yet and user is host, also pre-select it.
      if (room && room.hostId === user.uid && !room.selectedSongId && room.status !== "playing") {
        await hostPrepareRoomCountdown(code, room, song, {
          instrument: el("#wf-room-part-select").value || "lead",
          difficulty: el("#wf-room-diff-select").value || "normal",
          deadlineMs: 0,
        });
      }
      el("#wf-room-status").textContent = `Suggested "${song.title}" to the room queue.`;
    } catch (err) {
      el("#wf-room-status").textContent = err?.message || "Could not suggest song.";
    } finally {
      btn.disabled = false;
    }
  });
  el("#wf-room-suggestions-list").addEventListener("click", async e => {
    const { code, room, suggestions } = getActiveRoomState();
    const { user } = getAccountState();
    if (!code || !room || !user) return;
    const voteBtn = e.target.closest("[data-sug-vote]");
    const queueBtn = e.target.closest("[data-sug-queue]");
    const playBtn = e.target.closest("[data-sug-play]");
    const delBtn = e.target.closest("[data-sug-del]");

    try {
      if (voteBtn) {
        const sug = suggestions.find(s => s.suggestionId === voteBtn.dataset.sugVote);
        if (sug) await toggleRoomSuggestionUpvote(code, user, sug);
      } else if (queueBtn) {
        window.dispatchEvent(new Event("webfest:prepare"));
        const sug = suggestions.find(s => s.suggestionId === queueBtn.dataset.sugQueue);
        if (sug) {
          await hostPrepareRoomCountdown(code, room, {
            docId: sug.songId, title: sug.title, artist: sug.artist, coverArtUrl: sug.coverArtUrl,
          }, {
            instrument: sug.preferredInstrument || "lead",
            difficulty: sug.preferredDifficulty || "normal",
            deadlineMs: ROOM_TRANSITION_MS,
            suggestionId: sug.suggestionId,
          });
          el("#wf-room-status").textContent = `Queued "${sug.title}" with a 30s ready countdown.`;
        }
      } else if (playBtn) {
        window.dispatchEvent(new Event("webfest:prepare"));
        const sug = suggestions.find(s => s.suggestionId === playBtn.dataset.sugPlay);
        if (sug) {
          await hostLaunchSongNow(code, room, {
            docId: sug.songId, title: sug.title, artist: sug.artist, coverArtUrl: sug.coverArtUrl,
          }, {
            instrument: sug.preferredInstrument || "lead",
            difficulty: sug.preferredDifficulty || "normal",
            suggestionId: sug.suggestionId,
          });
        }
      } else if (delBtn) {
        await removeRoomSuggestion(code, delBtn.dataset.sugDel);
      }
    } catch (err) {
      el("#wf-room-status").textContent = err?.message || "Room action failed.";
    }
  });
  el("#wf-room-leave-btn").addEventListener("click", async () => {
    const { code, room } = getActiveRoomState();
    const { user } = getAccountState();
    if (!code || !user) return;
    try {
      await leaveRoom(code, user, room);
      el("#wf-room-status").textContent = "";
    } catch (err) {
      el("#wf-room-status").textContent = err?.message || "Could not leave room.";
    }
  });

  // Wire Profile modal
  el("#wf-profile-close-btn").addEventListener("click", () => profileModal.close());
  el("#wf-profile-done-btn").addEventListener("click", () => profileModal.close());
  profileModal.addEventListener("click", e => { if (e.target === profileModal) profileModal.close(); });
  el("#wf-profile-avatar-url").addEventListener("input", e => {
    const val = e.target.value.trim();
    if (val) {
      selectedAvatar = val;
      renderPresets();
      el("#wf-profile-modal-avatar").innerHTML = renderAvatarHtml(val, el("#wf-profile-name-input").value || "Player", "w-14 h-14");
    }
  });
  el("#wf-profile-use-google-photo").addEventListener("click", () => {
    const { user } = getAccountState();
    if (!user?.photoURL) return;
    selectedAvatar = user.photoURL;
    el("#wf-profile-avatar-url").value = user.photoURL;
    renderPresets();
    el("#wf-profile-modal-avatar").innerHTML = renderAvatarHtml(selectedAvatar, el("#wf-profile-name-input").value || "Player", "w-14 h-14");
  });
  el("#wf-profile-name-input").addEventListener("input", e => {
    el("#wf-profile-modal-avatar").innerHTML = renderAvatarHtml(selectedAvatar, e.target.value || "Player", "w-14 h-14");
  });
  el("#wf-profile-form").addEventListener("submit", async e => {
    e.preventDefault();
    const { user } = getAccountState();
    if (!user) return;
    const status = el("#wf-profile-status");
    const customUrl = el("#wf-profile-avatar-url").value.trim();
    const avatarUrl = customUrl || selectedAvatar;
    const displayName = el("#wf-profile-name-input").value.trim();
    status.textContent = "Saving…";
    try {
      await saveUserProfile(user, { displayName, avatarUrl });
      status.textContent = "Profile saved!";
    } catch (err) {
      status.textContent = err?.message || "Could not save profile.";
    }
  });
  el("#wf-profile-refresh-top").addEventListener("click", () => {
    const { user } = getAccountState();
    if (user) void loadTopScoresUI(user);
  });
  el("#wf-profile-signout-btn").addEventListener("click", async () => {
    profileModal.close();
    if (roomModal.open) roomModal.close();
    try { await logOut(); } catch { /* ignore */ }
  });

  // React to auth/profile changes
  let handledInviteModal = false;
  const unsub = subscribeAccount(({ user, profile }) => {
    const signedIn = Boolean(user);
    signInBtn.hidden = signedIn;
    mpBtn.hidden = !signedIn;
    profileBtn.hidden = !signedIn;
    if (signedIn) {
      const name = getEffectiveDisplayName(user, profile);
      const avatar = getEffectiveAvatarUrl(user, profile);
      el("#wf-profile-btn-name").textContent = name;
      el("#wf-profile-btn-avatar").innerHTML = renderAvatarHtml(avatar, name, "w-7 h-7");
      const roomParam = new URLSearchParams(location.search).get("room");
      if (roomParam && /^[A-Za-z0-9]{6}$/.test(roomParam) && !getActiveRoomState().code && !handledInviteModal) {
        handledInviteModal = true;
        el("#wf-room-code-input").value = roomParam.toUpperCase();
        openRoomModal();
      }
    } else {
      if (profileModal.open) profileModal.close();
      if (roomModal.open) roomModal.close();
    }
  });

  // Support deep link ?room=CODE prefill
  const roomParam = new URLSearchParams(location.search).get("room");
  if (roomParam && /^[A-Za-z0-9]{6}$/.test(roomParam)) {
    el("#wf-room-code-input").value = roomParam.toUpperCase();
  }

  void enterRoomSession;

  return () => {
    unsub();
    unsubActiveRoom();
    if (coordinatorInterval) clearInterval(coordinatorInterval);
    window.removeEventListener("webfest:open-room", onOpenRoomEvent);
  };
}
