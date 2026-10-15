import { Chess } from 'chess.js';

export function resolvePlayerColor(choice, random = Math.random) {
  if (choice === 'random') return random() < 0.5 ? 'w' : 'b';
  return choice === 'b' ? 'b' : 'w';
}

export function loadOrCreatePlayerId(storage, generateId) {
  try {
    const saved = storage.getItem('beyond-the-board-player-id-v1');
    if (saved && /^[a-f0-9-]{36}$/i.test(saved)) return saved;
  } catch { /* Fall through to a temporary identity if storage is unavailable. */ }
  const id = generateId();
  try { storage.setItem('beyond-the-board-player-id-v1', id); } catch { /* Identity remains usable for this session. */ }
  return id;
}

export function computerColor(playerColor) {
  return playerColor === 'b' ? 'w' : 'b';
}

export function isComputerTurn(turn, playerColor) {
  return turn === computerColor(playerColor);
}

export function orientBoard(rows, playerColor) {
  if (playerColor !== 'b') return rows;
  return rows.slice().reverse().map(row => row.slice().reverse());
}

export function materialTotals(board) {
  const values = { p:1, n:3, b:3, r:5, q:9, k:0 };
  const totals = { w:0, b:0 };
  for (const row of board) {
    for (const piece of row) {
      if (piece) totals[piece.color] += values[piece.type] || 0;
    }
  }
  return { white:totals.w, black:totals.b, difference:totals.w - totals.b };
}
// Keep replayable history when copying a live game; use FEN for imported positions.
export function cloneGameWithHistory(source) {
  const pgn = source.pgn();
  if (pgn) {
    try {
      const clone = new Chess();
      clone.loadPgn(pgn);
      if (clone.fen() === source.fen()) return clone;
    } catch { /* Fall back to the current position if PGN cannot be replayed. */ }
  }
  return new Chess(source.fen());
}

export function parsePgnGame(pgn) {
  if (typeof pgn !== 'string' || !pgn.trim()) throw new Error('Paste a PGN game first.');
  const game = new Chess();
  // PGNs copied from files or websites may include a UTF-8 BOM and Windows
  // line endings. Normalize those harmless differences before parsing.
  game.loadPgn(pgn.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim());
  return game;
}

export function parseFenPosition(fen) {
  return new Chess(fen.trim());
}

export function restoreSavedGame(saved) {
  const fallback = new Chess();
  if (!saved || typeof saved !== 'object') return { game:fallback, startFen:fallback.fen() };
  let game = null;
  if (typeof saved.pgn === 'string' && saved.pgn.trim()) {
    try {
      const pgnGame = parsePgnGame(saved.pgn);
      if (!saved.fen || pgnGame.fen() === saved.fen) game = pgnGame;
    } catch { /* Try the move list, then the saved position. */ }
  }
  const startFen = typeof saved.startFen === 'string' && saved.startFen ? saved.startFen : fallback.fen();
  if (!game && Array.isArray(saved.moves)) {
    try {
      const replay = new Chess(startFen);
      for (const move of saved.moves) replay.move(move);
      if (!saved.fen || replay.fen() === saved.fen) game = replay;
    } catch { /* Fall back to the saved position. */ }
  }
  if (!game && typeof saved.fen === 'string' && saved.fen) {
    try { game = parseFenPosition(saved.fen); } catch { /* Use the standard initial position. */ }
  }
  game ||= fallback;
  return { game, startFen:game.history().length ? startFen : game.fen() };
}
