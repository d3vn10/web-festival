import { instruments, difficulties } from './src/music.js';
import { createTeammateHighways } from './teammate-highways.mjs';

const MULTIPLAYER_URL = (import.meta.env?.VITE_MULTIPLAYER_URL || 'http://127.0.0.1:4174').trim().replace(/\/+$/, '');
const root = document.querySelector('#online-root');
if (root) mountOnline(root);

function mountOnline(root) {
  const style = document.createElement('style');
  style.textContent = `
    .wf-online { position:relative; color:inherit; font:.9rem system-ui; }
    .wf-online summary { cursor:pointer; font-weight:700; list-style:none; background:#161C20; border:1px solid rgba(86,214,232,.35); border-radius:4px; padding:.45rem .8rem; white-space:nowrap; }
    .wf-online summary::-webkit-details-marker { display:none; }
    .wf-online summary:hover { border-color:#B8F146; }
    .wf-online-panel { position:absolute; top:calc(100% + 8px); right:0; z-index:100; width:min(22rem, calc(100vw - 2rem)); max-height:calc(100vh - 5rem); overflow-y:auto; color:inherit; background:#151a1c; border:1px solid rgba(86,214,232,.45); border-radius:6px; padding:.85rem 1rem; box-shadow:0 12px 32px rgba(0,0,0,.55); }
    .wf-online form, .wf-online .wf-actions { display:flex; flex-wrap:wrap; gap:.45rem; margin:.6rem 0; align-items:center; }
    .wf-online input, .wf-online select, .wf-online button { color:inherit; background:#171d20; border:1px solid var(--line,#344043); border-radius:4px; padding:.35rem .55rem; font:inherit; max-width:100%; }
    .wf-online button { cursor:pointer; }
    .wf-online button:disabled { opacity:.5; cursor:default; }
    .wf-online [hidden] { display:none !important; }
    .wf-online a { color:var(--lime,#c4f35c); }
    .wf-online p, .wf-online ul { margin:.55rem 0; }
    #game-root.play:has(> .wf-teammates) { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); column-gap:clamp(6px,2vw,28px); }
    #game-root.play:has(> .wf-teammates) > .play-info { grid-column:1 / -1; }
    #game-root.play:has(> .wf-teammates) > canvas { grid-area:2 / 1; min-width:0; }
    #game-root.play:has(> .wf-teammates) > .lane-controls { grid-area:3 / 1; min-width:0; }
    .wf-teammates { grid-area:2 / 2; min-width:0; position:relative; opacity:.72; }
    .wf-teammates > span, .wf-teammates > select { position:absolute; z-index:1; right:0; top:.45rem; max-width:100%; font:inherit; }
    .wf-teammates > span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .wf-teammates > canvas { width:100%; }
  `;
  document.head.append(style);

  const panel = document.createElement('details');
  panel.className = 'wf-online';
  panel.innerHTML = `
    <summary>Multiplayer &amp; scores</summary>
    <div class="wf-online-panel">
    <form data-lobby>
      <input name="name" aria-label="Player name" maxlength="24" placeholder="Player name">
      <button type="button" data-create>Create lobby</button>
      <input name="code" aria-label="Lobby code" maxlength="6" placeholder="Lobby code" pattern="[0-9A-Fa-f]{6}" required>
      <button>Join</button>
    </form>
    <div data-room hidden>
      <p data-code></p>
      <ul data-players></ul>
      <div class="wf-actions">
        <button type="button" data-invite>Copy invite link</button>
        <button type="button" data-ready>Ready</button>
        <button type="button" data-leave>Leave</button>
      </div>
      <form data-start hidden>
        <select name="track" aria-label="Lobby song" required></select>
        <select name="instrument" aria-label="Lobby instrument"></select>
        <select name="difficulty" aria-label="Lobby difficulty"></select>
        <button type="button" data-refresh-shared>Refresh shared songs</button>
        <button>Start song</button>
      </form>
    </div>
    <p data-status role="status"></p>
    <div data-account></div>
    </div>
  `;
  root.append(panel);
  const highways = createTeammateHighways();
  const find = selector => panel.querySelector(selector);
  const lobbyForm = find('[data-lobby]');
  const startForm = find('[data-start]');
  const codeInput = lobbyForm.elements.namedItem('code');
  const nameInput = lobbyForm.elements.namedItem('name');
  const trackSelect = startForm.elements.namedItem('track');
  const status = find('[data-status]');
  const lobbyOptions = {
    instrument: Object.entries(instruments),
    difficulty: Object.entries(difficulties).map(([id, level]) => [id, level.label]),
  };
  for (const [name, options] of Object.entries(lobbyOptions)) {
    for (const [value, label] of options) startForm.elements.namedItem(name).add(new Option(label, value));
  }
  startForm.elements.namedItem('difficulty').value = 'normal';

  let sharedTracks = [];
  async function refreshSharedTracks() {
    const response = await fetch('/api/library/index', { headers: { 'X-WebFest-Library': '1' } });
    if (!response.ok) throw new Error('Shared music could not be loaded.');
    const index = await response.json();
    const tracks = index.files.filter(file => file.shared && file.status === 'ready')
      .flatMap(file => file.songs.map(song => ({ ...song, fileId: file.id })))
      .sort((a, b) => a.title.localeCompare(b.title));
    const previous = trackSelect.value;
    sharedTracks = tracks;
    trackSelect.replaceChildren(...tracks.map(song => new Option(
      `${song.title}${song.artist ? ` · ${song.artist}` : ''}`, JSON.stringify([song.fileId, song.id]))));
    if (previous && tracks.some(song => JSON.stringify([song.fileId, song.id]) === previous)) trackSelect.value = previous;
    if (!tracks.length) trackSelect.add(new Option(index.refreshing ? 'Scanning shared music…' : 'No shared songs found', ''));
    updateTrackChoices();
  }
  function updateTrackChoices() {
    let track;
    try { const [fileId, songId] = JSON.parse(trackSelect.value); track = sharedTracks.find(item => item.fileId === fileId && item.id === songId); }
    catch { /* No shared song is selected yet. */ }
    const instrumentSelect = startForm.elements.namedItem('instrument');
    const validParts = track ? Object.keys(track.parts).filter(part => instruments[part]) : [];
    instrumentSelect.replaceChildren(...(validParts.length ? validParts : Object.keys(instruments)).map(part => new Option(instruments[part], part)));
    if (!validParts.includes(instrumentSelect.value)) instrumentSelect.value = validParts[0] ?? Object.keys(instruments)[0];
    const difficultySelect = startForm.elements.namedItem('difficulty');
    const levels = track?.parts[instrumentSelect.value] ?? Object.keys(difficulties);
    difficultySelect.replaceChildren(...levels.map(level => new Option(difficulties[level].label, level)));
    if (!levels.includes(difficultySelect.value)) difficultySelect.value = levels.includes('normal') ? 'normal' : levels[0];
  }
  trackSelect.addEventListener('change', updateTrackChoices);
  startForm.elements.namedItem('instrument').addEventListener('change', updateTrackChoices);
  panel.addEventListener('toggle', () => { if (panel.open) refreshSharedTracks().catch(error => { status.textContent = error.message; }); });
  find('[data-refresh-shared]').addEventListener('click', async () => {
    try {
      const response = await fetch('/api/library/refresh', { method: 'POST', headers: { 'X-WebFest-Library': '1' } });
      if (!response.ok) throw new Error('Shared music could not be refreshed.');
      status.textContent = 'Refreshing shared music…';
      setTimeout(() => refreshSharedTracks().then(() => { status.textContent = ''; }).catch(error => { status.textContent = error.message; }), 1500);
    } catch (error) { status.textContent = error.message; }
  });
  refreshSharedTracks().catch(error => { status.textContent = error.message; });

  let account;
  let room;
  let membership;
  let activeRound;
  let lastRound;
  let polling = false;
  let lastPoll = 0;
  let sendingActivity = false;
  let judgments = [];
  let rosterText = '';
  const params = new URLSearchParams(location.search);
  if (params.has('room')) {
    codeInput.value = params.get('room').slice(0, 6).toUpperCase();
    panel.open = true;
  }
  if (params.get('auth') === 'failed') {
    status.textContent = 'Google sign-in did not complete.';
    panel.open = true;
  }

  async function request(action, payload, member = membership) {
    const headers = {};
    const query = member ? `?code=${encodeURIComponent(member.code)}` : '';
    if (member) headers.authorization = `Bearer ${member.token}`;
    if (payload) headers['content-type'] = 'application/json';
    const before = Date.now();
    const response = await fetch(`${MULTIPLAYER_URL}/api/online/${action}${query}`, {
      headers, method: payload ? 'POST' : 'GET', body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.headers.get('content-type')?.startsWith('application/json')) throw new Error('Online play is available on the WebFest online server.');
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
    if (data.serverTime) data.offset = data.serverTime - (before + Date.now()) / 2;
    return data;
  }

  function renderRoom(state) {
    room = state;
    lobbyForm.hidden = Boolean(room);
    find('[data-room]').hidden = !room;
    if (!room) {
      rosterText = '';
      stopHighways();
      return;
    }
    const self = room.players.find(player => player.id === room.self);
    find('[data-code]').textContent = `Lobby ${room.code} · ${room.players.length}/4${room.host ? ' · You’re the host' : ''}`;
    const labels = room.players.map(player => {
      const text = player.result ? player.result.score.toLocaleString() : player.ready ? 'Ready' : 'Waiting';
      return `${player.name}${player.id === room.self ? ' (you)' : ''} · ${text}`;
    });
    const roster = JSON.stringify(labels);
    if (roster !== rosterText) {
      rosterText = roster;
      find('[data-players]').replaceChildren(...labels.map(label => {
        const item = document.createElement('li');
        item.textContent = label;
        return item;
      }));
    }
    find('[data-ready]').textContent = self?.ready ? 'Unready' : 'Ready';
    startForm.hidden = !room.host;
    startForm.querySelector('button').disabled = room.players.some(player => !player.ready);

    const round = room.round;
    if (round?.id === activeRound?.id) highways.update(room.players, room.self);
    if (!round || round.id === lastRound) return;
    lastRound = round.id;
    const startAt = round.startAt - room.offset;
    if (startAt <= Date.now()) return;
    activeRound = round;
    judgments = [];
    highways.start(round, startAt);
    highways.update(room.players, room.self);
    status.textContent = 'Song starting…';
    panel.open = false;
    window.dispatchEvent(new CustomEvent('webfest:start', { detail: { ...round, startAt } }));
  }

  async function poll() {
    if (!membership || polling || (!activeRound && Date.now() - lastPoll < 750)) return;
    lastPoll = Date.now();
    polling = true;
    const member = membership;
    try {
      const state = await request('room', undefined, member);
      if (member === membership) renderRoom(state);
    } catch (error) {
      if (member === membership && error.status === 404) {
        membership = null;
        activeRound = null;
        renderRoom(null);
        status.textContent = error.message;
      }
    } finally {
      polling = false;
    }
  }
  setInterval(poll, 150);

  function stopHighways() {
    judgments = [];
    highways.stop();
  }

  window.addEventListener('webfest:judgment', ({ detail }) => {
    if (activeRound && membership && detail) judgments.push(detail);
  });

  async function sendActivity() {
    if (sendingActivity || !activeRound || !judgments.length || !membership) return;
    sendingActivity = true;
    const roundId = activeRound.id;
    const batch = judgments.splice(0, 32);
    try {
      await request('activity', { roundId, judgments: batch });
    } catch (error) {
      if (!error.status && activeRound?.id === roundId) judgments.unshift(...batch);
    } finally {
      sendingActivity = false;
    }
  }
  setInterval(sendActivity, 100);

  function action(fn) {
    return async event => {
      event.preventDefault();
      status.textContent = '';
      try { await fn(); } catch (error) { status.textContent = error.message; }
    };
  }

  async function enter(operation) {
    const state = await request(operation, { name: nameInput.value, code: codeInput.value.trim() }, null);
    membership = { token: state.token, code: state.code };
    renderRoom(state);
  }
  find('[data-create]').addEventListener('click', action(() => enter('create')));
  lobbyForm.addEventListener('submit', action(() => enter('join')));
  find('[data-ready]').addEventListener('click', action(async () => {
    const ready = room.players.find(player => player.id === room.self)?.ready;
    const self = membership;
    window.dispatchEvent(new Event('webfest:prepare'));
    const state = await request('ready', { ready: !ready }, self);
    if (self === membership) renderRoom(state);
  }));
  startForm.addEventListener('submit', action(async () => {
    const self = membership;
    window.dispatchEvent(new Event('webfest:prepare'));
    const data = Object.fromEntries(new FormData(startForm));
    const [fileId, songId] = JSON.parse(data.track);
    delete data.track;
    const state = await request('start', { ...data, fileId, songId }, self);
    if (self === membership) renderRoom(state);
  }));
  find('[data-leave]').addEventListener('click', action(async () => {
    await request('leave', {});
    membership = null;
    activeRound = null;
    renderRoom(null);
  }));
  find('[data-invite]').addEventListener('click', action(async () => {
    const invite = new URL(location.pathname, location.origin);
    invite.searchParams.set('room', room.code);
    try {
      await navigator.clipboard.writeText(invite.href);
      status.textContent = 'Invite link copied.';
    } catch {
      const field = document.createElement('input');
      field.value = invite.href;
      field.readOnly = true;
      field.setAttribute('aria-label', 'Invite link');
      status.replaceChildren(field);
      field.select();
    }
  }));

  async function refreshAccount() {
    account = await request('account', undefined, null);
    const section = find('[data-account]');
    if (!account.googleEnabled) {
      section.textContent = 'Google sign-in is unavailable on this server.';
      return;
    }
    if (!account.name) {
      const login = document.createElement('a');
      login.href = `${MULTIPLAYER_URL}/auth/google`;
      login.textContent = 'Sign in with Google';
      section.replaceChildren(login);
      return;
    }
    const label = document.createElement('p');
    label.textContent = `Signed in as ${account.name}`;
    const logout = document.createElement('button');
    logout.textContent = 'Sign out';
    logout.addEventListener('click', action(async () => {
      await request('logout', {}, null);
      await refreshAccount();
    }));
    const history = document.createElement('ul');
    for (const score of account.scores) {
      const row = document.createElement('li');
      const title = score.songTitle || score.songId;
      const accuracy = Number.isFinite(score.accuracy) ? ` · ${Math.round(score.accuracy * 100)}% accuracy` : '';
      const streak = Number.isFinite(score.bestStreak) ? ` · ${score.bestStreak} streak` : '';
      row.textContent = `${title} · ${score.instrument} / ${score.difficulty} · ${score.score.toLocaleString()}${accuracy}${streak}`;
      history.append(row);
    }
    section.replaceChildren(label, logout, history);
  }

  window.addEventListener('webfest:result', async event => {
    const result = event.detail;
    if (!result) return;
    const round = activeRound;
    const member = membership;
    const jobs = [];
    if (member && round && ['fileId', 'songId', 'instrument', 'difficulty'].every(key => round[key] === result[key])) {
      activeRound = null;
      stopHighways();
      jobs.push(request('result', { ...result, roundId: round.id }, member).then(state => {
        if (membership === member) renderRoom(state);
      }));
    }
    if (account?.name) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      jobs.push(request('scores', { ...result, id }, null).then(refreshAccount));
    }
    const settled = await Promise.allSettled(jobs);
    const failure = settled.find(job => job.status === 'rejected');
    if (failure) status.textContent = failure.reason.message;
  });
  refreshAccount().catch(error => { status.textContent = error.message; });
}
