export function createTraining({ duration, positions, time, seek, rate, assist, activate, canBind }) {
  const checkpoints = [];
  let nextId = 1;
  const assists = {
    disabledColors: [], disableHolds: false, disableDoubleTaps: false,
    noMisses: false, alwaysPerfect: false, permanentSpecial: false,
  };
  const getCheckpoint = id => checkpoints.find(checkpoint => checkpoint.id === id);
  const validTime = value => Number.isFinite(value) && value >= 0 && value < duration;
  const training = {
    duration, positions, time, checkpoints, assists,
    loop: null, rate: 1,
    createCheckpoint(name) {
      const at = Math.max(0, time());
      if (!validTime(at)) return false;
      const id = nextId++;
      const checkpoint = { id, name: name?.trim() || `Checkpoint ${id}`, time: at, code: "" };
      checkpoints.push(checkpoint);
      return checkpoint;
    },
    renameCheckpoint(id, name) {
      const checkpoint = getCheckpoint(id);
      if (!checkpoint || !name.trim()) return false;
      checkpoint.name = name.trim();
      return true;
    },
    gotoCheckpoint(id) {
      const checkpoint = getCheckpoint(id);
      if (!checkpoint || !seek(checkpoint.time)) return false;
      if (training.loop && (checkpoint.time < training.loop.start || checkpoint.time >= training.loop.end)) {
        training.clearLoop();
      }
      activate();
      return true;
    },
    bindCheckpoint(id, code) {
      const checkpoint = getCheckpoint(id);
      if (!checkpoint || (code && (!canBind(code) ||
          checkpoints.some(item => item.id !== id && item.code === code)))) return false;
      checkpoint.code = code || "";
      return true;
    },
    setLoop(start, end) {
      if (!validTime(start) || !Number.isFinite(end) || end > duration || end - start < 0.25) return false;
      if ((time() < start || time() >= end) && !seek(start)) return false;
      training.loop = { start, end };
      activate();
      return true;
    },
    clearLoop() {
      training.loop = null;
      return true;
    },
    setRate(value) {
      if (!Number.isFinite(value) || value < 0.1 || value > 2) return false;
      if (value === training.rate) return true;
      if (!rate(value)) return false;
      training.rate = value;
      activate();
      return true;
    },
    setAssist(name, value) {
      if (!Object.hasOwn(assists, name)) return false;
      if (name === "disabledColors") {
        if (!Array.isArray(value) || !value.every(slot => positions.includes(slot))) return false;
        value = [...new Set(value)];
      } else if (typeof value !== "boolean") return false;
      assists[name] = value;
      assist();
      return true;
    },
    streaksDisabled() {
      return assists.noMisses || assists.alwaysPerfect;
    },
  };
  return training;
}
