import {
  AVATAR_PRESETS,
  createRoom,
  fetchUserTopScores,
  getAccountState,
  getEffectiveAvatarUrl,
  getEffectiveDisplayName,
  joinRoom,
  leaveRoom,
  logOut,
  renderAvatarHtml,
  saveUserProfile,
  setRoomReady,
  signInWithGoogle,
  subscribeAccount,
  subscribeRoom,
} from "./account-service.js";
import { difficulties } from "./music.js";

const PART_NAMES = { lead: "Lead", bass: "Bass", drums: "Drums", keys: "Keys", vocals: "Vocals" };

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
      <span>Multiplayer</span>
    </button>

    <button type="button" id="wf-profile-btn" hidden class="inline-flex items-center gap-gutter-xs pl-1.5 pr-gutter-md py-1 bg-dark-surface-container-low border border-electric-cyan/30 rounded-sm cyber-panel font-label text-label-lg text-dark-on-surface hover:border-acid-lime transition-colors duration-state-change ease-state-change max-w-[13rem]">
      <span id="wf-profile-btn-avatar" class="inline-flex shrink-0"></span>
      <span id="wf-profile-btn-name" class="truncate">Profile</span>
    </button>

    <!-- Multiplayer Room Modal -->
    <dialog id="wf-room-modal" aria-labelledby="wf-room-modal-title" class="w-full max-w-lg bg-dark-surface-container-low text-dark-on-surface border border-electric-cyan/40 rounded-md p-gutter-xl cyber-panel backdrop:bg-dark-scrim/80">
      <header class="flex items-start justify-between gap-gutter-md mb-gutter-lg">
        <div>
          <h2 id="wf-room-modal-title" class="font-display text-headline-lg text-dark-on-surface cyber-text-glow m-0">
            Multiplayer<span class="text-acid-lime">.</span>
          </h2>
          <p class="font-body text-body-sm text-dark-on-surface-variant m-0 mt-1">Create or join a 4-player lobby with a 6-character code.</p>
        </div>
        <button type="button" id="wf-room-close-btn" aria-label="Close multiplayer dialog" class="inline-flex items-center justify-center w-9 h-9 bg-dark-surface-container text-dark-on-surface-variant border border-border-subtle rounded-sm hover:text-dark-on-surface hover:border-electric-cyan">
          <span class="material-symbols-outlined text-title-lg" aria-hidden="true">close</span>
        </button>
      </header>

      <div id="wf-room-lobby-view" class="flex flex-col gap-gutter-md">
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

      <div id="wf-room-active-view" hidden class="flex flex-col gap-gutter-md">
        <div class="flex items-center justify-between gap-gutter-sm p-gutter-md bg-dark-surface-container-lowest border border-electric-cyan/40 rounded-sm">
          <div>
            <span class="font-label text-label-sm uppercase text-dark-on-surface-variant block">Room code</span>
            <span id="wf-room-active-code" class="font-mono text-headline-md text-acid-lime tracking-widest">------</span>
          </div>
          <button type="button" id="wf-room-copy-btn" class="inline-flex items-center gap-1 px-gutter-md py-gutter-xs bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-md hover:border-electric-cyan">
            <span class="material-symbols-outlined text-title-md" aria-hidden="true">content_copy</span>
            <span>Copy invite</span>
          </button>
        </div>

        <div class="flex flex-col gap-gutter-xs">
          <span class="font-label text-label-sm uppercase text-dark-on-surface-variant">Players (<span id="wf-room-player-count">0</span>/4)</span>
          <ul id="wf-room-players-list" class="flex flex-col gap-gutter-xs list-none p-0 m-0"></ul>
        </div>

        <div class="flex items-center justify-between gap-gutter-sm pt-gutter-sm border-t border-border-subtle">
          <button type="button" id="wf-room-leave-btn" class="px-gutter-lg py-gutter-sm bg-dark-surface-container text-dark-error border border-dark-error/40 rounded-sm font-label text-label-md hover:bg-dark-error-container">Leave room</button>
          <button type="button" id="wf-room-ready-btn" class="px-gutter-xl py-gutter-sm bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-label-lg hover:bg-dark-primary">Ready</button>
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
  const profileBtn = el("#wf-profile-btn");
  const roomModal = el("#wf-room-modal");
  const profileModal = el("#wf-profile-modal");

  let selectedAvatar = AVATAR_PRESETS[0].id;
  let activeRoomCode = "";
  let activeRoomData = null;
  let unsubRoom = null;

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

  function stopRoomSub() {
    if (unsubRoom) {
      unsubRoom();
      unsubRoom = null;
    }
  }

  function renderRoomState(data) {
    activeRoomData = data;
    const lobbyView = el("#wf-room-lobby-view");
    const activeView = el("#wf-room-active-view");
    const { user } = getAccountState();

    if (!data || !activeRoomCode) {
      lobbyView.hidden = false;
      activeView.hidden = true;
      return;
    }

    lobbyView.hidden = true;
    activeView.hidden = false;
    el("#wf-room-active-code").textContent = data.code || activeRoomCode;
    const members = Array.isArray(data.memberIds) ? data.memberIds : [];
    const players = data.players || {};
    el("#wf-room-player-count").textContent = String(members.length);
    el("#wf-room-players-list").innerHTML = members.map(uid => {
      const p = players[uid] || { name: "Player", avatarUrl: "", ready: false };
      const isHost = uid === data.hostId;
      const isYou = uid === user?.uid;
      return `
        <li class="flex items-center justify-between gap-gutter-sm px-gutter-md py-gutter-sm bg-dark-surface-container border border-border-subtle rounded-sm">
          <div class="flex items-center gap-gutter-sm min-w-0">
            ${renderAvatarHtml(p.avatarUrl, p.name, "w-8 h-8")}
            <span class="font-label text-title-md text-dark-on-surface truncate">${esc(p.name)}${isYou ? " (you)" : ""}</span>
            ${isHost ? `<span class="px-1.5 py-0.5 bg-electric-cyan/15 border border-electric-cyan/40 text-electric-cyan rounded-xs font-label text-label-sm uppercase">Host</span>` : ""}
          </div>
          <span class="font-label text-label-sm uppercase ${p.ready ? "text-acid-lime" : "text-dark-on-surface-variant"}">${p.ready ? "Ready" : "Waiting"}</span>
        </li>
      `;
    }).join("");

    const selfEntry = user?.uid ? players[user.uid] : null;
    const readyBtn = el("#wf-room-ready-btn");
    readyBtn.textContent = selfEntry?.ready ? "Unready" : "Ready";
    el("#wf-room-leave-btn").textContent = data.hostId === user?.uid ? "Close room" : "Leave room";
  }

  function attachRoom(code) {
    stopRoomSub();
    activeRoomCode = code;
    unsubRoom = subscribeRoom(
      code,
      data => {
        if (!data) {
          el("#wf-room-status").textContent = "This room has been closed.";
          activeRoomCode = "";
          activeRoomData = null;
          stopRoomSub();
          renderRoomState(null);
          return;
        }
        renderRoomState(data);
      },
      err => {
        el("#wf-room-status").textContent = err?.message || "Lost connection to room.";
      }
    );
  }

  function openRoomModal() {
    el("#wf-room-status").textContent = "";
    renderRoomState(activeRoomData);
    if (!roomModal.open) roomModal.showModal();
  }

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
      status.textContent = `Room ${code} created! Share the code with friends.`;
      attachRoom(code);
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
      const joined = await joinRoom(code, user, profile);
      input.value = "";
      status.textContent = "";
      attachRoom(joined);
    } catch (err) {
      status.textContent = err?.message || "Could not join room.";
    }
  });
  el("#wf-room-copy-btn").addEventListener("click", async () => {
    if (!activeRoomCode) return;
    const url = new URL(location.pathname, location.origin);
    url.searchParams.set("room", activeRoomCode);
    try {
      await navigator.clipboard.writeText(url.href);
      el("#wf-room-status").textContent = "Invite link copied!";
    } catch {
      el("#wf-room-status").textContent = `Room code: ${activeRoomCode}`;
    }
  });
  el("#wf-room-ready-btn").addEventListener("click", async () => {
    const { user, profile } = getAccountState();
    if (!activeRoomCode || !user) return;
    const isReady = Boolean(activeRoomData?.players?.[user.uid]?.ready);
    try {
      await setRoomReady(activeRoomCode, user, profile, !isReady);
    } catch (err) {
      el("#wf-room-status").textContent = err?.message || "Could not update ready state.";
    }
  });
  el("#wf-room-leave-btn").addEventListener("click", async () => {
    const { user } = getAccountState();
    if (!activeRoomCode || !user) return;
    const code = activeRoomCode;
    const data = activeRoomData;
    stopRoomSub();
    activeRoomCode = "";
    activeRoomData = null;
    renderRoomState(null);
    try {
      await leaveRoom(code, user, data);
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
    stopRoomSub();
    activeRoomCode = "";
    activeRoomData = null;
    profileModal.close();
    if (roomModal.open) roomModal.close();
    try { await logOut(); } catch { /* ignore */ }
  });

  // React to auth/profile changes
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
    } else {
      stopRoomSub();
      activeRoomCode = "";
      activeRoomData = null;
      if (profileModal.open) profileModal.close();
      if (roomModal.open) roomModal.close();
    }
  });

  // Support deep link ?room=CODE when signed in
  const roomParam = new URLSearchParams(location.search).get("room");
  if (roomParam && /^[A-Za-z0-9]{6}$/.test(roomParam)) {
    el("#wf-room-code-input").value = roomParam.toUpperCase();
  }

  return () => {
    unsub();
    stopRoomSub();
  };
}
