import { Chess } from 'chess.js';

export function parseReviewScore(line, fen) {
  const position = new Chess(fen);
  const turn = position.turn();
  const pv = line.match(/ pv (.*)$/)?.[1] || '';
  const cpMatch = line.match(/ score cp (-?\d+)/);
  if (cpMatch) {
    const cp = Number(cpMatch[1]);
    return { kind:'cp', cp:turn === 'w' ? cp : -cp, mateWinner:null, mateIn:null, pv };
  }
  const mateMatch = line.match(/ score mate (-?\d+)/);
  if (mateMatch) {
    const mate = Number(mateMatch[1]);
    const mateWinner = mate > 0 ? turn : turn === 'w' ? 'b' : 'w';
    return { kind:'mate', cp:null, mateWinner, mateIn:Math.abs(mate), pv };
  }
  return null;
}

export function reviewLoss(before, after, mover) {
  if (!before || !after || before.kind !== 'cp' || after.kind !== 'cp') return null;
  const moverDelta = (after.cp - before.cp) * (mover === 'w' ? 1 : -1);
  return Math.max(0, Math.round(-moverDelta));
}

export function reviewSeverity(lossCp) {
  if (lossCp === null || lossCp < 30) return null;
  if (lossCp >= 250) return 'Blunder';
  if (lossCp >= 100) return 'Mistake';
  return 'Inaccuracy';
}

export function bestMoveFromPv(fen, pv = '') {
  const uci = pv.trim().split(/\s+/)[0];
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci || '')) return null;
  try {
    const position = new Chess(fen);
    const move = position.move({ from:uci.slice(0,2), to:uci.slice(2,4), promotion:uci[4] || 'q' });
    if (!move) return null;
    const line = [move.san];
    for (const next of pv.trim().split(/\s+/).slice(1)) {
      if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(next)) break;
      try {
        const played = position.move({ from:next.slice(0,2), to:next.slice(2,4), promotion:next[4] || 'q' });
        if (!played) break;
        line.push(played.san);
      } catch { break; }
    }
    return { san:move.san, uci, line };
  } catch { return null; }
}

export function evaluatePosition(worker, fen, depth = 10, timeoutMs = 15_000) {
  const position = new Chess(fen);
  if (position.isCheckmate()) {
    return Promise.resolve({ kind:'mate', cp:null, mateWinner:position.turn() === 'w' ? 'b' : 'w', mateIn:0, pv:'' });
  }
  if (position.isDraw()) return Promise.resolve({ kind:'cp', cp:0, mateWinner:null, mateIn:null, pv:'' });

  return new Promise((resolve, reject) => {
    let best = null;
    let bestDepth = -1;
    const cleanup = () => {
      clearTimeout(timeout);
      worker.removeEventListener('message', onMessage);
    };
    const timeout = setTimeout(() => {
      cleanup();
      worker.postMessage('stop');
      reject(new Error('Stockfish did not finish evaluating a position in time.'));
    }, timeoutMs);
    const onMessage = (event) => {
      const line = typeof event.data === 'string' ? event.data : '';
      if (line.startsWith('info ') && !line.includes(' lowerbound') && !line.includes(' upperbound')) {
        const lineDepth = Number(line.match(/\bdepth (\d+)/)?.[1] || 0);
        const score = parseReviewScore(line, fen);
        if (score && lineDepth >= bestDepth) { best = score; bestDepth = lineDepth; }
      }
      if (line.startsWith('bestmove ')) { cleanup(); resolve(best); }
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage('ucinewgame');
    worker.postMessage(`position fen ${fen}`);
    worker.postMessage(`go depth ${depth}`);
  });
}
