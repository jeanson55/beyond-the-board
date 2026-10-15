import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';

const WHITE_ID = '00000000-0000-4000-8000-000000000001';
const BLACK_ID = '00000000-0000-4000-8000-000000000002';

async function startServer(gameClockMs = 30_000, storedFile = null) {
  const dataDirectory = storedFile ? null : await mkdtemp(join(tmpdir(), 'beyond-board-test-'));
  const dataFile = storedFile || join(dataDirectory, 'games.json');
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd:new URL('..', import.meta.url),
    env:{ ...process.env, PORT:'0', GAME_CLOCK_MS:String(gameClockMs), GAME_DATA_FILE:dataFile },
    stdio:['ignore','pipe','pipe'],
  });
  let output = '';
  let port;
  let failStartup;
  const ready = new Promise((resolve, reject) => {
    failStartup = reject;
    const onData = chunk => {
      output += chunk.toString();
      const match = output.match(/listening on (\d+)/);
      if (match && !port) { port = Number(match[1]); resolve(port); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`Game server exited during startup (${code}): ${output}`)));
  });
  const timeout = setTimeout(() => failStartup(new Error(`Timed out starting game server: ${output}`)), 8000);
  try { await ready; }
  finally { clearTimeout(timeout); }
  let stopping;
  const stop = () => stopping ||= new Promise(resolve => {
    if (child.exitCode !== null) { resolve(); return; }
    child.once('exit', resolve);
    child.kill();
    setTimeout(resolve, 2000).unref();
  });
  return {
    port,
    dataFile,
    stop,
    cleanup:async () => { await stop(); if (dataDirectory) await rm(dataDirectory, { recursive:true, force:true }); },
  };
}

function connect(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox = [];
  const waiters = [];
  socket.on('message', raw => {
    const message = JSON.parse(raw.toString());
    const index = waiters.findIndex(waiter => waiter.predicate(message));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    } else inbox.push(message);
  });
  const opened = new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return {
    socket,
    opened,
    send:message => socket.send(JSON.stringify(message)),
    waitFor(predicate, timeoutMs=5000) {
      const index = inbox.findIndex(predicate);
      if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, reject, timer:null };
        waiter.timer = setTimeout(() => {
          const pending = waiters.indexOf(waiter);
          if (pending >= 0) waiters.splice(pending, 1);
          reject(new Error(`Timed out waiting for server message. Inbox: ${JSON.stringify(inbox)}`));
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
    close:() => new Promise(resolve => {
      if (socket.readyState === WebSocket.CLOSED) { resolve(); return; }
      socket.once('close', resolve);
      if (socket.readyState === WebSocket.CONNECTING) socket.once('open', () => socket.close());
      else socket.close();
      setTimeout(resolve, 1000).unref();
    }),
  };
}

test('friend room validates turns and legal moves, then synchronizes full PGN', async t => {
  const server = await startServer();
  t.after(() => server.cleanup());
  const white = connect(server.port);
  const black = connect(server.port);
  t.after(async () => { await Promise.all([white.close(), black.close()]); });
  await Promise.all([white.opened, black.opened]);

  white.send({ type:'create', playerId:WHITE_ID });
  const waiting = await white.waitFor(message => message.type === 'state' && message.status === 'waiting');
  black.send({ type:'join', code:waiting.code, playerId:BLACK_ID });
  const [whiteJoined, blackJoined] = await Promise.all([
    white.waitFor(message => message.type === 'state' && message.status === 'active'),
    black.waitFor(message => message.type === 'state' && message.status === 'active'),
  ]);
  assert.equal(whiteJoined.myColor, 'w');
  assert.equal(blackJoined.myColor, 'b');

  white.send({ type:'move', move:{ from:'e2', to:'e4' } });
  const [whiteAfterE4, blackAfterE4] = await Promise.all([
    white.waitFor(message => message.type === 'state' && message.pgn.includes('e4')),
    black.waitFor(message => message.type === 'state' && message.pgn.includes('e4')),
  ]);
  assert.equal(whiteAfterE4.fen, blackAfterE4.fen);
  assert.equal(whiteAfterE4.turn, 'b');

  white.send({ type:'move', move:{ from:'e7', to:'e5' } });
  assert.match((await white.waitFor(message => message.type === 'error')).message, /other player/i);
  black.send({ type:'move', move:{ from:'e7', to:'e4' } });
  assert.match((await black.waitFor(message => message.type === 'error')).message, /not legal/i);

  black.send({ type:'move', move:{ from:'e7', to:'e5' } });
  const [whiteAfterE5, blackAfterE5] = await Promise.all([
    white.waitFor(message => message.type === 'state' && message.pgn.includes('e4 e5')),
    black.waitFor(message => message.type === 'state' && message.pgn.includes('e4 e5')),
  ]);
  assert.equal(whiteAfterE5.fen, blackAfterE5.fen);
  assert.equal(whiteAfterE5.turn, 'w');
  assert.equal((whiteAfterE5.pgn.match(/e4|e5/g) || []).length, 2);
});

test('a disconnected player pauses the clock and can rejoin the same room', async t => {
  const server = await startServer();
  t.after(() => server.cleanup());
  const white = connect(server.port);
  let black = connect(server.port);
  t.after(async () => { await Promise.all([white.close(), black.close()]); });
  await Promise.all([white.opened, black.opened]);
  white.send({ type:'create', playerId:WHITE_ID });
  const room = await white.waitFor(message => message.type === 'state' && message.status === 'waiting');
  black.send({ type:'join', code:room.code, playerId:BLACK_ID });
  await Promise.all([
    white.waitFor(message => message.type === 'state' && message.status === 'active'),
    black.waitFor(message => message.type === 'state' && message.status === 'active'),
  ]);

  await black.close();
  const paused = await white.waitFor(message => message.type === 'state' && message.status === 'paused');
  await delay(1100);
  const pausedAgain = await white.waitFor(message => message.type === 'state' && message.status === 'paused');
  assert.deepEqual(pausedAgain.clocks, paused.clocks);

  black = connect(server.port);
  t.after(() => black.close());
  await black.opened;
  black.send({ type:'join', code:room.code, playerId:BLACK_ID });
  const resumed = await black.waitFor(message => message.type === 'state' && message.status === 'active');
  assert.equal(resumed.code, room.code);
  assert.equal(resumed.players, 2);
});

test('server ends a game when the active clock expires', async t => {
  const server = await startServer(100);
  t.after(() => server.cleanup());
  const white = connect(server.port);
  const black = connect(server.port);
  t.after(async () => { await Promise.all([white.close(), black.close()]); });
  await Promise.all([white.opened, black.opened]);
  white.send({ type:'create', playerId:WHITE_ID });
  const room = await white.waitFor(message => message.type === 'state' && message.status === 'waiting');
  black.send({ type:'join', code:room.code, playerId:BLACK_ID });
  const finished = await white.waitFor(message => message.type === 'state' && message.status === 'finished', 3000);
  assert.match(finished.outcome, /wins on time/i);
  assert.equal(finished.clocks.w, 0);
});

test('player identities recover paused games after restart and finished games remain reviewable', async t => {
  const firstServer = await startServer();
  t.after(() => firstServer.cleanup());
  let white = connect(firstServer.port);
  let black = connect(firstServer.port);
  t.after(async () => { await Promise.all([white.close(), black.close()]); });
  await Promise.all([white.opened, black.opened]);
  white.send({ type:'create', playerId:WHITE_ID });
  const room = await white.waitFor(message => message.type === 'state' && message.status === 'waiting');
  black.send({ type:'join', code:room.code, playerId:BLACK_ID });
  await Promise.all([
    white.waitFor(message => message.type === 'state' && message.status === 'active'),
    black.waitFor(message => message.type === 'state' && message.status === 'active'),
  ]);
  white.send({ type:'move', move:{ from:'e2', to:'e4' } });
  await white.waitFor(message => message.type === 'state' && message.pgn.includes('e4'));
  const savedGames = await fetch(`http://127.0.0.1:${firstServer.port}/api/games?playerId=${WHITE_ID}`).then(response=>response.json());
  assert.equal(savedGames.games[0].code, room.code);
  assert.match(savedGames.games[0].pgn, /e4/);

  await Promise.all([white.close(), black.close()]);
  await firstServer.stop();
  const restoredServer = await startServer(30_000, firstServer.dataFile);
  t.after(() => restoredServer.stop());
  const restoredGames = await fetch(`http://127.0.0.1:${restoredServer.port}/api/games?playerId=${WHITE_ID}`).then(response=>response.json());
  assert.equal(restoredGames.games[0].status, 'paused');
  assert.match(restoredGames.games[0].pgn, /e4/);
  await delay(1100);
  const stillPaused = await fetch(`http://127.0.0.1:${restoredServer.port}/api/games?playerId=${WHITE_ID}`).then(response=>response.json());
  assert.deepEqual(stillPaused.games[0].clocks, restoredGames.games[0].clocks);

  white = connect(restoredServer.port);
  black = connect(restoredServer.port);
  await Promise.all([white.opened, black.opened]);
  white.send({ type:'join', code:room.code, playerId:WHITE_ID });
  await white.waitFor(message => message.type === 'state' && message.status === 'paused');
  black.send({ type:'join', code:room.code, playerId:BLACK_ID });
  const [whiteResumed, blackResumed] = await Promise.all([
    white.waitFor(message => message.type === 'state' && message.status === 'active'),
    black.waitFor(message => message.type === 'state' && message.status === 'active'),
  ]);
  assert.match(whiteResumed.pgn, /e4/);
  assert.equal(whiteResumed.fen, blackResumed.fen);

  black.send({ type:'resign' });
  await white.waitFor(message => message.type === 'state' && message.status === 'finished');
  const finishedGames = await fetch(`http://127.0.0.1:${restoredServer.port}/api/games?playerId=${WHITE_ID}`).then(response=>response.json());
  assert.equal(finishedGames.games[0].status, 'finished');
  assert.match(finishedGames.games[0].pgn, /e4/);
});
