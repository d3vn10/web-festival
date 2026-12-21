import { stageAssets } from './stage-assets.mjs';
import { createMusicLibrary } from './music-library-server.mjs';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { instruments, difficulties } from './src/music.js';

const port = Number(process.env.PORT || process.env.WEBFEST_PORT) || 4174;
const host = process.env.HOST || process.env.WEBFEST_BIND || '0.0.0.0';
const origin = new URL(process.env.WEBFEST_ORIGIN || `http://localhost:${port}`).origin;
const clientId = process.env.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
const googleEnabled = Boolean(clientId && clientSecret);
const callback = `${origin}/auth/google/callback`;
const db = new DatabaseSync(process.env.WEBFEST_DATABASE || join(homedir(), '.webfest-scores.sqlite'));
db.exec(`CREATE TABLE IF NOT EXISTS scores (
  subject TEXT NOT NULL, id TEXT NOT NULL, played INTEGER NOT NULL, result TEXT NOT NULL,
  PRIMARY KEY (subject, id)
);`);

const rooms = new Map();
const sessions = new Map();
const choices = {
  instrument: Object.keys(instruments),
  difficulty: Object.keys(difficulties),
};
const id = () => randomBytes(24).toString('hex');
const timestamp = () => Date.now();
const ttl = 2 * 60 * 60 * 1000;

const configuredOrigins = [
  origin,
  ...(process.env.ALLOWED_ORIGINS || '').split(','),
  ...(process.env.GAME_URL || '').split(','),
].map(value => value.trim().replace(/\/+$/, '')).filter(Boolean);
const hasExplicitAllowedOrigins = Boolean((process.env.ALLOWED_ORIGINS || '').trim());

function isAllowedOrigin(reqOrigin) {
  if (!reqOrigin) return true;
  const normalized = reqOrigin.trim().replace(/\/+$/, '');
  if (configuredOrigins.includes(normalized)) return true;
  try {
    const { hostname } = new URL(normalized);
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.endsWith('.workers.dev') ||
      hostname.endsWith('.pages.dev')
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return !hasExplicitAllowedOrigins;
}

function corsHeaders(req) {
  const reqOrigin = req?.headers?.origin;
  const allowOrigin = reqOrigin && isAllowedOrigin(reqOrigin) ? reqOrigin : '*';
  return {
    'access-control-allow-origin': allowOrigin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization, x-webfest-library',
    ...(allowOrigin !== '*' ? { vary: 'Origin' } : {}),
  };
}

function send(res, status, payload, req) {
  res.writeHead(status, { ...corsHeaders(req), 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function redirect(res, location) {
  res.writeHead(303, { location, 'cache-control': 'no-store' });
  res.end();
}

function setCookie(res, name, value, age) {
  const secure = origin.startsWith('https:') ? '; Secure' : '';
  res.appendHeader('Set-Cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`);
}

function cookie(req, name) {
  return req.headers.cookie?.split('; ').find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
}

async function json(req) {
  if (req.headers['content-type'] !== 'application/json') throw new Error('Expected JSON');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw new Error('Request too large');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected an object');
  return data;
}

function selection(data) {
  const selection = {};
  for (const [key, values] of Object.entries(choices)) {
    if (!values.includes(data[key])) throw new Error(`Invalid ${key}`);
    selection[key] = data[key];
  }
  return selection;
}

function resultData(data) {
  const result = { ...selection(data) };
  if (typeof data.fileId !== 'string' || !/^[a-f0-9]{64}$/.test(data.fileId) ||
      typeof data.songId !== 'string' || !data.songId || data.songId.length > 160) throw new Error('Invalid shared song');
  result.fileId = data.fileId;
  result.songId = data.songId;
  if (typeof data.songTitle === 'string') result.songTitle = data.songTitle.slice(0, 240);
  if (!Number.isSafeInteger(data.score) || data.score < 0) throw new Error('Invalid score');
  result.score = data.score;
  for (const key of ['accuracy', 'hits', 'totalNotes', 'bestStreak', 'perfect']) {
    if (Number.isFinite(data[key]) && data[key] >= 0) result[key] = data[key];
  }
  return result;
}

function snapshot(room, player) {
  return {
    code: room.code, host: player === room.host, self: player.id,
    round: room.roundMembers?.has(player.id) ? room.round : null,
    players: [...room.players.values()].map(({ id, name, ready, result, judgments }) => ({
      id, name, ready, result, judgments: [...judgments.values()],
    })),
    serverTime: timestamp(),
  };
}

async function auth(req, res, url) {
  if (!googleEnabled) return send(res, 503, { error: 'Google sign-in is not configured.' });
  if (url.pathname === '/auth/google') {
    const state = id();
    setCookie(res, 'webfest_state', state, 600);
    const params = new URLSearchParams({ client_id: clientId, redirect_uri: callback, response_type: 'code', scope: 'openid profile', state });
    return redirect(res, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  }
  const state = url.searchParams.get('state') || '';
  const expected = cookie(req, 'webfest_state') || '';
  setCookie(res, 'webfest_state', '', 0);
  if (!/^[a-f0-9]{48}$/.test(state) || !/^[a-f0-9]{48}$/.test(expected) || !timingSafeEqual(Buffer.from(state), Buffer.from(expected))) {
    return redirect(res, '/?auth=failed');
  }
  const code = url.searchParams.get('code');
  if (!code) return redirect(res, '/?auth=failed');
  try {
    const token = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: callback, grant_type: 'authorization_code' }),
    });
    if (!token.ok) throw new Error('Google token exchange failed');
    const { access_token: accessToken } = await token.json();
    const profile = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10000),
    });
    if (!profile.ok) throw new Error('Google profile request failed');
    const { sub, name } = await profile.json();
    if (typeof sub !== 'string' || !sub) throw new Error('Google profile missing subject');
    const key = id();
    sessions.delete(cookie(req, 'webfest_session'));
    sessions.set(key, { sub, name: name || 'Google player', expires: timestamp() + ttl });
    setCookie(res, 'webfest_session', key, ttl / 1000);
    return redirect(res, '/');
  } catch {
    return redirect(res, '/?auth=failed');
  }
}

async function api(req, res, url) {
  const { pathname } = url;
  const sessionKey = cookie(req, 'webfest_session');
  const session = sessions.get(sessionKey);
  const account = session?.expires > timestamp() ? session : null;
  if (req.method === 'GET' && pathname === '/api/online/ping') {
    res.writeHead(200, {
      ...corsHeaders(req),
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify({ ok: true, port }));
    return;
  }
  if (req.method === 'GET' && pathname === '/api/online/account') {
    const scores = account ? db.prepare('SELECT played, result FROM scores WHERE subject = ? ORDER BY played DESC LIMIT 20').all(account.sub) : [];
    return send(res, 200, { googleEnabled, name: account?.name, scores: scores.map(row => ({ played: row.played, ...JSON.parse(row.result) })) }, req);
  }
  if (req.method === 'POST' && req.headers.origin && !isAllowedOrigin(req.headers.origin)) {
    return send(res, 403, { error: 'Origin does not match the configured game URL.' }, req);
  }
  if (req.method === 'POST' && pathname === '/api/online/logout') {
    sessions.delete(sessionKey);
    setCookie(res, 'webfest_session', '', 0);
    return send(res, 200, {});
  }
  if (req.method === 'POST' && pathname === '/api/online/scores') {
    if (!account) return send(res, 401, { error: 'Sign in to save scores.' });
    const data = await json(req);
    if (!/^[a-f0-9]{32}$/.test(data.id)) throw new Error('Invalid score ID');
    const result = resultData(data);
    db.prepare('INSERT OR IGNORE INTO scores VALUES (?, ?, ?, ?)').run(account.sub, data.id, timestamp(), JSON.stringify(result));
    return send(res, 200, {});
  }

  if (req.method === 'POST' && ['/api/online/create', '/api/online/join'].includes(pathname)) {
    const data = await json(req);
    const name = String(data.name || account?.name || 'Guest').trim().slice(0, 24) || 'Guest';
    const token = id();
    const player = { id: id(), name, ready: false, result: null, judgments: new Map() };
    let room;
    if (pathname.endsWith('/create')) {
      if (rooms.size >= 500) return send(res, 503, { error: 'Lobby capacity reached.' });
      let code;
      do { code = randomBytes(3).toString('hex').toUpperCase(); } while (rooms.has(code));
      room = { code, host: player, players: new Map(), round: null, expires: timestamp() + ttl };
      rooms.set(code, room);
    } else {
      room = rooms.get(String(data.code).toUpperCase());
      if (!room || room.expires <= timestamp()) return send(res, 404, { error: 'Lobby not found.' });
      if (room.players.size >= 4 || (room.round && timestamp() < room.round.startAt + 120000 && [...room.players.values()].some(member => !member.result))) {
        return send(res, 409, { error: 'The lobby is full or playing a song.' });
      }
    }
    room.players.set(token, player);
    return send(res, 200, { token, ...snapshot(room, player) });
  }

  const room = rooms.get(url.searchParams.get('code'));
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  const player = room?.players.get(token);
  if (!player || room.expires <= timestamp()) return send(res, 404, { error: 'Lobby session ended.' });
  if (req.method === 'GET' && pathname === '/api/online/room') return send(res, 200, snapshot(room, player));
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' });
  const data = await json(req);
  if (pathname === '/api/online/ready') {
    player.ready = data.ready === true;
  } else if (pathname === '/api/online/start') {
    if (room.host !== player) return send(res, 403, { error: 'Only the host can start a song.' });
    if (![...room.players.values()].every(member => member.ready)) return send(res, 409, { error: 'Every player must be ready.' });
    if (room.round && [...room.players.values()].some(member => !member.result) && timestamp() < room.round.startAt + 120000) {
      return send(res, 409, { error: 'The current song is still in progress.' });
    }
    const { fileId, songId, ...selected } = data;
    const chart = await musicLibrary.loadSharedChart(fileId, songId, selected.instrument, selected.difficulty);
    room.round = { id: id(), ...selection(selected), fileId, songId, songTitle: chart.title, startAt: timestamp() + 15000 };
    room.noteCount = chart.notes.length;
    room.roundMembers = new Set([...room.players.values()].map(member => member.id));
    for (const member of room.players.values()) {
      member.ready = false;
      member.result = null;
      member.judgments.clear();
    }
  } else if (pathname === '/api/online/activity') {
    if (!room.round || !room.roundMembers.has(player.id) || room.round.id !== data.roundId ||
        room.round.startAt > timestamp() + 1000 || timestamp() > room.round.startAt + 120000 || player.result) {
      return send(res, 409, { error: 'This activity is for an inactive round.' });
    }
    if (!Array.isArray(data.judgments) || data.judgments.length > 32 || data.judgments.some(entry =>
      !entry || !Number.isInteger(entry.noteIndex) || entry.noteIndex < 0 || entry.noteIndex >= room.noteCount ||
      !['hit', 'miss'].includes(entry.state))) {
      return send(res, 400, { error: 'Invalid note judgments.' });
    }
    for (const { noteIndex, state } of data.judgments) {
      if (!player.judgments.has(noteIndex)) player.judgments.set(noteIndex, { noteIndex, state });
    }
    while (player.judgments.size > 40) player.judgments.delete(player.judgments.keys().next().value);
    return send(res, 200, {});
  } else if (pathname === '/api/online/result') {
    if (!room.round || !room.roundMembers.has(player.id) || room.round.id !== data.roundId || room.round.startAt > timestamp()) {
      return send(res, 409, { error: 'This result is for an inactive round.' });
    }
    if (data.fileId !== room.round.fileId || data.songId !== room.round.songId) return send(res, 400, { error: 'The result does not match the shared song.' });
    const result = resultData({ ...data, ...selection(room.round) });
    player.result ??= result;
  } else if (pathname === '/api/online/leave') {
    room.players.delete(token);
    if (!room.players.size) rooms.delete(room.code);
    else if (room.host === player) room.host = room.players.values().next().value;
  } else {
    return send(res, 404, { error: 'Unknown online action.' });
  }
  return send(res, 200, snapshot(room, player));
}

setInterval(() => {
  const now = timestamp();
  for (const [code, room] of rooms) if (room.expires <= now) rooms.delete(code);
  for (const [key, session] of sessions) if (session.expires <= now) sessions.delete(key);
}, 60000).unref();

const assets = new Map([
  ...stageAssets,
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/src/chart-editor.js', ['src/chart-editor.js', 'text/javascript']],
  ['/src/song-package.js', ['src/song-package.js', 'text/javascript']],
  ['/src/game.js', ['src/game.js', 'text/javascript']],
  ['/src/music.js', ['src/music.js', 'text/javascript']],
  ['/src/training.js', ['src/training.js', 'text/javascript']],
  ['/src/training-panel.js', ['src/training-panel.js', 'text/javascript']],
  ['/src/audio-settings.js', ['src/audio-settings.js', 'text/javascript']],
  ['/src/home-view.js', ['src/home-view.js', 'text/javascript']],
  ['/src/game.css', ['src/game.css', 'text/css']],
  ['/online.mjs', ['online.mjs', 'text/javascript']],
  ['/teammate-highways.mjs', ['teammate-highways.mjs', 'text/javascript']],
]);

const musicLibrary = createMusicLibrary();
createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders(req));
      return res.end();
    }
    if (url.pathname.startsWith('/api/library/')) return await musicLibrary(req, res, url);
    if (url.pathname.startsWith('/api/online/')) return await api(req, res, url);
    if (req.method === 'GET' && ['/auth/google', '/auth/google/callback'].includes(url.pathname)) return await auth(req, res, url);
    if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, { error: 'Method not allowed.' });
    const asset = assets.get(url.pathname);
    if (!asset) return send(res, 404, { error: 'Page not found.' });
    const [file, mediaType] = asset;
    const body = await readFile(new URL(file, import.meta.url));
    res.writeHead(200, {
      'content-type': `${mediaType}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    });
    return res.end(req.method === 'HEAD' ? undefined : body);
  } catch (error) {
    if (res.headersSent) return res.destroy();
    send(res, 400, { error: error instanceof SyntaxError ? 'Invalid JSON.' : 'The online request could not be completed.' });
  }
}).listen(port, host, () => console.log(`WebFest online listening on http://${host}:${port} (${origin})`));

