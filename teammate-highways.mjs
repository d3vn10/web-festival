import { difficulties, makeChart, songs } from './src/music.js';

const colors = ['#c4f35c', '#ff7247', '#ffda74', '#58c8ff', '#b19aff'];
const lanePositions = { 3: [0, 2, 4], 4: [0, 1, 3, 4], 5: [0, 1, 2, 3, 4] };

export function createTeammateHighways() {
  const game = document.querySelector('#game-root');
  const aside = document.createElement('aside');
  aside.className = 'wf-teammates';
  aside.setAttribute('aria-label', 'Teammate highway');
  aside.innerHTML = '<span></span><select aria-label="Choose a teammate"></select><canvas aria-hidden="true"></canvas>';
  const label = aside.querySelector('span');
  const select = aside.querySelector('select');
  const canvas = aside.querySelector('canvas');
  const ctx = canvas.getContext('2d');

  let view;
  let frame;
  let teammates = [];
  let roster = '';
  let mounted = false;

  function draw(now) {
    frame = null;
    const player = teammates.find(player => player.id === select.value);
    if (!view || !player || !aside.isConnected) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const density = Math.min(devicePixelRatio || 1, 2);
    if (width && height) {
      if (canvas.width !== Math.round(width * density) || canvas.height !== Math.round(height * density)) {
        canvas.width = Math.round(width * density);
        canvas.height = Math.round(height * density);
      }
      ctx.setTransform(density, 0, 0, density, 0, 0);
      const time = (performance.timeOrigin + now - view.startAt) / 1000 - 0.55;
      drawHighway(ctx, width, height, view, player.judgments, time);
    }
    frame = requestAnimationFrame(draw);
  }

  function mount() {
    if (!view || !teammates.length || !game?.classList.contains('play')) return;
    if (!aside.isConnected) game.append(aside);
    mounted = true;
    if (!frame) frame = requestAnimationFrame(draw);
  }

  new MutationObserver(() => {
    if (mounted && !game.classList.contains('play')) stop();
    else mount();
  }).observe(game, { childList: true });

  function update(players, self) {
    if (!view) return;
    teammates = players.filter(player => player.id !== self).map(player => ({
      ...player, judgments: new Map(player.judgments.map(entry => [entry.noteIndex, entry.state])),
    }));
    const nextRoster = JSON.stringify(teammates.map(({ id, name }) => [id, name]));
    if (nextRoster !== roster) {
      roster = nextRoster;
      const selected = select.value;
      select.replaceChildren(...teammates.map(player => new Option(player.name, player.id)));
      if (teammates.some(player => player.id === selected)) select.value = selected;
      label.textContent = teammates[0]?.name || '';
      label.hidden = teammates.length !== 1;
      select.hidden = teammates.length < 2;
    }
    if (teammates.length) mount();
    else aside.remove();
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = null;
    view = null;
    teammates = [];
    roster = '';
    mounted = false;
    aside.remove();
  }

  function start(round, startAt) {
    stop();
    const song = songs.find(song => song.id === round.songId);
    view = {
      startAt,
      notes: makeChart(song, round.instrument, round.difficulty),
      positions: lanePositions[difficulties[round.difficulty].lanes],
    };
  }
  return { start, update, stop };
}

function drawHighway(ctx, width, height, { notes, positions }, judgments, time) {
  const lanes = positions.length;
  const x = (lane, depth) => width * (0.5 + (lane / lanes - 0.5) * (0.28 + 0.67 * depth));
  const y = depth => height * (0.17 + 0.72 * depth);
  ctx.clearRect(0, 0, width, height);
  ctx.beginPath();
  ctx.moveTo(x(0, 0), y(0));
  ctx.lineTo(x(lanes, 0), y(0));
  ctx.lineTo(x(lanes, 1), y(1));
  ctx.lineTo(x(0, 1), y(1));
  ctx.closePath();
  ctx.fillStyle = '#131921';
  ctx.fill();
  ctx.strokeStyle = '#8597a8';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.strokeStyle = '#465461';
  for (let lane = 1; lane < lanes; lane++) {
    ctx.beginPath();
    ctx.moveTo(x(lane, 0), y(0));
    ctx.lineTo(x(lane, 1), y(1));
    ctx.stroke();
  }

  for (const [index, note] of notes.entries()) {
    const delta = note.time - time;
    if (delta > 1.65) break;
    if (delta < -0.30) continue;
    const depth = Math.min(1, 1 - delta / 1.65);
    const center = x(note.lane + 0.5, depth);
    const noteWidth = (x(note.lane + 1, depth) - x(note.lane, depth)) * 0.7;
    const state = judgments.get(index);
    ctx.fillStyle = colors[positions[note.lane]];
    if (delta > 0) {
      ctx.fillRect(center - noteWidth / 2, y(depth) - 4, noteWidth, 4 + 6 * depth);
    } else if (state) {
      ctx.globalAlpha = 1 + delta / 0.30;
      if (state === 'hit') {
        ctx.fillRect(center - noteWidth / 2, y(1) - 16, noteWidth, 20);
      } else {
        ctx.fillRect(center - 12 + 18 * delta, y(1) - 10 * delta, 7, 5);
        ctx.fillRect(center + 8 - 22 * delta, y(1) - 26 * delta, 5, 5);
      }
      ctx.globalAlpha = 1;
    }
  }
  positions.forEach((position, lane) => {
    ctx.fillStyle = colors[position];
    const left = x(lane, 1);
    const right = x(lane + 1, 1);
    ctx.fillRect(left + 5, y(1), Math.max(0, right - left - 10), 3);
  });
}
