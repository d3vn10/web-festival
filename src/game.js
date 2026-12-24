import { songs, instruments, difficulties, duration, makeChart, scheduleSong, analyseMix } from "./music.js";
import { createTraining } from "./training.js";
import { mountTrainingPanel } from "./training-panel.js";
import { loadLibraryChart, refreshMusicLibrary } from "./song-package.js";
import { mountHomeView, getAutoStartQueue } from "./home-view.js";
import { mountHeaderVolumeControl, getEffectiveVolume, subscribeMasterVolume } from "./audio-settings.js";
import { mountHeaderAuth } from "./header-ui.js";
import { submitScore } from "./account-service.js";

let createHighway;
import("./highway-3d.js").then(module => {
  createHighway = module.createHighway;
}).catch(error => console.warn("Using 2D highway", error));

const root = document.querySelector("#game-root");
const brand = document.querySelector("#wf-brand-btn") || document.querySelector(".brand");
const headerEl = document.querySelector("#wf-header");
mountHeaderVolumeControl(document.querySelector("#wf-header-volume"));
mountHeaderAuth(document.querySelector("#wf-header-auth"));
const colors = ["#ff7b58", "#ffe068", "#c4f35c", "#65dfef", "#ae96ff"];
const defaults = ["KeyA", "KeyS", "KeyJ", "KeyK", "KeyL"];
const storageKey = "webfest.laneKeys";
const allowedKey = /^(Key[A-Z]|Digit[0-9]|Numpad[0-9]|Space|Arrow(Up|Down|Left|Right)|Bracket(Left|Right)|Semicolon|Quote|Comma|Period|Slash|Backslash|Minus|Equal|Backquote)$/;
const keyLabel = code => code.replace(/^(Key|Digit)/, "").replace(/^Numpad/, "NUM ").replace(/^Arrow/, "").toUpperCase();
const escapeTitle = value => value.replace(/[&<>]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]);
let keys = [...defaults];
try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (Array.isArray(saved) && saved.length === defaults.length &&
      saved.every(code => typeof code === "string" && allowedKey.test(code)) &&
      new Set(saved).size === saved.length) keys = saved;
} catch {
  // Keep the default layout when storage is unavailable.
}

function keySettings() {
  const dialog = document.createElement("dialog");
  dialog.className = "key-settings";
  dialog.innerHTML = `<form method="dialog"><h2>Lane keys</h2>
    <p>Choose a slot, then press a key. Assigning a key already in use swaps the two slots.</p>
    <div class="key-list"></div><p role="status"></p>
    <div class="actions"><button type="button" data-reset class="secondary">Reset defaults</button>
    <button class="primary">Done</button></div></form>`;
  let pending = -1;
  const list = dialog.querySelector(".key-list");
  const status = dialog.querySelector("[role=status]");
  function refresh() {
    list.innerHTML = keys.map((code, index) =>
      `<button type="button" class="secondary" data-slot="${index}" style="--lane:${colors[index]}">Lane ${index + 1} · ${keyLabel(code)}</button>`).join("");
  }
  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(keys));
      status.textContent = "Lane keys saved.";
    } catch {
      status.textContent = "Lane keys changed for this session.";
    }
  }
  list.addEventListener("click", event => {
    if (event.target.dataset.slot === undefined) return;
    pending = Number(event.target.dataset.slot);
    status.textContent = `Press a key for lane ${pending + 1}.`;
  });
  dialog.addEventListener("keydown", event => {
    if (pending < 0 || event.code === "Escape" || event.code === "Tab") return;
    event.preventDefault();
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || !allowedKey.test(event.code)) {
      status.textContent = "Choose a letter, digit, arrow, space, or punctuation key.";
      return;
    }
    const assigned = keys.indexOf(event.code);
    if (assigned >= 0) keys[assigned] = keys[pending];
    keys[pending] = event.code;
    const slot = pending;
    pending = -1;
    save();
    refresh();
    list.children[slot].focus();
  });
  dialog.querySelector("[data-reset]").addEventListener("click", () => {
    pending = -1;
    keys = [...defaults];
    save();
    refresh();
  });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  refresh();
  document.body.append(dialog);
  dialog.showModal();
}
const hitWindow = 0.145;
const scrollTime = 1.85;
const steps = ["Songs", "Instrument", "Difficulty"];
const compactTime = seconds => `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, "0")}`;

let song = songs[0];
let instrument = "lead";
let difficulty = "normal";
let audio;
let stopPreview;
let previewTimer;
let run;
let scene = 0;
let search = "";
let starting = false;
let custom;
let closeEditor;
let libraryRun = false;
let nextSongs = [];

let masterGain;
subscribeMasterVolume(({ effective }) => {
  if (masterGain && audio) {
    masterGain.gain.setTargetAtTime(effective, audio.currentTime, 0.02);
  }
});

function setLaneKeys(nextKeys) {
  keys = [...nextKeys];
  try {
    localStorage.setItem(storageKey, JSON.stringify(keys));
  } catch {
    // Session-only fallback.
  }
}

function openHome(initialModal = null) {
  stopRun();
  endPreview();
  if (headerEl) headerEl.hidden = false;
  closeEditor?.();
  closeEditor = undefined;
  custom = undefined;
  libraryRun = false;
  nextSongs = [];
  closeEditor = mountHomeView(root, {
    audio: () => audio,
    unlockAudio: async () => { await unlockAudio(); return audio; },
    getLaneKeys: () => keys,
    setLaneKeys,
    defaultLaneKeys: defaults,
    allowedKey,
    keyLabel,
    colors,
    initialModal,
    onPlayEntries: entries => playLibraryEntry(entries, closeEditor),
    onPlayCustom: chart => {
      closeEditor?.();
      closeEditor = undefined;
      custom = chart;
      start();
    },
    onOpenEditor: () => openEditor(),
  });
}

brand?.addEventListener("click", event => {
  event.preventDefault();
  if (run) return;
  openHome(null);
});

async function playLibraryEntry(entries, owner = closeEditor) {
  const [entry, ...remaining] = entries;
  await unlockAudio();
  const chart = entry.builtin ? undefined : await loadLibraryChart(entry, audio);
  if (run || starting || owner !== closeEditor) return;
  closeEditor?.();
  closeEditor = undefined;
  libraryRun = true;
  nextSongs = remaining;
  custom = chart;
  if (entry.builtin) {
    song = songs.find(song => song.id === entry.builtin);
    instrument = entry.instrument;
    difficulty = entry.difficulty;
  }
  await start();
}

async function openEditor() {
  endPreview();
  closeEditor?.();
  closeEditor = undefined;
  custom = undefined;
  let mountEditor;
  try {
    ({ mountEditor } = await import("./chart-editor.js"));
  } catch {
    if (!run) openHome(null);
    return;
  }
  if (run || closeEditor) return;
  closeEditor = mountEditor(root, {
    colors,
    decode: bytes => {
      audio ??= new AudioContext();
      return audio.decodeAudioData(bytes);
    },
    onBack: () => { closeEditor = undefined; openHome(null); },
    onPlay: chart => { closeEditor = undefined; custom = chart; start(); },
  });
}

const reopenCustom = () => libraryRun ? openHome(null) : custom?.origin === "import" ? openHome("import") : openEditor();

function stepper() {
  return `<nav class="steps" aria-label="Setup">${steps.map((step, index) =>
    `<button data-action="step" data-value="${index}" ${index > scene ? "disabled" : ""} ${index === scene ? 'aria-current="step"' : ""}>${step}</button>`).join("")}<button data-action="bindings">Lane keys</button></nav>`;
}

function tracks() {
  const keyword = search.trim().toLowerCase();
  const matches = songs.filter(track => `${track.title} ${track.genre}`.toLowerCase().includes(keyword));
  return matches.map(track => `<button class="track" data-action="song" data-value="${track.id}"
      aria-pressed="${song === track}" style="--track:${track.color}">
    <span class="art art-${track.id}" aria-hidden="true"></span>
    <span><strong>${track.title}</strong><small>${track.genre}</small></span>
    <span class="track-time">${compactTime(duration(track))}</span></button>`).join("") ||
    '<p class="empty">No tracks match your search.</p>';
}

function render() {
  if (scene === 0) {
    openHome(null);
    return;
  }
  root.className = "setup";
  if (song?.color) root.style.setProperty("--track", song.color);

  const options = scene === 1 ? Object.entries(instruments) : Object.entries(difficulties);
  const description = { lead: "Melodic runs", bass: "Low-end rhythm", drums: "Percussive patterns", keys: "Syncopated phrases" };
  root.innerHTML = `${stepper()}<p class="context">${song.title}${scene === 2 ? ` / ${instruments[instrument]}` : ""}</p>
    <h1>${scene === 1 ? "Pick your part" : "Set the pace"}<span>.</span></h1>
    <div class="options">${options.map(([id, value], index) => `<button class="option"
      data-action="choice" data-value="${id}" aria-pressed="${id === (scene === 1 ? instrument : difficulty)}">
      <span class="symbol" aria-hidden="true">${(scene === 1 ? ["◩", "◫", "◉", "▥"] : ["▁", "▂", "▅", "█"])[index]}</span>
      <strong>${scene === 1 ? value : value.label}</strong>
      <small>${scene === 1 ? description[id] : `${value.lanes} lanes`}</small></button>`).join("")}</div>
    <div class="actions"><button class="secondary" data-action="back">← Back</button>
    <button class="primary" data-action="${scene === 1 ? "next" : "play"}">${scene === 1 ? "Choose difficulty →" : "Play track →"}</button></div>
    <p id="audio-error" role="status"></p>`;
}

async function unlockAudio() {
  audio ??= new AudioContext();
  if (audio.state === "suspended") await audio.resume();
}

function endPreview() {
  stopPreview?.();
  stopPreview = undefined;
  clearTimeout(previewTimer);
}

function audioError() {
  const error = root.querySelector("#audio-error") ?? document.createElement("p");
  error.textContent = "Audio could not start. Try again with this tab active.";
  error.setAttribute("role", "status");
  if (!error.isConnected) root.append(error);
}

async function start(startAt) {
  if (run || starting) return;
  starting = true;
  endPreview();
  try {
    await unlockAudio();
    const startTime = audio.currentTime + (startAt === undefined ? 2.5 : (startAt - Date.now()) / 1000);
    if (startTime < audio.currentTime + 0.05) {
      const message = document.createElement("p");
      message.role = "status";
      message.textContent = "The room start time has passed. Ask the host to start another round.";
      root.append(message);
      return;
    }
    const level = custom?.difficulty ?? difficulty;
    const part = custom?.instrument ?? instrument;
    const { lanes } = difficulties[level];
    const positions = lanes === 3 ? [0, 2, 4] : lanes === 4 ? [0, 1, 3, 4] : [0, 1, 2, 3, 4];
    const mix = audio.createGain();
    masterGain = audio.createGain();
    masterGain.gain.value = getEffectiveVolume();
    const analyser = analyseMix(audio, mix);
    mix.connect(masterGain);
    masterGain.connect(audio.destination);
    const length = custom ? custom.length ?? custom.buffer.duration : duration(song);
    const notes = custom ? custom.notes.map(note => ({ ...note, state: "pending" })) : makeChart(song, part, level);
    const title = custom?.title ?? song.title;
    const palette = (custom
      ? Array.from(title).reduce((code, char) => (Math.imul(code, 31) + char.codePointAt(0)) >>> 0, 0)
      : songs.indexOf(song)) % stagePalettes.length;
    run = {
      notes, originalNotes: notes, length, rate: 1, offset: 0,
      startTime, lanes, positions, mix, masterGain, analyser, spectrum: new Uint8Array(analyser.frequencyBinCount),
      hitBurst: 0, effects: [], nextPending: 0, online: startAt !== undefined,
      palette: stagePalettes[palette], accuracyShade: 0, shadeAt: audio.currentTime, misses: 0,
      score: 0, streak: 0, bestStreak: 0, hits: 0, perfect: 0, flashes: [], pressed: new Set(), holds: new Map(),
      groove: true, particles: [], shockwaves: [], floatingJudgments: [], scrubbing: false, finished: false,
      title, part, level, bpm: custom?.bpm ?? song.bpm,
    };
    if (headerEl) headerEl.hidden = true;
    scheduleRunMusic();
    root.className = "play";
    root.innerHTML = `
      <div class="h-screen w-full flex flex-col relative overflow-hidden bg-dark-background">
        <header class="relative z-20 w-full shrink-0 bg-dark-surface-container-lowest/90 border-b border-electric-cyan/40 cyber-header">
          <div class="w-full px-page-margin py-gutter-md grid grid-cols-[1fr_auto_1fr] items-center gap-gutter-lg">
            <div class="flex items-center gap-gutter-lg min-w-0 justify-self-start">
              <div class="flex flex-col gap-gutter-xs min-w-0">
                <span id="gameplay-eyebrow" class="font-label text-label-sm uppercase tracking-wider text-ember-coral truncate">${escapeTitle(instruments[part].toUpperCase())} / ${escapeTitle(difficulties[level].label.toUpperCase())} · ${Math.round(run.bpm)} BPM</span>
                <h1 class="font-display text-headline-lg text-dark-on-surface cyber-text-glow truncate m-0">${escapeTitle(title)}<span class="text-acid-lime">.</span></h1>
              </div>
            </div>

            <div class="flex items-center gap-gutter-md px-gutter-lg py-gutter-sm bg-dark-surface-container-low/90 border border-electric-cyan/30 rounded-md cyber-panel justify-self-center">
              <button id="btn-play-pause" type="button" data-action="pause" aria-label="Pause or resume (Space)" title="Play / Pause (Space)" class="inline-flex items-center justify-center w-8 h-8 bg-dark-surface-container text-acid-lime border border-acid-lime/50 rounded-sm hover:border-acid-lime cyber-glow-lime transition-colors duration-state-change ease-state-change">
                <span id="play-pause-icon" class="material-symbols-outlined text-title-lg" style="font-variation-settings: 'FILL' 1;" aria-hidden="true">pause</span>
              </button>

              <div class="flex items-center gap-gutter-sm">
                <span id="song-time" class="font-mono text-mono-md tabular-nums text-dark-on-surface">0:00</span>
                <div id="song-scrubber" class="wf-scrubber" role="slider" aria-label="Seek song position" aria-valuemin="0" aria-valuemax="${Math.round(length)}" aria-valuenow="0" tabindex="0">
                  <div class="wf-scrubber-track">
                    <div id="song-progress-bar" class="wf-scrubber-fill"></div>
                    <div id="song-scrubber-thumb" class="wf-scrubber-thumb"></div>
                  </div>
                </div>
                <span id="song-duration" class="font-mono text-mono-md tabular-nums text-dark-on-surface-variant">${Math.floor(length / 60)}:${String(Math.floor(length % 60)).padStart(2, "0")}</span>
              </div>

              <button id="btn-groove-toggle" type="button" aria-pressed="true" class="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs bg-dark-surface-container text-acid-lime border border-acid-lime rounded-sm cyber-glow-lime font-label text-label-md hover:bg-dark-surface-container-high transition-colors duration-state-change ease-state-change">
                <span class="material-symbols-outlined text-title-md" aria-hidden="true">graphic_eq</span>
                <span id="groove-label">Groove ON</span>
              </button>
            </div>

            <div class="flex items-center gap-gutter-sm justify-self-end">
              <button id="btn-training-toggle" type="button" aria-expanded="false" aria-controls="training-panel" class="inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-sm bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:bg-dark-surface-container-high hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
                <span class="material-symbols-outlined text-title-lg" aria-hidden="true">tune</span>
                <span>Training</span>
              </button>
              <button id="btn-fullscreen" type="button" data-action="fullscreen" aria-label="Toggle fullscreen" class="inline-flex items-center justify-center w-9 h-9 bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm hover:bg-dark-surface-container-high hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
                <span class="material-symbols-outlined text-title-lg" aria-hidden="true">fullscreen</span>
              </button>
              <button type="button" data-action="quit" class="inline-flex items-center justify-center gap-gutter-xs px-gutter-lg py-gutter-sm bg-dark-surface-container-low text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:bg-dark-surface-container-high hover:border-electric-cyan transition-colors duration-state-change ease-state-change">
                <span>← Leave track</span>
              </button>
            </div>
          </div>
        </header>

        <div class="play-stage relative flex-1 min-h-0 w-full overflow-hidden">
          <canvas id="highway-canvas" class="absolute inset-0 z-[2] w-full h-full block pointer-events-none" aria-label="Live rhythm highway"></canvas>

          <main class="relative z-10 w-full h-full flex flex-col justify-end px-page-margin py-gutter-xl pointer-events-none">
            <!-- Bottom-Left Score Panel adjacent to Note Highway -->
            <section aria-label="Live score and streak" class="pointer-events-auto absolute left-6 bottom-6 w-64 bg-dark-surface-container-lowest/90 border border-electric-cyan/40 rounded-md p-gutter-lg flex flex-col gap-gutter-sm cyber-panel">
              <div class="flex items-baseline justify-between gap-gutter-sm">
                <span class="font-label text-label-sm uppercase tracking-wider text-electric-cyan">SCORE</span>
                <span id="hud-accuracy" class="font-mono text-mono-md tabular-nums text-electric-cyan">100%</span>
              </div>
              <div id="hud-score" class="font-display text-display-md tabular-nums text-dark-on-surface leading-none cyber-text-glow">0</div>
              <div class="flex items-center justify-between gap-gutter-sm pt-gutter-xs border-t border-border-subtle">
                <div class="flex items-center gap-gutter-sm">
                  <span id="hud-multiplier" class="px-gutter-sm py-0.5 bg-acid-lime text-dark-background rounded-xs font-display text-title-lg tabular-nums cyber-glow-lime">1×</span>
                  <span class="font-mono text-mono-md tabular-nums text-dark-on-surface"><span id="hud-streak">0</span> streak</span>
                </div>
                <span id="hud-judgment-pill" class="font-label text-label-sm uppercase tracking-wider text-acid-lime">READY</span>
              </div>
              <div class="flex flex-col gap-gutter-xs">
                <div class="flex items-center justify-between">
                  <span class="font-label text-label-sm uppercase tracking-wider text-dark-on-surface-variant">SPECIAL</span>
                  <span id="hud-special-state" class="font-label text-label-sm uppercase tracking-wider text-acid-lime">READY</span>
                </div>
                <div class="w-full h-2 bg-dark-surface-container border border-border-subtle rounded-xs overflow-hidden">
                  <div id="hud-special-bar" class="h-full bg-acid-lime cyber-glow-lime" style="width: 0%;"></div>
                </div>
              </div>
            </section>

            <!-- Bottom Keycap Bar -->
            <div class="pointer-events-auto flex flex-col items-center gap-gutter-sm">
              <div id="keycap-grid" class="grid grid-cols-5 gap-gutter-md w-full max-w-lg px-gutter-md">
                ${Array.from({ length: 5 }, (_, i) => `
                  <button type="button" data-lane="${i}" class="lane-keycap cyber-keycap flex items-center justify-center py-gutter-sm bg-dark-surface-container-lowest/95 text-dark-on-surface border border-border-subtle border-b-2 border-b-lane-${i + 1} rounded-sm font-mono text-title-md transition-colors duration-state-change ease-state-change">
                    <span>${keyLabel(keys[i] || "")}</span>
                  </button>`).join("")}
              </div>
            </div>
          </main>
        </div>
      </div>
    `;
    const view = root.firstElementChild;
    const grooveBtn = view.querySelector("#btn-groove-toggle");
    const grooveLabel = view.querySelector("#groove-label");
    grooveBtn?.addEventListener("click", () => {
      if (!run) return;
      run.groove = !run.groove;
      grooveBtn.setAttribute("aria-pressed", String(run.groove));
      if (grooveLabel) grooveLabel.textContent = run.groove ? "Groove ON" : "Groove OFF";
      grooveBtn.classList.toggle("border-acid-lime", run.groove);
      grooveBtn.classList.toggle("text-acid-lime", run.groove);
      grooveBtn.classList.toggle("border-border-subtle", !run.groove);
      grooveBtn.classList.toggle("text-dark-on-surface-variant", !run.groove);
    });

    // Interactive scrubber drag & click seeking
    const scrubber = view.querySelector("#song-scrubber");
    const seekFromPointer = clientX => {
      if (!run || run.online) return;
      const rect = scrubber.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      seekTraining(ratio * run.length);
    };
    scrubber?.addEventListener("pointerdown", e => {
      if (!run || run.online) return;
      e.preventDefault();
      run.scrubbing = true;
      scrubber.setPointerCapture(e.pointerId);
      seekFromPointer(e.clientX);
    });
    scrubber?.addEventListener("pointermove", e => {
      if (!run?.scrubbing) return;
      seekFromPointer(e.clientX);
    });
    scrubber?.addEventListener("pointerup", () => { if (run) run.scrubbing = false; });
    scrubber?.addEventListener("lostpointercapture", () => { if (run) run.scrubbing = false; });

    run.canvas = view.querySelector("#highway-canvas");
    run.buttons = [...view.querySelectorAll(".lane-keycap")].slice(0, lanes);
    const keycapGrid = view.querySelector("#keycap-grid");
    if (keycapGrid && lanes < 5) keycapGrid.style.gridTemplateColumns = `repeat(${lanes}, minmax(0, 1fr))`;
    run.buttons.forEach((button, lane) => {
      button.dataset.lane = String(lane);
      button.textContent = keyLabel(keys[positions[lane]]);
      button.setAttribute("aria-label", `Lane ${lane + 1}, ${keyLabel(keys[positions[lane]])}`);
    });
    view.querySelectorAll(".lane-keycap").forEach((button, lane) => { button.hidden = lane >= lanes; });
    if (custom?.youtube) {
      const canvas = run.canvas;
      startVideo(custom.youtube, custom.offset ?? 0, canvas).then(video => {
        if (run?.canvas === canvas) run.video = video;
        else video.stop();
      }, () => {
        if (run?.canvas !== canvas) return;
        stopRun();
        reopenCustom().then(() => {
          const error = document.createElement("p");
          error.setAttribute("role", "status");
          error.textContent = "The YouTube video could not load. Check the link and connection.";
          root.append(error);
        });
      });
    }
    run.ctx = run.canvas.getContext("2d");
    if (!run.online) {
      const current = run;
      run.training = createTraining({
        duration: length, positions, time: () => chartTime(),
        seek: time => seekTraining(time),
        rate: rate => changeTrainingRate(rate),
        assist: () => {
          current.practice = true;
          current.streak = current.training.streaksDisabled() ? 0 : current.streak;
          if (current.training.streaksDisabled()) current.bestStreak = 0;
          applyTrainingNotes();
        },
        activate: () => { current.practice = true; },
        canBind: code => allowedKey.test(code) && !positions.some(position => keys[position] === code),
      });
      run.syncTrainingLoop = mountTrainingPanel(view.querySelector(".play-stage") || root, run.training, colors);
      const referenceToggle = root.querySelector("#btn-training-toggle");
      const functionalToggle = root.querySelector(".training-toggle");
      if (referenceToggle && functionalToggle) {
        functionalToggle.hidden = true;
        referenceToggle.setAttribute("aria-controls", "training-panel");
        const trainingPanel = root.querySelector("#training-panel");
        trainingPanel?.addEventListener("keydown", event => {
          if (event.key !== "Escape") return;
          queueMicrotask(() => {
            referenceToggle.setAttribute("aria-expanded", String(!trainingPanel.hidden));
            if (trainingPanel.hidden) referenceToggle.focus();
          });
        }, true);
        referenceToggle.addEventListener("click", () => {
          functionalToggle.click();
          referenceToggle.setAttribute("aria-expanded", functionalToggle.getAttribute("aria-expanded"));
        });
      }
    } else {
      const referenceToggle = root.querySelector("#btn-training-toggle");
      if (referenceToggle) referenceToggle.hidden = true;
    }
    if (brand) brand.inert = true;
    run.frame = requestAnimationFrame(draw);
  } catch {
    stopRun();
    if (custom || libraryRun) await reopenCustom();
    else render();
    audioError();
  } finally {
    starting = false;
  }
}

function chartTime(now = audio.currentTime) {
  return run.offset + (now - run.startTime) * run.rate;
}

function scheduleRunMusic() {
  if (custom?.youtube) return;
  const { startTime, offset, rate, mix, length } = run;
  if (!custom) {
    run.stopMusic = scheduleSong(audio, song, startTime, length, mix, offset, rate);
    return;
  }
  const source = audio.createBufferSource();
  const sourceOffset = offset + (custom.offset ?? 0);
  if (sourceOffset >= custom.buffer.duration) return;
  source.buffer = custom.buffer;
  source.playbackRate.value = rate;
  source.connect(mix);
  source.start(startTime + Math.max(0, -sourceOffset) / rate, Math.max(0, sourceOffset));
  run.stopMusic = () => { source.stop(); source.disconnect(); };
}

function moveTransport(time, rate, delay) {
  if (custom?.youtube && !run.video?.move(time, rate, delay)) return false;
  run.stopMusic?.();
  run.stopMusic = undefined;
  run.startTime = audio.currentTime + delay;
  run.offset = time;
  run.rate = rate;
  run.mix.gain.cancelScheduledValues(audio.currentTime);
  run.mix.gain.setValueAtTime(1, audio.currentTime);
  scheduleRunMusic();
  return true;
}

function changeTrainingRate(rate) {
  const time = chartTime();
  return moveTransport(Math.max(0, time), rate, time < 0 && run.offset === 0 ? -time / rate : 0.03);
}

function seekTraining(time) {
  if (!moveTransport(time, run.rate, 0.03)) return false;
  for (const note of run.originalNotes) note.state = note.time < time ? "skipped" : "pending";
  run.holds.clear();
  Object.assign(run, { score: 0, hits: 0, perfect: 0, streak: 0, bestStreak: 0,
    effects: [], flashes: [], judgmentAt: undefined, misses: 0, accuracyShade: 0 });
  applyTrainingNotes();
  return true;
}

function applyTrainingNotes() {
  const { disabledColors, disableHolds, disableDoubleTaps } = run.training.assists;
  const oldNotes = new Set(run.notes);
  const cutoff = chartTime() - hitWindow;
  let previousTime;
  run.notes = run.originalNotes.filter(note => {
    if (disabledColors.includes(run.positions[note.lane])) return false;
    if (disableDoubleTaps && note.time === previousTime) return false;
    previousTime = note.time;
    return true;
  });
  for (const note of run.originalNotes) {
    if (note.chartDuration === undefined) note.chartDuration = note.duration ?? 0;
    note.duration = disableHolds ? 0 : note.chartDuration;
    if (note.state === "pending" && note.time < cutoff && !oldNotes.has(note)) {
      note.state = "skipped";
    }
  }
  for (const [note, perfect] of run.holds) {
    const index = run.notes.indexOf(note);
    if (index === -1) {
      note.state = "skipped";
      run.holds.delete(note);
    } else if (disableHolds) {
      scoreHit(index, perfect);
      run.holds.delete(note);
    }
  }
  run.nextPending = 0;
}

// A YouTube video is both the audio and the background. Its clock leads: the run's
// startTime follows the video so chart time stays equal to video time - offset.
async function startVideo(id, offset, canvas) {
  const { loadYouTube } = await import("./song-package.js");
  const YT = await loadYouTube();
  const frame = document.createElement("div");
  frame.className = "video-bg";
  frame.setAttribute("aria-hidden", "true");
  frame.append(document.createElement("div"));
  canvas.before(frame);
  let ready = false, primed = false, started = false, failed = false, sample, last;
  const player = new YT.Player(frame.firstChild, {
    videoId: id, width: "100%", height: "100%",
    playerVars: { controls: 0, disablekb: 1, playsinline: 1, rel: 0, iv_load_policy: 3, fs: 0 },
    events: {
      onError: () => { failed = true; },
      onReady: () => { ready = true; player.mute(); player.seekTo(Math.max(0, offset), true); player.playVideo(); },
      onStateChange: ({ data }) => {
        if (data !== YT.PlayerState.PLAYING || primed) return;
        primed = true;
        if (!started) { player.pauseVideo(); player.seekTo(Math.max(0, offset), true); }
        player.unMute();
      },
    },
  });
  return {
    sync(now) {
      const time = chartTime(now);
      if (!started && ready && time + offset >= 0) {
        started = true;
        player.seekTo(Math.max(0, time + offset), true);
        player.unMute();
        player.playVideo();
      }
      const state = ready && player.getPlayerState();
      if (started && !failed && state !== YT.PlayerState.PLAYING && state !== YT.PlayerState.ENDED && last !== undefined) {
        run.startTime += now - last; // hold the chart while the video buffers
      } else if (state === YT.PlayerState.PLAYING) {
        const reported = player.getCurrentTime();
        if (reported !== sample) {
          sample = reported;
          const drift = reported - offset - time;
          if (Math.abs(drift) > 0.4) run.startTime -= drift / run.rate;
          else if (Math.abs(drift) > 0.03) run.startTime -= drift * 0.25 / run.rate;
        }
      }
      last = now;
    },
    move(time, rate, delay) {
      if (!ready || failed || !player.getAvailablePlaybackRates().includes(rate)) return false;
      started = delay <= 0.03 && time + offset >= 0;
      sample = undefined;
      last = undefined;
      player.setPlaybackRate(rate);
      player.seekTo(Math.max(0, time + offset), true);
      if (!started) player.pauseVideo();
      else player.playVideo();
      return true;
    },
    stop() { player.destroy(); frame.remove(); },
  };
}

function stopRun() {
  if (!run) return;
  cancelAnimationFrame(run.frame);
  run.stopMusic?.();
  run.video?.stop();
  try { run.mix.disconnect(); } catch { /* ignore */ }
  try { run.masterGain?.disconnect(); } catch { /* ignore */ }
  if (masterGain === run.masterGain) masterGain = undefined;
  run.stage?.dispose();
  run = undefined;
  if (brand) brand.inert = false;
  if (headerEl) headerEl.hidden = false;
}

function publishJudgment(noteIndex, state) {
  if (run.online) window.dispatchEvent(new CustomEvent("webfest:judgment", { detail: { noteIndex, state } }));
}

const judgmentLabels = { perfect: "PERFECT", hit: "GOOD", bad: "BAD INPUT", miss: "HOLD LOST", drop: "MISS" };
const feedbackLength = .56;

function showJudgment(lane, kind) {
  const at = audio.currentTime;
  run.effects.push({ lane, at, kind });
  run.judgment = judgmentLabels[kind];
  run.judgmentAt = at;
  if (kind === "perfect" || kind === "hit") {
    run.hitBurst = Math.min(1, (run.hitBurst || 0) + (kind === "perfect" ? 0.9 : 0.65));
  }
}

function miss(noteIndex, kind = "drop", lane) {
  if (run.training?.assists.noMisses) {
    if (noteIndex !== undefined) scoreHit(noteIndex, run.training.assists.alwaysPerfect);
    return;
  }
  if (noteIndex !== undefined) {
    const note = run.notes[noteIndex];
    note.state = "missed";
    run.misses++;
    const now = audio.currentTime;
    lane = note.lane;
    const gain = run.mix.gain;
    // Firefox has no cancelAndHoldAtTime; pinning the current value is equivalent here.
    if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(now);
    else {
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(gain.value, now);
    }
    gain.linearRampToValueAtTime(0.025, now + 0.014);
    gain.setValueAtTime(0.025, now + 0.105);
    gain.linearRampToValueAtTime(1, now + 0.19);
    publishJudgment(noteIndex, "miss");
  }
  run.streak = 0;
  showJudgment(lane, kind);
}

function hit(lane) {
  if (!run || run.pressed.has(lane)) return;
  run.pressed.add(lane);
  const time = chartTime();
  if (time < run.offset && run.practice && run.offset > 0) return;
  let matchingIndex = -1;
  let closest = hitWindow;
  for (let index = run.nextPending; index < run.notes.length; index++) {
    const note = run.notes[index];
    if (note.time > time + hitWindow) break;
    const distance = Math.abs(note.time - time);
    if (note.state === "pending" && note.lane === lane && distance <= closest) {
      matchingIndex = index;
      closest = distance;
    }
  }
  if (matchingIndex < 0) {
    if (time >= 0) miss(undefined, "bad", lane);
    return;
  }

  const note = run.notes[matchingIndex];
  const perfect = run.training?.assists.alwaysPerfect || Math.abs(note.time - time) <= 0.055;
  if (note.duration > 0 && time < note.time + note.duration) {
    note.state = "holding";
    run.holds.set(note, perfect);
    run.flashes[lane] = audio.currentTime;
    showJudgment(lane, perfect ? "perfect" : "hit");
  } else scoreHit(matchingIndex, perfect);
}

function scoreHit(matchingIndex, perfect) {
  const matching = run.notes[matchingIndex];
  const { lane } = matching;
  matching.state = "hit";
  run.hits++;
  run.perfect += Number(perfect);
  if (!run.training?.streaksDisabled()) {
    run.streak++;
    run.bestStreak = Math.max(run.streak, run.bestStreak);
  }
  run.score += (perfect ? 100 : 70) * multiplier();
  run.flashes[lane] = audio.currentTime;
  showJudgment(lane, perfect ? "perfect" : "hit");
  publishJudgment(matchingIndex, "hit");
}

function multiplier() {
  return Math.min(4, 1 + Math.floor(run.streak / 10)) * (run.training?.assists.permanentSpecial ? 2 : 1);
}

function finishHolds(time, releasedLane) {
  for (const [note, perfect] of run.holds) {
    if (time < note.time + note.duration && note.lane !== releasedLane) continue;
    const index = run.notes.indexOf(note);
    if (time >= note.time + note.duration - hitWindow || run.training?.assists.noMisses) {
      scoreHit(index, perfect || Boolean(run.training?.assists.alwaysPerfect));
    } else miss(index, "miss");
    run.holds.delete(note);
  }
}

function releaseLane(lane) {
  if (run?.pressed.delete(lane)) finishHolds(chartTime(), lane);
}

function attachStage() {
  run.triedStage = true;
  const stage = document.createElement("canvas");
  stage.className = "stage absolute inset-0 z-0 w-full h-full block";
  stage.setAttribute("aria-hidden", "true");
  run.canvas.before(stage);
  try {
    run.stage = createHighway(stage, {
      colors: run.positions.map(position => colors[position]),
      analyser: analyseMix(audio, run.mix), scrollTime, palette: run.palette,
    });
  } catch (error) {
    stage.remove();
    console.warn("Using 2D highway", error);
  }
}

const stagePalettes = [
  { sky: "#623393", horizon: "#f65482", star: "#79c9ff" },
  { sky: "#155c7e", horizon: "#18d3b0", star: "#a3fff0" },
  { sky: "#7d3024", horizon: "#ff9f3c", star: "#fdd584" },
  { sky: "#383b92", horizon: "#a361f4", star: "#d8c4ff" },
];

function draw() {
  const { canvas, ctx, notes, length } = run;
  const now = audio.currentTime;
  run.video?.sync(now);
  const time = chartTime(now);
  const loop = run.training?.loop;
  if (loop && time >= loop.end && seekTraining(loop.start)) {
    run.frame = requestAnimationFrame(draw);
    return;
  }
  finishHolds(time);
  while (run.nextPending < notes.length) {
    const note = notes[run.nextPending];
    if (note.state === "pending" && time - note.time <= hitWindow) break;
    if (note.state === "pending") miss(run.nextPending);
    run.nextPending++;
  }
  if (time >= length + hitWindow) {
    finish();
    return;
  }
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  }
  ctx.clearRect(0, 0, w, h);
  const beat = 60 / (custom?.bpm ?? song.bpm);
  const judgments = run.hits + run.misses;
  const targetShade = Math.min(1, run.misses / Math.max(4, judgments) * 1.35);
  run.accuracyShade += (targetShade - run.accuracyShade) * (1 - Math.exp(-Math.max(0, now - run.shadeAt) * 2));
  run.shadeAt = now;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const energy = 1 - Math.exp(-run.score / 2400);
  const pulse = time >= 0 && !reduced ? energy * Math.exp(-7 * (time / beat % 1)) : 0;
  run.effects = run.effects.filter(effect => now - effect.at < feedbackLength);
  run.hitBurst = Math.max(0, (run.hitBurst || 0) * 0.92 - 0.008);
  const activeHoldLanes = new Set();
  for (const heldNote of run.holds.keys()) activeHoldLanes.add(heldNote.lane);
  const flare = run.positions.map((_, lane) => {
    const elapsed = now - (run.flashes[lane] ?? -Infinity);
    const decay = Math.max(0, 1 - elapsed / .38) ** 2;
    return activeHoldLanes.has(lane) ? Math.max(decay, 0.78 + 0.16 * Math.sin(now * 16)) : decay;
  });
  if (run.analyser && run.spectrum) {
    try { run.analyser.getByteFrequencyData(run.spectrum); } catch { /* ignore */ }
  }
  root.style.setProperty("--play-pulse", pulse.toFixed(3));
  run.buttons.forEach((button, lane) => {
    button.style.setProperty("--hit-glow", flare[lane].toFixed(3));
    button.classList.toggle("is-pressed", run.pressed.has(lane));
  });
  if (run.stage) {
    try {
      run.stage.render({ now, time, beat, notes, nextPending: run.nextPending,
        pressed: run.pressed, effects: run.effects, flare, pulse, shade: run.accuracyShade });
    } catch (error) {
      console.warn("Switching to 2D highway", error);
      run.stage.dispose();
      run.stage = undefined;
    }
  }
  const target = h * .85;
  drawCyberpunkHighway(w, h, time, now, beat, flare, pulse, reduced);
  drawHud(w, time, length, target, now, pulse, reduced);
  run.frame = requestAnimationFrame(draw);
}

const cyberLaneColors = ["#F26444", "#E8D24A", "#B8F146", "#56D6E8", "#9B82F3"];
const cyberStars = Array.from({ length: 90 }, (_, i) => ({
  x: ((i * 197) % 1000) / 1000,
  y: ((i * 313) % 450) / 1000,
  r: i % 3 === 0 ? 1.6 : 1.0,
  alpha: 0.25 + ((i * 37) % 50) / 100,
}));
const cyberLeftRidge = [
  [0.0, 0.0], [0.07, -0.09], [0.14, -0.04], [0.22, -0.13],
  [0.30, -0.05], [0.37, -0.08], [0.43, -0.02], [0.47, 0.0],
];
const cyberRightRidge = [
  [0.53, 0.0], [0.57, -0.03], [0.64, -0.09], [0.71, -0.04],
  [0.79, -0.14], [0.87, -0.06], [0.94, -0.10], [1.0, 0.0],
];
const Z_FAR = 7.8;
const Z_NEAR = 2.2;
const RAW_Y0 = 1.0 / Z_FAR;
const RAW_Y1 = 1.0 / Z_NEAR;

function projectCyber(t, w, h, nodHorizon, nodStrike) {
  const tc = Math.max(0.0, t);
  const horizonY = h * 0.26 + nodHorizon;
  const strikeY = h * 0.85 + nodStrike;
  const z = Z_FAR - tc * (Z_FAR - Z_NEAR);
  const yNorm = (1.0 / z - RAW_Y0) / (RAW_Y1 - RAW_Y0);
  const y = horizonY + (strikeY - horizonY) * yNorm;
  const wNorm = Math.pow(Math.max(0, yNorm), 0.78);
  const topHalfW = Math.min(w * 0.09, 92);
  const bottomHalfW = Math.min(w * 0.36, 370);
  const halfW = topHalfW + (bottomHalfW - topHalfW) * wNorm;
  return { y, halfW, cx: w / 2, scale: Z_NEAR / z, z };
}

function drawCyberpunkHighway(w, h, time, now, beatSec, flare, pulse, reducedMotion) {
  const { ctx, lanes, positions, notes } = run;
  const laneColors = positions.map(pos => cyberLaneColors[pos]);
  const beat = Math.max(0, time) / beatSec;
  const beatFrac = beat - Math.floor(beat);
  const smoothNod = (1 - Math.cos(beatFrac * Math.PI * 2)) * 0.5;
  const glowPulse = 0.5 + 0.5 * Math.cos(beatFrac * Math.PI * 2);
  const groove = run.groove && !reducedMotion;
  const nodHorizon = groove ? smoothNod * 6 : 0;
  const nodStrike = groove ? smoothNod * 3 : 0;
  const horizonY = h * 0.27 + nodHorizon;
  const specialActive = Boolean(run.training?.assists.permanentSpecial) || run.streak >= 30;

  // 1. Sky & Horizon Glow
  const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY + 24);
  skyGrad.addColorStop(0, "#090F13");
  skyGrad.addColorStop(0.5, "#101726");
  skyGrad.addColorStop(0.84, "#1C1A36");
  skyGrad.addColorStop(1, "#2A1F3D");
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, w, h);

  for (const s of cyberStars) {
    ctx.fillStyle = `rgba(221, 227, 233, ${s.alpha * (0.7 + 0.3 * glowPulse)})`;
    ctx.fillRect(s.x * w, s.y * h, s.r, s.r);
  }

  // Segmented Neon Sun
  const sunX = w / 2;
  const sunY = horizonY;
  const sunR = Math.min(w, h) * 0.125 + glowPulse * 2.5;
  const sunGlow = ctx.createRadialGradient(sunX, sunY, sunR * 0.2, sunX, sunY, sunR * 2.9);
  sunGlow.addColorStop(0, `rgba(86, 214, 232, ${0.32 + glowPulse * 0.12})`);
  sunGlow.addColorStop(0.35, "rgba(155, 130, 243, 0.22)");
  sunGlow.addColorStop(0.65, "rgba(232, 100, 66, 0.10)");
  sunGlow.addColorStop(1, "rgba(14, 20, 24, 0)");
  ctx.fillStyle = sunGlow;
  ctx.beginPath();
  ctx.arc(sunX, sunY, sunR * 2.9, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(sunX, sunY, sunR, Math.PI, 0);
  ctx.closePath();
  ctx.clip();
  const sunGrad = ctx.createLinearGradient(0, sunY - sunR, 0, sunY);
  sunGrad.addColorStop(0, "#F7FFE0");
  sunGrad.addColorStop(0.45, "#56D6E8");
  sunGrad.addColorStop(0.78, "#9B82F3");
  sunGrad.addColorStop(1, "#E86442");
  ctx.fillStyle = sunGrad;
  ctx.fillRect(sunX - sunR, sunY - sunR, sunR * 2, sunR);
  ctx.fillStyle = "#16162B";
  for (let s = 1; s <= 4; s++) {
    const sliceY = sunY - s * (sunR * 0.16);
    ctx.fillRect(sunX - sunR, sliceY, sunR * 2, 1.5 + (4 - s) * 0.9);
  }
  ctx.restore();

  // Low-Poly Cyberpunk Mountains
  for (const ridge of [cyberLeftRidge, cyberRightRidge]) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ridge[0][0] * w, horizonY);
    for (const [rx, ry] of ridge) ctx.lineTo(rx * w, horizonY + ry * h);
    ctx.closePath();
    const mGrad = ctx.createLinearGradient(0, horizonY - h * 0.14, 0, horizonY);
    mGrad.addColorStop(0, "#191E30");
    mGrad.addColorStop(1, "#090F13");
    ctx.fillStyle = mGrad;
    ctx.fill();
    ctx.shadowColor = "#56D6E8";
    ctx.shadowBlur = 10 + glowPulse * 6;
    ctx.strokeStyle = `rgba(86, 214, 232, ${0.42 + glowPulse * 0.22})`;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();
  }

  // 2. Ground Plane & Perspective Grid
  const groundGrad = ctx.createLinearGradient(0, horizonY, 0, h);
  groundGrad.addColorStop(0, "#121324");
  groundGrad.addColorStop(0.28, "#0E1418");
  groundGrad.addColorStop(1, "#090F13");
  ctx.fillStyle = groundGrad;
  ctx.fillRect(0, horizonY, w, h - horizonY);

  ctx.save();
  ctx.shadowColor = "#56D6E8";
  ctx.shadowBlur = 14 + glowPulse * 6;
  ctx.strokeStyle = `rgba(86, 214, 232, ${0.55 + glowPulse * 0.25})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, horizonY);
  ctx.lineTo(w, horizonY);
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = `rgba(155, 130, 243, ${0.18 + glowPulse * 0.10})`;
  ctx.lineWidth = 1;
  for (let i = -16; i <= 16; i++) {
    ctx.beginPath();
    ctx.moveTo(w / 2 + i * 24, horizonY);
    ctx.lineTo(w / 2 + i * 210, h);
    ctx.stroke();
  }
  for (let g = 0; g < 18; g++) {
    const t = (g + beatFrac) / 18;
    const gy = horizonY + (h - horizonY) * Math.pow(t, 2.1);
    ctx.strokeStyle = `rgba(86, 214, 232, ${(0.08 + t * 0.20) * (0.85 + glowPulse * 0.25)})`;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
    ctx.stroke();
  }

  // 3. Elevated 3D Curved Highway Deck
  const SEGMENTS = 24;
  const deckPts = [];
  for (let s = 0; s <= SEGMENTS; s++) {
    deckPts.push(projectCyber(0.02 + (s / SEGMENTS) * 1.16, w, h, nodHorizon, nodStrike));
  }
  const topP = deckPts[0];
  const botP = deckPts[deckPts.length - 1];
  const railColor = specialActive ? "#56D6E8" : "#B8F146";

  const underGlow = ctx.createLinearGradient(0, topP.y, 0, botP.y);
  underGlow.addColorStop(0, "rgba(86, 214, 232, 0.04)");
  underGlow.addColorStop(1, specialActive ? "rgba(86, 214, 232, 0.22)" : "rgba(184, 241, 70, 0.18)");
  ctx.fillStyle = underGlow;
  ctx.beginPath();
  for (let s = 0; s <= SEGMENTS; s++) {
    const p = deckPts[s];
    const x = p.cx - p.halfW * (1.4 - (s / SEGMENTS) * 0.15);
    if (s === 0) ctx.moveTo(x, p.y);
    else ctx.lineTo(x, p.y);
  }
  for (let s = SEGMENTS; s >= 0; s--) {
    const p = deckPts[s];
    ctx.lineTo(p.cx + p.halfW * (1.4 - (s / SEGMENTS) * 0.15), p.y);
  }
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#060A0D";
  for (const dir of [-1, 1]) {
    ctx.beginPath();
    for (let s = 0; s <= SEGMENTS; s++) {
      const p = deckPts[s];
      if (s === 0) ctx.moveTo(p.cx + dir * p.halfW, p.y);
      else ctx.lineTo(p.cx + dir * p.halfW, p.y);
    }
    for (let s = SEGMENTS; s >= 0; s--) {
      const p = deckPts[s];
      const wallW = 2 + 12 * p.scale;
      const wallDrop = 4 + 14 * p.scale;
      ctx.lineTo(p.cx + dir * (p.halfW + wallW), p.y + wallDrop);
    }
    ctx.closePath();
    ctx.fill();
  }

  ctx.save();
  ctx.beginPath();
  for (let s = 0; s <= SEGMENTS; s++) {
    const p = deckPts[s];
    if (s === 0) ctx.moveTo(p.cx - p.halfW, p.y);
    else ctx.lineTo(p.cx - p.halfW, p.y);
  }
  for (let s = SEGMENTS; s >= 0; s--) ctx.lineTo(deckPts[s].cx + deckPts[s].halfW, deckPts[s].y);
  ctx.closePath();
  ctx.fillStyle = "rgba(9, 15, 19, 0.92)";
  ctx.fill();
  ctx.clip();

  for (let l = 0; l < lanes; l++) {
    const f0 = -1 + (l * 2) / lanes;
    const f1 = -1 + ((l + 1) * 2) / lanes;
    ctx.beginPath();
    for (let s = 0; s <= SEGMENTS; s++) {
      const p = deckPts[s];
      if (s === 0) ctx.moveTo(p.cx + p.halfW * f0, p.y);
      else ctx.lineTo(p.cx + p.halfW * f0, p.y);
    }
    for (let s = SEGMENTS; s >= 0; s--) {
      const p = deckPts[s];
      ctx.lineTo(p.cx + p.halfW * f1, p.y);
    }
    ctx.closePath();
    const flashAlpha = 0.06 + flare[l] * 0.28;
    ctx.fillStyle = laneColors[l] + Math.round(flashAlpha * 255).toString(16).padStart(2, "0");
    ctx.fill();
  }

  ctx.strokeStyle = "rgba(221, 227, 233, 0.16)";
  ctx.lineWidth = 1;
  for (let l = 1; l < lanes; l++) {
    const f = -1 + (l * 2) / lanes;
    ctx.beginPath();
    for (let s = 0; s <= SEGMENTS; s++) {
      const p = deckPts[s];
      if (s === 0) ctx.moveTo(p.cx + p.halfW * f, p.y);
      else ctx.lineTo(p.cx + p.halfW * f, p.y);
    }
    ctx.stroke();
  }

  for (let b = Math.max(0, Math.ceil((time - 0.22) / beatSec)); b * beatSec <= time + scrollTime; b++) {
    const t = 1.0 - (b * beatSec - time) / scrollTime;
    if (t < 0.02 || t > 1.18) continue;
    const p = projectCyber(t, w, h, nodHorizon, nodStrike);
    const isMeasure = b % 4 === 0;
    ctx.strokeStyle = isMeasure ? "rgba(221, 227, 233, 0.50)" : "rgba(86, 214, 232, 0.22)";
    ctx.lineWidth = isMeasure ? 2 : 1.2;
    ctx.beginPath();
    ctx.moveTo(p.cx - p.halfW, p.y);
    ctx.lineTo(p.cx + p.halfW, p.y);
    ctx.stroke();
  }
  ctx.restore();

  // 4. Side Equalizer Pillars (synced to AnalyserNode, with hit-burst fallback) + Curved Neon Outer Rails
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const eqCount = 24;
  const spec = run.spectrum;
  let specEnergy = 0;
  if (spec) {
    for (let k = 0; k < Math.min(spec.length, 32); k++) specEnergy += spec[k];
  }
  const hasAudioEnergy = specEnergy > 120;
  for (let i = 0; i < eqCount; i++) {
    const t = 0.14 + (i / eqCount) * 0.90;
    const p = projectCyber(t, w, h, nodHorizon, nodStrike);
    let wave;
    if (hasAudioEnergy && spec) {
      const bin = Math.min(spec.length - 1, Math.floor((i / eqCount) * Math.min(spec.length, 28)));
      wave = (spec[bin] / 255) ** 1.35 * 1.15 + glowPulse * 0.1;
    } else {
      const burst = (run.hitBurst || 0) * (0.65 + 0.35 * Math.abs(Math.sin(now * 18 + i * 0.6)));
      const idle = Math.abs(Math.sin(beat * 2.2 + i * 0.45)) * 0.18;
      wave = Math.min(1.2, idle + burst);
    }
    const barH = (14 + wave * 92) * p.scale;
    const barW = Math.max(4, 11 * p.scale);
    const gap = 7 * p.scale;
    const barGrad = ctx.createLinearGradient(0, p.y - barH, 0, p.y);
    barGrad.addColorStop(0, i % 3 === 0 ? "#B8F146" : "#F7FFE0");
    barGrad.addColorStop(0.35, "#56D6E8");
    barGrad.addColorStop(1, "rgba(155, 130, 243, 0.12)");
    ctx.shadowColor = i % 3 === 0 ? "#B8F146" : "#56D6E8";
    ctx.shadowBlur = 10 * p.scale;
    ctx.fillStyle = barGrad;
    ctx.fillRect(p.cx - p.halfW - barW - gap, p.y - barH, barW, barH);
    ctx.fillRect(p.cx + p.halfW + gap, p.y - barH, barW, barH);
    ctx.fillStyle = "#F7FFE0";
    ctx.fillRect(p.cx - p.halfW - barW - gap, p.y - barH, barW, Math.max(1.5, 3 * p.scale));
    ctx.fillRect(p.cx + p.halfW + gap, p.y - barH, barW, Math.max(1.5, 3 * p.scale));
  }
  ctx.restore();

  ctx.save();
  ctx.shadowColor = railColor;
  ctx.shadowBlur = 22 + glowPulse * 10;
  ctx.strokeStyle = railColor;
  ctx.lineWidth = 4 + glowPulse * 1.2;
  ctx.beginPath();
  for (let s = 0; s <= SEGMENTS; s++) {
    const p = deckPts[s];
    if (s === 0) ctx.moveTo(p.cx - p.halfW, p.y);
    else ctx.lineTo(p.cx - p.halfW, p.y);
  }
  for (let s = 0; s <= SEGMENTS; s++) {
    const p = deckPts[s];
    if (s === 0) ctx.moveTo(p.cx + p.halfW, p.y);
    else ctx.lineTo(p.cx + p.halfW, p.y);
  }
  ctx.stroke();
  ctx.shadowBlur = 6;
  ctx.strokeStyle = "#F7FFE0";
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();

  // 5. Strike Line & 3D Neon Hit Receptors
  const strikeP = projectCyber(1.0, w, h, nodHorizon, nodStrike);
  ctx.save();
  ctx.shadowColor = "#56D6E8";
  ctx.shadowBlur = 12;
  ctx.strokeStyle = "rgba(247, 255, 224, 0.9)";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(strikeP.cx - strikeP.halfW, strikeP.y);
  ctx.lineTo(strikeP.cx + strikeP.halfW, strikeP.y);
  ctx.stroke();
  ctx.restore();

  const strikeBackP = projectCyber(0.976, w, h, nodHorizon, nodStrike);
  const strikeFrontP = projectCyber(1.020, w, h, nodHorizon, nodStrike);
  const recLaneWF = (strikeFrontP.halfW * 2) / lanes;
  const recLaneWB = (strikeBackP.halfW * 2) / lanes;

  for (let l = 0; l < lanes; l++) {
    const fCenter = -1 + ((l + 0.5) * 2) / lanes;
    const rxF = strikeFrontP.cx + strikeFrontP.halfW * fCenter;
    const rxB = strikeBackP.cx + strikeBackP.halfW * fCenter;
    const hwF = recLaneWF * 0.39;
    const hwB = recLaneWB * 0.39;
    const rx = strikeP.cx - strikeP.halfW + ((strikeP.halfW * 2) / lanes) * (l + 0.5);
    const rw = ((strikeP.halfW * 2) / lanes) * 0.78;
    const activeGlow = Math.max(flare[l], run.pressed.has(l) ? 0.35 : 0);

    if (flare[l] > 0.05) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const beamGrad = ctx.createLinearGradient(0, strikeP.y - 210 * flare[l], 0, strikeP.y);
      beamGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
      beamGrad.addColorStop(1, laneColors[l] + Math.round(flare[l] * 165).toString(16).padStart(2, "0"));
      ctx.fillStyle = beamGrad;
      ctx.fillRect(rx - rw * 0.45, strikeP.y - 210 * flare[l], rw * 0.9, 210 * flare[l]);
      ctx.restore();
    }

    ctx.fillStyle = "#090F13";
    ctx.beginPath();
    ctx.moveTo(rxF - hwF, strikeFrontP.y);
    ctx.lineTo(rxF + hwF, strikeFrontP.y);
    ctx.lineTo(rxF + hwF, strikeFrontP.y + 7);
    ctx.lineTo(rxF - hwF, strikeFrontP.y + 7);
    ctx.closePath();
    ctx.fill();

    ctx.save();
    ctx.shadowColor = laneColors[l];
    ctx.shadowBlur = activeGlow > 0.15 ? 24 : 10;
    ctx.fillStyle = activeGlow > 0.15 ? laneColors[l] : "rgba(22, 28, 36, 0.95)";
    ctx.strokeStyle = laneColors[l];
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(rxB - hwB, strikeBackP.y);
    ctx.lineTo(rxB + hwB, strikeBackP.y);
    ctx.lineTo(rxF + hwF, strikeFrontP.y);
    ctx.lineTo(rxF - hwF, strikeFrontP.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 6. Active Hold Tails & 3D Perspective Note Blocks (back-to-front)
  const visibleNotes = [];
  for (const note of notes) {
    if (note.time > time + scrollTime) break;
    if (note.state === "skipped") continue;
    const isHoldActive = run.holds.has(note);
    if (note.state === "hit" && !isHoldActive) continue;
    if (note.state === "missed" && time - note.time > 0.15) continue;
    if (note.duration > 0 && note.time + note.duration > time && (note.state === "pending" || isHoldActive)) {
      const headT = isHoldActive ? 1.0 : Math.max(0.03, 1.0 - (note.time - time) / scrollTime);
      const tailT = Math.max(0.03, 1.0 - (note.time + note.duration - time) / scrollTime);
      if (headT >= 0.03 && tailT <= 1.05) {
        const fCenter = -1 + ((note.lane + 0.5) * 2) / lanes;
        const holdSteps = 8;
        const holdPts = [];
        for (let hs = 0; hs <= holdSteps; hs++) {
          const ht = tailT + (headT - tailT) * (hs / holdSteps);
          const hp = projectCyber(ht, w, h, nodHorizon, nodStrike);
          holdPts.push({ x: hp.cx + hp.halfW * fCenter, y: hp.y, w: ((hp.halfW * 2) / lanes) * 0.22 });
        }
        ctx.save();
        const holdPulse = isHoldActive ? (0.72 + 0.28 * Math.sin(now * 24)) : 1;
        ctx.shadowColor = laneColors[note.lane];
        ctx.shadowBlur = isHoldActive ? 24 * holdPulse : 14;
        ctx.fillStyle = isHoldActive ? laneColors[note.lane] + "EE" : laneColors[note.lane] + "AA";
        ctx.beginPath();
        for (let hs = 0; hs <= holdSteps; hs++) {
          const hw = holdPts[hs].w * (isHoldActive ? 1.18 + 0.15 * Math.sin(now * 28 + hs * 0.8) : 1);
          if (hs === 0) ctx.moveTo(holdPts[hs].x - hw, holdPts[hs].y);
          else ctx.lineTo(holdPts[hs].x - hw, holdPts[hs].y);
        }
        for (let hs = holdSteps; hs >= 0; hs--) {
          const hw = holdPts[hs].w * (isHoldActive ? 1.18 + 0.15 * Math.sin(now * 28 + hs * 0.8) : 1);
          ctx.lineTo(holdPts[hs].x + hw, holdPts[hs].y);
        }
        ctx.closePath();
        ctx.fill();

        ctx.shadowBlur = 0;
        ctx.fillStyle = isHoldActive ? `rgba(255, 255, 255, ${0.75 + 0.25 * holdPulse})` : "rgba(255, 255, 255, 0.8)";
        ctx.beginPath();
        for (let hs = 0; hs <= holdSteps; hs++) {
          if (hs === 0) ctx.moveTo(holdPts[hs].x - holdPts[hs].w * 0.35, holdPts[hs].y);
          else ctx.lineTo(holdPts[hs].x - holdPts[hs].w * 0.35, holdPts[hs].y);
        }
        for (let hs = holdSteps; hs >= 0; hs--) ctx.lineTo(holdPts[hs].x + holdPts[hs].w * 0.35, holdPts[hs].y);
        ctx.closePath();
        ctx.fill();

        // Active hold continuous confirmation beam + sparks at strike line
        if (isHoldActive && !reducedMotion) {
          const hx = strikeP.cx + strikeP.halfW * fCenter;
          const beamW = ((strikeP.halfW * 2) / lanes) * 0.42 * (0.9 + 0.2 * holdPulse);
          ctx.globalCompositeOperation = "lighter";
          const beam = ctx.createLinearGradient(0, strikeP.y - 160 * holdPulse, 0, strikeP.y);
          beam.addColorStop(0, "rgba(255,255,255,0)");
          beam.addColorStop(1, laneColors[note.lane] + "AA");
          ctx.fillStyle = beam;
          ctx.fillRect(hx - beamW / 2, strikeP.y - 160 * holdPulse, beamW, 160 * holdPulse);
          ctx.globalCompositeOperation = "source-over";
          if (Math.random() < 0.45) {
            const ang = -Math.PI * 0.85 + Math.random() * Math.PI * 0.7;
            const spd = 1.6 + Math.random() * 2.8;
            run.particles.push({
              x: hx + (Math.random() - 0.5) * 14, y: strikeP.y,
              vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 1.0,
              life: 0.75, color: Math.random() < 0.35 ? "#FFFFFF" : laneColors[note.lane],
            });
          }
        }
        ctx.restore();
      }
    }
    if (note.state === "pending" || note.state === "missed") {
      const t = 1.0 - (note.time - time) / scrollTime;
      if (t >= 0.03 && t <= 1.06) visibleNotes.push({ note, t });
    }
  }

  for (let i = visibleNotes.length - 1; i >= 0; i--) {
    const { note, t } = visibleNotes[i];
    const color = note.state === "missed" ? "#FF735D" : laneColors[note.lane];
    const tBack = Math.max(0.015, t - 0.095 / (Z_FAR - Z_NEAR));
    const pF = projectCyber(t, w, h, nodHorizon, nodStrike);
    const pB = projectCyber(tBack, w, h, nodHorizon, nodStrike);
    const fCenter = -1 + ((note.lane + 0.5) * 2) / lanes;
    const xF = pF.cx + pF.halfW * fCenter;
    const xB = pB.cx + pB.halfW * fCenter;
    const hwF = ((pF.halfW * 2) / lanes) * 0.39;
    const hwB = ((pB.halfW * 2) / lanes) * 0.39;
    const hF = Math.max(3, 12 * pF.scale);
    const hB = Math.max(2, 12 * pB.scale);
    const midLane = (lanes - 1) / 2;

    if (note.lane < midLane) {
      ctx.fillStyle = "#090F13";
      ctx.beginPath();
      ctx.moveTo(xF + hwF, pF.y);
      ctx.lineTo(xB + hwB, pB.y);
      ctx.lineTo(xB + hwB, pB.y - hB);
      ctx.lineTo(xF + hwF, pF.y - hF);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = color + "55";
      ctx.fill();
    } else if (note.lane > midLane) {
      ctx.fillStyle = "#090F13";
      ctx.beginPath();
      ctx.moveTo(xF - hwF, pF.y);
      ctx.lineTo(xB - hwB, pB.y);
      ctx.lineTo(xB - hwB, pB.y - hB);
      ctx.lineTo(xF - hwF, pF.y - hF);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = color + "55";
      ctx.fill();
    }

    ctx.fillStyle = "#0B1117";
    ctx.beginPath();
    ctx.moveTo(xF - hwF, pF.y - hF);
    ctx.lineTo(xF + hwF, pF.y - hF);
    ctx.lineTo(xF + hwF, pF.y);
    ctx.lineTo(xF - hwF, pF.y);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = color + "99";
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, 1.4 * pF.scale);
    ctx.stroke();

    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 16 * pF.scale + 4;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(xB - hwB, pB.y - hB);
    ctx.lineTo(xB + hwB, pB.y - hB);
    ctx.lineTo(xF + hwF, pF.y - hF);
    ctx.lineTo(xF - hwF, pF.y - hF);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.beginPath();
    ctx.moveTo(xB - hwB * 0.62, pB.y - hB + (pF.y - pB.y) * 0.12);
    ctx.lineTo(xB + hwB * 0.62, pB.y - hB + (pF.y - pB.y) * 0.12);
    ctx.lineTo(xF + hwF * 0.62, pF.y - hF - (pF.y - pB.y) * 0.18);
    ctx.lineTo(xF - hwF * 0.62, pF.y - hF - (pF.y - pB.y) * 0.18);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "rgba(255, 255, 255, 0.7)";
    ctx.lineWidth = Math.max(1, 1.5 * pF.scale);
    ctx.beginPath();
    ctx.moveTo(xF - hwF, pF.y - hF);
    ctx.lineTo(xF + hwF, pF.y - hF);
    ctx.stroke();
  }

  // 7. Spawn & Render Shockwaves, Particles, and Floating Judgments from real hits/misses
  for (const effect of run.effects) {
    if (effect._spawned) continue;
    effect._spawned = true;
    const hitX = strikeP.cx - strikeP.halfW + ((strikeP.halfW * 2) / lanes) * (effect.lane + 0.5);
    const isHit = effect.kind === "perfect" || effect.kind === "hit";
    const color = isHit ? laneColors[effect.lane] : "#FFB4AB";
    run.floatingJudgments.push({
      x: hitX, y: strikeP.y - 28, text: judgmentLabels[effect.kind],
      alpha: 1, color: effect.kind === "perfect" ? "#B8F146" : isHit ? "#F7FFE0" : "#FFB4AB",
    });
    if (isHit) {
      run.shockwaves.push({ x: hitX, y: strikeP.y, r: 10, alpha: 1, color });
      if (!reducedMotion) {
        for (let i = 0; i < 12; i++) {
          const angle = -Math.PI * 0.85 + Math.random() * Math.PI * 0.7;
          const speed = 2.2 + Math.random() * 4.5;
          run.particles.push({
            x: hitX + (Math.random() - 0.5) * 18, y: strikeP.y,
            vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 1.5,
            life: 1.0, color: i % 3 === 0 ? "#FFFFFF" : color,
          });
        }
      }
    }
  }

  for (let i = run.shockwaves.length - 1; i >= 0; i--) {
    const sw = run.shockwaves[i];
    sw.r += 4.2;
    sw.alpha -= 0.045;
    if (sw.alpha <= 0) { run.shockwaves.splice(i, 1); continue; }
    ctx.strokeStyle = sw.color;
    ctx.globalAlpha = sw.alpha;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(sw.x, sw.y, sw.r, sw.r * 0.52, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "#FFFFFF";
    ctx.globalAlpha = sw.alpha * 0.7;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(sw.x, sw.y, sw.r * 0.72, sw.r * 0.36, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  for (let i = run.particles.length - 1; i >= 0; i--) {
    const pt = run.particles[i];
    pt.x += pt.vx;
    pt.y += pt.vy;
    pt.vy += 0.14;
    pt.life -= 0.035;
    if (pt.life <= 0) { run.particles.splice(i, 1); continue; }
    ctx.fillStyle = pt.color;
    ctx.globalAlpha = pt.life;
    ctx.fillRect(pt.x - 2, pt.y - 2, 4, 4);
  }
  ctx.globalAlpha = 1;

  ctx.font = "800 14px 'Wix Madefor Display', sans-serif";
  ctx.textAlign = "center";
  for (let i = run.floatingJudgments.length - 1; i >= 0; i--) {
    const fj = run.floatingJudgments[i];
    fj.y -= 1.2;
    fj.alpha -= 0.03;
    if (fj.alpha <= 0) { run.floatingJudgments.splice(i, 1); continue; }
    ctx.fillStyle = fj.color;
    ctx.globalAlpha = fj.alpha;
    ctx.fillText(fj.text, fj.x, fj.y);
  }
  ctx.globalAlpha = 1;
}

function drawFlat(w, h, time, now, beat, target, flare, pulse, reducedMotion) {
  const { ctx, lanes, positions, notes } = run;
  const width = Math.min(w * .8, 780);
  const horizon = h * .20;
  const vanishingX = w / 2 + (reducedMotion ? 0 : Math.sin(time * .82) * Math.min(28, w * .06));
  const point = (lane, depth) => {
    const spread = width * (.16 + depth * .84);
    const center = vanishingX + (w / 2 - vanishingX) * depth;
    return [center + spread * (lane / lanes - .5), horizon + (target - horizon) * depth];
  };
  function polygon(points, fill) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const vertex of points.slice(1)) ctx.lineTo(...vertex);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }
  function line(a, b, color, thickness = 1) {
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.stroke();
  }
  const glow = ctx.createRadialGradient(vanishingX, horizon, 0, vanishingX, horizon, Math.max(1, width * .62));
  glow.addColorStop(0, shadeColor(run.palette.horizon, run.accuracyShade, .26 + pulse * .18));
  glow.addColorStop(1, shadeColor(run.palette.sky, run.accuracyShade, 0));
  ctx.fillStyle = shadeColor(run.palette.sky, run.accuracyShade, .18);
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  const surface = ctx.createLinearGradient(0, horizon, 0, Math.max(horizon + 1, h));
  surface.addColorStop(0, "#233747");
  surface.addColorStop(.35, "#14212c");
  surface.addColorStop(1, "#080e16");
  polygon([point(-.16, .02), point(lanes + .16, .02), point(lanes + .16, 1.31), point(-.16, 1.31)], "#091015");
  polygon([point(0, 0), point(lanes, 0), point(lanes, 1.32), point(0, 1.32)], surface);
  for (let lane = 0; lane < lanes; lane++) {
    const tint = colors[positions[lane]];
    const wash = ctx.createLinearGradient(0, horizon, 0, Math.max(horizon + 1, target));
    wash.addColorStop(0, `${tint}00`);
    wash.addColorStop(1, `${tint}${Math.round(25 + 118 * flare[lane]).toString(16).padStart(2, "0")}`);
    ctx.shadowColor = tint;
    ctx.shadowBlur = flare[lane] * 23;
    polygon([point(lane, 0), point(lane + 1, 0), point(lane + 1, 1.32), point(lane, 1.32)], wash);
    ctx.shadowBlur = 0;
    line(point(lane, 0), point(lane, 1.32), "#8bb3dc44");
  }
  for (const edge of [0, lanes]) {
    ctx.shadowColor = "#69d9f3";
    ctx.shadowBlur = 10 + pulse * 12;
    line(point(edge, 0), point(edge, 1.32), "#81d9fbb0", 2);
    ctx.shadowBlur = 0;
  }
  const depthFor = remaining => Math.max(0, 1 - remaining / scrollTime) ** 1.85;
  for (let i = Math.max(0, Math.ceil((time - .22) / beat)); i * beat <= time + scrollTime; i++) {
    const depth = depthFor(i * beat - time);
    line(point(0, depth), point(lanes, depth), i % 4 === 0 ? "#8ab7d792" : "#6b99bf43", .7 + depth);
  }
  line(point(0, 1), point(lanes, 1), "#d8f1ff80", 2);

  function gem(lane, depth, color, receptor = false, size = 1) {
    const back = depth - (.036 + depth * .018) * size;
    const left = lane + .5 - .35 * size;
    const right = lane + .5 + .35 * size;
    const nearLeft = point(left, depth);
    const nearRight = point(right, depth);
    const foot = (2 + depth * 6) * size;
    polygon([nearLeft, nearRight, [nearRight[0], nearRight[1] + foot],
      [nearLeft[0], nearLeft[1] + foot]], receptor ? "#263845" : color);
    polygon([point(left, back), point(right, back), nearRight, nearLeft], receptor ? "#193040" : color);
    line(point(left, back), point(right, back), receptor ? color : "#ffffffbb", 1 + depth);
  }
  for (let lane = 0; lane < lanes; lane++) {
    const color = colors[positions[lane]];
    const flash = now - run.flashes[lane] < .14;
    ctx.shadowColor = color;
    ctx.shadowBlur = flash ? 24 : run.pressed.has(lane) ? 13 : 4;
    gem(lane, 1, color, !flash);
    ctx.shadowBlur = 0;
  }
  const visible = [];
  for (const note of notes) {
    if (note.time > time + scrollTime) break;
    if (!(note.duration > 0) || note.state === "missed" || note.state === "skipped" ||
        note.time + note.duration <= time) continue;
    const front = depthFor(Math.max(0, note.time - time));
    const back = depthFor(note.time + note.duration - time);
    const center = note.lane + .5;
    polygon([point(center - .08, front), point(center + .08, front),
      point(center + .08, back), point(center - .08, back)], colors[positions[note.lane]]);
  }
  for (let index = run.nextPending; index < notes.length; index++) {
    const note = notes[index];
    if (note.time > time + scrollTime) break;
    if (note.state === "pending") visible.push(note);
  }
  for (const note of visible.reverse()) {
    const remaining = note.time - time;
    const entry = Math.min(1, (scrollTime - remaining) / .23);
    const size = reducedMotion ? 1 : 1 - (1 - entry) ** 3;
    if (size > 0) gem(note.lane, depthFor(remaining), colors[positions[note.lane]], false, size);
  }

  for (const effect of run.effects) {
    const age = (now - effect.at) / feedbackLength;
    const hit = effect.kind === "perfect" || effect.kind === "hit";
    const falling = effect.kind === "miss" || effect.kind === "drop";
    const fallDepth = 1 + (effect.kind === "drop" ? .66 : .34) * age ** 2;
    const [x, y] = point(effect.lane + .5, falling && !reducedMotion ? fallDepth : 1);
    const color = colors[positions[effect.lane]];
    ctx.save();
    ctx.globalAlpha = (1 - age) ** 1.4;
    if (falling && !reducedMotion) {
      gem(effect.lane, fallDepth, effect.kind === "drop" ? color : "#ff735d", false, 1 - age * .6);
    }
    if (hit || effect.kind === "bad") {
      polygon([point(effect.lane + .12, 1), point(effect.lane + .88, 1),
        point(effect.lane + .7, .56 + age * .35), point(effect.lane + .3, .56 + age * .35)], `${color}79`);
      ctx.strokeStyle = effect.kind === "perfect" ? "#fff" : hit ? color : "#ff735d";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(x, y, 9 + age * 40, 4 + age * 15, 0, 0, 2 * Math.PI);
      ctx.stroke();
    }
    if (!reducedMotion && effect.kind !== "drop") {
      ctx.fillStyle = hit ? "#f5ffff" : "#ff735d";
      for (let i = 0; i < (effect.kind === "perfect" ? 9 : 4); i++) {
        const angle = i * 2.4;
        const scatter = (16 + i * 4) * age;
        const drop = falling ? 60 * age ** 2 : -34 * age;
        ctx.save();
        ctx.translate(x + Math.cos(angle) * scatter, y + Math.sin(angle) * scatter + drop);
        ctx.rotate(angle + age * 4);
        ctx.fillRect(-3, -2, 4 + i % 3, 3);
        ctx.restore();
      }
    }
    ctx.restore();
  }

}

function shadeColor(hex, shade, alpha) {
  const channels = hex.slice(1).match(/../g).map(value => parseInt(value, 16));
  const gray = channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
  return `rgba(${channels.map(channel => Math.round(channel + (gray - channel) * shade)).join(",")},${alpha})`;
}

function drawHud(w, time, length, target, now, pulse, reduced) {
  const { ctx } = run;
  if (root.querySelector("#hud-score")) {
    const elapsed = Math.max(0, Math.min(length, time));
    const total = run.hits + run.misses;
    const accuracy = total ? Math.round(run.hits / total * 100) : 100;
    const timeLabel = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
    const setText = (selector, value) => { const element = root.querySelector(selector); if (element) element.textContent = value; };
    setText("#hud-score", run.score.toLocaleString());
    setText("#hud-accuracy", `${accuracy}%`);
    setText("#hud-multiplier", `${multiplier()}×`);
    setText("#hud-streak", String(run.streak));
    setText("#hud-judgment-pill", run.judgment || "READY");
    setText("#song-time", timeLabel(elapsed));
    setText("#song-duration", timeLabel(length));
    const pct = length ? (elapsed / length) * 100 : 0;
    const progress = root.querySelector("#song-progress-bar");
    if (progress) progress.style.width = `${pct}%`;
    const thumb = root.querySelector("#song-scrubber-thumb");
    if (thumb) thumb.style.left = `${pct}%`;
    const scrubber = root.querySelector("#song-scrubber");
    if (scrubber) scrubber.setAttribute("aria-valuenow", String(Math.round(elapsed)));
    const special = root.querySelector("#hud-special-bar");
    if (special) special.style.width = `${Math.min(100, run.perfect * 100 / Math.max(1, run.notes.length))}%`;
    setText("#hud-special-state", run.training?.assists.permanentSpecial || run.streak >= 30 ? "ACTIVE" : run.perfect ? "BUILDING" : "READY");
    if (time < 0) {
      ctx.textAlign = "center";
      ctx.strokeStyle = "#000";
      ctx.lineJoin = "round";
      ctx.lineWidth = 5;
      ctx.font = "900 32px 'Wix Madefor Display', sans-serif";
      const label = String(Math.ceil(-time));
      ctx.strokeText(label, w / 2, target * 0.55);
      ctx.fillStyle = "#B8F146";
      ctx.fillText(label, w / 2, target * 0.55);
    }
    return;
  }
  ctx.fillStyle = "#eef0e8";
  ctx.font = `800 ${19 + 5 * pulse}px system-ui`;
  ctx.textAlign = "left";
  ctx.fillText(run.score.toLocaleString(), 16, 30);
  ctx.font = "600 13px system-ui";
  const streak = run.training?.streaksDisabled() ? "Streak off" : `${run.streak} streak`;
  const special = run.training?.assists.permanentSpecial ? " / SPECIAL" : "";
  ctx.fillText(`${streak} / ${multiplier()}×${special}`, 16, 53);
  ctx.fillStyle = "#30393d";
  ctx.fillRect(16, 64, w - 32, 3);
  ctx.fillStyle = "#c4f35c";
  ctx.fillRect(16, 64, (w - 32) * Math.max(0, time / length), 3);
  ctx.textAlign = "center";
  ctx.strokeStyle = "#000";
  ctx.lineJoin = "round";
  ctx.lineWidth = 5;
  if (time < 0 || now - run.judgmentAt < 0.32) {
    ctx.font = "900 24px system-ui";
    const label = time < 0 ? Math.ceil(-time) : run.judgment;
    ctx.strokeText(label, w / 2, target + 43);
    ctx.fillText(label, w / 2, target + 43);
  }
  const laneWidth = Math.min(w * .8, 780) / run.lanes;
  ctx.font = `900 ${Math.max(10, Math.min(16, laneWidth / 5))}px system-ui`;
  ctx.lineWidth = 3;
  for (const { lane, at, kind } of run.effects) {
    const age = (now - at) / feedbackLength;
    const x = w / 2 + (lane + .5 - run.lanes / 2) * laneWidth;
    const y = target - 18 - (reduced ? 0 : 42 * (1 - (1 - age) ** 2));
    ctx.globalAlpha = Math.min(1, (1 - age) * 2);
    ctx.fillStyle = kind === "perfect" ? "#fff" : kind === "hit" ? colors[run.positions[lane]] : "#ff9586";
    ctx.strokeText(judgmentLabels[kind], x, y, laneWidth - 4);
    ctx.fillText(judgmentLabels[kind], x, y, laneWidth - 4);
  }
  ctx.globalAlpha = 1;
}

async function finish() {
  if (!run || run.finished) return;
  run.finished = true;
  const practice = run.practice;
  const online = run.online;
  const finishedTitle = run.title;
  const finishedPart = run.part;
  const finishedLevel = run.level;
  const total = run.hits + run.notes.filter(note => note.state !== "skipped" && note.state !== "hit").length;
  const result = {
    songId: song?.id ?? custom?.songId, fileId: custom?.fileId, songTitle: finishedTitle,
    instrument: finishedPart, difficulty: finishedLevel, score: run.score, hits: run.hits,
    perfect: run.perfect, totalNotes: total, bestStreak: run.bestStreak,
    accuracy: total ? run.hits / total : 0,
  };
  // Pause music & animation loop but keep Gameplay canvas visible behind the overlay.
  cancelAnimationFrame(run.frame);
  run.stopMusic?.();
  run.video?.stop();
  const good = Math.max(0, result.hits - result.perfect);
  const missed = Math.max(0, result.totalNotes - result.hits);
  const denom = Math.max(1, result.totalNotes);
  const rank = result.accuracy >= 0.9 ? "S" : result.accuracy >= 0.75 ? "A" : result.accuracy >= 0.5 ? "B" : "C";
  const hasNext = nextSongs.length > 0;
  const autoNext = hasNext && getAutoStartQueue();

  const overlay = document.createElement("div");
  overlay.className = "wf-results-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Track results");
  overlay.innerHTML = `
    <div class="wf-results-card bg-dark-surface-container-low border border-electric-cyan/40 rounded-md p-gutter-xl flex flex-col gap-gutter-xl cyber-panel">
      <div class="flex flex-col gap-gutter-xs">
        <span class="font-label text-label-sm uppercase tracking-widest text-ember-coral">${escapeTitle(finishedTitle.toUpperCase())} · ${escapeTitle(instruments[finishedPart].toUpperCase())} / ${escapeTitle(difficulties[finishedLevel].label.toUpperCase())}</span>
        <h2 class="font-display text-display-md text-dark-on-surface cyber-text-glow m-0">Track results<span class="text-acid-lime">.</span></h2>
      </div>
      <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-gutter-lg pb-gutter-lg border-b border-border-subtle">
        <div class="flex flex-col gap-gutter-xs">
          <span class="font-label text-label-md uppercase tracking-wider text-electric-cyan">Score</span>
          <div class="font-display text-display-lg tabular-nums text-dark-on-surface leading-none cyber-text-glow">${result.score.toLocaleString()}</div>
        </div>
        <div class="flex items-center gap-gutter-md">
          <div class="flex flex-col items-end gap-gutter-xs">
            <span class="font-label text-label-sm uppercase tracking-wider text-dark-on-surface-variant">Rank</span>
            <span class="font-body text-body-sm text-acid-lime">${practice ? "Training run" : "Run complete"}</span>
          </div>
          <div class="w-16 h-16 bg-acid-lime text-dark-background rounded-sm flex items-center justify-center cyber-glow-lime">
            <span class="font-display text-display-md leading-none">${rank}</span>
          </div>
        </div>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-gutter-lg pb-gutter-lg border-b border-border-subtle">
        <div class="flex flex-col gap-gutter-xs"><span class="font-body text-body-md text-dark-on-surface-variant">Accuracy</span><span class="font-display text-headline-lg tabular-nums text-electric-cyan">${Math.round(result.accuracy * 100)}%</span></div>
        <div class="flex flex-col gap-gutter-xs"><span class="font-body text-body-md text-dark-on-surface-variant">Notes hit</span><span class="font-display text-headline-lg tabular-nums text-dark-on-surface">${result.hits} / ${result.totalNotes}</span></div>
        <div class="flex flex-col gap-gutter-xs"><span class="font-body text-body-md text-dark-on-surface-variant">Perfect</span><span class="font-display text-headline-lg tabular-nums text-acid-lime">${result.perfect}</span></div>
        <div class="flex flex-col gap-gutter-xs"><span class="font-body text-body-md text-dark-on-surface-variant">Best streak</span><span class="font-display text-headline-lg tabular-nums text-dark-on-surface">${result.bestStreak}</span></div>
      </div>
      <div class="flex flex-col gap-gutter-sm">
        <div class="flex flex-wrap items-center justify-between gap-gutter-md font-mono text-mono-sm">
          <span class="text-acid-lime">${result.perfect} Perfect</span>
          <span class="text-electric-cyan">${good} Good</span>
          <span class="text-dark-error">${missed} Missed</span>
        </div>
        <div class="w-full h-3 bg-dark-surface-container-lowest rounded-xs overflow-hidden flex">
          <div class="h-full bg-acid-lime" style="width:${(result.perfect / denom) * 100}%"></div>
          <div class="h-full bg-electric-cyan" style="width:${(good / denom) * 100}%"></div>
          <div class="h-full bg-dark-error" style="width:${(missed / denom) * 100}%"></div>
        </div>
      </div>
      <p id="wf-score-save-status" role="status" class="font-body text-body-sm text-electric-cyan m-0 empty:hidden"></p>
      <div class="flex flex-wrap items-center justify-end gap-gutter-md pt-gutter-sm">
        <button type="button" data-overlay-action="home" class="px-gutter-lg py-gutter-sm bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:border-electric-cyan">← Back to Home</button>
        <button type="button" data-overlay-action="replay" class="px-gutter-lg py-gutter-sm bg-dark-surface-container text-dark-on-surface border border-border-subtle rounded-sm font-label text-label-lg hover:border-acid-lime">Play again</button>
        ${hasNext ? `<button type="button" data-overlay-action="next" class="px-gutter-xl py-gutter-sm bg-acid-lime text-dark-background rounded-sm cyber-glow-lime font-label text-label-lg hover:bg-dark-primary">Next song →</button>` : ""}
      </div>
      ${autoNext ? `<p id="wf-autostart-msg" class="font-body text-body-sm text-electric-cyan text-right m-0">Starting next queued song in 3 seconds…</p>` : ""}
    </div>
  `;

  let autoTimer;
  const clearOverlay = () => {
    clearTimeout(autoTimer);
    overlay.remove();
  };
  overlay.addEventListener("click", async e => {
    const btn = e.target.closest("[data-overlay-action]");
    if (!btn) return;
    const act = btn.dataset.overlayAction;
    clearOverlay();
    if (act === "home") { stopRun(); openHome(null); }
    else if (act === "replay") { stopRun(); await start(); }
    else if (act === "next" && nextSongs.length) {
      stopRun();
      await playLibraryEntry(nextSongs, closeEditor);
    }
  });
  root.append(overlay);

  if (autoNext) {
    autoTimer = setTimeout(async () => {
      if (!overlay.isConnected || !nextSongs.length) return;
      clearOverlay();
      stopRun();
      await playLibraryEntry(nextSongs, closeEditor);
    }, 3000);
  }

  // Persist personal-best score & #1 crown to Firestore for database catalog songs.
  const saveStatusEl = overlay.querySelector("#wf-score-save-status");
  if (!practice && custom?.docId) {
    if (saveStatusEl) saveStatusEl.textContent = "Saving score…";
    submitScore({
      songId: custom.docId,
      songTitle: finishedTitle,
      instrument: finishedPart,
      difficulty: finishedLevel,
      score: result.score,
      accuracy: result.accuracy,
      bestStreak: result.bestStreak,
      hits: result.hits,
      perfect: result.perfect,
      totalNotes: result.totalNotes,
    }).then(outcome => {
      if (!saveStatusEl || !saveStatusEl.isConnected) return;
      if (outcome?.isNewTopScore) {
        saveStatusEl.className = "font-label text-label-md text-acid-lime m-0";
        saveStatusEl.textContent = "NEW #1 TOP SCORE! You now hold the crown on this chart.";
      } else if (outcome?.saved && outcome?.isNewBest) {
        saveStatusEl.className = "font-label text-label-md text-acid-lime m-0";
        saveStatusEl.textContent = "New personal best saved to the leaderboard!";
      } else if (outcome?.reason === "signed_out") {
        saveStatusEl.textContent = "Sign in with Google to save your score and climb the leaderboard.";
      } else if (outcome?.reason === "not_better") {
        saveStatusEl.textContent = `Personal best stays ${Number(outcome.previousBest || 0).toLocaleString()}.`;
      } else {
        saveStatusEl.textContent = "";
      }
    }).catch(() => {
      if (saveStatusEl && saveStatusEl.isConnected) saveStatusEl.textContent = "";
    });
  }

  if ((!custom || online) && !practice) window.dispatchEvent(new CustomEvent("webfest:result", { detail: result }));
}

root.addEventListener("input", event => {
  if (event.target.id !== "song-search") return;
  search = event.target.value;
  root.querySelector("#tracks").innerHTML = tracks();
});

root.addEventListener("click", async event => {
  const button = event.target.closest("button[data-action]");
  if (!button || starting) return;
  const { action, value } = button.dataset;
  if (action === "play") return start();
  if (action === "pause") {
    if (!audio) return;
    const willPause = audio.state === "running";
    await (willPause ? audio.suspend() : audio.resume());
    const icon = root.querySelector("#play-pause-icon");
    if (icon) icon.textContent = willPause ? "play_arrow" : "pause";
    return;
  }
  if (action === "fullscreen") {
    if (!document.fullscreenElement) root.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.();
    return;
  }
  if (action === "playlist-next") {
    button.disabled = true;
    const status = root.querySelector(".library-status");
    try { await playLibraryEntry(nextSongs); }
    catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
    return;
  }
  if (action === "bindings") return keySettings();
  if (action === "editor") return openEditor();
  if (action === "preview") {
    if (stopPreview) {
      endPreview();
    } else {
      const selected = song;
      try {
        await unlockAudio();
      } catch {
        audioError();
        return;
      }
      if (run || starting || scene !== 0 || song !== selected || stopPreview) return;
      stopPreview = scheduleSong(audio, song, audio.currentTime + 0.05, 8);
      previewTimer = setTimeout(() => {
        endPreview();
        if (scene === 0 && !run) render();
      }, 8300);
    }
    render();
    root.querySelector('[data-action="preview"]')?.focus();
    return;
  }
  endPreview();
  if (action === "song") song = songs.find(track => track.id === value);
  if (action === "choice") {
    if (scene === 1) instrument = value;
    else difficulty = value;
  }
  if (action === "step") scene = Number(value);
  if (action === "next") scene++;
  if (action === "back") scene--;
  if (action === "library") scene = 0;
  if (action === "quit") {
    stopRun();
    if (custom || libraryRun) return reopenCustom();
  }
  render();
  if (action === "song" || action === "choice") root.querySelector(`[data-value="${value}"][data-action="${action}"]`)?.focus();
});

window.addEventListener("keydown", event => {
  if (!run || event.ctrlKey || event.altKey || event.metaKey ||
      event.target.matches("input, textarea, select, [contenteditable], #online-root *")) return;
  if (event.code === "Space" && !keys.includes("Space")) {
    event.preventDefault();
    if (!event.repeat && !run.finished && audio) {
      const willPause = audio.state === "running";
      const icon = root.querySelector("#play-pause-icon");
      if (icon) icon.textContent = willPause ? "play_arrow" : "pause";
      (willPause ? audio.suspend() : audio.resume()).catch(() => {});
    }
    return;
  }
  if (event.code === "Backspace") {
    event.preventDefault();
    if (!event.repeat && !run.online) {
      if (run.finished) {
        stopRun();
        start();
      } else {
        seekTraining(0);
      }
    }
    return;
  }
  const checkpoint = run.training?.checkpoints.find(item => item.code === event.code);
  if (checkpoint) {
    event.preventDefault();
    if (!event.repeat && run.training.gotoCheckpoint(checkpoint.id)) run.syncTrainingLoop();
    return;
  }
  const lane = run.positions.indexOf(keys.indexOf(event.code));
  if (lane < 0) return;
  event.preventDefault();
  if (!event.repeat) hit(lane);
});
window.addEventListener("keyup", event => {
  if (run) releaseLane(run.positions.indexOf(keys.indexOf(event.code)));
});
window.addEventListener("blur", () => {
  if (run) for (const lane of run.pressed) releaseLane(lane);
});
root.addEventListener("pointerdown", event => {
  const button = event.target.closest("[data-lane]");
  if (!button) return;
  event.preventDefault();
  button.setPointerCapture(event.pointerId);
  hit(Number(button.dataset.lane));
});
root.addEventListener("lostpointercapture", event => releaseLane(Number(event.target.dataset.lane)));

window.addEventListener("webfest:start", async event => {
  if (run || starting) return;
  const { fileId, songId, songTitle, instrument: part, difficulty: level, startAt } = event.detail ?? {};
  if (typeof fileId !== "string" || !Object.hasOwn(instruments, part) || !Object.hasOwn(difficulties, level) ||
      !Number.isFinite(startAt)) return;
  starting = true;
  try {
    await unlockAudio();
    const chart = await loadLibraryChart({ fileId, songId, instrument: part, difficulty: level }, audio);
    if (run) return;
    closeEditor?.();
    closeEditor = undefined;
    custom = { ...chart, fileId, songId, origin: "song-library", instrument: part, difficulty: level };
    libraryRun = false;
    nextSongs = [];
    song = { id: songId, title: songTitle || chart.title, color: "#c4f35c" };
    instrument = part;
    difficulty = level;
    scene = 2;
    render();
  } catch (error) {
    const message = document.createElement("p");
    message.setAttribute("role", "status");
    message.textContent = `Could not load the shared song: ${error.message}`;
    root.append(message);
    return;
  } finally {
    starting = false;
  }
  start(startAt);
});
window.addEventListener("webfest:prepare", () => unlockAudio().catch(audioError));
render();
void refreshMusicLibrary();


