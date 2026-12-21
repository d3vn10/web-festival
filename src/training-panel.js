const assistLabels = [
  ["disableHolds", "Disable hold notes"],
  ["disableDoubleTaps", "Disable double-tap notes"],
  ["noMisses", "No missed notes (streaks disabled)"],
  ["alwaysPerfect", "Always perfect hit (streaks disabled)"],
  ["permanentSpecial", "Permanent special"],
];

export function mountTrainingPanel(root, training, colors) {
  const overlay = document.createElement("div");
  overlay.className = "training-overlay";
  overlay.innerHTML = `
    <button type="button" class="training-toggle" aria-label="Training" title="Training"
      aria-controls="training-panel" aria-expanded="false"><span aria-hidden="true"></span></button>
    <section id="training-panel" class="training-panel" aria-labelledby="training-title" hidden>
      <h3 id="training-title">Training</h3>
      <fieldset>
        <legend>Checkpoints</legend>
        <div class="training-row">
          <select aria-label="Checkpoint" data-checkpoints disabled></select>
          <button type="button" data-training="add">Add here</button>
          <button type="button" data-training="goto" data-needs-checkpoint disabled>Go to</button>
        </div>
        <div class="training-row">
          <input aria-label="Checkpoint name" placeholder="Checkpoint name" maxlength="60" data-name>
          <button type="button" data-training="rename" data-needs-checkpoint disabled>Rename</button>
          <button type="button" data-training="bind" data-needs-checkpoint disabled>Bind key</button>
          <button type="button" data-training="unbind" disabled>Clear key</button>
        </div>
      </fieldset>
      <fieldset>
        <legend>A–B loop</legend>
        <div class="training-row">
          <label>A (s)<input type="number" min="0" step="any" data-point="a" value="0"></label>
          <button type="button" data-training="a">Set A here</button>
          <label>B (s)<input type="number" min="0" step="any" data-point="b"></label>
          <button type="button" data-training="b">Set B here</button>
        </div>
        <button type="button" data-training="loop" aria-pressed="false">Start loop</button>
      </fieldset>
      <div class="training-speed-wrap">
        <label class="training-speed" for="training-rate-slider">Playback speed</label>
        <div class="training-row">
          <input id="training-rate-slider" data-rate-slider type="range" min="10" max="200" step="1" value="100" aria-label="Playback speed slider">
          <input data-rate-num type="number" min="10" max="200" step="1" value="100" aria-label="Playback speed percent">
          <span>%</span>
        </div>
      </div>
      <fieldset>
        <legend>Easy/Cheat</legend>
        <div class="training-colors"><span>Disable note colors</span>
          ${training.positions.map((slot, index) => `<label>
            <input type="checkbox" data-color="${slot}"><span style="--swatch:${colors[slot]}">Lane ${index + 1}</span>
          </label>`).join("")}
        </div>
        ${assistLabels.map(([name, label]) => `<label class="training-assist">
          <input type="checkbox" data-assist="${name}">${label}</label>`).join("")}
      </fieldset>
      <p role="status" class="training-status"></p>
    </section>`;
  const toggle = overlay.querySelector(".training-toggle");
  const panel = overlay.querySelector(".training-panel");
  const checkpointList = panel.querySelector("[data-checkpoints]");
  const name = panel.querySelector("[data-name]");
  const bind = panel.querySelector('[data-training="bind"]');
  const unbind = panel.querySelector('[data-training="unbind"]');
  const loop = panel.querySelector('[data-training="loop"]');
  const status = panel.querySelector("[role=status]");
  const point = side => panel.querySelector(`[data-point="${side}"]`);
  const selected = () => training.checkpoints.find(item => item.id === Number(checkpointList.value));
  let binding = false;
  point("b").value = training.duration;

  function syncSelection() {
    const checkpoint = selected();
    name.value = checkpoint?.name ?? "";
    for (const button of panel.querySelectorAll("[data-needs-checkpoint]")) button.disabled = !checkpoint;
    unbind.disabled = !checkpoint?.code;
    bind.title = checkpoint?.code ? `Bound to ${checkpoint.code}` : "";
  }
  function refreshCheckpoints(id) {
    checkpointList.replaceChildren(...training.checkpoints.map(item =>
      new Option(`${item.name} · ${item.time.toFixed(2)} s${item.code ? ` · ${item.code}` : ""}`, item.id)));
    checkpointList.value = id;
    checkpointList.disabled = !training.checkpoints.length;
    syncSelection();
  }
  function syncLoop() {
    loop.setAttribute("aria-pressed", String(Boolean(training.loop)));
    loop.textContent = training.loop ? "Stop loop" : "Start loop";
  }
  function setOpen(open) {
    binding = false;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (!open) toggle.focus();
  }
  toggle.addEventListener("click", () => setOpen(panel.hidden));
  bind.addEventListener("blur", () => { binding = false; });
  bind.addEventListener("keydown", event => {
    if (!binding || event.code === "Tab") return;
    event.stopPropagation();
    event.preventDefault();
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
    binding = false;
    if (event.code === "Escape") { status.textContent = "Binding cancelled."; return; }
    const checkpoint = selected();
    const bound = training.bindCheckpoint(checkpoint.id, event.code);
    if (bound) refreshCheckpoints(checkpoint.id);
    status.textContent = bound ? `Bound to ${event.code}.` : "Choose an unused lane-key-compatible key.";
  });
  overlay.addEventListener("keydown", event => {
    if (event.code === "Escape" && !panel.hidden) {
      event.stopPropagation();
      setOpen(false);
    }
  });
  panel.addEventListener("click", event => {
    const action = event.target.closest("[data-training]")?.dataset.training;
    if (!action) return;
    const checkpoint = selected();
    status.textContent = "";
    switch (action) {
      case "add": {
        const added = training.createCheckpoint(name.value === checkpoint?.name ? "" : name.value);
        if (added) refreshCheckpoints(added.id);
        else status.textContent = "Play a section to add a checkpoint.";
        break;
      }
      case "goto":
        if (!training.gotoCheckpoint(checkpoint.id)) status.textContent = "Playback is still preparing.";
        syncLoop();
        break;
      case "rename":
        if (training.renameCheckpoint(checkpoint.id, name.value)) refreshCheckpoints(checkpoint.id);
        else status.textContent = "Enter a checkpoint name.";
        break;
      case "bind":
        binding = true;
        bind.focus();
        status.textContent = "Press a key to bind this checkpoint, or Escape to cancel.";
        break;
      case "unbind":
        training.bindCheckpoint(checkpoint.id, "");
        refreshCheckpoints(checkpoint.id);
        break;
      case "a":
      case "b":
        point(action).value = Math.max(0, Math.floor(Math.min(training.duration, training.time()) * 100) / 100);
        break;
      case "loop": {
        if (training.loop) training.clearLoop();
        else if (!training.setLoop(point("a").valueAsNumber, point("b").valueAsNumber)) {
          status.textContent = "Choose points within the song at least 0.25 seconds apart and try again.";
        }
        syncLoop();
      }
    }
  });
  const rateSlider = panel.querySelector("[data-rate-slider]");
  const rateNum = panel.querySelector("[data-rate-num]");
  function applyRatePercent(rawPct) {
    const pct = Math.min(200, Math.max(10, Math.round(Number(rawPct))));
    if (!Number.isFinite(pct)) return;
    const changed = training.setRate(pct / 100);
    const actualPct = Math.round(training.rate * 100);
    rateSlider.value = String(actualPct);
    rateNum.value = String(actualPct);
    status.textContent = changed ? "" : "This playback speed is currently unavailable.";
  }
  rateSlider?.addEventListener("input", () => applyRatePercent(rateSlider.value));
  rateNum?.addEventListener("change", () => applyRatePercent(rateNum.value));

  panel.addEventListener("change", ({ target }) => {
    if (target === checkpointList) syncSelection();
    if (target.matches("[data-color]")) {
      training.setAssist("disabledColors", [...panel.querySelectorAll("[data-color]:checked")]
        .map(input => Number(input.dataset.color)));
    }
    if (target.matches("[data-assist]")) training.setAssist(target.dataset.assist, target.checked);
  });
  root.append(overlay);
  return syncLoop;
}
