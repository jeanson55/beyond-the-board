import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Chess } from 'chess.js';
import stockfishUrl from 'stockfish/src/stockfish-17.1-lite-single-03e3232.js?url';
import './styles.css';

const PIECES = { w: { k:'♔', q:'♕', r:'♖', b:'♗', n:'♘', p:'♙' }, b: { k:'♚', q:'♛', r:'♜', b:'♝', n:'♞', p:'♟' } };
const SKILLS = [
  { id:'threats', name:'Defending against threats', pct:32, note:'Look for your opponent’s forcing replies before committing to a move.', color:'#b9574e' },
  { id:'tactics', name:'Missed tactical opportunities', pct:28, note:'Scan checks, captures and threats for both sides.', color:'#c08b32' },
  { id:'pawns', name:'Pawn structure decisions', pct:18, note:'Consider which pawn breaks create lasting weaknesses.', color:'#4679a6' },
  { id:'endgames', name:'Endgame technique', pct:12, note:'Activate your king and compare passed-pawn races.', color:'#7765a9' },
];
const fmt = (n) => n > 0 ? `+${(n/100).toFixed(1)}` : (n/100).toFixed(1);

function App() {
  const [page, setPage] = useState('Home');
  const [game, setGame] = useState(() => new Chess());
  const [fen, setFen] = useState(game.fen());
  const [selected, setSelected] = useState(null);
  const [targets, setTargets] = useState([]);
  const [history, setHistory] = useState([]);
  const [review, setReview] = useState([]);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const [reviewIndex, setReviewIndex] = useState(0);
  const [skill, setSkill] = useState('threats');
  const [trainingDone, setTrainingDone] = useState(false);
  const [trainingAnswer, setTrainingAnswer] = useState('');
  const [trainingFeedback, setTrainingFeedback] = useState('');
  const [engineState, setEngineState] = useState('Starting local engine…');
  const [engineReady, setEngineReady] = useState(false);
  const [engine, setEngine] = useState(null);
  const [analysisLine, setAnalysisLine] = useState('');
  const [fenInput, setFenInput] = useState('');
  const [pgnInput, setPgnInput] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [notice, setNotice] = useState('');
  const [computerBusy, setComputerBusy] = useState(false);
  const [gameMode, setGameMode] = useState('computer');
  const [isLiveGame, setIsLiveGame] = useState(false);
  const [gameOutcome, setGameOutcome] = useState('');
  const [drawOfferBy, setDrawOfferBy] = useState(null);
  const [reviewOrigin, setReviewOrigin] = useState('Home');
  const computerBusyRef = useRef(false);
  const engineRef = useRef(null);
  const fileRef = useRef(null);

  useEffect(() => {
    let worker;
    try {
      worker = new Worker(stockfishUrl);
      engineRef.current = worker;
      worker.onmessage = (event) => {
        const line = typeof event.data === 'string' ? event.data : '';
        if (line === 'uciok') { worker.postMessage('isready'); }
        if (line === 'readyok') { setEngineReady(true); setEngineState('Stockfish ready · local analysis'); }
        if (line.startsWith('info ') && line.includes(' score cp ')) {
          const cp = Number(line.match(/ score cp (-?\d+)/)?.[1]);
          const pv = line.match(/ pv (.*)$/)?.[1];
          if (Number.isFinite(cp)) setAnalysisLine(`Engine evaluation ${fmt(cp)} · ${pv || 'calculating variation…'}`);
        }
        if (line.startsWith('bestmove ') && !computerBusyRef.current) {
          setEngineState('Stockfish ready · local analysis');
        }
      };
      worker.onerror = () => setEngineState('Engine unavailable — board still works; check setup instructions.');
      worker.postMessage('uci');
      setEngine(worker);
    } catch (e) { setEngineState('Engine unavailable — board still works; check setup instructions.'); }
    return () => worker?.terminate();
  }, []);

  const replaceGame = useCallback((next, pgn='') => {
    setGame(next); setFen(next.fen()); setHistory(next.history({ verbose:true })); setSelected(null); setTargets([]);
    setGameOutcome(''); setDrawOfferBy(null);
    setReview([]); setReviewIndex(0); setReviewError(''); setNotice(''); setTrainingDone(false); setTrainingFeedback('');
    if (pgn) setNotice('PGN loaded. Run game review to analyse the moves.');
  }, []);

  const startNewGame = () => {
    computerBusyRef.current = false;
    setComputerBusy(false);
    replaceGame(new Chess());
    setIsLiveGame(true);
    setPage('Play');
  };

  const requestComputerMove = (position) => {
    const worker = engineRef.current;
    if (!engineReady || !worker || computerBusyRef.current) {
      if (!engineReady) setNotice('Stockfish is still starting. Please wait a moment before moving.');
      return;
    }
    computerBusyRef.current = true;
    setComputerBusy(true);
    setEngineState('Computer is thinking…');
    const onMessage = (event) => {
      const line = typeof event.data === 'string' ? event.data : '';
      if (!line.startsWith('bestmove ')) return;
      worker.removeEventListener('message', onMessage);
      const uci = line.trim().split(/\s+/)[1];
      try {
        if (!uci || uci === '(none)') {
          setNotice('The engine did not return a move. The game may be over.');
          return;
        }
        const next = new Chess(position);
        next.move({ from:uci.slice(0,2), to:uci.slice(2,4), promotion:uci[4] || 'q' });
        replaceGame(next);
      } catch {
        setNotice('The engine returned a move that could not be applied. Start a new game and try again.');
      } finally {
        computerBusyRef.current = false;
        setComputerBusy(false);
        setEngineState('Stockfish ready · local analysis');
      }
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage('stop');
    worker.postMessage('ucinewgame');
    worker.postMessage(`position fen ${position}`);
    worker.postMessage('go depth 10');
  };

  const selectSquare = (square) => {
    if (!isLiveGame || gameOutcome || game.isGameOver() || computerBusyRef.current || computerBusy) return;
    if (gameMode === 'computer' && game.turn() === 'b') return;
    const piece = game.get(square);
    if (selected && targets.includes(square)) {
      try {
        const next = new Chess(game.fen());
        next.move({ from:selected, to:square, promotion:'q' });
        replaceGame(next);
        if (gameMode === 'computer' && next.turn() === 'b' && !next.isGameOver()) requestComputerMove(next.fen());
        return;
      } catch { /* invalid move: let the user select another piece */ }
    }
    if (piece && piece.color === game.turn()) {
      setSelected(square);
      setTargets(game.moves({ square, verbose:true }).map(m => m.to));
    } else { setSelected(null); setTargets([]); }
  };

  const askEngine = (position, depth=12) => {
    const worker = engineRef.current;
    if (!worker || !engineReady) { setReviewError('Stockfish is not ready yet. Wait a moment and try again.'); return; }
    worker.postMessage('stop'); worker.postMessage('ucinewgame'); worker.postMessage(`position fen ${position}`); worker.postMessage(`go depth ${depth}`);
  };

  const playComputer = () => {
    if (!isLiveGame || gameOutcome || gameMode !== 'computer' || game.turn() !== 'b' || game.isGameOver()) return;
    requestComputerMove(game.fen());
  };

  const openGameReview = () => { setReviewOrigin('Play'); setPage('Review'); };
  const returnFromReview = () => setPage(reviewOrigin);
  const claimDraw = () => {
    if (!isLiveGame || gameOutcome) return;
    if (game.isThreefoldRepetition()) setGameOutcome('Draw claimed by threefold repetition.');
    else if (game.isDrawByFiftyMoves()) setGameOutcome('Draw claimed by the fifty-move rule.');
    else setNotice('A draw cannot be claimed yet. The position does not meet the threefold-repetition or fifty-move rule.');
    setDrawOfferBy(null);
  };
  const resignGame = () => {
    if (!isLiveGame || gameOutcome || game.isGameOver()) return;
    const resigningColor = gameMode === 'computer' ? 'w' : game.turn();
    setGameOutcome(`${resigningColor === 'w' ? 'White' : 'Black'} resigned — ${resigningColor === 'w' ? 'Black' : 'White'} wins.`);
    setDrawOfferBy(null);
  };
  const offerDraw = () => {
    if (!isLiveGame || gameOutcome || game.isGameOver()) return;
    if (gameMode === 'computer') {
      setNotice('Draw negotiation is available in local two-player games. Stockfish does not negotiate draw offers in this prototype.');
      return;
    }
    setDrawOfferBy(game.turn());
    setNotice(`${game.turn() === 'w' ? 'White' : 'Black'} offered a draw. The other player can accept or decline.`);
  };
  const respondToDrawOffer = (accepted) => {
    if (!drawOfferBy || gameMode !== 'local') return;
    if (accepted) setGameOutcome('Draw agreed.');
    else setNotice('Draw offer declined. The game continues.');
    setDrawOfferBy(null);
  };

  const runReview = async () => {
    if (!engineReady) { setReviewError('Stockfish is still starting. Please try again shortly.'); return; }
    if (!history.length) { setReviewError('Play a few moves or import a PGN before reviewing this game.'); return; }
    setReviewBusy(true); setReviewError(''); setReview([]); setReviewIndex(0);
    const replay = new Chess(); const positions = [];
    for (const move of history) {
      const before = replay.fen();
      replay.move(move);
      positions.push({ ply:positions.length+1, san:move.san, before, after:replay.fen(), color:move.color, from:move.from, to:move.to });
    }
    const worker = engineRef.current;
    const results = [];
    try {
      for (let i=0; i<positions.length; i++) {
        const p = positions[i];
        const score = await new Promise((resolve, reject) => {
          let best = null, finished = false;
          const timeout = setTimeout(() => { if (!finished) { finished=true; worker.removeEventListener('message', handler); resolve(best); } }, 12000);
          const handler = (event) => {
            const line = typeof event.data === 'string' ? event.data : '';
            if (line.startsWith('info ') && line.includes(' score ')) {
              const cp = Number(line.match(/ score cp (-?\d+)/)?.[1]);
              const mate = line.match(/ score mate (-?\d+)/)?.[1];
              const pv = line.match(/ pv (.*)$/)?.[1] || '';
              if (Number.isFinite(cp)) best = { cp: p.color==='w'?cp:-cp, mate:null, pv };
              if (mate) best = { cp:null, mate:Number(mate), pv };
            }
            if (line.startsWith('bestmove ')) {
              clearTimeout(timeout); finished=true; worker.removeEventListener('message', handler); resolve(best);
            }
          };
          worker.addEventListener('message', handler);
          worker.postMessage('stop'); worker.postMessage(`position fen ${p.before}`); worker.postMessage('go depth 10');
        });
        results.push({ ...p, score });
        setReview([...results]);
      }
      setReviewIndex(0);
    } catch (e) { setReviewError('Review was interrupted. Try again.'); }
    finally { setReviewBusy(false); setEngineState('Stockfish ready · local analysis'); }
  };

  const loadPgn = () => {
    try { const next = new Chess(); next.loadPgn(pgnInput); replaceGame(next, pgnInput); setIsLiveGame(false); setReviewOrigin('Home'); setShowImport(false); setPage('Review'); }
    catch { setNotice('Could not read that PGN. Check the notation and try again.'); }
  };
  const loadFen = () => {
    try { const next = new Chess(fenInput.trim()); replaceGame(next); setIsLiveGame(false); setShowImport(false); setPage('Play'); setNotice('Position loaded for inspection. Start a new game to enable live-game controls.'); }
    catch { setNotice('That FEN could not be loaded.'); }
  };
  const downloadPgn = () => {
    const blob = new Blob([game.pgn()], { type:'text/plain' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href=url; a.download='beyond-the-board-game.pgn'; a.click(); URL.revokeObjectURL(url);
  };

  const currentReview = review[reviewIndex];
  const board = useMemo(() => {
    const view = new Chess(fen);
    return view.board();
  }, [fen]);
  const claimableDraw = game.isThreefoldRepetition() || game.isDrawByFiftyMoves();
  const status = gameOutcome || (game.isCheckmate() ? `Checkmate — ${game.turn()==='w'?'Black':'White'} wins` : game.isStalemate() ? 'Stalemate — draw' : game.isThreefoldRepetition() ? 'Threefold repetition — draw can be claimed' : game.isDrawByFiftyMoves() ? 'Fifty-move rule — draw can be claimed' : game.isDraw() ? 'Draw' : game.isCheck() ? `${game.turn()==='w'?'White':'Black'} to move · Check` : `${game.turn()==='w'?'White':'Black'} to move`);

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">♞</span><span>BEYOND<br/>THE BOARD</span></div>
      <nav>{[['Home','⌂'],['Play','♟'],['Review','⌕'],['Journey','↗'],['Training','✧'],['Community','♙']].map(([name,icon])=><button key={name} className={page===name?'nav-item active':'nav-item'} onClick={()=>setPage(name)}><span>{icon}</span>{name==='Journey'?'Chess Journey':name==='Review'?'Game Review':name}</button>)}</nav>
      <div className="sidebar-bottom"><span className="demo-dot"/> Demo workspace <small>Local prototype · v0.1</small></div>
    </aside>
    <main className="main-content">
      <header className="topbar"><div className="crumb">YOUR CHESS JOURNEY <span>/</span> {page.toUpperCase()}</div><div className="topbar-right"><span className="engine-status"><i className={engineReady?'status-dot':'status-dot pending'}/>{engineState}</span><button className="avatar" aria-label="Demo profile">A</button></div></header>
      <div className="page-wrap">
        {notice && <div className="notice" role="status">{notice}<button onClick={()=>setNotice('')}>Dismiss</button></div>}
        {page==='Home' && <>
          <section className="hero"><div><p className="eyebrow">PLAY · LEARN · BELONG</p><h1>Every game teaches<br/>you something.</h1><p className="hero-copy">Understand your decisions, practise what matters, and make progress you can see.</p><div className="button-row"><button className="btn primary" onClick={startNewGame}>Play a game <span>→</span></button><button className="btn secondary" onClick={()=>setPage('Journey')}>View Chess Journey</button></div></div><div className="hero-art"><div className="hero-orbit">♞</div><div className="hero-quote">“Progress comes from turning experience into practice.”<small>— Beyond the Board</small></div></div></section>
          <section className="metric-grid"><Metric label="Development score" value={trainingDone?'72':'68'} detail={trainingDone?'+4 demo exercise':'Illustrative baseline'}/><Metric label="Weekly practice" value={trainingDone?'3 / 3':'2 / 3'} detail={trainingDone?'Weekly goal reached':'One session to go'}/><Metric label="Games reviewed" value={review.length?String(review.length):'—'} detail={review.length?'Moves analysed in current review':'Review a game to get started'}/></section>
          <section className="two-col"><div className="panel next-lesson"><div className="panel-heading"><div><p className="eyebrow">RECOMMENDED NEXT</p><h2>{trainingDone?'Keep building tactical vision':'Defending against threats'}</h2></div><span className="icon-tile">◎</span></div><p>Practise checking your opponent’s forcing replies before choosing your own move.</p><div className="lesson-meta"><span>◷ 5 minutes</span><span>·</span><span>Beginner friendly</span></div><button className="btn primary" onClick={()=>setPage('Training')}>Start lesson →</button></div><div className="panel recent"><div className="panel-heading"><h2>Recent games</h2><button className="text-button" onClick={()=>setPage('Review')}>Open review →</button></div><div className="game-row"><div className="mini-board">♜♞♟</div><div className="game-details"><strong>New game</strong><small>{history.length} moves · Current session</small></div><button className="btn small secondary" onClick={()=>setPage('Review')}>Review</button></div><div className="game-row"><div className="mini-board sage">♙♘♖</div><div className="game-details"><strong>Import a previous game</strong><small>PGN supported</small></div><button className="btn small secondary" onClick={()=>setShowImport(true)}>Import</button></div></div></section>
          <section className="panel loop-panel"><div><p className="eyebrow">THE PRACTICE-TO-PLAY LOOP</p><h2>Make every game count.</h2></div><div className="loop-steps">{[['01','Play','Make decisions'],['02','Understand','Review key moments'],['03','Practise','Train a specific skill'],['04','Verify','Track patterns over time']].map(([n,t,d])=><div className="loop-step" key={n}><span>{n}</span><strong>{t}</strong><small>{d}</small></div>)}</div></section>
        </>}
        {page==='Play' && <>
          <PageTitle eyebrow="PLAY" title="Make your next move." subtitle="A local chessboard with legal move validation. Online multiplayer is not implemented in this build."/>
          <section className="play-layout">
            <div className="panel board-panel">
              <div className="board-top"><div><strong>{gameMode==='computer'?'Play computer':'Local two-player'}</strong><small>{computerBusy?'Computer is thinking…':status}</small></div><div className="board-top-actions"><select aria-label="Game mode" className="mode-select" value={gameMode} onChange={e=>{setGameMode(e.target.value);startNewGame();}}><option value="computer">Play computer</option><option value="local">Local two-player</option></select><span className="pill">{history.length} plies</span></div></div>
              {!isLiveGame&&<div className="result-banner">No live game is in progress. Start a new game to enable play controls.</div>}
              {gameOutcome&&<div className="result-banner" role="status">{gameOutcome}</div>}
              {isLiveGame&&!gameOutcome&&game.isGameOver()&&!claimableDraw&&<div className="result-banner" role="status">{status}</div>}
              <div className="chessboard" role="grid" aria-label="Chessboard">{board.map((row,r)=>row.map((piece,c)=>{const square='abcdefgh'[c]+(8-r); const light=(r+c)%2===0; const legal=targets.includes(square);return <button key={square} role="gridcell" aria-label={square+' '+(piece?piece.color==='w'?'white':'black':'')+' '+(piece?piece.type:'')} className={'square '+(light?'light':'dark')+' '+(selected===square?'selected':'')+' '+(legal?'legal-target':'')} disabled={!isLiveGame||Boolean(gameOutcome)||game.isGameOver()||computerBusy} onClick={()=>selectSquare(square)}>{c===0&&<span className="rank-label">{8-r}</span>}{r===7&&<span className="file-label">{'abcdefgh'[c]}</span>}{piece&&<span className={'piece '+(piece.color==='w'?'white-piece':'black-piece')}>{PIECES[piece.color][piece.type]}</span>}{legal&&<i className="target-dot"/>}</button>}))}</div>
              <div className="board-controls"><button className="btn secondary" onClick={startNewGame}>New game</button><button className="btn secondary" onClick={downloadPgn} disabled={!history.length}>Export PGN</button>{gameMode==='computer'&&<button className="btn primary" disabled={!engineReady||!isLiveGame||Boolean(gameOutcome)||game.isGameOver()||computerBusy||game.turn()!=='b'} onClick={playComputer}>{computerBusy?'Thinking…':'Request computer move'}</button>}</div>
            </div>
            <div className="panel side-panel">
              <h2>Game details</h2><p className="muted">{status}</p>
              {isLiveGame&&!gameOutcome&&(!game.isGameOver()||claimableDraw)&&<div className="game-controls"><button className="btn secondary" onClick={offerDraw} disabled={game.isGameOver()} title={gameMode==='computer'?'Stockfish does not negotiate draw offers in this prototype.':''}>Offer draw</button><button className="btn secondary" onClick={claimDraw} disabled={!claimableDraw}>Claim draw</button><button className="btn danger" onClick={resignGame} disabled={game.isGameOver()}>Resign</button></div>}
              {drawOfferBy&&gameMode==='local'&&isLiveGame&&!gameOutcome&&<div className="draw-offer"><p>{drawOfferBy==='w'?'White':'Black'} has offered a draw. Accept?</p><div className="offer-actions"><button className="btn primary" onClick={()=>respondToDrawOffer(true)}>Accept draw</button><button className="btn secondary" onClick={()=>respondToDrawOffer(false)}>Decline</button></div></div>}
              <div className="move-list">{history.length?history.reduce((acc,m,i)=>{if(i%2===0)acc.push({num:Math.floor(i/2)+1,w:m.san,b:history[i+1]?.san});else acc[acc.length-1].b=m.san;return acc},[]).map(m=><div className="move-line" key={m.num}><span>{m.num}.</span><strong>{m.w}</strong><strong>{m.b||'…'}</strong></div>):<p className="empty-state">Select a piece, then a highlighted destination. Or ask Stockfish to play a move.</p>}</div>
              <button className="btn primary full" onClick={openGameReview}>Review this game →</button><p className="tiny muted">Legal moves and draw claims use chess.js. {gameMode==='computer'?'Stockfish replies automatically after your move.':'Both sides can move on this device.'}</p>
            </div>
          </section>
        </>}
        {page==='Review' && <><PageTitle eyebrow="GAME REVIEW" title="Understand your decisions." subtitle="Analyse the moves in your current game with Stockfish running locally in your browser." actions={<div className="button-row"><button className="btn secondary" onClick={returnFromReview}>{reviewOrigin==="Play"?"Back to game":"Back to Home"}</button><button className="btn secondary" onClick={()=>setShowImport(true)}>Import PGN / FEN</button></div>}/><section className="review-layout"><div className="panel review-board-panel"><div className="panel-heading"><div><h2>Position explorer</h2><p className="muted">{history.length} moves in this game</p></div><span className="pill">{reviewBusy?'Analysing…':review.length?`${review.length} analysed`:'Not analysed'}</span></div><div className="review-board-mini"><div className="chessboard compact">{board.map((row,r)=>row.map((piece,c)=><div key={`${r}-${c}`} className={`square ${(r+c)%2===0?'light':'dark'}`}>{piece&&<span className={`piece ${piece.color==='w'?'white-piece':'black-piece'}`}>{PIECES[piece.color][piece.type]}</span>}</div>))}</div></div><div className="button-row"><button className="btn primary" onClick={runReview} disabled={reviewBusy||!history.length||!engineReady}>{reviewBusy?'Reviewing moves…':'Run Stockfish review'}</button><button className="btn secondary" onClick={()=>{setReview([]);setReviewError('');setReviewIndex(0)}}>Clear review</button></div>{reviewError&&<p className="error-text">{reviewError}</p>}<div className="review-results">{review.length>0&&<><div className="panel-heading"><h3>Move-by-move evaluation</h3><span className="muted">White perspective</span></div><div className="review-list">{review.map((r,i)=><button key={r.ply} className={`review-move ${reviewIndex===i?'chosen':''}`} onClick={()=>setReviewIndex(i)}><span>{Math.ceil(r.ply/2)}{r.color==='w'?'.':'…'}</span><strong>{r.san}</strong><span className="eval">{r.score?.cp!==null&&r.score?.cp!==undefined?fmt(r.score.cp):r.score?.mate?`M${r.score.mate}`:'—'}</span><small>{r.score?.pv?`Best line: ${r.score.pv}`:'No score returned'}</small></button>)}</div></>}</div></div><div className="panel insight-panel"><p className="eyebrow">REVIEW INSIGHT</p><h2>{currentReview?`Move ${currentReview.ply}: ${currentReview.san}`:'Start with a real game'}</h2>{currentReview?<><p className="muted">Engine evaluation for the position before this move. Reliable move-quality labels require comparing evaluations before and after the played move.</p><div className="evaluation-card"><span>Evaluation</span><strong>{currentReview.score?.cp!==null&&currentReview.score?.cp!==undefined?fmt(currentReview.score.cp):currentReview.score?.mate?`Mate in ${currentReview.score.mate}`:'Calculating / unavailable'}</strong><small>{currentReview.score?.pv||'No principal variation available.'}</small></div><button className="btn secondary full" onClick={()=>{setSkill('tactics');setPage('Journey')}}>Connect to Chess Journey →</button></>:<><p>Play a few moves or import a PGN. The review pipeline will replay the game positions and request engine evaluations.</p><div className="empty-steps"><span>1</span><div><strong>Play or import</strong><small>Use the live board or load a PGN.</small></div></div><div className="empty-steps"><span>2</span><div><strong>Run engine review</strong><small>Stockfish evaluates positions locally.</small></div></div><div className="empty-steps"><span>3</span><div><strong>Practise a pattern</strong><small>Link insights to a training path.</small></div></div></>}</div></section></>}
        {page==='Journey' && <><PageTitle eyebrow="IMPROVE" title="Chess Journey" subtitle="Understand your strengths, inspect evidence, and choose what to practise next."/><section className="metric-grid journey-metrics"><Metric label="Development score" value={trainingDone?'72':'68'} detail="Demo score; not a chess rating"/><Metric label="Current rating" value="—" detail="No rating system connected"/><Metric label="Analysed positions" value={review.length||'0'} detail="Current review session"/></section><section className="journey-layout"><div className="panel"><div className="panel-heading"><div><h2>Recurring patterns</h2><p className="muted">Select a skill to see its training recommendation.</p></div></div>{SKILLS.map(s=><button key={s.id} className={`skill-row ${skill===s.id?'selected-skill':''}`} onClick={()=>setSkill(s.id)}><span className="skill-dot" style={{background:s.color}}/><span className="skill-main"><strong>{s.name}</strong><small>{s.pct}% of illustrative flagged moments</small><span className="bar"><i style={{width:`${s.pct*2.5}%`,background:s.color}}/></span></span><span className="chevron">›</span></button>)}</div><div className="panel"><p className="eyebrow">YOUR NEXT STEP</p><h2>{SKILLS.find(s=>s.id===skill)?.name}</h2><p>{SKILLS.find(s=>s.id===skill)?.note}</p><div className="evidence-box"><strong>Evidence status</strong><p>{review.length?`A game review has ${review.length} analysed positions. Skill classification is not yet validated.`:'No analysed game evidence yet. Run a review first to create the evidence base.'}</p><button className="text-button" onClick={()=>setPage('Review')}>Open game review →</button></div><button className="btn primary full" onClick={()=>setPage('Training')}>Practise this skill →</button></div></section><section className="panel loop-panel"><div><p className="eyebrow">PROGRESS PRINCIPLE</p><h2>Evidence before scores.</h2><p className="muted">Real skill indicators should be derived from repeatable measures and linked positions—not generated from activity alone.</p></div></section></>}
        {page==='Training' && <><PageTitle eyebrow="TRAINING STUDIO" title="Practise with purpose." subtitle="Short exercises connect a lesson to a skill you want to develop."/><section className="training-layout"><div className="panel training-main"><div className="lesson-number">LESSON 01 · TACTICAL SCAN</div><h2>What should you check before choosing a move?</h2><p>Imagine your opponent has just moved. What is the most useful first step in a tactical scan?</p><div className="answer-list">{[['a','Only consider my own attacking plans.'],['b','Check forcing threats for both sides: checks, captures and threats.'],['c','Always move the piece with the fewest legal moves.']].map(([v,t])=><label key={v} className={`answer-option ${trainingAnswer===v?'answer-selected':''}`}><input type="radio" name="answer" value={v} checked={trainingAnswer===v} onChange={()=>{setTrainingAnswer(v);setTrainingFeedback('')}}/><span className="answer-letter">{v.toUpperCase()}</span><span>{t}</span></label>)}</div>{trainingFeedback&&<div className={trainingFeedback.startsWith('Correct')?'feedback good':'feedback'}>{trainingFeedback}</div>}<div className="button-row"><button className="btn primary" disabled={!trainingAnswer} onClick={()=>{if(trainingAnswer==='b'){setTrainingFeedback('Correct. Considering forcing moves for both sides is a useful calculation habit.');setTrainingDone(true)}else setTrainingFeedback('Not quite. Think about the forcing moves available to both players.')}}>Check answer</button><button className="btn secondary" onClick={()=>setTrainingFeedback('Hint: scan checks, captures and threats for both sides before committing.')}>Show hint</button></div></div><div className="panel"><p className="eyebrow">WHY THIS LESSON?</p><h2>{SKILLS.find(s=>s.id===skill)?.name}</h2><p>{SKILLS.find(s=>s.id===skill)?.note}</p><div className="evidence-box"><strong>Linked evidence</strong><p>In the full product, this lesson will point to positions from your own analysed games. For now, this is a guided sample exercise.</p></div>{trainingDone&&<div className="feedback good">Completed in this session. The Home demo progress indicator has updated.</div>}<button className="btn secondary full" onClick={()=>setPage('Journey')}>Back to Chess Journey</button></div></section></>}
        {page==='Community' && <><PageTitle eyebrow="COMMUNITY" title="Chess is better together." subtitle="Community screens are a planned module. This early build focuses on the board and review loop."/><section className="panel community-placeholder"><div className="icon-tile large">♙</div><h2>Bring your club into the journey.</h2><p>Planned next: club profiles, practice sessions, group challenges, event calendars and coaching assignments.</p><button className="btn primary" onClick={()=>setPage('Home')}>Back to Home</button></section></>}
      </div>
    </main>
    {showImport&&<div className="modal-backdrop" role="presentation" onClick={(e)=>{if(e.target===e.currentTarget)setShowImport(false)}}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="import-title"><div className="panel-heading"><h2 id="import-title">Import a game or position</h2><button className="close-button" onClick={()=>setShowImport(false)} aria-label="Close">×</button></div><p className="muted">Paste PGN to load a game, or FEN to load a position. Sample data is processed in your browser.</p><label className="field-label">PGN game</label><textarea value={pgnInput} onChange={e=>setPgnInput(e.target.value)} placeholder={'[Event "Casual game"]\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6'} rows={5}/><button className="btn primary full" onClick={loadPgn} disabled={!pgnInput.trim()}>Load PGN</button><div className="divider-label"><span>OR</span></div><label className="field-label">FEN position</label><input value={fenInput} onChange={e=>setFenInput(e.target.value)} placeholder="Paste a valid FEN string"/><button className="btn secondary full" onClick={loadFen} disabled={!fenInput.trim()}>Load FEN</button></div></div>}
  </div>;
}
function Metric({label,value,detail}) { return <div className="metric-card"><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>; }
function PageTitle({eyebrow,title,subtitle,actions}) { return <section className="page-title"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p>{subtitle}</p></div>{actions}</section>; }

createRoot(document.getElementById('root')).render(<App/>);
