export const songs = [];

export const instruments = { lead: "Lead", bass: "Bass", drums: "Drums", keys: "Keys" };
export const difficulties = {
  easy: { label: "Easy", lanes: 3, step: 2 },
  normal: { label: "Normal", lanes: 4, step: 1 },
  hard: { label: "Hard", lanes: 5, step: 0.5 },
  expert: { label: "Expert", lanes: 5, step: 0.25 }
};

const progression = [0, -2, -5, 3];
const melody = [12, 19, 15, 22, 17, 15, 12, 10];
const frequency = midi => 440 * 2 ** ((midi - 69) / 12);

export const duration = song => song.bars * 240 / song.bpm;

export function makeChart(song, instrument, difficulty) {
  const { lanes, step } = difficulties[difficulty];
  const notes = [];
  const offset = Object.keys(instruments).indexOf(instrument);
  for (let beat = instrument === "keys" ? 2 : 0; beat < song.bars * 4; beat += step) {
    const tick = beat * 4;
    const offbeat = tick % 4 !== 0;
    if (offbeat && (tick + offset * 3) % 5 > (difficulty === "expert" ? 2 : 1)) continue;
    const lane = (melody[Math.floor(beat * 2) % 8] + Math.floor(beat / 4) + offset + (offbeat ? 1 : 0)) % lanes;
    const time = beat * 60 / song.bpm;
    notes.push({ time, lane, state: "pending" });
    if (difficulty === "expert" && tick % 16 === 8 && instrument !== "bass") {
      notes.push({ time, lane: (lane + 2) % lanes, state: "pending" });
    }
  }
  return notes;
}

export function scheduleSong(audio, song, start, stopAfter = duration(song), destination = audio.destination,
  offset = 0, rate = 1) {
  const bus = audio.createGain();
  bus.gain.value = 0.52;
  bus.connect(destination);
  const beat = 60 / song.bpm;
  const voices = [];

  function voice(time, length, pitch, type, volume, endPitch = pitch) {
    if (time + length <= offset || time >= stopAfter) return;
    const onset = Math.max(time, offset);
    const elapsed = (onset - time) / length;
    const end = start + (time + length - offset) / rate;
    time = start + (onset - offset) / rate;
    pitch *= (endPitch / pitch) ** elapsed;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(pitch, time);
    oscillator.frequency.exponentialRampToValueAtTime(endPitch, end);
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.exponentialRampToValueAtTime(volume, Math.min(time + 0.008, (time + end) / 2));
    gain.gain.exponentialRampToValueAtTime(0.001, end);
    oscillator.connect(gain);
    gain.connect(bus);
    oscillator.start(time);
    oscillator.stop(end);
    voices.push(oscillator);
  }

  for (let index = 0; index * beat < stopAfter && index < song.bars * 4; index++) {
    const time = index * beat;
    const root = song.root + progression[Math.floor(index / 4) % 4];
    voice(time, 0.15, 115, "sine", index % 4 === 0 ? 0.52 : 0.27, 38);
    voice(time, beat * 0.75, frequency(root), "triangle", 0.21);
    voice(time + beat * 0.5, 0.055, 1840, "triangle", 0.055, 500);
    for (let subdivision = 0; subdivision < 2; subdivision++) {
      const pitch = root + melody[(index * 2 + subdivision) % 8] + 12;
      voice(time + subdivision * beat / 2, beat * 0.39, frequency(pitch), "triangle", 0.14);
    }
    if (index % 4 === 0) {
      for (const interval of [12, 15, 19]) {
        voice(time, beat * 3.7, frequency(root + interval), "sine", 0.065);
      }
    }
  }
  return () => {
    for (const voice of voices) voice.stop();
    bus.disconnect();
  };
}

export function analyseMix(audio, mix) {
  const analyser = audio.createAnalyser();
  analyser.fftSize = 128;
  mix.connect(analyser);
  return analyser;
}
