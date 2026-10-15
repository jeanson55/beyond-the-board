import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { bestMoveFromPv, evaluatePosition, parseReviewScore, reviewLoss, reviewSeverity } from '../src/engineReview.js';

class FakeWorker {
  listeners = new Set();
  messages = [];
  addEventListener(_type, listener) { this.listeners.add(listener); }
  removeEventListener(_type, listener) { this.listeners.delete(listener); }
  postMessage(message) { this.messages.push(message); }
  emit(data) { for (const listener of this.listeners) listener({ data }); }
}

test('review scores are normalized to White and loss follows the moving side', () => {
  const whiteFen = new Chess().fen();
  const blackPosition = new Chess(); blackPosition.move('e4');
  assert.equal(parseReviewScore('info depth 9 score cp 48 pv e2e4', whiteFen).cp, 48);
  assert.equal(parseReviewScore('info depth 9 score cp 48 pv e7e5', blackPosition.fen()).cp, -48);
  assert.equal(reviewLoss({kind:'cp',cp:30},{kind:'cp',cp:-20},'w'), 50);
  assert.equal(reviewLoss({kind:'cp',cp:30},{kind:'cp',cp:-20},'b'), 0);
  assert.equal(reviewLoss({kind:'mate',mateIn:2},{kind:'cp',cp:10},'w'), null);
});

test('review severity uses conservative loss bands and ignores small or unavailable losses', () => {
  assert.equal(reviewSeverity(null), null);
  assert.equal(reviewSeverity(29), null);
  assert.equal(reviewSeverity(30), 'Inaccuracy');
  assert.equal(reviewSeverity(99), 'Inaccuracy');
  assert.equal(reviewSeverity(100), 'Mistake');
  assert.equal(reviewSeverity(249), 'Mistake');
  assert.equal(reviewSeverity(250), 'Blunder');
});

test('the principal variation is converted from UCI to legal SAN while preserving the position', () => {
  const position = new Chess();
  const fen = position.fen();
  assert.deepEqual(bestMoveFromPv(fen, 'e2e4 e7e5 g1f3'), { san:'e4', uci:'e2e4', line:['e4','e5','Nf3'] });
  assert.equal(position.fen(), fen);
  assert.equal(bestMoveFromPv(fen, 'e2e5'), null);
  assert.equal(bestMoveFromPv(fen, ''), null);
});

test('Stockfish review resolves its deepest score and removes its listener', async () => {
  const worker = new FakeWorker();
  const evaluation = evaluatePosition(worker, new Chess().fen(), 10, 100);
  worker.emit('info depth 8 score cp 25 pv e2e4');
  worker.emit('info depth 10 score cp 42 pv d2d4');
  worker.emit('bestmove d2d4');
  assert.equal((await evaluation).cp, 42);
  assert.equal(worker.listeners.size, 0);
});

test('an interrupted Stockfish review sends stop, rejects, and removes its listener', async () => {
  const worker = new FakeWorker();
  await assert.rejects(evaluatePosition(worker, new Chess().fen(), 12, 15), /did not finish evaluating/i);
  assert.ok(worker.messages.includes('stop'));
  assert.equal(worker.listeners.size, 0);
  worker.emit('bestmove e2e4');
  assert.equal(worker.listeners.size, 0);
});
