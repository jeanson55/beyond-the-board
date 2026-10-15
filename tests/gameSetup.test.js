import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { cloneGameWithHistory, computerColor, isComputerTurn, loadOrCreatePlayerId, materialTotals, orientBoard, parseFenPosition, parsePgnGame, resolvePlayerColor, restoreSavedGame } from '../src/gameSetup.js';

test('player color selection supports White, Black, and both random outcomes', () => {
  assert.equal(resolvePlayerColor('w'), 'w');
  assert.equal(resolvePlayerColor('b'), 'b');
  assert.equal(resolvePlayerColor('random', () => 0), 'w');
  assert.equal(resolvePlayerColor('random', () => 0.999), 'b');
});

test('the computer plays the side opposite the selected player', () => {
  assert.equal(computerColor('w'), 'b');
  assert.equal(computerColor('b'), 'w');
  assert.equal(isComputerTurn('b', 'w'), true);
  assert.equal(isComputerTurn('w', 'b'), true);
  assert.equal(isComputerTurn('w', 'w'), false);
});

test('Black orientation rotates the board without mutating its source', () => {
  const source = [['a8','b8'], ['a1','b1']];
  assert.deepEqual(orientBoard(source, 'w'), source);
  assert.deepEqual(orientBoard(source, 'b'), [['b1','a1'], ['b8','a8']]);
  assert.deepEqual(source, [['a8','b8'], ['a1','b1']]);
});

test('material balance is equal at the start and reports either side’s point edge', () => {
  assert.deepEqual(materialTotals(new Chess().board()), { white:39, black:39, difference:0 });
  const whiteAhead = new Chess('3qk3/8/8/3p4/4P3/8/8/R2QK3 w - - 0 1');
  const blackAhead = new Chess('r2qk3/8/8/3p4/4P3/8/8/3QK3 w - - 0 1');
  assert.deepEqual(materialTotals(whiteAhead.board()), { white:15, black:10, difference:5 });
  assert.deepEqual(materialTotals(blackAhead.board()), { white:10, black:15, difference:-5 });
});

test('copying a live game keeps the full replayable move history', () => {
  const game = new Chess();
  game.move('e4');
  game.move('e5');
  game.move('Nf3');
  const copy = cloneGameWithHistory(game);
  assert.equal(copy.fen(), game.fen());
  assert.equal(copy.pgn(), game.pgn());
  assert.deepEqual(copy.history(), ['e4', 'e5', 'Nf3']);
});

test('PGN import keeps moves and FEN import restores the exact position', () => {
  const pgnGame = parsePgnGame('1. e4 e5 2. Nf3 Nc6');
  assert.deepEqual(pgnGame.history(), ['e4', 'e5', 'Nf3', 'Nc6']);
  const fenGame = parseFenPosition(pgnGame.fen());
  assert.equal(fenGame.fen(), pgnGame.fen());
  assert.deepEqual(fenGame.history(), []);
  assert.throws(() => parseFenPosition('not a valid FEN'));
});

test('saved session restoration prefers matching PGN, then replayable moves, then FEN', () => {
  const game = new Chess();
  game.move('e4'); game.move('e5'); game.move('Nf3');
  const pgnSaved = restoreSavedGame({ pgn:game.pgn(), fen:game.fen(), startFen:new Chess().fen() });
  assert.equal(pgnSaved.game.pgn(), game.pgn());
  const movesSaved = restoreSavedGame({ fen:game.fen(), startFen:new Chess().fen(), moves:[{from:'e2',to:'e4'},{from:'e7',to:'e5'},{from:'g1',to:'f3'}] });
  assert.deepEqual(movesSaved.game.history(), game.history());
  const fenSaved = restoreSavedGame({ fen:game.fen() });
  assert.equal(fenSaved.game.fen(), game.fen());
  assert.deepEqual(fenSaved.game.history(), []);
});

test('anonymous player identity stays stable in browser storage', () => {
  const values = new Map();
  const storage = { getItem:key=>values.get(key) || null, setItem:(key,value)=>values.set(key,value) };
  const first = loadOrCreatePlayerId(storage, ()=>'00000000-0000-4000-8000-00000000000a');
  const second = loadOrCreatePlayerId(storage, ()=>'00000000-0000-4000-8000-00000000000b');
  assert.equal(first, second);
  assert.equal(values.size, 1);
});
