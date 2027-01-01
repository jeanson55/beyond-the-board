import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';
import { WebSocket, WebSocketServer } from 'ws';
import { readStoredGames, writeStoredGames } from './storage.js';
import { clubDatabaseHealth, handleClubRequest, initializeClubDatabase, readOnlineGames, writeOnlineGames } from './club.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const port = Number(process.env.PORT || 3001);
const gameClockMs = Math.max(100, Number(process.env.GAME_CLOCK_MS || 5 * 60 * 1000));
const TIME_CONTROLS = {
  'blitz-3-2':{ label:'3 + 2 · Blitz', initialMs:180000, incrementMs:2000 },
  'blitz-5-0':{ label:'5 + 0 · Blitz', initialMs:300000, incrementMs:0 },
  'rapid-10-0':{ label:'10 + 0 · Rapid', initialMs:600000, incrementMs:0 },
  'rapid-15-10':{ label:'15 + 10 · Rapid', initialMs:900000, incrementMs:10000 },
};
const defaultTimeControl = { label:`${Math.round(gameClockMs/60000)} + 0 · Custom`, initialMs:gameClockMs, incrementMs:0 };
const dataFile = resolve(process.env.GAME_DATA_FILE || resolve(root, 'data', 'games.json'));
const sessions = new Map();
let sessionSaveQueue = Promise.resolve();
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.wasm':'application/wasm', '.png':'image/png', '.ico':'image/x-icon', '.webmanifest':'application/manifest+json; charset=utf-8' };

const httpServer = createServer(async (request, response) => {
  const pathname = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`).pathname;
  const origin = request.headers.origin;
  if (origin) {
    try {
      const originUrl=new URL(origin);
      const hostUrl=new URL(`http://${request.headers.host || 'localhost'}`);
      if (originUrl.host===hostUrl.host||process.env.NODE_ENV!=='production'&&originUrl.hostname===hostUrl.hostname) {
        response.setHeader('access-control-allow-origin', origin);
        response.setHeader('access-control-allow-credentials','true');
        response.setHeader('vary', 'Origin');
      }
    } catch { /* The regular request handler returns a bad request for invalid hosts. */ }
  }
  if (request.method === 'OPTIONS' && pathname.startsWith('/api/')) {
    response.writeHead(204, { 'access-control-allow-methods':'GET, POST, PUT, OPTIONS', 'access-control-allow-headers':'content-type', 'access-control-allow-credentials':'true' });
    response.end();
    return;
  }
  if (await handleClubRequest(request,response)) return;
  if (pathname.startsWith('/api/chesscom/') && request.method === 'GET') {
    const username=pathname.slice('/api/chesscom/'.length).trim().toLowerCase();
    const send=(status,body)=>{response.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});response.end(JSON.stringify(body));};
    if(!/^[a-z0-9_-]{3,25}$/.test(username)){send(400,{error:'Enter a valid Chess.com username.'});return;}
    try{
      const headers={'User-Agent':'BeyondTheBoard/1.0 (UMaT Chess Club game review)','Accept':'application/json'};
      const getJson=async url=>{const result=await fetch(url,{headers,signal:AbortSignal.timeout(10000)});if(!result.ok)throw Object.assign(new Error(result.status===404?'Chess.com account was not found.':`Chess.com returned ${result.status}.`),{status:result.status});return result.json();};
      const profile=await getJson(`https://api.chess.com/pub/player/${encodeURIComponent(username)}`);
      const stats=await getJson(`https://api.chess.com/pub/player/${encodeURIComponent(username)}/stats`);
      const archiveIndex=await getJson(`https://api.chess.com/pub/player/${encodeURIComponent(username)}/games/archives`);
      const archives=(archiveIndex.archives||[]).slice(-3).reverse();
      const monthData=[];
      for(const archive of archives)monthData.push(await getJson(archive));
      const games=monthData.flatMap(month=>month.games||[]).filter(game=>typeof game.pgn==='string'&&game.pgn.trim()).slice(-20).reverse().map(game=>({
        pgn:game.pgn,
        url:game.url||'',
        endTime:game.end_time||null,
        timeControl:game.time_control||'',
        timeClass:game.time_class||'',
        white:game.white?.username||'',
        black:game.black?.username||'',
        result:game.white?.result==='win'?'White win':game.black?.result==='win'?'Black win':game.white?.result||'Draw',
      }));
      send(200,{username:profile.username||username,avatar:profile.avatar||'',url:profile.url||`https://www.chess.com/member/${username}`,stats:{rapid:stats.chess_rapid?.last?.rating||null,blitz:stats.chess_blitz?.last?.rating||null,bullet:stats.chess_bullet?.last?.rating||null},games});
    }catch(error){send(error.status===404?404:502,{error:error.message||'Could not load this Chess.com account. Please retry shortly.'});}
    return;
  }
  if (pathname === '/health') {
    const clubDatabase=await clubDatabaseHealth();
    const healthy=process.env.NODE_ENV==='production'?clubDatabase.configured&&clubDatabase.ready:!clubDatabase.configured||clubDatabase.ready;
    response.writeHead(healthy?200:503, { 'content-type':'application/json; charset=utf-8' });
    response.end(JSON.stringify({ ok:healthy, sessions:sessions.size, clubDatabase }));
    return;
  }
  if (pathname === '/api/games' && request.method === 'GET') {
    const playerId = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`).searchParams.get('playerId') || '';
    if (!/^[a-f0-9-]{36}$/i.test(playerId)) {
      response.writeHead(400, { 'content-type':'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error:'A valid player identity is required.' }));
      return;
    }
    const games = [...sessions.values()]
      .filter(session => session.playerIds.w === playerId || session.playerIds.b === playerId)
      .map(session => ({
        code:session.code,
        color:session.playerIds.w === playerId ? 'w' : 'b',
        status:session.status,
        pgn:session.game.pgn(),
        fen:session.game.fen(),
        outcome:session.outcome,
        clocks:clockValues(session),
        updatedAt:session.updatedAt,
      }))
      .sort((a,b) => b.updatedAt - a.updatedAt);
    response.writeHead(200, { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' });
    response.end(JSON.stringify({ games }));
    return;
  }
  if (!existsSync(resolve(dist, 'index.html'))) {
    response.writeHead(404, { 'content-type':'text/plain; charset=utf-8' });
    response.end('Run npm run build before starting the production server.');
    return;
  }
  let file;
  try { file = resolve(dist, `.${decodeURIComponent(pathname)}`); }
  catch { response.writeHead(400).end('Bad path'); return; }
  if (file !== dist && !file.startsWith(`${dist}${sep}`)) { response.writeHead(403).end('Forbidden'); return; }
  if (!existsSync(file) || !statSync(file).isFile()) file = resolve(dist, 'index.html');
  response.writeHead(200, { 'content-type':MIME[extname(file)] || 'application/octet-stream', 'cache-control':'no-cache' });
  createReadStream(file).pipe(response);
});

const webSocketServer = new WebSocketServer({ noServer:true, maxPayload:4096 });

httpServer.on('upgrade', (request, socket, head) => {
  const pathname = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`).pathname;
  const origin = request.headers.origin;
  if (pathname !== '/ws') { socket.destroy(); return; }
  if (origin) {
    try {
      const originUrl = new URL(origin);
      const requestHost = new URL(`http://${request.headers.host}`).hostname;
      if (originUrl.hostname !== requestHost) { socket.destroy(); return; }
    } catch { socket.destroy(); return; }
  }
  webSocketServer.handleUpgrade(request, socket, head, (client) => webSocketServer.emit('connection', client, request));
});

function connectedPlayers(session) {
  return Number(session.players.w?.readyState === WebSocket.OPEN) + Number(session.players.b?.readyState === WebSocket.OPEN);
}

function clockValues(session) {
  const clocks = { ...session.clocks };
  if (session.status === 'active' && session.turnStartedAt !== null) {
    const color = session.game.turn();
    clocks[color] = Math.max(0, clocks[color] - (Date.now() - session.turnStartedAt));
  }
  return clocks;
}

function saveSessions() {
  const games = [...sessions.values()].map(session => ({
    code:session.code,
    fen:session.game.fen(),
    pgn:session.game.pgn(),
    playerIds:session.playerIds,
    status:session.status,
    clocks:clockValues(session),
    timeControl:session.timeControl,
    outcome:session.outcome,
    createdAt:session.createdAt,
    updatedAt:session.updatedAt,
  }));
  sessionSaveQueue = sessionSaveQueue.catch(() => {}).then(() => process.env.DATABASE_URL
    ? writeOnlineGames(games)
    : writeStoredGames(dataFile, games));
  sessionSaveQueue.catch(error => console.error(`Could not save online games: ${error.message}`));
  return sessionSaveQueue;
}

async function restoreSessions() {
  const records = process.env.DATABASE_URL ? await readOnlineGames() : readStoredGames(dataFile);
  for (const record of records) {
    if (!record || !/^[A-F0-9]{8}$/.test(record.code || '') || !record.playerIds || !record.clocks) continue;
    let game;
    try {
      game = new Chess();
      if (record.pgn) game.loadPgn(record.pgn);
      if (!record.pgn || game.fen() !== record.fen) game = new Chess(record.fen);
    } catch { continue; }
    const status = record.status === 'finished' ? 'finished'
      : record.status === 'waiting' ? 'waiting' : 'paused';
    sessions.set(record.code, {
      code:record.code,
      game,
      players:{ w:null, b:null },
      playerIds:{ w:record.playerIds.w || null, b:record.playerIds.b || null },
      status,
      clocks:{ w:Number(record.clocks.w) || 0, b:Number(record.clocks.b) || 0 },
      timeControl:record.timeControl&&Number.isFinite(record.timeControl.initialMs)
        ? { label:String(record.timeControl.label||'Saved time control'), initialMs:Number(record.timeControl.initialMs), incrementMs:Math.max(0,Number(record.timeControl.incrementMs)||0) }
        : { ...defaultTimeControl, initialMs:Math.max(0,Number(record.clocks.w)||gameClockMs) },
      turnStartedAt:null,
      outcome:typeof record.outcome === 'string' ? record.outcome : '',
      createdAt:Number(record.createdAt) || Date.now(),
      updatedAt:Number(record.updatedAt) || Date.now(),
    });
  }
  if (sessions.size) console.log(`Restored ${sessions.size} saved online game(s) from ${dataFile}; unfinished games are paused.`);
}

function stateFor(session, color) {
  return {
    type:'state', code:session.code, myColor:color, status:session.status,
    fen:session.game.fen(), pgn:session.game.pgn(), turn:session.game.turn(),
    clocks:clockValues(session), players:connectedPlayers(session), outcome:session.outcome,
    timeControl:session.timeControl,
  };
}

function sendState(session) {
  for (const color of ['w','b']) {
    const player = session.players[color];
    if (player?.readyState === WebSocket.OPEN) player.send(JSON.stringify(stateFor(session, color)));
  }
}

function sendError(client, message) {
  if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type:'error', message }));
}

function finish(session, outcome) {
  session.status = 'finished';
  session.outcome = outcome;
  session.turnStartedAt = null;
}

function makeRoomCode() {
  let code;
  do { code = randomBytes(4).toString('hex').toUpperCase(); } while (sessions.has(code));
  return code;
}

function isPlayerId(value) { return typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value); }

function attachPlayer(client, session, color) {
  session.players[color] = client;
  client.sessionCode = session.code;
  client.color = color;
  session.updatedAt = Date.now();
  if (session.players.w && session.players.b && session.status !== 'finished') {
    session.status = 'active';
    session.turnStartedAt = Date.now();
  }
  sendState(session);
  saveSessions();
}

function handleMove(client, session, data) {
  if (session.status !== 'active') { sendError(client, 'Both players must be connected before a move.'); return; }
  const turn = session.game.turn();
  if (client.color !== turn) { sendError(client, 'It is the other player’s turn.'); return; }
  if (!data.move || typeof data.move.from !== 'string' || typeof data.move.to !== 'string') {
    sendError(client, 'Move must include a source and destination square.'); return;
  }
  const now = Date.now();
  const remaining = session.clocks[turn] - (now - session.turnStartedAt);
  if (remaining <= 0) {
    session.clocks[turn] = 0;
    finish(session, `${turn === 'w' ? 'Black' : 'White'} wins on time.`);
    sendState(session);
    return;
  }
  let move;
  try {
    move = session.game.move({ from:data.move.from, to:data.move.to, promotion:data.move.promotion || 'q' });
  } catch { sendError(client, 'That move is not legal in the current position.'); return; }
  session.clocks[turn] = remaining + session.timeControl.incrementMs;
  session.updatedAt = now;
  session.turnStartedAt = now;
  if (session.game.isCheckmate()) finish(session, `${turn === 'w' ? 'White' : 'Black'} wins by checkmate.`);
  else if (session.game.isDraw()) finish(session, 'Draw.');
  sendState(session);
  saveSessions();
}

restoreSessions();

webSocketServer.on('connection', (client) => {
  client.sessionCode = null;
  client.color = null;
  client.playerId = null;
  client.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw.toString()); }
    catch { sendError(client, 'Message must be valid JSON.'); return; }
    if (!data || typeof data.type !== 'string') { sendError(client, 'Message type is required.'); return; }

    if (data.type === 'create') {
      if (client.sessionCode) { sendError(client, 'Leave the current room before creating another.'); return; }
      if (!isPlayerId(data.playerId)) { sendError(client, 'A valid player identity is required.'); return; }
      const timeControl=TIME_CONTROLS[data.timeControl]||defaultTimeControl;
      const code = makeRoomCode();
      const session = {
        code, game:new Chess(), players:{ w:null, b:null }, playerIds:{ w:data.playerId, b:null }, status:'waiting',
        clocks:{ w:timeControl.initialMs, b:timeControl.initialMs }, timeControl, turnStartedAt:null,
        outcome:'', createdAt:Date.now(), updatedAt:Date.now(),
      };
      sessions.set(code, session);
      client.playerId = data.playerId;
      attachPlayer(client, session, 'w');
      return;
    }

    if (data.type === 'join') {
      if (client.sessionCode) { sendError(client, 'Leave the current room before joining another.'); return; }
      if (!isPlayerId(data.playerId)) { sendError(client, 'A valid player identity is required.'); return; }
      const code = typeof data.code === 'string' ? data.code.trim().toUpperCase() : '';
      const session = sessions.get(code);
      if (!session) { sendError(client, 'Room code not found. Check it and try again.'); return; }
      if (session.status === 'finished') { sendError(client, 'That game has finished.'); return; }
      const existingColor = session.playerIds.w === data.playerId ? 'w' : session.playerIds.b === data.playerId ? 'b' : null;
      if (existingColor && session.players[existingColor]?.readyState === WebSocket.OPEN) {
        sendError(client, 'This player identity is already connected to that game.'); return;
      }
      const color = existingColor || (!session.playerIds.w ? 'w' : !session.playerIds.b ? 'b' : null);
      if (!color) { sendError(client, 'Both seats in that room are taken.'); return; }
      session.playerIds[color] = data.playerId;
      client.playerId = data.playerId;
      attachPlayer(client, session, color);
      return;
    }

    const session = sessions.get(client.sessionCode);
    if (!session || session.players[client.color] !== client) { sendError(client, 'Join a room before sending game actions.'); return; }
    if (data.type === 'move') { handleMove(client, session, data); return; }
    if (data.type === 'resign') {
      if (session.status !== 'active') { sendError(client, 'The game is not active.'); return; }
      finish(session, `${client.color === 'w' ? 'Black' : 'White'} wins by resignation.`);
      session.updatedAt = Date.now();
      sendState(session);
      saveSessions();
      return;
    }
    if (data.type === 'leave') { client.close(1000, 'Player left the room'); return; }
    sendError(client, 'Unknown game action.');
  });

  client.on('close', () => {
    const session = sessions.get(client.sessionCode);
    if (!session || session.players[client.color] !== client) return;
    session.players[client.color] = null;
    if (session.status === 'active') {
      session.status = 'paused';
      session.turnStartedAt = null;
    }
    session.updatedAt = Date.now();
    sendState(session);
    saveSessions();
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, session] of sessions) {
    if (session.status === 'active') {
      const turn = session.game.turn();
      if (session.clocks[turn] - (now - session.turnStartedAt) <= 0) {
        session.clocks[turn] = 0;
        finish(session, `${turn === 'w' ? 'Black' : 'White'} wins on time.`);
      }
      sendState(session);
    } else if (session.status === 'paused') {
      sendState(session);
    }
    if (session.status !== 'finished' && connectedPlayers(session) === 0 && now - session.createdAt > 30*24*60*60*1000) sessions.delete(code);
  }
  if (now - lastPeriodicSaveAt >= 10_000) {
    lastPeriodicSaveAt = now;
    saveSessions();
  }
}, 1000).unref();

let lastPeriodicSaveAt = Date.now();

initializeClubDatabase().then(async()=>{
  await restoreSessions();
  console.log(process.env.DATABASE_URL?'Club database ready.':'Club database not configured; club accounts are disabled.');
  httpServer.listen(port,'0.0.0.0',()=>console.log(`Beyond the Board game server listening on ${httpServer.address().port}`));
}).catch(error=>{
  console.error(`Club database unavailable: ${error.message}`);
  process.exitCode = 1;
});
