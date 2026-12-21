const VOLUME_KEY = "webfest.masterVolume";
const MUTED_KEY = "webfest.masterMuted";

function readNumber(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    const val = raw === null ? NaN : Number(raw);
    return Number.isFinite(val) ? Math.min(1, Math.max(0, val)) : fallback;
  } catch {
    return fallback;
  }
}

function readBool(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : raw === "true";
  } catch {
    return fallback;
  }
}

let volume = readNumber(VOLUME_KEY, 0.8);
let muted = readBool(MUTED_KEY, false);
const listeners = new Set();

function notify() {
  const effective = muted ? 0 : volume;
  for (const fn of listeners) {
    try {
      fn({ volume, muted, effective });
    } catch {
      // Keep notifying other subscribers.
    }
  }
}

export function getMasterVolume() {
  return volume;
}

export function isMasterMuted() {
  return muted;
}

export function getEffectiveVolume() {
  return muted ? 0 : volume;
}

export function setMasterVolume(next) {
  const clamped = Math.min(1, Math.max(0, Number(next)));
  if (!Number.isFinite(clamped)) return;
  volume = clamped;
  if (volume > 0 && muted) muted = false;
  try {
    localStorage.setItem(VOLUME_KEY, String(volume));
    localStorage.setItem(MUTED_KEY, String(muted));
  } catch {
    // Storage may be unavailable.
  }
  notify();
}

export function setMasterMuted(next) {
  muted = Boolean(next);
  try {
    localStorage.setItem(MUTED_KEY, String(muted));
  } catch {
    // Storage may be unavailable.
  }
  notify();
}

export function toggleMasterMute() {
  setMasterMuted(!muted);
  return muted;
}

export function subscribeMasterVolume(fn) {
  listeners.add(fn);
  fn({ volume, muted, effective: muted ? 0 : volume });
  return () => listeners.delete(fn);
}

export function mountHeaderVolumeControl(container) {
  if (!container) return () => {};
  const wrapper = document.createElement("div");
  wrapper.className = "wf-vol-control";
  wrapper.innerHTML = `
    <button type="button" class="wf-vol-btn" aria-label="Toggle mute" title="Mute / Unmute">
      <span class="material-symbols-outlined wf-vol-icon" aria-hidden="true">volume_up</span>
    </button>
    <div class="wf-vol-popover" role="group" aria-label="Master volume">
      <input type="range" class="wf-vol-slider" min="0" max="100" step="1" aria-label="Master volume level">
      <span class="wf-vol-pct">80%</span>
    </div>
  `;
  const btn = wrapper.querySelector(".wf-vol-btn");
  const icon = wrapper.querySelector(".wf-vol-icon");
  const slider = wrapper.querySelector(".wf-vol-slider");
  const pct = wrapper.querySelector(".wf-vol-pct");

  function sync({ volume: v, muted: m, effective }) {
    const percent = Math.round(v * 100);
    slider.value = String(m ? 0 : percent);
    pct.textContent = m ? "Muted" : `${percent}%`;
    icon.textContent = m || effective === 0 ? "volume_off" : effective < 0.5 ? "volume_down" : "volume_up";
    btn.setAttribute("aria-pressed", String(m));
    btn.setAttribute("aria-label", m ? "Unmute master volume" : "Mute master volume");
  }

  btn.addEventListener("click", () => toggleMasterMute());
  slider.addEventListener("input", () => {
    const val = Number(slider.value) / 100;
    if (val === 0) {
      setMasterMuted(true);
    } else {
      setMasterVolume(val);
    }
  });

  const unsubscribe = subscribeMasterVolume(sync);
  container.append(wrapper);
  return () => {
    unsubscribe();
    wrapper.remove();
  };
}
