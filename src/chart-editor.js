import { difficulties, instruments } from "./music.js";
import { getEffectiveVolume, subscribeMasterVolume } from "./audio-settings.js";

const maxAudioBytes = 30 * 1024 * 1024;
const maxNotes = 20000;
let span = 4;
const initial = () => ({ title: "", bpm: 120, instrument: "lead", difficulty: "hard", notes: [] });
let chart = initial();
let buffer;
let source;
let objectUrl;
let playhead = 0;

const format = time => `${Math.floor(time / 60)}:${(time % 60).toFixed(3).padStart(6, "0")}`;
const byTime = (left, right) => left.time - right.time || left.lane - right.lane;

function asDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function validate(project, length) {
  if (!project || typeof project.title !== "string" || project.title.length > 100 ||
      !Number.isFinite(project.bpm) || project.bpm < 30 || project.bpm > 300 ||
      !Object.hasOwn(instruments, project.instrument) || !Object.hasOwn(difficulties, project.difficulty) ||
      !Array.isArray(project.notes) || project.notes.length > maxNotes) throw new Error("Invalid chart project.");
  const lanes = difficulties[project.difficulty].lanes;
  const unique = new Set();
  for (const note of project.notes) {
    if (!note || !Number.isFinite(note.time) || note.time < 0 || note.time >= length ||
        !Number.isInteger(note.lane) || note.lane < 0 || note.lane >= lanes) throw new Error("A chart note is outside the audio or lane range.");
    const key = `${note.time}:${note.lane}`;
    if (unique.has(key)) throw new Error("The chart contains duplicate notes.");
    unique.add(key);
  }
}

export function mountEditor(container, { colors, decode, onBack, onPlay }) {
  container.className = "setup editor";
  container.innerHTML = `<div class="editor-heading"><h1>Chart editor<span>.</span></h1><button data-edit="back" class="secondary">← Song library</button></div>
    <div class="editor-files">
      <label>Import audio <input data-field="audio" type="file" accept="audio/*,.ogg,.mp3,.wav,.m4a,.flac"></label>
      <label>Open chart project <input data-field="project" type="file" accept=".webfest,.json"></label>
    </div>
    <div class="editor-form">
      <label>Title <input data-field="title" maxlength="100" placeholder="Untitled track"></label>
      <label>BPM <input data-field="bpm" type="number" min="30" max="300" step="0.01"></label>
      <label>Instrument <select data-field="instrument">${Object.entries(instruments).map(([id, name]) => `<option value="${id}">${name}</option>`).join("")}</select></label>
      <label>Difficulty <select data-field="difficulty">${Object.entries(difficulties).map(([id, level]) => `<option value="${id}">${level.label} · ${level.lanes} lanes</option>`).join("")}</select></label>
      <label>Snap <select data-field="snap"><option value="0">Off</option><option value="1">Beat</option><option value="2">Half beat</option><option value="4">Quarter beat</option></select></label>
      <label class="editor-slider-field">Speed (%)
        <div class="editor-slider-group">
          <input data-field="speed-slider" type="range" min="10" max="200" step="1" value="100" aria-label="Playback speed slider">
          <input data-field="speed" type="number" min="10" max="200" step="1" value="100" aria-label="Playback speed percent">
        </div>
      </label>
      <label class="editor-slider-field">Highway zoom (s)
        <div class="editor-slider-group">
          <input data-field="zoom-slider" type="range" min="1" max="10" step="0.25" value="${span}" aria-label="Highway visible length slider">
          <input data-field="zoom" type="number" min="1" max="10" step="0.25" value="${span}" aria-label="Highway visible length in seconds">
        </div>
      </label>
    </div>
    <p role="status" class="editor-status"></p>
    <audio preload="auto"></audio>
    <div class="editor-transport">
      <button class="secondary" data-edit="toggle">Play audio</button>
      <button class="secondary" data-edit="rewind" aria-label="Back one second">−1 s</button>
      <input data-field="seek" aria-label="Scrub audio" type="range" min="0" max="0" step=".001">
      <button class="secondary" data-edit="forward" aria-label="Forward one second">+1 s</button>
      <output></output>
    </div>
    <div class="editor-lanes" aria-label="Place a note at the playhead"></div>
    <canvas class="chart-grid" aria-label="Chart highway"></canvas>
    <p class="editor-help">Click a lane to place a note. Drag a note to move it. Use the selected note controls for exact timing.</p>
    <div class="editor-selection" hidden>
      <label>Selected note time (s) <input data-field="note-time" type="number" min="0" step=".001"></label>
      <label>Lane <select data-field="note-lane"></select></label>
      <button data-edit="delete" class="secondary">Delete note</button>
    </div>
    <div class="actions"><button data-edit="save" class="secondary">Save chart project</button>
    <button data-edit="test" class="primary">Playtest chart →</button></div>`;

  const field = name => container.querySelector(`[data-field="${name}"]`);
  const button = name => container.querySelector(`[data-edit="${name}"]`);
  const player = container.querySelector("audio");
  const canvas = container.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const status = container.querySelector(".editor-status");
  const selection = container.querySelector(".editor-selection");
  const seek = field("seek");
  const laneButtons = container.querySelector(".editor-lanes");
  const timeOutput = container.querySelector("output");
  let frame;
  let selected;
  let dragging;
  let busy = false;
  let closed = false;

  const unsubscribeVolume = subscribeMasterVolume(({ effective }) => {
    player.volume = Math.max(0, Math.min(1, effective));
  });

  function cleanUp() {
    closed = true;
    unsubscribeVolume();
    player.pause();
    cancelAnimationFrame(frame);
  }

  function laneCount() {
    return difficulties[chart.difficulty].lanes;
  }

  function syncSelection() {
    selection.hidden = !selected;
    if (!selected) return;
    field("note-time").value = selected.time.toFixed(3);
    field("note-lane").value = selected.lane;
  }

  function sync() {
    for (const key of ["title", "bpm", "instrument", "difficulty"]) field(key).value = chart[key];
    seek.max = buffer?.duration ?? 0;
    seek.disabled = !buffer;
    for (const key of ["toggle", "rewind", "forward", "save", "test"]) button(key).disabled = !buffer || busy;
    laneButtons.innerHTML = Array.from({ length: laneCount() }, (_, lane) =>
      `<button type="button" data-place="${lane}" class="secondary" style="--lane:${colors[lane]}" ${!buffer ? "disabled" : ""}>+ Lane ${lane + 1}</button>`).join("");
    field("note-lane").innerHTML = Array.from({ length: laneCount() }, (_, lane) =>
      `<option value="${lane}">${lane + 1}</option>`).join("");
    syncSelection();
  }

  function jump(time) {
    if (!buffer) return;
    playhead = Math.max(0, Math.min(buffer.duration, time));
    player.currentTime = playhead;
    seek.value = playhead;
  }

  function changeNote(note, lane, time) {
    if (!Number.isFinite(time) || !buffer || time < 0 || time >= buffer.duration ||
        chart.notes.some(other => other !== note && other.lane === lane && other.time === time)) {
      status.textContent = "Choose a free position within the track.";
      syncSelection();
      return false;
    }
    note.lane = lane;
    note.time = time;
    chart.notes.sort(byTime);
    syncSelection();
    status.textContent = `${chart.notes.length} notes`;
    return true;
  }

  function snapped(time) {
    const division = Number(field("snap").value);
    const interval = division ? 60 / chart.bpm / division : .001;
    return Math.round(Math.round(Math.max(0, time) / interval) * interval * 1000) / 1000;
  }

  function place(lane, time) {
    if (!buffer || busy || chart.notes.length >= maxNotes) return;
    const note = {};
    if (!changeNote(note, lane, snapped(time))) return;
    chart.notes.push(note);
    chart.notes.sort(byTime);
    selected = note;
    syncSelection();
    status.textContent = `${chart.notes.length} notes`;
  }

  async function open(file, isProject) {
    if (!file || busy) return;
    player.pause();
    busy = true;
    sync();
    status.textContent = "Loading audio…";
    try {
      if (file.size > (isProject ? maxAudioBytes * 1.4 + 2_000_000 : maxAudioBytes)) throw new Error("Audio must be 30 MiB or smaller.");
      let next = file;
      let project = { ...initial(), title: file.name.replace(/\.[^.]+$/, "").slice(0, 100) };
      if (isProject) {
        const saved = JSON.parse(await file.text());
        if (saved?.version !== 1 || typeof saved.audio !== "string" ||
            !/^data:(?:audio\/[\w.+-]+|application\/octet-stream);base64,/i.test(saved.audio)) {
          throw new Error("This file is not a WebFest chart project.");
        }
        project = saved.chart;
        next = await (await fetch(saved.audio)).blob();
      }
      if (next.size > maxAudioBytes) throw new Error("Audio must be 30 MiB or smaller.");
      const decoded = await decode(await next.arrayBuffer());
      validate(project, decoded.duration);
      if (closed) return;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      source = next;
      objectUrl = URL.createObjectURL(source);
      player.src = objectUrl;
      player.playbackRate = Math.min(2, Math.max(0.1, Number(field("speed").value) / 100 || 1));
      chart = { ...project, notes: project.notes.map(({ time, lane }) => ({ time, lane })).sort(byTime) };
      buffer = decoded;
      playhead = 0;
      selected = undefined;
      status.textContent = `${chart.notes.length} notes`;
    } catch (error) {
      status.textContent = error instanceof DOMException ? "This audio format could not be decoded." : error.message;
    } finally {
      busy = false;
      if (!closed) sync();
    }
  }

  async function save() {
    if (!source || busy) return;
    busy = true;
    sync();
    try {
      const audio = await asDataUrl(source);
      if (closed) return;
      const blob = new Blob([JSON.stringify({ version: 1, chart, audio })], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `${(chart.title.trim() || "untitled").replace(/[^\w -]/g, "_")}.webfest`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      status.textContent = "Chart project downloaded.";
    } catch {
      status.textContent = "The chart project could not be saved.";
    } finally {
      busy = false;
      if (!closed) sync();
    }
  }

  function coordinates(event) {
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width - .01, event.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    return {
      lane: Math.floor(x / rect.width * laneCount()),
      time: playhead + span * (.78 - y / rect.height),
      tolerance: span * 12 / rect.height,
    };
  }

  canvas.addEventListener("pointerdown", event => {
    if (!buffer || busy || event.button !== 0) return;
    player.pause();
    const { lane, time, tolerance } = coordinates(event);
    const found = chart.notes.find(note => note.lane === lane && Math.abs(note.time - time) < tolerance);
    if (!found) return place(lane, time);
    selected = found;
    dragging = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    syncSelection();
  });
  canvas.addEventListener("pointermove", event => {
    if (dragging?.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - dragging.x, event.clientY - dragging.y) < 4 && !dragging.moved) return;
    dragging.moved = true;
    const { lane, time } = coordinates(event);
    changeNote(selected, lane, snapped(time));
  });
  canvas.addEventListener("lostpointercapture", () => { dragging = undefined; });

  container.querySelectorAll(".editor-files input").forEach(input => input.addEventListener("change", () => {
    open(input.files[0], input.dataset.field === "project");
    input.value = "";
  }));
  field("title").addEventListener("input", event => { chart.title = event.target.value; });
  field("instrument").addEventListener("change", event => { chart.instrument = event.target.value; });
  field("bpm").addEventListener("change", event => {
    const value = event.target.valueAsNumber;
    if (value >= 30 && value <= 300) chart.bpm = value;
    event.target.value = chart.bpm;
  });
  field("difficulty").addEventListener("change", event => {
    const next = event.target.value;
    if (chart.notes.some(note => note.lane >= difficulties[next].lanes)) {
      status.textContent = "Move or delete notes in the lanes this difficulty removes.";
      event.target.value = chart.difficulty;
      return;
    }
    chart.difficulty = next;
    sync();
  });
  field("note-time").addEventListener("change", event => changeNote(selected, selected.lane, event.target.valueAsNumber));
  field("note-lane").addEventListener("change", event => changeNote(selected, Number(event.target.value), selected.time));
  function setSpeedPercent(raw) {
    const pct = Math.min(200, Math.max(10, Math.round(Number(raw) || 100)));
    field("speed").value = String(pct);
    field("speed-slider").value = String(pct);
    player.playbackRate = pct / 100;
  }
  field("speed-slider").addEventListener("input", e => setSpeedPercent(e.target.value));
  field("speed").addEventListener("change", e => setSpeedPercent(e.target.value));
  function setHighwayZoom(raw) {
    const next = Math.min(10, Math.max(1, Number(raw) || 4));
    span = next;
    field("zoom").value = String(next);
    field("zoom-slider").value = String(next);
  }
  field("zoom-slider").addEventListener("input", e => setHighwayZoom(e.target.value));
  field("zoom").addEventListener("change", e => setHighwayZoom(e.target.value));
  seek.addEventListener("input", () => jump(Number(seek.value)));
  laneButtons.addEventListener("click", event => {
    if (event.target.dataset.place !== undefined) place(Number(event.target.dataset.place), playhead);
  });
  button("toggle").addEventListener("click", () => {
    if (player.paused) player.play().catch(() => { status.textContent = "Could not play this audio file."; });
    else player.pause();
  });
  button("rewind").addEventListener("click", () => jump(playhead - 1));
  button("forward").addEventListener("click", () => jump(playhead + 1));
  button("delete").addEventListener("click", () => {
    chart.notes = chart.notes.filter(note => note !== selected);
    selected = undefined;
    syncSelection();
    status.textContent = `${chart.notes.length} notes`;
  });
  button("save").addEventListener("click", save);
  button("back").addEventListener("click", () => { cleanUp(); onBack(); });
  button("test").addEventListener("click", () => {
    if (!chart.notes.length) {
      status.textContent = "Place at least one note to playtest.";
      return;
    }
    cleanUp();
    onPlay({ ...chart, title: chart.title.trim() || "Untitled track", buffer });
  });

  function draw() {
    if (closed) return;
    if ((!player.paused || player.ended) && Number.isFinite(player.currentTime)) playhead = player.currentTime;
    seek.value = playhead;
    timeOutput.textContent = format(playhead);
    button("toggle").textContent = player.paused ? "Play audio" : "Pause audio";
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const scale = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
    }
    ctx.fillStyle = "#11191f";
    ctx.fillRect(0, 0, width, height);
    const laneWidth = width / laneCount();
    const yAt = time => height * (.78 - (time - playhead) / span);
    for (let lane = 0; lane < laneCount(); lane++) {
      ctx.fillStyle = lane % 2 ? "#1d2830" : "#17232a";
      ctx.fillRect(lane * laneWidth + 1, 0, laneWidth - 2, height);
    }
    const beat = 60 / chart.bpm;
    for (let time = Math.max(0, Math.floor((playhead - span) / beat) * beat); time < playhead + span; time += beat) {
      ctx.fillStyle = "#374851";
      ctx.fillRect(0, yAt(time), width, 1);
    }
    ctx.fillStyle = "#eef1e9";
    ctx.fillRect(0, yAt(playhead), width, 2);
    for (const note of chart.notes) {
      const y = yAt(note.time);
      if (y < -12 || y > height + 12) continue;
      const x = (note.lane + .12) * laneWidth;
      ctx.fillStyle = colors[note.lane];
      ctx.fillRect(x, y - 7, laneWidth * .76, 14);
      if (note === selected) {
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 2;
        ctx.strokeRect(x - 3, y - 10, laneWidth * .76 + 6, 20);
      }
    }
    frame = requestAnimationFrame(draw);
  }

  if (objectUrl) {
    player.src = objectUrl;
    player.addEventListener("loadedmetadata", () => jump(playhead), { once: true });
  }
  sync();
  draw();
  return cleanUp;
}
