import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Chess } from 'chess.js';
import { bestMoveFromPv, classifyMoveQuality, describeMoveImpact, evaluatePosition, reviewLoss, reviewSeverity } from './engineReview.js';
import { cloneGameWithHistory, isComputerTurn, loadOrCreatePlayerId, materialTotals, orientBoard, parseFenPosition, parsePgnGame, resolvePlayerColor, restoreSavedGame } from './gameSetup.js';
import { fetchLichessJson, fetchLichessPgn } from './lichessApi.js';
import stockfishUrl from 'stockfish/src/stockfish-17.1-lite-single-03e3232.js?url';
import stockfishWasmUrl from 'stockfish/src/stockfish-17.1-lite-single-03e3232.wasm?url';
import './styles.css';

function PieceGlyph({ color, type }) {
  const fill = color === 'w' ? '#fafafa' : '#505050';
  const stroke = color === 'w' ? '#343434' : '#222222';
  const shade = color === 'w' ? '#d6d6d6' : '#383838';
  const common = { fill, stroke, strokeWidth: 3.3, strokeLinejoin: 'round', strokeLinecap: 'round' };
  const shapes = {
    p: <><path d="M41 40c-2-4-5-7-5-13a14 14 0 0 1 28 0c0 6-3 9-5 13l6 6-2 6-6 2c2 11 8 17 15 24 5 5 8 10 9 15H19c1-5 4-10 9-15 7-7 13-13 15-24l-6-2-2-6z"/><path d="M59 56c4 15 13 21 16 32H61c3-12-2-22-5-30z" fill={shade} stroke="none"/></>,
    r: <><path d="M22 17l13 2 3 10h8l1-11h10l2 11h8l3-10 12-2-3 23-8 7 2 29 7 9v9H20v-9l7-9 2-29-8-7z"/><path d="M61 48h9l2 27H60z" fill={shade} stroke="none"/><path d="M29 46h42M26 78h48" fill="none"/></>,
    n: <><path d="M22 81c2-13 12-23 23-33-6 1-10 5-15 10-3 3-6 4-9 2l-6-4c-2-2-1-5 1-8l13-17c3-5 6-9 10-12l1-10c5 2 9 6 12 11 4-2 8-3 12-2 14 6 21 20 21 36 0 10-2 19-5 27z"/><path d="M57 22c17 9 25 28 19 55H62c7-20 7-39-5-55z" fill={shade} stroke="none"/><path d="M52 45c0 9-7 15-13 21" fill="none"/><path d="M23 81q27-5 57 0l3 9q1 3-3 3H20q-4 0-3-3z"/><circle cx="40" cy="34" r="2.8" fill={stroke} stroke="none"/><circle cx="22" cy="49" r="1.9" fill={stroke} stroke="none"/></>,
    b: <><path d="M50 12c-1 8-16 16-19 30-3 12 3 20 13 24l-3 9h18l-3-9c11-5 17-13 13-26-3-11-13-20-19-28z"/><path d="M50 20c-7 11-10 21-9 31 1 6 4 10 8 13" fill="none"/><path d="M58 30c10 13 10 26 0 33 5-13 3-22 0-33z" fill={shade} stroke="none"/><path d="M34 74q16-5 32 0l5 8H29zM30 82q20-5 40 0l9 7q2 4-4 4H25q-6 0-4-4z"/></>,
    q: <><path d="M21 34l13 13 6-26 10 25 10-25 6 26 14-13-10 39H30z"/><g><circle cx="20" cy="29" r="5"/><circle cx="39" cy="17" r="5"/><circle cx="61" cy="17" r="5"/><circle cx="81" cy="29" r="5"/></g><path d="M31 70q19 6 38 0l3 9q-22 8-44 0zM28 80q22 7 44 0l7 8v5H21v-5z"/></>,
    k: <><path d="M45 8h10v9h9v9h-9v9H45v-9h-9v-9h9z"/><path d="M49 42c-8-14-26-15-32-3-6 12 2 23 15 34l18 7 18-7c13-11 21-22 15-34-6-12-24-11-32 3z"/><path d="M50 43c-7 5-9 14-6 24l6 10 6-10c3-10 1-19-6-24z" fill={shade}/><path d="M31 72q19-7 38 0l4 9q-23-7-46 0zM28 81q22-7 44 0l6 8v4H22v-4z"/></>,
  };
  return <svg className={`piece-glyph piece-${type}`} viewBox="0 0 100 100" aria-hidden="true" focusable="false"><g {...common}>{shapes[type]||shapes.p}</g></svg>;
}
const SKILLS = [
  { id:'threats', name:'Defending against threats', pct:32, note:'Look for your opponent’s forcing replies before committing to a move.', color:'#b9574e' },
  { id:'tactics', name:'Missed tactical opportunities', pct:28, note:'Scan checks, captures and threats for both sides.', color:'#c08b32' },
  { id:'pawns', name:'Pawn structure decisions', pct:18, note:'Consider which pawn breaks create lasting weaknesses.', color:'#4679a6' },
  { id:'endgames', name:'Endgame technique', pct:12, note:'Activate your king and compare passed-pawn races.', color:'#7765a9' },
];
const TRAINING_LESSONS = [
  { id:'tactical-scan', title:'Tactical scan', prompt:'Imagine your opponent has just moved. What is the most useful first step in a tactical scan?', options:['Only consider my own attacking plans.','Check forcing moves for both sides: checks, captures and threats.','Always move the piece with the fewest legal moves.'], correct:1, hint:'Start with the forcing moves available to both players.', explanation:'Checks, captures and threats can change the position immediately, so scan them for both sides before choosing a plan.' },
  { id:'king-safety', title:'Responding to check', prompt:'Your king is in check. Which move is legal?', options:['Any move that attacks the opponent’s queen.','A move that captures the checking piece, blocks the check, or moves the king to safety.','A pawn move on the opposite side of the board.'], correct:1, hint:'A check must be answered directly.', explanation:'A legal reply must remove the attack on your king: capture the attacker, block its line, or move the king.' },
  { id:'piece-values', title:'Counting material', prompt:'Which quick material values are most commonly used for a rough comparison?', options:['Queen 9, rook 5, bishop and knight 3.','Queen 5, rook 3, bishop and knight 1.','Every piece is worth the same amount.'], correct:0, hint:'The queen is usually worth about three minor pieces.', explanation:'A common guide is queen 9, rook 5, bishop 3, knight 3 and pawn 1. These are estimates; position matters too.' },
  { id:'opening-development', title:'Opening development', prompt:'What is a sound opening priority?', options:['Move the same piece repeatedly to chase small gains.','Develop minor pieces, contest the centre and make the king safe.','Bring the queen out before developing any other pieces.'], correct:1, hint:'Think about useful piece activity and king safety.', explanation:'Developing minor pieces, influencing the centre and castling usually help coordinate your position.' },
  { id:'pawn-structure', title:'Pawn structure', prompt:'Before pushing a pawn, what should you check?', options:['Whether the push leaves squares or pawns permanently weak.','Whether the pawn moves closer to the opponent’s king, regardless of the position.','Whether you can avoid moving any other piece for the rest of the game.'], correct:0, hint:'Pawn moves cannot be taken back.', explanation:'A pawn push can create space, but it can also leave holes or create targets that cannot be defended by another pawn.' },
  { id:'endgame-king', title:'Active king in the endgame', prompt:'When queens and most pieces are off the board, what often becomes a useful plan?', options:['Keep the king on the back rank.','Activate the king and bring it toward the centre.','Avoid moving the king until the game ends.'], correct:1, hint:'In safer positions, the king becomes a strong supporting piece.', explanation:'With fewer attacking pieces on the board, an active king can support pawns, restrict the opponent and help create a passed pawn.' },
];
const PERSONALIZED_LESSON_BY_SKILL = { threats:'king-safety', tactics:'tactical-scan', pawns:'pawn-structure', endgames:'endgame-king' };
const TACTICAL_PUZZLES = [
  { title:'Back-rank mate', theme:'Back rank', prompt:'White to move. Find the checkmate.', fen:'6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', move:'d1d8', explanation:'The rook checks along the eighth rank. The king has no safe square: its own pawns block the escape squares.' },
  { title:'Queen checkmate', theme:'King hunt', prompt:'White to move. Find the checkmate.', fen:'7k/4Q3/5K2/8/8/8/8/8 w - - 0 1', move:'e7g7', explanation:'The queen gives check on g7, protected by the white king. The black king has no legal escape.' },
  { title:'Bishop and queen mate', theme:'Double attack', prompt:'White to move. Find the checkmate.', fen:'r1bqkb1r/pppp1ppp/2n2n2/7Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', move:'h5f7', explanation:'The queen captures on f7 with checkmate, supported by the bishop on c4.' },
];
const fmt = (n) => n > 0 ? `+${(n/100).toFixed(1)}` : (n/100).toFixed(1);
const formatClock = (ms=0) => { const seconds=Math.max(0,Math.ceil(ms/1000)); return `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`; };
const REVIEW_DEPTH = 10;
const SESSION_STORAGE_KEY = 'beyond-the-board-session-v1';
const STUDY_RETURN_KEY = 'beyond-the-board-study-return-v1';
const TRAINING_PROGRESS_KEY = 'beyond-the-board-training-progress-v1';
const REVIEW_NOTES_KEY = 'beyond-the-board-review-notes-v1';
const COACH_FEEDBACK_KEY = 'beyond-the-board-coach-feedback-v1';
const BOARD_STYLE_KEY = 'beyond-the-board-board-style-v2';
const PIECE_STYLE_KEY = 'beyond-the-board-piece-style-v2';
const COMPUTER_LEVEL_KEY = 'beyond-the-board-computer-level-v1';
const ADAPTIVE_SKILL_KEY = 'beyond-the-board-adaptive-skill-v1';
const TIME_CONTROLS = [
  { id:'blitz-3-2', label:'3 + 2 · Blitz', initialMs:180000, incrementMs:2000 },
  { id:'blitz-5-0', label:'5 + 0 · Blitz', initialMs:300000, incrementMs:0 },
  { id:'rapid-10-0', label:'10 + 0 · Rapid', initialMs:600000, incrementMs:0 },
  { id:'rapid-15-10', label:'15 + 10 · Rapid', initialMs:900000, incrementMs:10000 },
];
const BOARD_STYLES = ['sage','green','blue','walnut'];
const PIECE_STYLES = ['classic','outlined','contrast'];
const COMPUTER_LEVELS = [
  { id:'beginner', label:'Beginner', skill:1, note:'A forgiving opponent for learning the basics.' },
  { id:'casual', label:'Casual', skill:5, note:'Plays solid moves but leaves more chances to practise.' },
  { id:'club', label:'Club player', skill:10, note:'A stronger, more consistent opponent.' },
  { id:'strong', label:'Strong', skill:20, note:'Uses the full playing strength of Stockfish.' },
  { id:'adaptive', label:'Adaptive', skill:null, note:'Adjusts after each finished game: easier after a loss, tougher after a win.' },
];
const APP_PAGES = ['Home','Play','Review','Studies','Journey','Training','Community','Settings'];

function pageFromLocation() {
  const route = window.location.hash.slice(1).toLowerCase();
  return APP_PAGES.find(page => page.toLowerCase() === route) || 'Home';
}

function piecesForMaterialAdvantage(difference) {
  let remaining=Math.min(39,Math.abs(Math.round(difference)));
  const values=[['q',9],['r',5],['b',3],['n',3],['p',1]];
  const best=Array.from({length:remaining+1},()=>null);
  best[0]=[];
  for(let score=1;score<=remaining;score++){
    for(const [type,value] of values){
      if(score>=value&&best[score-value]&&(!best[score]||best[score-value].length+1<best[score].length))best[score]=[...best[score-value],type];
    }
  }
  return best[remaining]||[];
}

function clubApiUrl(path) {
  return `${import.meta.env.DEV?`${window.location.protocol}//${window.location.hostname}:3001`:''}${path}`;
}

async function clubApi(path,options={}) {
  const response=await fetch(clubApiUrl(path),{...options,credentials:'include',headers:{...(options.body?{'content-type':'application/json'}:{}),...options.headers}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||`Request failed (${response.status}).`);
  return data;
}

function ClubSignIn({ onSignedIn, busy, message }) {
  const [form,setForm]=useState({kind:'member-login',username:'',displayName:'',password:'',inviteCode:'',consent:false});
  const [googleMessage,setGoogleMessage]=useState('');
  const update=(key,value)=>setForm(previous=>({...previous,[key]:value}));
  const submit=async event=>{event.preventDefault();const result=await onSignedIn(form);if(result?.reset)setForm(previous=>({...previous,kind:'member-login',password:'',inviteCode:''}));};
  const registering=form.kind==='register';
  const coach=form.kind==='coach-login';
  const resetting=form.kind==='reset-password';
  const startGoogle=()=>{
    setGoogleMessage('');
    if(registering&&(!/^[a-z0-9._-]{3,24}$/i.test(form.username)||form.displayName.trim().length<2||!form.consent)){setGoogleMessage('For Google registration, enter your chosen username and display name, then accept the club sharing notice.');return;}
    const params=new URLSearchParams({signup:registering?'1':'0'});
    if(registering){params.set('username',form.username);params.set('displayName',form.displayName);params.set('consent','1');}
    window.location.assign(`${clubApiUrl('/api/club/google/start')}?${params}`);
  };
  return <section className="panel club-signin"><p className="eyebrow">UMAT CHESS CLUB</p><h2>{registering?'Join the club':coach?'Coach sign in':'Member sign in'}</h2><p className="muted">Use your personal club account to save reviewed games and learning progress for your coach.</p><form onSubmit={submit}>
    {registering&&<label className="field-label">Display name<input required minLength="2" maxLength="80" value={form.displayName} onChange={e=>update('displayName',e.target.value)} /></label>}
    {(registering||resetting)&&<label className="field-label">{registering?'Club invite code':'Password reset code'}<input required autoComplete="off" value={form.inviteCode} onChange={e=>update('inviteCode',e.target.value)} /></label>}
    {!coach&&!resetting&&<label className="field-label">Username<input required minLength="3" maxLength="24" autoComplete="username" value={form.username} onChange={e=>update('username',e.target.value)} /></label>}
    <label className="field-label">{coach?'Coach password':resetting?'New password':'Password'}<input required minLength={coach?1:10} type="password" autoComplete={registering||resetting?'new-password':'current-password'} value={form.password} onChange={e=>update('password',e.target.value)} /></label>
    {registering&&<label className="club-consent"><input type="checkbox" checked={form.consent} onChange={e=>update('consent',e.target.checked)}/> I understand that my account details and tournament registrations are visible to the UMaT chess coach. Google sign-in shares my verified student email; games are shared only when I submit them.</label>}
    {message&&<p className={message.startsWith("Password changed")?"feedback good":"error-text"} role={message.startsWith("Password changed")?"status":"alert"}>{message}</p>}<button className="btn primary full" disabled={busy||registering&&!form.consent}>{busy?'Please wait…':registering?'Create club account':resetting?'Set new password':coach?'Sign in as coach':'Sign in'}</button>{!coach&&!resetting&&<><button type="button" className="btn secondary full google-signin" onClick={startGoogle}>Continue with UMaT student Google account</button>{googleMessage&&<p className="error-text" role="alert">{googleMessage}</p>}</>}
  </form><div className="club-auth-links">{!coach&&!resetting&&<button className="text-button" onClick={()=>setForm(previous=>({...previous,kind:registering?'member-login':'register'}))}>{registering?'Already a member? Sign in':'Have an invite code? Create an account'}</button>}{!coach&&!registering&&<button className="text-button" onClick={()=>setForm(previous=>({...previous,kind:'reset-password'}))}>I have a reset code</button>}{resetting&&<button className="text-button" onClick={()=>setForm(previous=>({...previous,kind:'member-login'}))}>Back to member sign in</button>}<button className="text-button" onClick={()=>setForm(previous=>({...previous,kind:coach?'member-login':'coach-login'}))}>{coach?'Member sign in':'Coach sign in'}</button></div></section>;
}

function ChessComAccountImport({ onImport }) {
  const [username,setUsername]=useState('');
  const [account,setAccount]=useState(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const lookup=async event=>{
    event.preventDefault();setBusy(true);setError('');setAccount(null);
    try{
      const response=await fetch(clubApiUrl(`/api/chesscom/${encodeURIComponent(username.trim())}`));
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||'Could not load this Chess.com account.');
      setAccount(data);
    }catch(problem){setError(problem.message||'Could not load this Chess.com account.');}
    finally{setBusy(false);}
  };
  return <section className="panel chesscom-import"><div className="panel-heading"><div><p className="eyebrow">CHESS.COM ACCOUNT REVIEW</p><h2>Bring your games into Stockfish review.</h2></div><span className="icon-tile">♟</span></div><p className="muted">Enter a public Chess.com username to view recent games and import a PGN. Games are analysed locally in your browser.</p><form className="chesscom-search" onSubmit={lookup}><label className="field-label" htmlFor="chesscom-username">Chess.com username<input id="chesscom-username" autoComplete="off" minLength="3" maxLength="25" pattern="[A-Za-z0-9_-]{3,25}" required value={username} onChange={event=>setUsername(event.target.value)} placeholder="e.g. Hikaru"/></label><button className="btn primary" disabled={busy||!username.trim()}>{busy?'Loading games…':'Find account'}</button></form>{error&&<p className="error-text" role="alert">{error}</p>}{account&&<><div className="chesscom-account"><div>{account.avatar&&<img src={account.avatar} alt=""/>}<div><strong>{account.username}</strong><a href={account.url} target="_blank" rel="noopener noreferrer">Open Chess.com profile ↗</a></div></div><span>Rapid {account.stats.rapid??'—'} · Blitz {account.stats.blitz??'—'} · Bullet {account.stats.bullet??'—'}</span></div><div className="chesscom-games">{account.games.length?account.games.map((item,index)=><article className="chesscom-game" key={`${item.endTime}-${index}`}><div><strong>{item.white} vs {item.black}</strong><small>{item.result} · {item.timeClass||'Chess.com'}{item.endTime?` · ${new Date(item.endTime*1000).toLocaleDateString()}`:''}</small></div><button className="btn secondary small" onClick={()=>onImport(item.pgn)}>Analyse game</button></article>):<p className="muted">No public games were found in the latest three archive months.</p>}</div></>}</section>;
}

function pgnHeaderValue(pgn, name) {
  return pgn.match(new RegExp(`^\\[${name} \\"([^\\"]*)\\"\\]`, 'm'))?.[1] || '';
}

function LichessAccountImport({ onImport }) {
  const [username,setUsername]=useState('');
  const [account,setAccount]=useState(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');

  const lookup=async event=>{
    event.preventDefault();
    setBusy(true);
    setError('');
    setAccount(null);
    const cleanUsername=username.trim();
    const encoded=encodeURIComponent(cleanUsername);
    try {
      const profile=await fetchLichessJson(`/api/user/${encoded}`);
      const pgnText=await fetchLichessPgn(`/api/games/user/${encoded}?max=10&moves=true&clocks=false&evals=false&opening=false`);
      const games=pgnText
        .replace(/^\uFEFF/, '')
        .split(/(?=^\[Event\s)/m)
        .map(pgn=>pgn.trim())
        .filter(pgn=>pgn && /\d+\.(\.\.)?\s+\S+/.test(pgn))
        .map((pgn,index)=>({
          id:pgnHeaderValue(pgn,'GameId')||`${cleanUsername}-${index}`,
          pgn,
          white:pgnHeaderValue(pgn,'White')||'White',
          black:pgnHeaderValue(pgn,'Black')||'Black',
          result:pgnHeaderValue(pgn,'Result')||'Game',
          date:pgnHeaderValue(pgn,'Date'),
          timeControl:pgnHeaderValue(pgn,'TimeControl'),
        }));
      setAccount({
        username:profile.username||cleanUsername,
        url:`https://lichess.org/@/${encodeURIComponent(profile.username||cleanUsername)}`,
        games,
        perfs:profile.perfs||{},
      });
    } catch(problem) {
      setError(problem.message||'Could not load this Lichess account.');
    } finally {
      setBusy(false);
    }
  };

  return <section className="panel chesscom-import lichess-import">
    <div className="panel-heading"><div><p className="eyebrow">LICHESS ACCOUNT REVIEW</p><h2>Import a public Lichess game.</h2></div><span className="icon-tile">♞</span></div>
    <p className="muted">Enter a public Lichess username to load recent games. They are reviewed locally with Stockfish.</p>
    <form className="chesscom-search" onSubmit={lookup}>
      <label className="field-label" htmlFor="lichess-username">Lichess username<input id="lichess-username" autoComplete="off" minLength="2" maxLength="30" pattern="[A-Za-z0-9_-]{2,30}" required value={username} onChange={event=>setUsername(event.target.value)} placeholder="e.g. DrNykterstein"/></label>
      <button className="btn primary" disabled={busy||!username.trim()}>{busy?'Loading games…':'Find account'}</button>
    </form>
    {error&&<p className="error-text" role="alert">{error}</p>}
    {account&&<>
      <div className="chesscom-account"><div><div><strong>{account.username}</strong><a href={account.url} target="_blank" rel="noopener noreferrer">Open Lichess profile ↗</a></div></div><span>Rapid {account.perfs.rapid?.rating??'—'} · Blitz {account.perfs.blitz?.rating??'—'} · Bullet {account.perfs.bullet?.rating??'—'}</span></div>
      <div className="chesscom-games">{account.games.length?account.games.map(item=><article className="chesscom-game" key={item.id}><div><strong>{item.white} vs {item.black}</strong><small>{item.result}{item.timeControl?` · ${item.timeControl}`:''}{item.date?` · ${item.date}`:''}</small></div><button className="btn secondary small" onClick={()=>onImport(item.pgn)}>Analyse game</button></article>):<p className="muted">No public games were found for this account.</p>}</div>
    </>}
  </section>;
}

function GameAccountImports({ onImport }) {
  const [provider,setProvider]=useState('chesscom');
  return <div className="game-account-imports">
    <div className="provider-tabs" role="tablist" aria-label="Choose a chess game source">
      <button type="button" role="tab" aria-selected={provider==='chesscom'} className={provider==='chesscom'?'selected':''} onClick={()=>setProvider('chesscom')}>Chess.com</button>
      <button type="button" role="tab" aria-selected={provider==='lichess'} className={provider==='lichess'?'selected':''} onClick={()=>setProvider('lichess')}>Lichess</button>
    </div>
    {provider==='chesscom'?<ChessComAccountImport onImport={onImport}/>:<LichessAccountImport onImport={onImport}/>}
  </div>;
}

function TournamentPanel() {
  const [tournaments,setTournaments]=useState([]);
  const [error,setError]=useState('');

  useEffect(()=>{
    clubApi('/api/club/tournaments')
      .then(result=>setTournaments(result.tournaments||[]))
      .catch(problem=>setError(problem.message||'Tournament announcements are temporarily unavailable.'));
  },[]);

  const upcoming=tournaments
    .filter(tournament=>new Date(tournament.starts_at).getTime()>=Date.now())
    .sort((a,b)=>new Date(a.starts_at)-new Date(b.starts_at));

  return <section className="panel club-tournaments">
    <div className="panel-heading">
      <div><p className="eyebrow">CLUB EVENTS</p><h2>Upcoming tournaments</h2></div>
      <span className="pill">{upcoming.length} announced</span>
    </div>
    <p className="tournament-intro">Find the next chance to play, meet other students, and represent UMaT. Dates, format, venue, and entry details will be posted here as the club confirms them.</p>
    {error&&<p className="error-text" role="status">{error}</p>}
    {upcoming.length?upcoming.map(tournament=><article className="tournament-row" key={tournament.id}>
      <div>
        <div className="tournament-title"><strong>{tournament.title}</strong><span className={`pill ${tournament.status==='closed'?'closed':''}`}>{tournament.status==='open'?'Details posted':'Coming soon'}</span></div>
        <small>{new Date(tournament.starts_at).toLocaleString()}</small>
        {tournament.description&&<p>{tournament.description}</p>}
      </div>
    </article>):<div className="tournament-coming-soon"><strong>Watch this space for the next tournament.</strong><p>Registration details and a sign-up form will be added when the next event is ready.</p></div>}
  </section>;
}

function CoachGameReply({ item, onSave, loading }) {
  const [feedback,setFeedback]=useState(item.coach_feedback||'');
  const [focus,setFocus]=useState(item.coach_focus||'');
  const [message,setMessage]=useState('');
  useEffect(()=>{setFeedback(item.coach_feedback||'');setFocus(item.coach_focus||'');setMessage('');},[item.game_hash,item.coach_feedback,item.coach_focus]);
  const submit=async event=>{
    event.preventDefault();setMessage('');
    try{await onSave(item.game_hash,feedback,focus);setMessage('Guidance sent to the member.');}
    catch(error){setMessage(error.message);}
  };
  return <form className="coach-game-reply" onSubmit={submit}>
    <strong>{item.coach_feedback_at?'Update coaching guidance':'Coach this game'}</strong>
    <label className="field-label">Practice focus<select value={focus} onChange={event=>setFocus(event.target.value)}>
      <option value="">Choose a focus (optional)</option><option value="threats">Defending against threats</option><option value="tactics">Tactical scan</option><option value="pawns">Pawn structure</option><option value="endgames">Endgame technique</option>
    </select></label>
    <label className="field-label">Feedback for the member<textarea rows={3} maxLength={2000} value={feedback} onChange={event=>setFeedback(event.target.value)} placeholder="What should they notice or try in their next game?"/></label>
    <button className="btn primary small" type="submit" disabled={loading||(!feedback.trim()&&!focus)}>{loading?'Saving…':'Send guidance'}</button>
    {message&&<small className="share-status" role="status">{message}</small>}
    {item.coach_feedback_at&&<small className="muted">{item.member_acknowledged_at?`Member marked this as worked on ${new Date(item.member_acknowledged_at).toLocaleDateString()}.`:'Waiting for the member to work on this guidance.'}</small>}
  </form>;
}

const CHESS_VIDEO_CHANNELS = [
  { name: 'GothamChess', focus: 'Beginner lessons, openings, and game reviews', url: 'https://www.youtube.com/@GothamChess' },
  { name: 'Chess Academy', focus: 'Chess tutorials and game analysis', url: 'https://www.youtube.com/@chess_learning' },
  { name: 'Remote Chess Academy', focus: 'Strategy, calculation, and improvement plans', url: 'https://www.youtube.com/@RemoteChessAcademy' },
  { name: 'Chessbrah', focus: 'Building Habits and practical opening play', url: 'https://www.youtube.com/@chessbrah' },
  { name: 'ChessNetwork', focus: 'Clear lessons and annotated games', url: 'https://www.youtube.com/@ChessNetwork' },
  { name: 'Hanging Pawns', focus: 'Opening systems and positional ideas', url: 'https://www.youtube.com/@HangingPawns' },
  { name: 'Saint Louis Chess Club', focus: 'Lectures from titled players and coaches', url: 'https://www.youtube.com/@STLChessClub' },
  { name: 'Chess Vibes', focus: 'Accessible lessons and instructive games', url: 'https://www.youtube.com/@ChessVibes' },
];

function ClubLibrary() {
  return <section className="panel club-library-panel">
    <div className="panel-heading">
      <div><p className="eyebrow">CLUB LIBRARY</p><h2>Books and videos</h2></div>
    </div>
    <p className="muted">Browse the club’s reading folder or learn from these chess instructors on YouTube.</p>
    <a className="club-library-drive" href="https://drive.google.com/drive/folders/1g99tDu8l1FwK-A5t5FRFy-1M-tKDQjbs?usp=drive_link" target="_blank" rel="noopener noreferrer">
      <span aria-hidden="true">♧</span><span><strong>UMaT Chess Club books</strong><small>Open the shared Google Drive folder</small></span><span aria-hidden="true">↗</span>
    </a>
    <h3 className="club-library-subtitle">Chess lessons on YouTube</h3>
    <div className="club-video-links">
      {CHESS_VIDEO_CHANNELS.map(channel => <a key={channel.name} href={channel.url} target="_blank" rel="noopener noreferrer">
        <span><strong>{channel.name}</strong><small>{channel.focus}</small></span><span aria-hidden="true">↗</span>
      </a>)}
    </div>
  </section>;
}

function CoachClubDashboard({ members, games, resources, progressRecord, selectedMember, onCreateInvite, onSelectMember, onResetMember, onOpenGame, onSaveFeedback, onAddResource, onRemoveResource, inviteCode, resetCode, loading, message }) {
  const [resource,setResource]=useState({kind:'book',title:'',url:'',note:''});
  const summaries=games.map(game=>{const measured=(game.review||[]).filter(move=>move.forMember===true&&Number.isFinite(move.lossCp));return measured.length?{date:game.reviewed_at,average:Math.round(measured.reduce((sum,move)=>sum+move.lossCp,0)/measured.length)}:null;}).filter(Boolean);
  const recent=summaries.slice(0,5),previous=summaries.slice(5,10);
  const mean=items=>items.length?Math.round(items.reduce((sum,item)=>sum+item.average,0)/items.length):null;
  const recentMean=mean(recent),previousMean=mean(previous);
  const progress=progressRecord?.progress;
  const lessonCount=Object.values(progress?.lessonCompletions||{}).reduce((sum,count)=>sum+(Number(count)||0),0);
  const attemptEntries=Object.values(progress?.attempts||{});
  const attemptCount=attemptEntries.reduce((sum,item)=>sum+(Number(item?.attempts)||0),0);
  const solvedCount=attemptEntries.reduce((sum,item)=>sum+(Number(item?.solved)||0),0);
  const submitResource=async event=>{event.preventDefault();const saved=await onAddResource(resource);if(saved)setResource({kind:'book',title:'',url:'',note:''});};
  return <><section className="panel"><div className="panel-heading"><div><p className="eyebrow">COACH WORKSPACE</p><h2>Club members</h2></div><button className="btn primary" onClick={onCreateInvite} disabled={loading}>Create invite code</button></div>{inviteCode&&<div className="evidence-box"><strong>Shared club invite · up to 100 members · expires in 100 days</strong><p className="club-invite-code">{inviteCode}</p><small>Share this code with your club members. Each registration uses one of its 100 places.</small></div>}{resetCode&&<div className="evidence-box"><strong>One-time password reset · expires in 2 hours</strong><p className="club-invite-code">{resetCode.code}</p><small>Give this code privately to {resetCode.memberName}. It can only be used once.</small></div>}{message&&<p className="error-text">{message}</p>}{members.length?members.map(member=><button className={`club-member-row ${selectedMember?.id===member.id?'selected-skill':''}`} key={member.id} onClick={()=>onSelectMember(member)}><span><strong>{member.display_name}</strong><small>@{member.username}{member.email?` · ${member.email}`:""} · joined {new Date(member.created_at).toLocaleDateString()}</small></span><span>{member.reviewed_games} games sent</span></button>):<p className="muted">No members have joined yet. Create a shared invite code for your club.</p>}</section><ClubLibrary/>{selectedMember&&<section className="panel club-games-panel"><div className="panel-heading"><div><p className="eyebrow">MEMBER GAMES</p><h2>{selectedMember.display_name}</h2></div><div className="button-row"><button className="btn small secondary" onClick={()=>onResetMember(selectedMember)} disabled={loading}>Issue reset code</button><span className="pill">{games.length} saved</span></div></div><div className="coach-progress-grid"><div><strong>{recentMean===null?'—':`${recentMean} cp`}</strong><span>Recent estimated move loss</span><small>Average over {recent.length} recent reviewed game{recent.length===1?'':'s'}</small></div><div><strong>{previousMean===null?'—':`${previousMean} cp`}</strong><span>Earlier estimated move loss</span><small>Average over {previous.length} earlier reviewed game{previous.length===1?'':'s'}</small></div></div>{recentMean!==null&&previousMean!==null&&<p className="coach-progress-summary">Recent estimate {recentMean<previousMean?'decreased':recentMean>previousMean?'increased':'was unchanged'} by {Math.abs(recentMean-previousMean)} cp. This is an engine estimate, not a rating or proof of improvement.</p>}<div className="evidence-box"><strong>Shared learning progress</strong>{progress?<><p>{progress.analyzedGames?.length||0} reviewed games · {progress.patterns?.length||0} flagged moments · {lessonCount} lesson completions · {solvedCount}/{attemptCount} practice solves · {progress.scheduledDrills?.filter(item=>item.status==='mastered').length||0} mastered drills</p><small>Last shared {progressRecord.updatedAt?new Date(progressRecord.updatedAt).toLocaleString():'date unavailable'}. These are member-reported app totals.</small></>:<p className="muted">This member has not chosen to share learning progress yet.</p>}</div>{games.length?games.map(item=><article className="club-game-row" key={item.game_hash}><div className="club-coach-game-head"><div><strong>{item.outcome||'Game review'}</strong><small>{item.mode} · shared {new Date(item.reviewed_at).toLocaleString()} · {item.review?.length?`${item.review.length} engine review records`:'PGN ready to review'}</small></div><button className="btn secondary small" onClick={()=>onOpenGame(item)}>Open game</button></div><CoachGameReply item={item} onSave={onSaveFeedback} loading={loading}/><details><summary>View full move history</summary><pre>{item.pgn}</pre></details></article>):<p className="muted">This member has not submitted any reviewed games yet.</p>}</section>}</>;
}
function reviewPositionKey(fen) { return fen.split(' ').slice(0,4).join(' '); }

function trainingProgressKey(memberId) {
  return memberId ? `${TRAINING_PROGRESS_KEY}:${memberId}` : TRAINING_PROGRESS_KEY;
}

function restoreTrainingProgress(memberId = null) {
  try {
    const saved = JSON.parse(localStorage.getItem(trainingProgressKey(memberId)) || 'null');
    if (saved && typeof saved === 'object') return {
      analyzedGames:Array.isArray(saved.analyzedGames)?saved.analyzedGames:[],
      patterns:Array.isArray(saved.patterns)?saved.patterns:[],
      attempts:saved.attempts&&typeof saved.attempts==='object'?saved.attempts:{},
      scheduledDrills:Array.isArray(saved.scheduledDrills)?saved.scheduledDrills:[],
      lessonCompletions:saved.lessonCompletions&&typeof saved.lessonCompletions==='object'?saved.lessonCompletions:{},
      latestDrill:saved.latestDrill&&typeof saved.latestDrill==='object'?saved.latestDrill:null,
    };
  } catch { /* Use an empty progress record if saved data is unavailable. */ }
  return { analyzedGames:[], patterns:[], attempts:{}, scheduledDrills:[], lessonCompletions:{}, latestDrill:null };
}

function trainingProgressForMember(memberId, sharedProgress) {
  try {
    if(localStorage.getItem(trainingProgressKey(memberId))) return restoreTrainingProgress(memberId);
  } catch { /* Fall back to the progress the member last chose to share. */ }
  return sharedProgress || restoreTrainingProgress(memberId);
}

function reviewFingerprint(pgn) {
  let hash=2166136261;
  for (let i=0;i<pgn.length;i++) hash=Math.imul(hash^pgn.charCodeAt(i),16777619);
  return `game-${(hash>>>0).toString(16)}`;
}

function classifyReviewSkill(item) {
  const position=new Chess(item.before);
  const pieces=position.board().flat().filter(piece=>piece&&piece.type!=='k');
  const queens=pieces.filter(piece=>piece.type==='q').length;
  if (queens===0&&pieces.length<=6) return 'endgames';
  if (/[x+#]/.test(item.bestMove.san)) return 'tactics';
  if (item.san?.startsWith('K')||item.bestMove.san.startsWith('K')) return 'threats';
  const movedPiece=position.get(item.from);
  if (movedPiece?.type==='p') return 'pawns';
  return 'threats';
}

function getOrCreatePlayerId() {
  const storage = { getItem:key=>localStorage.getItem(key), setItem:(key,value)=>localStorage.setItem(key,value) };
  const generateId = () => globalThis.crypto?.randomUUID?.() || 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const random = Math.floor(Math.random() * 16);
    return (char === 'x' ? random : (random & 0x3) | 0x8).toString(16);
  });
  return loadOrCreatePlayerId(storage, generateId);
}

function restoreSession() {
  const fallback = { game:new Chess(), startFen:new Chess().fen(), gameMode:'computer', playerColor:'w', isLiveGame:false, gameOutcome:'', trainingDone:false, skill:'threats' };
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return fallback;
    const { game, startFen } = restoreSavedGame(saved);
    return {
      game,
      startFen:game.history().length ? startFen : game.fen(),
      gameMode:saved.gameMode === 'local' ? 'local' : 'computer',
      playerColor:saved.playerColor === 'b' ? 'b' : 'w',
      isLiveGame:Boolean(saved.isLiveGame),
      gameOutcome:typeof saved.gameOutcome === 'string' ? saved.gameOutcome : '',
      trainingDone:Boolean(saved.trainingDone),
      skill:SKILLS.some(item=>item.id===saved.skill) ? saved.skill : 'threats',
    };
  } catch { return fallback; }
}

function formatReviewScore(score) {
  if (!score) return 'Unavailable';
  if (score.kind === 'mate') {
    const winner = score.mateWinner === 'w' ? 'White' : 'Black';
    const loser = score.mateWinner === 'w' ? 'Black' : 'White';
    return score.mateIn === 0 ? `${loser} is checkmated` : `${winner} mates in ${score.mateIn}`;
  }
  return fmt(score.cp);
}

function createReviewShareText(item, note, pgn) {
  const bestMove=item.bestMove?.san||'No legal engine candidate was returned';
  const line=item.bestMove?.line?.join(' ')||'Unavailable';
  return [
    'BEYOND THE BOARD · GAME REVIEW POSITION',
    `Move ${Math.ceil(item.ply/2)}${item.color==='w'?'.':'…'} · ${item.color==='w'?'White':'Black'} played ${item.san}`,
    `Engine alternative: ${bestMove}`,
    `Stockfish depth ${REVIEW_DEPTH} · before ${formatReviewScore(item.beforeScore)} · after ${formatReviewScore(item.afterScore)}`,
    item.lossCp===null?'Estimated centipawn loss: unavailable':`Estimated loss for the mover: ${item.lossCp} cp${item.severity?` (${item.severity.toLowerCase()})`:''}`,
    `Engine line: ${line}`,
    `FEN before the move: ${item.before}`,
    note?.trim()?`NOTE FOR COACH\n${note.trim()}`:'',
    pgn?.trim()?`FULL GAME PGN\n${pgn.trim()}`:'',
  ].filter(Boolean).join('\n\n');
}

function ReviewRetry({ item, onCompleted }) {
  const [position, setPosition] = useState(() => new Chess(item.before));
  const [selected, setSelected] = useState(null);
  const [feedback, setFeedback] = useState('');
  const [finished, setFinished] = useState(false);
  const expected = item.bestMove?.san;
  const board = position.board();
  const targets = selected ? position.moves({ square:selected, verbose:true }).map(move=>move.to) : [];
  const choose = (square) => {
    if (finished) return;
    const piece = position.get(square);
    if (selected && targets.includes(square)) {
      const move = position.move({ from:selected, to:square, promotion:'q' });
      const correct = Boolean(expected && move.san === expected);
      setFeedback(correct
        ? `Good choice: ${move.san}. Stockfish’s depth-${REVIEW_DEPTH} line continues ${item.bestMove.line.join(' ')}.`
        : `You played ${move.san}. Stockfish preferred ${expected || 'a move not available in its principal variation'}. Compare the resulting positions.`);
      onCompleted?.({ correct, move:move.san });
      setFinished(true); setSelected(null); return;
    }
    if (piece?.color === position.turn()) setSelected(square);
    else setSelected(null);
  };
  return <div className="retry-lesson"><p><strong>Retry this position</strong><br/><span>Choose a move for {item.color==='w'?'White':'Black'} and compare it with Stockfish’s candidate.</span></p>
    <div className="retry-board" role="grid" aria-label="Retry chess position">{board.map((row,r)=>row.map((piece,c)=>{const square=`${'abcdefgh'[c]}${8-r}`;return <button key={square} role="gridcell" aria-label={`${square} ${piece?`${piece.color==='w'?'white':'black'} ${piece.type}`:'empty'}`} className={`square ${(r+c)%2===0?'light':'dark'} ${selected===square?'selected':''} ${targets.includes(square)?'legal-target':''}`} disabled={finished||position.turn()!==item.color} onClick={()=>choose(square)}>{piece&&<span className={`piece ${piece.color==='w'?'white-piece':'black-piece'}`}><PieceGlyph color={piece.color} type={piece.type}/></span>}{targets.includes(square)&&<i className="target-dot"/>}</button>}))}</div>
    {feedback&&<p className="retry-feedback" role="status">{feedback}</p>}{finished&&<button className="btn secondary small" onClick={()=>{setPosition(new Chess(item.before));setSelected(null);setFeedback('');setFinished(false)}}>Try this position again</button>}
  </div>;
}

function ReviewShareCard({ item, pgn, note, onNoteChange }) {
  const [status,setStatus]=useState('');
  const text=createReviewShareText(item,note,pgn);
  const board=new Chess(item.before).board();
  const copy=async()=>{
    try { await navigator.clipboard.writeText(text);setStatus('Analysis card copied. Paste it into a message to your coach or club.'); }
    catch { setStatus('Clipboard access is unavailable here. Download the card instead.'); }
  };
  const download=()=>{
    const blob=new Blob([text],{type:'text/plain;charset=utf-8'});
    const url=URL.createObjectURL(blob);const anchor=document.createElement('a');
    anchor.href=url;anchor.download=`beyond-the-board-move-${item.ply}-analysis.txt`;anchor.click();URL.revokeObjectURL(url);
    setStatus('Analysis card downloaded.');
  };
  return <section className="review-share-card"><div className="panel-heading"><div><p className="eyebrow">SHARE WITH A COACH OR CLUB</p><h3>Position card · move {Math.ceil(item.ply/2)}{item.color==='w'?'.':'…'}</h3></div><span className="icon-tile">↗</span></div><div className="share-card-preview"><div className="share-card-board" role="img" aria-label={`Position before ${item.san}`}>{board.map((row,r)=>row.map((piece,c)=><div key={`${r}-${c}`} className={`square ${(r+c)%2===0?'light':'dark'}`}>{piece&&<span className={`piece ${piece.color==='w'?'white-piece':'black-piece'}`}><PieceGlyph color={piece.color} type={piece.type}/></span>}</div>))}</div><div><strong>{item.color==='w'?'White':'Black'} played {item.san}</strong><p>Engine alternative: <strong>{item.bestMove?.san||'Unavailable'}</strong></p><small>{item.severity||'Reviewed move'} · {item.lossCp===null?'loss unavailable':`${item.lossCp} cp estimated loss`}</small></div></div><label className="field-label" htmlFor="coach-note">Note for your coach</label><textarea id="coach-note" className="share-note" rows={3} value={note} onChange={event=>onNoteChange(event.target.value)} placeholder="What would you like help understanding about this position?"/><div className="button-row"><button className="btn primary" onClick={copy}>Copy analysis card</button><button className="btn secondary" onClick={download}>Download card</button></div>{status&&<p className="share-status" role="status">{status}</p>}<small className="muted">Includes the position FEN, engine line, your note, and the full game PGN for context.</small></section>;
}

function CoachFeedbackCard({ positionKey, entry, sourceGameId, sourceObservation, onSave, onToggleApplied }) {
  const [draft,setDraft]=useState(entry?.feedback||'');
  const [status,setStatus]=useState('');
  useEffect(()=>{setDraft(entry?.feedback||'');setStatus('');},[positionKey]);
  const save=()=>{
    if (!draft.trim()) { setStatus('Add the coach’s feedback before saving.');return; }
    onSave(positionKey,draft,sourceGameId,sourceObservation);setStatus('Coach feedback saved with this position.');
  };
  return <section className="coach-feedback-card"><div className="panel-heading"><div><p className="eyebrow">COACH FEEDBACK</p><h3>{entry?'Saved advice for this position':'Add advice you received'}</h3></div><span className="icon-tile">✎</span></div><label className="field-label" htmlFor="coach-feedback">Paste or write the coach’s reply</label><textarea id="coach-feedback" className="share-note" rows={3} value={draft} onChange={event=>setDraft(event.target.value)} placeholder="What did your coach recommend for this position?"/><div className="button-row"><button className="btn primary" onClick={save}>Save feedback</button>{entry&&<label className="coach-applied-toggle"><input type="checkbox" checked={Boolean(entry.applied)} onChange={event=>onToggleApplied(positionKey,event.target.checked)}/> I’ve applied this advice</label>}</div>{entry&&<p className="coach-feedback-meta">Seen in {entry.seenGames?.length||1} reviewed game(s) · saved {new Date(entry.updatedAt||entry.createdAt).toLocaleDateString()}</p>}{status&&<p className="share-status" role="status">{status}</p>}<small className="muted">Matched by board position, side to move, castling rights, and en-passant square. Move counters may differ.</small></section>;
}

function CoachAdviceProgress({ entries }) {
  const observations=Object.values(entries).filter(entry=>entry?.appliedAt).flatMap(entry=>(entry.observations||[]).map(observation=>({...observation,appliedAt:entry.appliedAt})));
  const before=observations.filter(item=>Date.parse(item.reviewedAt)<Date.parse(item.appliedAt));
  const after=observations.filter(item=>Date.parse(item.reviewedAt)>=Date.parse(item.appliedAt));
  const average=items=>{const measured=items.filter(item=>Number.isFinite(item.lossCp));return measured.length?Math.round(measured.reduce((sum,item)=>sum+item.lossCp,0)/measured.length):null;};
  const beforeAverage=average(before), afterAverage=average(after);
  return <section className="panel coach-progress-panel"><p className="eyebrow">ADVICE FOLLOW-UP</p><h2>Did the pattern change?</h2><p className="muted">Compares reviewed appearances of positions where you marked coach advice as applied. This is a tracking signal, not proof that the advice caused a change.</p><div className="coach-progress-grid"><div><strong>{before.length}</strong><span>before applied</span>{beforeAverage!==null&&<small>{beforeAverage} cp average estimated loss</small>}</div><div><strong>{after.length}</strong><span>after applied</span>{afterAverage!==null&&<small>{afterAverage} cp average estimated loss</small>}</div></div>{after.length>0&&beforeAverage!==null&&afterAverage!==null&&<p className="coach-progress-summary">Estimated loss {afterAverage<beforeAverage?'decreased':afterAverage>beforeAverage?'increased':'was unchanged'} by {Math.abs(afterAverage-beforeAverage)} cp on these repeated positions.</p>}{after.length===0&&<p className="muted">Mark advice as applied, then review another game that reaches the same position to start the comparison.</p>}</section>;
}

function SpacedPracticePanel({ drill, isDue, dueCount, nextScheduled, masteredDrill, attempts, patternCount, analyzedCount, onAttempt, onOpenReview }) {
  if (drill) return <section className="panel personalized-practice">
    <div className="panel-heading"><div><p className="eyebrow">{isDue?'SPACED REVIEW · DUE NOW':'PRACTICE FROM YOUR GAME REVIEW'}</p><h2>Move {Math.ceil(drill.ply/2)}{drill.color==='w'?'.':'…'} {drill.san} · {drill.severity}</h2></div><span className="icon-tile">◎</span></div>
    <p className="muted">{isDue?'This position is due for recall practice. Try to find the improvement before checking the engine line.':`The review flagged this as a ${drill.severity.toLowerCase()} for ${drill.color==='w'?'White':'Black'} (about ${drill.lossCp} centipawns). Try the position, then compare your choice with the engine.`}</p>
    <p className="muted">{SKILLS.find(item=>item.id===drill.skillId)?.name} · flagged in {patternCount} reviewed game(s) · {attempts.attempts} attempt(s), {attempts.solved} correct</p>
    <ReviewRetry key={`${drill.id}-${isDue?'due':'fresh'}`} item={drill} onCompleted={({correct})=>onAttempt(drill,correct)}/>
    {dueCount>1&&<p className="muted">{dueCount-1} more position(s) are due after this one.</p>}
  </section>;
  if (nextScheduled) {
    const lastAttempt=attempts||{};
    return <section className="panel personalized-practice"><p className="eyebrow">SPACED REVIEW</p><h2>Next position due {new Date(nextScheduled.dueAt).toLocaleDateString()}</h2><p className="muted">Your next scheduled recall is in {Math.max(1,nextScheduled.intervalDays)} day(s). {lastAttempt.lastCorrect===undefined?'':lastAttempt.lastCorrect?'Your last attempt was correct.':'Your last attempt missed the engine move; this position is scheduled to return.'}</p><p className="muted">{analyzedCount} distinct game(s) reviewed · {patternCount} pattern(s) recorded · {nextScheduled.streak} consecutive correct recall(s)</p></section>;
  }
  if (masteredDrill) return <section className="panel personalized-practice"><p className="eyebrow">SPACED REVIEW · MASTERED</p><h2>You retained the improvement.</h2><p className="muted">You found the engine move correctly on four spaced recalls. This position is marked mastered. New review findings will keep your practice queue growing.</p><p className="muted">{analyzedCount} distinct game(s) reviewed · {patternCount} pattern(s) recorded</p><button className="btn secondary" onClick={onOpenReview}>Review another game →</button></section>;
  return <section className="panel personalized-practice"><p className="eyebrow">PRACTICE FROM YOUR GAME REVIEW</p><h2>No review position yet</h2><p className="muted">Run a Stockfish review of a game with a missed engine alternative. Beyond the Board will turn the strongest finding into a practice position and track it here.</p><button className="btn primary" onClick={onOpenReview}>Open Game Review →</button><p className="muted">{analyzedCount} distinct game(s) reviewed · {patternCount} skill pattern(s) recorded</p></section>;
}

function TacticalPuzzlePractice() {
  const [puzzleIndex, setPuzzleIndex] = useState(0);
  const [position, setPosition] = useState(() => new Chess(TACTICAL_PUZZLES[0].fen));
  const [selected, setSelected] = useState(null);
  const [solved, setSolved] = useState(false);
  const [feedback, setFeedback] = useState('Choose the move that solves the position.');
  const puzzle = TACTICAL_PUZZLES[puzzleIndex];
  const targets = selected ? position.moves({ square:selected, verbose:true }).map(move=>move.to) : [];
  const choose = square => {
    if (solved) return;
    if (selected && targets.includes(square)) {
      const next = new Chess(position.fen());
      const move = next.move({ from:selected, to:square, promotion:'q' });
      const actual = move && `${move.from}${move.to}${move.promotion || ''}`;
      setSelected(null);
      if (actual === puzzle.move) {
        setPosition(next); setSolved(true); setFeedback(`${move.san} is correct. ${puzzle.explanation}`);
      } else setFeedback('Try again. Look for a forcing check.');
      return;
    }
    if (position.get(square)?.color === position.turn()) setSelected(square);
    else setSelected(null);
  };
  const reset = () => { setPosition(new Chess(puzzle.fen)); setSelected(null); setSolved(false); setFeedback('Choose the move that solves the position.'); };
  const changePuzzle = offset => {
    const nextIndex = (puzzleIndex + offset + TACTICAL_PUZZLES.length) % TACTICAL_PUZZLES.length;
    setPuzzleIndex(nextIndex); setPosition(new Chess(TACTICAL_PUZZLES[nextIndex].fen)); setSelected(null); setSolved(false); setFeedback('Choose the move that solves the position.');
  };
  const board = orientBoard(position.board(), 'w');
  return <section className="panel daily-puzzle"><div className="panel-heading"><div><p className="eyebrow">TACTICAL PRACTICE · {puzzleIndex+1} OF {TACTICAL_PUZZLES.length}</p><h2>{puzzle.title}</h2></div><span className="icon-tile">✧</span></div><p className="muted">{puzzle.prompt} Your puzzle practice is separate from your game history.</p><div className="button-row"><span className="puzzle-themes"><span>{puzzle.theme}</span></span><button className="btn secondary" onClick={reset}>Reset puzzle</button><button className="btn secondary" onClick={()=>changePuzzle(1)}>Next puzzle →</button></div><div className="daily-puzzle-board" role="grid" aria-label={`${puzzle.title} chess puzzle board`}>{board.map((row,r)=>row.map((piece,c)=>{const square=`${'abcdefgh'[c]}${8-r}`;return <button key={square} role="gridcell" aria-label={`${square} ${piece?`${piece.color==='w'?'white':'black'} ${piece.type}`:'empty'}`} className={`square ${(r+c)%2===0?'light':'dark'} ${selected===square?'selected':''} ${targets.includes(square)?'legal-target':''}`} disabled={solved} onClick={()=>choose(square)}>{piece&&<span className={`piece ${piece.color==='w'?'white-piece':'black-piece'}`}><PieceGlyph color={piece.color} type={piece.type}/></span>}{targets.includes(square)&&<i className="target-dot"/>}</button>}))}</div><p className={solved?'feedback good':'feedback'} role="status">{feedback}</p></section>;
}

function SettingsPage({ account, boardStyle, setBoardStyle, pieceStyle, setPieceStyle, computerLevel, setComputerLevel, onSignIn, onSignOut, onOpenReview }) {
  const roleLabel=account?.role==='coach'?'Club coach':account?.role==='member'?'Club member':'Personal workspace';
  const accountMethod=account?.role==='coach'?'Coach password':account?.email?'UMaT student Google account':'Club username and password';

  return <>
    <PageTitle eyebrow="YOUR PREFERENCES" title="Settings" subtitle="Manage your club profile, board appearance, play preferences, and game-data choices."/>
    <div className="settings-page-grid">
      <section className="panel settings-account-card">
        <div className="panel-heading"><div><p className="eyebrow">ACCOUNT</p><h2>Account details</h2></div><span className="icon-tile">◎</span></div>
        {account?<>
          <div className="settings-account-name"><span className="settings-avatar">{(account.displayName||account.username||'A').slice(0,1).toUpperCase()}</span><div><strong>{account.displayName||'Beyond the Board member'}</strong><small>{roleLabel}</small></div></div>
          <dl className="settings-detail-grid">
            <div><dt>Username</dt><dd>{account.username||'—'}</dd></div>
            <div><dt>Email</dt><dd>{account.email||'Not linked'}</dd></div>
            <div><dt>Sign-in method</dt><dd>{accountMethod}</dd></div>
            <div><dt>Club role</dt><dd>{roleLabel}</dd></div>
          </dl>
          <button className="btn secondary" onClick={onSignOut}>Sign out of club account</button>
        </>:<>
          <div className="settings-account-name"><span className="settings-avatar">A</span><div><strong>Personal workspace</strong><small>Games and progress saved in this browser</small></div></div>
          <p className="muted">Sign in with your club account to see your UMaT username, student email, and role here.</p>
          <button className="btn primary" onClick={onSignIn}>Open club sign in</button>
        </>}
      </section>

      <section className="panel settings-preferences-card">
        <div className="panel-heading"><div><p className="eyebrow">PLAY</p><h2>Board and pieces</h2></div></div>
        <label className="settings-field">Board style<select aria-label="Board style" value={boardStyle} onChange={event=>setBoardStyle(event.target.value)}><option value="green">Tournament green</option><option value="sage">Sage and cream</option><option value="blue">Ocean blue</option><option value="walnut">Walnut</option></select></label>
        <label className="settings-field">Piece style<select aria-label="Piece style" value={pieceStyle} onChange={event=>setPieceStyle(event.target.value)}><option value="classic">Classic</option><option value="outlined">Outlined</option><option value="contrast">High contrast</option></select></label>
        <p className="settings-help">Changes are saved in this browser and apply to the board and game reviews.</p>
        <div className={`piece-style-preview pieces-${pieceStyle}`} aria-label="Piece preview"><span>{['p','n','r','q'].map(type=><PieceGlyph key={`w-${type}`} color="w" type={type}/>)}</span><span>{['p','n','r','q'].map(type=><PieceGlyph key={`b-${type}`} color="b" type={type}/>)}</span></div>
      </section>

      <section className="panel settings-preferences-card">
        <div className="panel-heading"><div><p className="eyebrow">COMPUTER PLAY</p><h2>Opponent strength</h2></div></div>
        <label className="settings-field">Playing strength<select aria-label="Computer level" value={computerLevel} onChange={event=>setComputerLevel(event.target.value)}>{COMPUTER_LEVELS.map(level=><option key={level.id} value={level.id}>{level.label}</option>)}</select></label>
        <p className="settings-help">{COMPUTER_LEVELS.find(level=>level.id===computerLevel)?.note} This preference is saved on this device.</p>
      </section>

      <section className="panel settings-preferences-card">
        <div className="panel-heading"><div><p className="eyebrow">CONNECTED PLATFORMS</p><h2>Import a game</h2></div></div>
        <p className="muted">Bring in a public game from Chess.com or Lichess using your username. The app does not ask for either site’s password.</p>
        <button className="btn secondary" onClick={onOpenReview}>Open game review →</button>
      </section>

      <section className="panel settings-privacy-card">
        <div className="panel-heading"><div><p className="eyebrow">PRIVACY &amp; DATA</p><h2>What is shared</h2></div></div>
        <ul className="settings-privacy-list">
          <li>Games and analysis stay in this browser unless you choose to send a game to your club coach.</li>
          <li>Club account details and tournament registrations are visible to the club coach.</li>
          <li>Learning progress is shared separately and only after you choose to share it.</li>
        </ul>
      </section>
    </div>
  </>;
}

function App() {
  const [initialSession] = useState(restoreSession);
  const [page, setPageState] = useState(pageFromLocation);
  const setPage = useCallback(nextPage => {
    const resolvedPage = typeof nextPage === 'function' ? nextPage(page) : nextPage;
    if (!APP_PAGES.includes(resolvedPage)) return;
    if (resolvedPage !== 'Play') setGameFullscreen(false);
    if (resolvedPage !== page) {
      const url = new URL(window.location.href);
      url.hash = resolvedPage.toLowerCase();
      window.history.pushState({ page:resolvedPage }, '', url);
    }
    setPageState(resolvedPage);
  }, [page]);
  const [game, setGame] = useState(() => initialSession.game);
  const [gameStartFen, setGameStartFen] = useState(initialSession.startFen);
  const [fen, setFen] = useState(game.fen());
  const [selected, setSelected] = useState(null);
  const [targets, setTargets] = useState([]);
  const [history, setHistory] = useState(() => initialSession.game.history({ verbose:true }));
  const [playViewPly, setPlayViewPly] = useState(() => initialSession.game.history().length);
  const [reviewPositionPly, setReviewPositionPly] = useState(() => initialSession.game.history().length);
  const [review, setReview] = useState([]);
  const [reviewGameSelected, setReviewGameSelected] = useState(false);
  const [showPlayHistory, setShowPlayHistory] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const [skill, setSkill] = useState(initialSession.skill);
  const [trainingDone, setTrainingDone] = useState(initialSession.trainingDone);
  const [trainingAnswer, setTrainingAnswer] = useState('');
  const [trainingLessonIndex, setTrainingLessonIndex] = useState(() => Math.max(0,TRAINING_LESSONS.findIndex(lesson=>lesson.id===PERSONALIZED_LESSON_BY_SKILL[initialSession.skill])));
  const [trainingFeedback, setTrainingFeedback] = useState('');
  const [trainingProgress, setTrainingProgress] = useState(restoreTrainingProgress);
  const [clockNow, setClockNow] = useState(Date.now());
  const [reviewNotes, setReviewNotes] = useState(() => {
    try { const saved=JSON.parse(localStorage.getItem(REVIEW_NOTES_KEY)||'{}');return saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{}; }
    catch { return {}; }
  });
  const [coachFeedback, setCoachFeedback] = useState(() => {
    try { const saved=JSON.parse(localStorage.getItem(COACH_FEEDBACK_KEY)||'{}');return saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{}; }
    catch { return {}; }
  });
  const [engineState, setEngineState] = useState('Starting local engine…');
  const [engineReady, setEngineReady] = useState(false);
  const [engine, setEngine] = useState(null);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [appInstalled, setAppInstalled] = useState(false);
  const [fenInput, setFenInput] = useState('');
  const [pgnInput, setPgnInput] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [importError, setImportError] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [gameFullscreen, setGameFullscreen] = useState(() => initialSession.isLiveGame && pageFromLocation() === 'Play');
  const [notice, setNotice] = useState('');
  const [computerBusy, setComputerBusy] = useState(false);
  const [gameMode, setGameMode] = useState(initialSession.gameMode);
  const [timeControlId, setTimeControlId] = useState(TIME_CONTROLS[1].id);
  const [boardStyle, setBoardStyle] = useState(() => { try { const value=localStorage.getItem(BOARD_STYLE_KEY); return BOARD_STYLES.includes(value)?value:'green'; } catch { return 'green'; } });
  const [pieceStyle, setPieceStyle] = useState(() => { try { const value=localStorage.getItem(PIECE_STYLE_KEY); return PIECE_STYLES.includes(value)?value:'outlined'; } catch { return 'outlined'; } });
  const [computerLevel, setComputerLevel] = useState(() => { try { const value=localStorage.getItem(COMPUTER_LEVEL_KEY); return COMPUTER_LEVELS.some(level=>level.id===value)?value:'beginner'; } catch { return 'beginner'; } });
  const [adaptiveSkill, setAdaptiveSkill] = useState(() => { try { const value=Number(localStorage.getItem(ADAPTIVE_SKILL_KEY)); return Number.isFinite(value)&&value>=0&&value<=12?value:5; } catch { return 5; } });
  const [playerColor, setPlayerColor] = useState(initialSession.playerColor);
  const [colorChoice, setColorChoice] = useState(initialSession.playerColor);
  const [isLiveGame, setIsLiveGame] = useState(initialSession.isLiveGame);
  const [gameOutcome, setGameOutcome] = useState(initialSession.gameOutcome);
  const [drawOfferBy, setDrawOfferBy] = useState(null);
  const [reviewOrigin, setReviewOrigin] = useState('Home');
  const [onlineState, setOnlineState] = useState(null);
  const [roomCodeInput, setRoomCodeInput] = useState('');
  const [onlineConnecting, setOnlineConnecting] = useState(false);
  const [playerId] = useState(getOrCreatePlayerId);
  const [savedOnlineGames, setSavedOnlineGames] = useState([]);
  const [clubAccount,setClubAccount]=useState(null);
  const [trainingProgressMemberId,setTrainingProgressMemberId]=useState(null);
  const [clubBusy,setClubBusy]=useState(false);
  const [clubMessage,setClubMessage]=useState('');
  const [clubMembers,setClubMembers]=useState([]);
  const [selectedClubMember,setSelectedClubMember]=useState(null);
  const [clubMemberGames,setClubMemberGames]=useState([]);
  const [clubMemberProgress,setClubMemberProgress]=useState(null);
  const [clubResources,setClubResources]=useState([]);
  const [clubProgressConsent,setClubProgressConsent]=useState(false);
  const [clubProgressBusy,setClubProgressBusy]=useState(false);
  const [clubProgressMessage,setClubProgressMessage]=useState('');
  const [clubInviteCode,setClubInviteCode]=useState('');
  const [clubResetCode,setClubResetCode]=useState('');
  const [clubShareBusy,setClubShareBusy]=useState(false);
  const [clubShareMessage,setClubShareMessage]=useState('');
  const [clubGamePgn,setClubGamePgn]=useState('');
  const [showClubDelete,setShowClubDelete]=useState(false);
  const [clubDeletePassword,setClubDeletePassword]=useState('');
  const [studyEntries, setStudyEntries] = useState(() => {
    try { const saved=JSON.parse(localStorage.getItem('beyond-the-board-studies-v1')||'[]');return Array.isArray(saved)?saved:[]; }
    catch { return []; }
  });
  const [studyTitle, setStudyTitle] = useState('');
  const [studyNote, setStudyNote] = useState('');
  const computerBusyRef = useRef(false);
  const computerReplyTimerRef = useRef(null);
  const engineRef = useRef(null);
  const fileRef = useRef(null);
  const onlineSocketRef = useRef(null);
  const onlineFenRef = useRef(null);
  const studyReturnRef = useRef(null);
  const adaptiveResultFenRef = useRef(null);

  useEffect(() => {
    const restorePageFromUrl = () => setPageState(pageFromLocation());
    window.addEventListener('popstate', restorePageFromUrl);
    window.addEventListener('hashchange', restorePageFromUrl);
    return () => {
      window.removeEventListener('popstate', restorePageFromUrl);
      window.removeEventListener('hashchange', restorePageFromUrl);
    };
  }, []);

  useEffect(() => {
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
    setAppInstalled(Boolean(standalone));
    const captureInstallPrompt = event => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    const markInstalled = () => {
      setAppInstalled(true);
      setInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', captureInstallPrompt);
    window.addEventListener('appinstalled', markInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', captureInstallPrompt);
      window.removeEventListener('appinstalled', markInstalled);
    };
  }, []);

  const installApp = async () => {
    if (installPrompt) {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice?.outcome === 'accepted') setAppInstalled(true);
      setInstallPrompt(null);
      return;
    }
    const isIos = /iphone|ipad|ipod/i.test(window.navigator.userAgent);
    setNotice(isIos
      ? 'To install on iPhone or iPad, tap Share in Safari, then choose Add to Home Screen.'
      : 'Open your browser menu and choose Install app or Add to Home screen.');
  };

  useEffect(() => {
    setPlayViewPly(history.length);
    setReviewPositionPly(history.length);
  }, [history.length]);

  useEffect(() => {
    try { localStorage.setItem('beyond-the-board-studies-v1', JSON.stringify(studyEntries)); }
    catch { /* Study notes remain available in this session if browser storage is full. */ }
  }, [studyEntries]);

  useEffect(() => { try { localStorage.setItem(BOARD_STYLE_KEY, boardStyle); } catch {} }, [boardStyle]);
  useEffect(() => { try { localStorage.setItem(PIECE_STYLE_KEY, pieceStyle); } catch {} }, [pieceStyle]);
  useEffect(() => { try { localStorage.setItem(COMPUTER_LEVEL_KEY, computerLevel); } catch {} }, [computerLevel]);
  useEffect(() => { try { localStorage.setItem(ADAPTIVE_SKILL_KEY, String(adaptiveSkill)); } catch {} }, [adaptiveSkill]);

  useEffect(() => {
    if(gameMode!=='computer'||computerLevel!=='adaptive')return;
    let result=null;
    if(gameOutcome){
      if(/draw|stalemate/i.test(gameOutcome))result=0.5;
      else {
        const winner=gameOutcome.match(/\b(white|black) wins\b/i)?.[1]?.toLowerCase();
        if(winner)result=(winner===(playerColor==='w'?'white':'black'))?1:0;
      }
    }else if(game.isCheckmate())result=(game.turn()==='w'?'black':'white')===(playerColor==='w'?'white':'black')?1:0;
    else if(game.isDraw())result=0.5;
    if(result===null||adaptiveResultFenRef.current===game.fen())return;
    adaptiveResultFenRef.current=game.fen();
    if(result===1)setAdaptiveSkill(level=>Math.min(12,level+1));
    else if(result===0)setAdaptiveSkill(level=>Math.max(0,level-1));
  },[game,gameMode,computerLevel,gameOutcome,playerColor]);

  useEffect(() => {
    if(clubAccount&&clubAccount.role!=='member')return;
    if(clubAccount?.role==='member'&&trainingProgressMemberId!==clubAccount.memberId)return;
    try { localStorage.setItem(trainingProgressKey(clubAccount?.role==='member'?clubAccount.memberId:null), JSON.stringify(trainingProgress)); }
    catch { /* Practice progress remains usable in this session if storage is unavailable. */ }
  }, [trainingProgress,clubAccount,trainingProgressMemberId]);

  useEffect(() => {
    try { localStorage.setItem(REVIEW_NOTES_KEY, JSON.stringify(reviewNotes)); }
    catch { /* Coach notes remain usable in this session if browser storage is unavailable. */ }
  }, [reviewNotes]);

  useEffect(() => {
    try { localStorage.setItem(COACH_FEEDBACK_KEY, JSON.stringify(coachFeedback)); }
    catch { /* Coach replies remain usable in this session if browser storage is unavailable. */ }
  }, [coachFeedback]);

  useEffect(() => {
    const timer=setInterval(()=>setClockNow(Date.now()),60_000);
    return ()=>clearInterval(timer);
  },[]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (!['ArrowLeft','ArrowRight'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT','TEXTAREA','SELECT'].includes(target.tagName))) return;
      if ((page === 'Play' || page === 'Studies') && history.length) {
        event.preventDefault();
        setPlayViewPly(ply => Math.max(0, Math.min(history.length, ply + (event.key === 'ArrowLeft' ? -1 : 1))));
      } else if (page === 'Review' && history.length) {
        event.preventDefault();
        setReviewPositionPly(ply => Math.max(0, Math.min(history.length, ply + (event.key === 'ArrowLeft' ? -1 : 1))));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [page, history.length]);

  const refreshSavedGames = useCallback(async () => {
    const base = import.meta.env.DEV
      ? `${window.location.protocol}//${window.location.hostname}:3001`
      : `${window.location.protocol}//${window.location.host}`;
    try {
      const response = await fetch(`${base}/api/games?playerId=${encodeURIComponent(playerId)}`, { cache:'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      setSavedOnlineGames(Array.isArray(data.games) ? data.games : []);
    } catch { /* The online game list is unavailable while its server is offline. */ }
  }, [playerId]);

  useEffect(() => { refreshSavedGames(); }, [refreshSavedGames, onlineState?.fen, onlineState?.status, onlineState?.code]);

  useEffect(()=>{clubApi('/api/club/me').then(async account=>{if(account?.role==='member'){try{const [games,progress]=await Promise.all([clubApi('/api/club/games'),clubApi('/api/club/progress')]);setClubMemberGames(games.games||[]);setClubMemberProgress(progress);setTrainingProgress(trainingProgressForMember(account.memberId,progress.progress));}catch(error){setClubMessage(error.message);setTrainingProgress(trainingProgressForMember(account.memberId,null));}setTrainingProgressMemberId(account.memberId);}else if(account?.role==='coach'){setTrainingProgress(restoreTrainingProgress());try{const result=await clubApi('/api/coach/members');setClubMembers(result.members||[]);}catch(error){setClubMessage(error.message);}}setClubAccount(account);}).catch(()=>setClubAccount(null));},[]);

  useEffect(()=>{if(!clubAccount)return;clubApi('/api/club/resources').then(result=>setClubResources(result.resources||[])).catch(error=>setClubMessage(error.message));},[clubAccount?.role]);

  const signIntoClub=async form=>{
    setClubBusy(true);setClubMessage('');
    try{
      const route=form.kind==='register'?'/api/club/register':form.kind==='reset-password'?'/api/club/reset-password':form.kind==='coach-login'?'/api/coach/login':'/api/club/login';
      const payload=form.kind==='reset-password'?{code:form.inviteCode,password:form.password}:form;
      const result=await clubApi(route,{method:'POST',body:JSON.stringify(payload)});
      if(form.kind==='reset-password'){setClubMessage('Password changed. Sign in with your new password.');return {reset:true};}
      setClubMessage('');setClubInviteCode('');
      if(result.role==='coach'){setTrainingProgress(restoreTrainingProgress());setTrainingProgressMemberId(null);await refreshClubMembers();}
      else {const [saved,progress]=await Promise.all([clubApi('/api/club/games'),clubApi('/api/club/progress')]);setClubMemberGames(saved.games||[]);setClubMemberProgress(progress);setTrainingProgress(trainingProgressForMember(result.memberId,progress.progress));setTrainingProgressMemberId(result.memberId);}
      setClubAccount(result);
      return result;
    }catch(error){setClubMessage(error.message);return null;}
    finally{setClubBusy(false);}
  };

  const refreshClubMembers=async()=>{
    try{const result=await clubApi('/api/coach/members');setClubMembers(result.members||[]);}
    catch(error){setClubMessage(error.message);}
  };

  const addClubResource=async resource=>{
    setClubBusy(true);setClubMessage('');
    try{const result=await clubApi('/api/coach/resources',{method:'POST',body:JSON.stringify(resource)});setClubResources(previous=>[result.resource,...previous]);return true;}
    catch(error){setClubMessage(error.message);return false;}
    finally{setClubBusy(false);}
  };

  const removeClubResource=async id=>{
    setClubBusy(true);setClubMessage('');
    try{await clubApi(`/api/coach/resources/${encodeURIComponent(id)}`,{method:'DELETE'});setClubResources(previous=>previous.filter(item=>item.id!==id));}
    catch(error){setClubMessage(error.message);}
    finally{setClubBusy(false);}
  };

  const refreshClubMemberGames=async()=>{
    setClubBusy(true);setClubMessage('');
    try{const result=await clubApi('/api/club/games');setClubMemberGames(result.games||[]);}
    catch(error){setClubMessage(error.message);}
    finally{setClubBusy(false);}
  };

  const openClubSharedGame=item=>{
    try{
      const shared=parsePgnGame(item.pgn);
      if(!shared.history().length)throw new Error('This submission has no moves to review.');
      onlineSocketRef.current?.close();onlineSocketRef.current=null;
      setOnlineState(null);setOnlineConnecting(false);setGameMode('local');setPlayerColor('w');setColorChoice('w');
      replaceGame(shared,item.pgn);setGameOutcome(item.outcome||shared.getHeaders().Result||'');setIsLiveGame(false);
      setReviewOrigin('Community');setReviewGameSelected(true);setReviewPositionPly(shared.history().length);setPage('Review');
    }catch(error){setClubMessage(`Could not open this submitted game: ${error.message}`);}
  };

  const openClubMember=async member=>{
    setSelectedClubMember(member);setClubMemberGames([]);setClubMemberProgress(null);setClubMessage('');
    try{const [result,progress]=await Promise.all([clubApi(`/api/coach/members/${encodeURIComponent(member.id)}/games`),clubApi(`/api/coach/members/${encodeURIComponent(member.id)}/progress`)]);setClubMemberGames(result.games||[]);setClubMemberProgress(progress);}
    catch(error){setClubMessage(error.message);}
  };

  const createClubInvite=async()=>{
    setClubBusy(true);setClubMessage('');
    try{const result=await clubApi('/api/coach/invites',{method:'POST',body:JSON.stringify({})});setClubInviteCode(result.code);}
    catch(error){setClubMessage(error.message);}
    finally{setClubBusy(false);}
  };

  const saveCoachGameFeedback=async(gameHash,feedback,focus)=>{
    if(clubAccount?.role!=='coach'||!selectedClubMember)throw new Error('Select a member before sending guidance.');
    setClubBusy(true);
    try{
      const result=await clubApi(`/api/coach/members/${encodeURIComponent(selectedClubMember.id)}/games/${encodeURIComponent(gameHash)}/feedback`,{method:'PUT',body:JSON.stringify({feedback,focus})});
      setClubMemberGames(previous=>previous.map(item=>item.game_hash===gameHash?{...item,...result.feedback}:item));
      return result.feedback;
    }finally{setClubBusy(false);}
  };

  const acknowledgeCoachFeedback=async(gameHash)=>{
    setClubBusy(true);setClubMessage('');
    try{
      const result=await clubApi(`/api/club/games/${encodeURIComponent(gameHash)}/acknowledge`,{method:'POST',body:JSON.stringify({})});
      setClubMemberGames(previous=>previous.map(item=>item.game_hash===gameHash?{...item,member_acknowledged_at:result.acknowledgedAt}:item));
    }catch(error){setClubMessage(error.message);}
    finally{setClubBusy(false);}
  };

  const createClubPasswordReset=async member=>{
    setClubBusy(true);setClubMessage('');setClubResetCode(null);
    try{const result=await clubApi(`/api/coach/members/${encodeURIComponent(member.id)}/reset-password`,{method:'POST',body:JSON.stringify({})});setClubResetCode({memberName:member.displayName||member.display_name,code:result.code});}
    catch(error){setClubMessage(error.message);}
    finally{setClubBusy(false);}
  };

  const deleteClubAccount=async()=>{
    if(!clubDeletePassword)return;
    setClubBusy(true);setClubMessage('');
    try{await clubApi('/api/club/delete-account',{method:'POST',body:JSON.stringify({password:clubDeletePassword})});setClubAccount(null);setClubMemberGames([]);setClubMemberProgress(null);setClubDeletePassword('');setShowClubDelete(false);setClubMessage('');setNotice('Your club account and shared games were deleted.');}
    catch(error){setClubMessage(error.message);}
    finally{setClubBusy(false);}
  };

  const submitClubGame=async({pgn,mode,outcome='',reviewRecords=[]})=>{
    if(clubAccount?.role!=='member'||!pgn?.trim())return false;
    setClubShareBusy(true);setClubShareMessage('');
    try{
      const result=await clubApi('/api/club/games',{method:'POST',body:JSON.stringify({pgn:pgn.trim(),mode,outcome,review:reviewRecords})});
      const saved={...clubMemberGames.find(item=>item.game_hash===result.game_hash),...result,pgn:pgn.trim(),mode,outcome,review:reviewRecords,reviewed_at:new Date().toISOString()};
      setClubMemberGames(previous=>[saved,...previous.filter(item=>item.game_hash!==result.game_hash)].slice(0,100));
      setClubShareMessage('Game sent to your coach. Its full move history is now in your submitted games.');
      return true;
    }catch(error){setClubShareMessage(`Could not send the game: ${error.message}`);return false;}
    finally{setClubShareBusy(false);}
  };

  const shareCurrentGameToCoach=async()=>{
    if(clubAccount?.role!=='member'||!history.length)return;
    const memberColor=gameMode==='online'?onlineState?.myColor:gameMode==='computer'?playerColor:null;
    const reviewRecords=review.length===history.length?review.map(item=>({ply:item.ply,san:item.san,color:item.color,forMember:memberColor?item.color===memberColor:null,severity:item.severity||null,lossCp:item.lossCp,bestMoveSan:item.bestMove?.san||null})):[];
    const headers=game.getHeaders();
    await submitClubGame({pgn:game.pgn(),mode:isLiveGame?gameMode:'imported',outcome:gameOutcome||headers.Result||'',reviewRecords});
  };

  const submitPgnGameToCoach=async()=>{
    try{
      const pgn=clubGamePgn.trim();
      const imported=parsePgnGame(pgn);
      if(!imported.history().length)throw new Error('Add a PGN with at least one move.');
      const headers=imported.getHeaders();
      const sent=await submitClubGame({pgn,mode:'imported',outcome:headers.Result||'',reviewRecords:[]});
      if(sent)setClubGamePgn('');
    }catch(error){setClubShareMessage(`Could not read that PGN: ${error.message}`);}
  };

  const shareReviewedGame=async()=>{
    if(clubAccount?.role!=='member'||!review.length||review.length!==history.length)return;
    const pgn=game.pgn();
    const memberColor=gameMode==='online'?onlineState?.myColor:gameMode==='computer'?playerColor:null;
    const reviewRecords=review.map(item=>({ply:item.ply,san:item.san,color:item.color,forMember:memberColor?item.color===memberColor:null,severity:item.severity||null,lossCp:item.lossCp,bestMoveSan:item.bestMove?.san||null}));
    const headers=game.getHeaders();
    await submitClubGame({pgn,mode:gameMode,outcome:gameOutcome||headers.Result||'',reviewRecords});
  };
  const shareLearningProgress=async()=>{
    if(clubAccount?.role!=='member'||!clubProgressConsent)return;
    setClubProgressBusy(true);setClubProgressMessage('');
    try{const result=await clubApi('/api/club/progress',{method:'PUT',body:JSON.stringify({progress:trainingProgress})});setClubMemberProgress({progress:trainingProgress,updatedAt:result.updatedAt});setClubProgressMessage('Your selected learning progress is now shared with your coach.');setClubProgressConsent(false);}
    catch(error){setClubProgressMessage(`Could not share learning progress: ${error.message}`);}
    finally{setClubProgressBusy(false);}
  };

  const signOutOfClub=async()=>{
    try{await clubApi('/api/club/logout',{method:'POST',body:JSON.stringify({})});}catch{}
    setClubAccount(null);setTrainingProgress(restoreTrainingProgress());setTrainingProgressMemberId(null);setClubMembers([]);setSelectedClubMember(null);setClubMemberGames([]);setClubMemberProgress(null);setClubInviteCode('');setClubResetCode(null);setClubProgressConsent(false);setClubProgressMessage('');setClubMessage('');setNotice('You have signed out of the club workspace.');
  };

  useEffect(()=>{
    if(page!=='Community')return;
    if(clubAccount?.role==='coach')refreshClubMembers();
    if(clubAccount?.role==='member')clubApi('/api/club/games').then(result=>setClubMemberGames(result.games||[])).catch(error=>setClubMessage(error.message));
  },[page,clubAccount?.role]);

  useEffect(() => {
    if (gameMode === 'online') return;
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
        pgn:game.pgn(), fen:game.fen(), startFen:gameStartFen,
        moves:game.history({ verbose:true }).map(({from,to,promotion})=>({from,to,promotion})),
        gameMode, playerColor, isLiveGame, gameOutcome, trainingDone, skill,
      }));
    } catch { /* The app remains usable if browser storage is unavailable or full. */ }
  }, [game, gameStartFen, gameMode, playerColor, isLiveGame, gameOutcome, trainingDone, skill]);

  useEffect(() => {
    let worker;
    try {
      worker = new Worker(`${stockfishUrl}#${encodeURIComponent(stockfishWasmUrl)}`);
      engineRef.current = worker;
      worker.onmessage = (event) => {
        const line = typeof event.data === 'string' ? event.data : '';
        if (line === 'uciok') { worker.postMessage('isready'); }
        if (line === 'readyok') { setEngineReady(true); setEngineState('Stockfish ready · local analysis'); }
        // Ignore high-frequency `info` messages here. Updating React state for every
        // Stockfish search line forced the entire app to render repeatedly while thinking.
        // Review-specific listeners handle evaluation output when a review is requested.
        if (line.startsWith('bestmove ') && !computerBusyRef.current) {
          setEngineState('Stockfish ready · local analysis');
        }
      };
      worker.onerror = () => setEngineState('Engine unavailable — board still works; check setup instructions.');
      worker.postMessage('uci');
      setEngine(worker);
    } catch (e) { setEngineState('Engine unavailable — board still works; check setup instructions.'); }
    return () => {
      if (computerReplyTimerRef.current) clearTimeout(computerReplyTimerRef.current);
      onlineSocketRef.current?.close();
      worker?.terminate();
    };
  }, []);

  const replaceGame = useCallback((next, pgn='', startFen=null) => {
    if (computerReplyTimerRef.current) {
      clearTimeout(computerReplyTimerRef.current);
      computerReplyTimerRef.current = null;
    }
    const pgnStartFen = next.getHeaders().FEN || new Chess().fen();
    setGame(next); setGameStartFen(startFen || pgnStartFen); setFen(next.fen()); setHistory(next.history({ verbose:true })); setSelected(null); setTargets([]);
    setGameOutcome(''); setDrawOfferBy(null);
    setReview([]); setReviewError(''); setNotice(''); setTrainingFeedback('');
    if (pgn) setNotice('PGN loaded. Run game review to analyse the moves.');
  }, []);

  const connectOnline = (action, code='') => {
    if (onlineConnecting) return;
    onlineSocketRef.current?.close();
    onlineFenRef.current = null;
    setOnlineConnecting(true); setOnlineState({ status:'connecting' }); setGameMode('online'); setIsLiveGame(true); setGameFullscreen(false); setPage('Play');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const port = import.meta.env.DEV ? ':3001' : window.location.port ? `:${window.location.port}` : '';
    const socket = new WebSocket(`${protocol}//${window.location.hostname}${port}/ws`);
    onlineSocketRef.current = socket;
    socket.onopen = () => socket.send(JSON.stringify(action === 'create'
      ? { type:'create', playerId, timeControl:timeControlId }
      : { type:'join', code, playerId }));
    socket.onmessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === 'error') {
        onlineSocketRef.current = null; socket.close(); setOnlineConnecting(false); setOnlineState(null); setGameMode('computer'); setIsLiveGame(false); setNotice(message.message); return;
      }
      if (message.type !== 'state') return;
      setOnlineConnecting(false); setOnlineState(message); setGameMode('online'); setIsLiveGame(message.status !== 'finished');
      if (message.status === 'active') setGameFullscreen(true);
      setGameOutcome(message.outcome || '');
      if (onlineFenRef.current !== message.fen) {
        let remoteGame;
        try {
          remoteGame = new Chess();
          if (message.pgn) remoteGame.loadPgn(message.pgn);
          if (!message.pgn || remoteGame.fen() !== message.fen) remoteGame = new Chess(message.fen);
        } catch { remoteGame = new Chess(message.fen); }
        setGame(remoteGame); setFen(message.fen); setHistory(remoteGame.history({ verbose:true }));
        setSelected(null); setTargets([]); setReview([]); setReviewError('');
        onlineFenRef.current = message.fen;
      }
    };
    socket.onerror = () => {
      if (onlineSocketRef.current !== socket) return;
      onlineSocketRef.current = null; setOnlineConnecting(false); setOnlineState(null); setGameMode('computer'); setIsLiveGame(false);
      setNotice('Could not connect to the game server. Make sure the app was started with its game server.');
    };
    socket.onclose = () => {
      if (onlineSocketRef.current !== socket) return;
      onlineSocketRef.current = null; setOnlineConnecting(false);
      setOnlineState(previous => previous ? { ...previous, status:'disconnected' } : null);
      setNotice('Connection to the game server was lost. The server clock is paused until a player reconnects.');
    };
  };

  const leaveOnline = () => {
    const socket = onlineSocketRef.current;
    onlineSocketRef.current = null;
    socket?.close();
    setOnlineConnecting(false); setOnlineState(null); setGameMode('computer'); setIsLiveGame(false); setGameFullscreen(false);
    setNotice('You left the online game. Its position and move history remain available for review.');
  };

  const sendOnlineMove = (from, to) => {
    const socket = onlineSocketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type:'move', move:{ from, to, promotion:'q' } }));
  };

  const resignOnline = () => {
    const socket = onlineSocketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type:'resign' }));
  };

  const startNewGame = (chosenColor = resolvePlayerColor(colorChoice)) => {
    if (reviewBusy) return;
    if (onlineSocketRef.current) { onlineSocketRef.current.close(); onlineSocketRef.current = null; }
    setOnlineState(null); setOnlineConnecting(false);
    if (gameMode === 'online') setGameMode('computer');
    computerBusyRef.current = false;
    adaptiveResultFenRef.current = null;
    setComputerBusy(false);
    setPlayerColor(chosenColor);
    replaceGame(new Chess());
    setIsLiveGame(true);
    setGameFullscreen(true);
    setPage('Play');
  };

  const activeComputerSkill = computerLevel==='adaptive'
    ? adaptiveSkill
    : COMPUTER_LEVELS.find(level=>level.id===computerLevel)?.skill??1;

  const requestComputerMove = (position, baseGame = game) => {
    const worker = engineRef.current;
    if (!engineReady || !worker || computerBusyRef.current) {
      if (!engineReady) setNotice('Stockfish is still starting. Please wait a moment before moving.');
      return;
    }
    const thinkingStartedAt = Date.now();
    computerBusyRef.current = true;
    setComputerBusy(true);
    setEngineState('Computer is thinking…');
    const onMessage = (event) => {
      const line = typeof event.data === 'string' ? event.data : '';
      if (!line.startsWith('bestmove ')) return;
      worker.removeEventListener('message', onMessage);
      const uci = line.trim().split(/\s+/)[1];
       if (!uci || uci === '(none)') {
         setNotice('The engine did not return a move. The game may be over.');
         computerBusyRef.current = false;
         setComputerBusy(false);
         setEngineState('Stockfish ready · local analysis');
         return;
       }
       const targetThinkTime = 1000 + Math.random() * 1000;
       const remainingThinkTime = Math.max(0, targetThinkTime - (Date.now() - thinkingStartedAt));
       computerReplyTimerRef.current = setTimeout(() => {
         computerReplyTimerRef.current = null;
         try {
           const next = cloneGameWithHistory(baseGame);
           next.move({ from:uci.slice(0,2), to:uci.slice(2,4), promotion:uci[4] || 'q' });
           replaceGame(next);
         } catch {
           setNotice('The engine returned a move that could not be applied. Start a new game and try again.');
         } finally {
           computerBusyRef.current = false;
           setComputerBusy(false);
           setEngineState('Stockfish ready · local analysis');
         }
       }, remainingThinkTime);
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage('stop');
    worker.postMessage('ucinewgame');
    worker.postMessage(`setoption name Skill Level value ${activeComputerSkill}`);
    worker.postMessage(`position fen ${position}`);
    worker.postMessage('go depth 10');
  };

  useEffect(() => {
    if (engineReady && isLiveGame && gameMode === 'computer' && isComputerTurn(game.turn(), playerColor) && !game.isGameOver()) {
      requestComputerMove(game.fen(), game);
    }
  }, [engineReady, fen, gameMode, isLiveGame, playerColor]);

  const selectSquare = (square) => {
    if (!isLiveGame || gameOutcome || game.isGameOver() || computerBusyRef.current || computerBusy || reviewBusy) return;
    if (gameMode === 'computer' && isComputerTurn(game.turn(), playerColor)) return;
    if (gameMode === 'online' && (!onlineState || onlineState.status !== 'active' || onlineState.myColor !== game.turn())) return;
    const piece = game.get(square);
    if (selected && targets.includes(square)) {
      if (gameMode === 'online') { sendOnlineMove(selected, square); setSelected(null); setTargets([]); return; }
      try {
        const next = cloneGameWithHistory(game);
        next.move({ from:selected, to:square, promotion:'q' });
        replaceGame(next);
        if (gameMode === 'computer' && isComputerTurn(next.turn(), playerColor) && !next.isGameOver()) requestComputerMove(next.fen(), next);
        return;
      } catch { /* invalid move: let the user select another piece */ }
    }
    if (piece && piece.color === game.turn()) {
      setSelected(square);
      setTargets(game.moves({ square, verbose:true }).map(m => m.to));
    } else { setSelected(null); setTargets([]); }
  };

  const choosePlayerColor = (choice) => {
    setColorChoice(choice);
    const color = resolvePlayerColor(choice);
    startNewGame(color);
  };

  const askEngine = (position, depth=12) => {
    const worker = engineRef.current;
    if (!worker || !engineReady) { setReviewError('Stockfish is not ready yet. Wait a moment and try again.'); return; }
    worker.postMessage('stop'); worker.postMessage('ucinewgame'); worker.postMessage(`position fen ${position}`); worker.postMessage(`go depth ${depth}`);
  };

  const playComputer = () => {
    if (!isLiveGame || gameOutcome || reviewBusy || gameMode !== 'computer' || !isComputerTurn(game.turn(), playerColor) || game.isGameOver()) return;
    requestComputerMove(game.fen());
  };

  const openReviewLibrary = () => { setReviewGameSelected(false); setPage('Review'); };
  const openGameReview = () => { setReviewOrigin('Play'); setReviewGameSelected(true); setPage('Review'); };
  const openSavedOnlineGame = (savedGame) => {
    if (savedGame.status !== 'finished') {
      setRoomCodeInput(savedGame.code);
      connectOnline('join', savedGame.code);
      return;
    }
    try {
      const savedPosition = new Chess();
      if (savedGame.pgn) savedPosition.loadPgn(savedGame.pgn);
      else savedPosition.load(savedGame.fen);
      onlineSocketRef.current?.close();
      onlineSocketRef.current = null;
      setOnlineState(null); setOnlineConnecting(false); setGameMode('local');
      setPlayerColor(savedGame.color); setColorChoice(savedGame.color);
      replaceGame(savedPosition);
      setReviewPositionPly(savedPosition.history().length);
      setIsLiveGame(false); setReviewOrigin('Play'); setReviewGameSelected(true); setPage('Review');
      setNotice('Saved online game opened for review.');
    } catch { setNotice('This saved game could not be opened. Its stored PGN or position is invalid.'); }
  };
  const returnFromReview = () => {
    if (reviewOrigin === 'Studies') {
      let backup = null;
      try { backup = localStorage.getItem(STUDY_RETURN_KEY); } catch { /* Use the in-memory snapshot when storage is unavailable. */ }
      if (backup !== null || studyReturnRef.current) {
        try {
          const saved = studyReturnRef.current || (backup ? JSON.parse(backup) : null);
          if (saved) {
            const { game:restored, startFen } = restoreSavedGame(saved);
            setGame(restored); setGameStartFen(restored.history().length?startFen:restored.fen()); setFen(restored.fen()); setHistory(restored.history({ verbose:true }));
            setGameMode(saved.gameMode==='local'?'local':'computer'); setPlayerColor(saved.playerColor==='b'?'b':'w'); setColorChoice(saved.playerColor==='b'?'b':'w');
            setIsLiveGame(Boolean(saved.isLiveGame)); setGameOutcome(typeof saved.gameOutcome==='string'?saved.gameOutcome:''); setTrainingDone(Boolean(saved.trainingDone));
            setSkill(SKILLS.some(item=>item.id===saved.skill)?saved.skill:'threats');
            setReview([]); setReviewPositionPly(restored.history().length);
          }
          try { localStorage.removeItem(STUDY_RETURN_KEY); } catch { /* The restored game is already back in memory. */ }
          studyReturnRef.current = null;
        } catch { try { localStorage.removeItem(STUDY_RETURN_KEY); } catch { /* Ignore unavailable storage. */ } studyReturnRef.current = null; }
      }
    }
    setPage(reviewOrigin);
  };
  const saveStudyPosition = () => {
    const title = studyTitle.trim() || `Position after ${Math.min(playViewPly,history.length)} plies`;
    const entry = {
      id:globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      title, note:studyNote.trim(), fen:displayPosition.fen(), pgn:displayPosition.pgn(),
      savedAt:new Date().toISOString(),
    };
    setStudyEntries(entries=>[entry,...entries]); setStudyTitle(''); setStudyNote('');
  };
  const openStudyEntry = (entry) => {
    if (gameMode === 'online') { setNotice('Leave the online room before opening a saved study.'); return; }
    try {
      const next = entry.pgn ? parsePgnGame(entry.pgn) : parseFenPosition(entry.fen);
      if (!studyReturnRef.current && !localStorage.getItem(STUDY_RETURN_KEY)) {
        studyReturnRef.current = { pgn:game.pgn(), fen:game.fen(), startFen:gameStartFen, moves:game.history({verbose:true}).map(({from,to,promotion})=>({from,to,promotion})), gameMode, playerColor, isLiveGame, gameOutcome, trainingDone, skill };
        try { localStorage.setItem(STUDY_RETURN_KEY, JSON.stringify(studyReturnRef.current)); } catch { /* The in-memory snapshot still protects this session. */ }
      }
      onlineSocketRef.current?.close(); onlineSocketRef.current=null; onlineFenRef.current=null;
      setOnlineState(null); setOnlineConnecting(false); setGameMode('local'); setIsLiveGame(false); setGameOutcome('');
      replaceGame(next, entry.pgn || '', entry.pgn ? null : entry.fen);
      setReviewOrigin('Studies'); setReviewGameSelected(true); setReviewPositionPly(next.history().length); setPage('Review');
    } catch { setNotice('This saved study position could not be opened.'); }
  };
  const deleteStudyEntry = (id) => setStudyEntries(entries=>entries.filter(entry=>entry.id!==id));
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
    if (computerBusyRef.current || computerReplyTimerRef.current) { setReviewError('Wait for the computer to finish its reply before reviewing this game.'); return; }
    if (!history.length) { setReviewError('Play a few moves or import a PGN before reviewing this game.'); return; }
    setReviewBusy(true); setReviewError(''); setReview([]);
    const replay = new Chess(); const positions = [];
    for (const move of history) {
      const before = replay.fen();
      replay.move(move);
      positions.push({ ply:positions.length+1, san:move.san, before, after:replay.fen(), color:move.color, from:move.from, to:move.to });
    }
    const worker = engineRef.current;
    const results = [];
    try {
      worker.postMessage('setoption name Skill Level value 20');
      let beforeScore = await evaluatePosition(worker, positions[0].before);
      for (let i=0; i<positions.length; i++) {
        const p = positions[i];
        const afterScore = await evaluatePosition(worker, p.after);
        const lossCp = reviewLoss(beforeScore, afterScore, p.color);
        const bestMove = bestMoveFromPv(p.before, beforeScore?.pv);
        const previous=results[i-1];
        const moverPerspective=p.color==='w'?1:-1;
        const beforeForMover=beforeScore?.kind==='cp'?beforeScore.cp*moverPerspective:beforeScore?.mateWinner===p.color?10000:-10000;
        const afterForMover=afterScore?.kind==='cp'?afterScore.cp*moverPerspective:afterScore?.mateWinner===p.color?10000:-10000;
        const missedOpportunity=Boolean(previous&&previous.color!==p.color&&previous.lossCp>=100&&beforeForMover>=200&&afterForMover<100&&lossCp>=50);
        const quality=classifyMoveQuality({lossCp,beforeScore,afterScore,color:p.color},missedOpportunity);
        results.push({ ...p, beforeScore, afterScore, lossCp, severity:reviewSeverity(lossCp), quality, missedOpportunity, bestMove });
        setReview([...results]);
        beforeScore = afterScore;
      }
      if (results.length===positions.length) {
        const gameId=reviewFingerprint(game.pgn());
        const reviewPlayerColor=gameMode==='online'?(onlineState?.myColor||playerColor):playerColor;
        const candidates=results.filter(item=>(gameMode==='local'||item.color===reviewPlayerColor)&&item.severity&&item.bestMove&&item.bestMove.san!==item.san);
        const strongestBySkill=new Map();
        for (const item of candidates) {
          const skillId=classifyReviewSkill(item);
          const current=strongestBySkill.get(skillId);
          if (!current||(item.lossCp||0)>(current.item.lossCp||0)) strongestBySkill.set(skillId,{item,skillId});
        }
        const patterns=[...strongestBySkill.values()].map(({item,skillId})=>({gameId,skillId,ply:item.ply,severity:item.severity,lossCp:item.lossCp,playedSan:item.san,bestMoveSan:item.bestMove.san}));
        const drillCandidate=[...strongestBySkill.values()].sort((a,b)=>(b.item.lossCp||0)-(a.item.lossCp||0))[0];
        const latestDrill=drillCandidate?{...drillCandidate.item,skillId:drillCandidate.skillId,id:`${gameId}-${drillCandidate.item.ply}`,gameId,reviewedAt:new Date().toISOString()}:null;
        setTrainingProgress(previous=>({
          ...previous,
          analyzedGames:previous.analyzedGames.includes(gameId)?previous.analyzedGames:[...previous.analyzedGames,gameId].slice(-200),
          patterns:[...previous.patterns.filter(pattern=>!patterns.some(next=>next.gameId===pattern.gameId&&next.skillId===pattern.skillId)),...patterns].slice(-400),
          latestDrill:latestDrill||previous.latestDrill,
        }));
        setCoachFeedback(previous=>{
          let changed=false;
          const next={...previous};
          const reviewedAt=new Date().toISOString();
          for (const item of results) {
            const key=reviewPositionKey(item.before);
            const entry=next[key];
            if (!entry) continue;
            const seenGames=Array.isArray(entry.seenGames)?entry.seenGames:[];
            const observations=Array.isArray(entry.observations)?entry.observations:[];
            const alreadyObserved=observations.some(observation=>observation.gameId===gameId);
            if (alreadyObserved) continue;
            next[key]={...entry,seenGames:seenGames.includes(gameId)?seenGames:[...seenGames,gameId].slice(-100),observations:[...observations,{gameId,reviewedAt,lossCp:item.lossCp,severity:item.severity||null}].slice(-100),lastSeenAt:reviewedAt};
            changed=true;
          }
          return changed?next:previous;
        });
        if (latestDrill) {
          setSkill(latestDrill.skillId);
          const lessonIndex=TRAINING_LESSONS.findIndex(lesson=>lesson.id===PERSONALIZED_LESSON_BY_SKILL[latestDrill.skillId]);
          if (lessonIndex>=0) setTrainingLessonIndex(lessonIndex);
        }
      }
    } catch (e) { setReviewError(e?.message || 'Review was interrupted. Try again.'); }
    finally { worker?.postMessage('stop'); worker?.postMessage(`setoption name Skill Level value ${activeComputerSkill}`); setReviewBusy(false); setEngineState('Stockfish ready · local analysis'); }
  };

  const recordPracticeAttempt = (drill, correct) => {
    setTrainingProgress(previous=>{
      const now=Date.now();
      const old=previous.attempts[drill.id]||{attempts:0,solved:0,streak:0};
      const current=previous.scheduledDrills.find(item=>item.id===drill.id);
      const canSchedule=!current||current.status==='mastered'||Date.parse(current.dueAt)<=now;
      const attempts={...previous.attempts,[drill.id]:{...old,attempts:old.attempts+1,solved:old.solved+(correct?1:0),lastCorrect:correct,lastAttemptAt:new Date(now).toISOString()}};
      if (!canSchedule) return {...previous,attempts};
      const streak=correct?(current?.status==='scheduled'?current.streak+1:1):0;
      const mastered=correct&&streak>=4;
      const intervalDays=mastered?null:correct?[1,3,7][streak-1]||7:1;
      const schedule={id:drill.id,drill,streak,intervalDays,status:mastered?'mastered':'scheduled',dueAt:mastered?null:new Date(now+intervalDays*24*60*60*1000).toISOString(),lastReviewedAt:new Date(now).toISOString()};
      attempts[drill.id]={...attempts[drill.id],streak};
      return {...previous,attempts,scheduledDrills:[...previous.scheduledDrills.filter(item=>item.id!==drill.id),schedule].slice(-200)};
    });
  };

  const saveCoachFeedback = (positionKey, feedback, sourceGameId, sourceObservation) => {
    setCoachFeedback(previous=>{
      const old=previous[positionKey];
      const now=new Date().toISOString();
      const seenGames=Array.isArray(old?.seenGames)?old.seenGames:[];
      const observations=Array.isArray(old?.observations)?old.observations:[];
      const nextObservations=sourceGameId&&sourceObservation&&!observations.some(observation=>observation.gameId===sourceGameId)?[...observations,{gameId:sourceGameId,reviewedAt:now,lossCp:sourceObservation.lossCp,severity:sourceObservation.severity||null}].slice(-100):observations;
      return {...previous,[positionKey]:{feedback:feedback.trim(),applied:Boolean(old?.applied),appliedAt:old?.appliedAt||null,observations:nextObservations,seenGames:sourceGameId&&!seenGames.includes(sourceGameId)?[...seenGames,sourceGameId].slice(-100):seenGames,createdAt:old?.createdAt||now,updatedAt:now,lastSeenAt:sourceGameId?now:old?.lastSeenAt}};
    });
  };

  const setCoachAdviceApplied = (positionKey, applied) => {
    setCoachFeedback(previous=>previous[positionKey]?({...previous,[positionKey]:{...previous[positionKey],applied,appliedAt:applied?(previous[positionKey].appliedAt||new Date().toISOString()):previous[positionKey].appliedAt||null,updatedAt:new Date().toISOString()}}):previous);
  };

  const completeLesson = lessonId => {
    setTrainingDone(true);
    setTrainingProgress(previous=>({...previous,lessonCompletions:{...previous.lessonCompletions,[lessonId]:(previous.lessonCompletions[lessonId]||0)+1}}));
  };

  const openSkillTraining = skillId => {
    setSkill(skillId);
    const lessonIndex=TRAINING_LESSONS.findIndex(lesson=>lesson.id===PERSONALIZED_LESSON_BY_SKILL[skillId]);
    if (lessonIndex>=0) setTrainingLessonIndex(lessonIndex);
    setTrainingAnswer(''); setTrainingFeedback(''); setPage('Training');
  };

  const openImportModal = () => { setImportError(''); setShowImport(value=>true); };

  const loadPgn = (source=pgnInput) => {
    if (reviewBusy) { setImportError('Wait for the current review to finish before loading another game.'); return; }
    setImportError('');
    try {
      const next = parsePgnGame(source);
      if(!next.history().length) throw new Error('This PGN has no moves. FEN loads a single position; use PGN to review a complete game.');
      replaceGame(next, source);
      setReviewPositionPly(next.history().length);
      setIsLiveGame(false);
      setReviewOrigin('Home');
      setReviewGameSelected(true);
      setShowImport(false);
      setNotice(`PGN loaded: ${next.history().length} plies. Run Stockfish review to see move explanations.`);
      setPage('Review');
    } catch (error) {
      const message=`Could not load this PGN: ${error.message}`;
      setPgnInput(String(source||''));
      setImportError(message);
      setNotice(message);
      setShowImport(true);
    }
  };
  const loadFen = () => {
    if (reviewBusy) { setImportError('Wait for the current review to finish before loading another position.'); return; }
    setImportError('');
    try { const next = parseFenPosition(fenInput); replaceGame(next, '', next.fen()); setIsLiveGame(false); setShowImport(false); setPage('Play'); setNotice('Position loaded for inspection. Start a new game to enable live-game controls.'); }
    catch { setImportError('That FEN could not be loaded. Check the six required fields and try again.'); }
  };
  const downloadPgn = () => {
    const blob = new Blob([game.pgn()], { type:'text/plain' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href=url; a.download='beyond-the-board-game.pgn'; a.click(); URL.revokeObjectURL(url);
  };

  const currentReview = review[reviewPositionPly - 1] || null;
  const currentReviewNoteKey = currentReview ? `${reviewFingerprint(game.pgn())}-${currentReview.ply}` : '';
  const currentReviewNote = currentReviewNoteKey ? reviewNotes[currentReviewNoteKey]||'' : '';
  const currentPositionKey = currentReview ? reviewPositionKey(currentReview.before) : '';
  const currentCoachFeedback = currentPositionKey ? coachFeedback[currentPositionKey]||null : null;
  const dueScheduledDrills = trainingProgress.scheduledDrills.filter(item=>item.status==='scheduled'&&Date.parse(item.dueAt)<=clockNow).sort((a,b)=>Date.parse(a.dueAt)-Date.parse(b.dueAt));
  const nextScheduledDrill = trainingProgress.scheduledDrills.filter(item=>item.status==='scheduled'&&Date.parse(item.dueAt)>clockNow).sort((a,b)=>Date.parse(a.dueAt)-Date.parse(b.dueAt))[0]||null;
  const dueScheduledDrill = dueScheduledDrills[0]||null;
  const latestDrillSchedule = trainingProgress.latestDrill?trainingProgress.scheduledDrills.find(item=>item.id===trainingProgress.latestDrill.id):null;
  const freshTrainingDrill = trainingProgress.latestDrill&&!latestDrillSchedule?trainingProgress.latestDrill:null;
  const masteredLatestDrill = latestDrillSchedule?.status==='mastered'?latestDrillSchedule:null;
  const nextScheduledAttempts = nextScheduledDrill?(trainingProgress.attempts[nextScheduledDrill.id]||null):null;
  const trainingDrill = dueScheduledDrill?.drill||freshTrainingDrill;
  const trainingDrillIsDue = Boolean(dueScheduledDrill);
  const trainingDrillAttempts = trainingDrill ? (trainingProgress.attempts[trainingDrill.id]||{attempts:0,solved:0}) : null;
  const countSkillPatternGames = skillId => new Set(trainingProgress.patterns.filter(pattern=>pattern.skillId===skillId).map(pattern=>pattern.gameId)).size;
  const skillPatternGames = countSkillPatternGames(skill);
  const displayPosition = useMemo(() => {
    const view = cloneGameWithHistory(game);
    const ply = page === 'Review' ? reviewPositionPly : Math.min(playViewPly, history.length);
    while (view.history().length > ply) view.undo();
    return view;
  }, [game, page, playViewPly, reviewPositionPly, history.length]);
  const board = useMemo(() => {
    return orientBoard(displayPosition.board(), playerColor);
  }, [displayPosition, playerColor]);
  const activeReviewScore = reviewPositionPly ? review[reviewPositionPly - 1]?.afterScore : review[0]?.beforeScore;
  const browsingPast = page === 'Play' && playViewPly < history.length;
  const whiteEvalPercent = activeReviewScore?.kind === 'mate'
    ? activeReviewScore.mateWinner === 'w' ? 100 : 0
    : activeReviewScore?.kind === 'cp' ? Math.max(0, Math.min(100, 50 + activeReviewScore.cp / 20)) : 50;
  const material = useMemo(() => materialTotals(new Chess(fen).board()), [fen]);
  const claimableDraw = game.isThreefoldRepetition() || game.isDrawByFiftyMoves();
  const localStatus = gameOutcome || (game.isCheckmate() ? `Checkmate — ${game.turn()==='w'?'Black':'White'} wins` : game.isStalemate() ? 'Stalemate — draw' : game.isThreefoldRepetition() ? 'Threefold repetition — draw can be claimed' : game.isDrawByFiftyMoves() ? 'Fifty-move rule — draw can be claimed' : game.isDraw() ? 'Draw' : game.isCheck() ? `${game.turn()==='w'?'White':'Black'} to move · Check` : `${game.turn()==='w'?'White':'Black'} to move`);
  const status = gameMode === 'online'
    ? onlineConnecting ? 'Connecting to the game server…'
      : !onlineState ? 'Choose or create a room to begin'
      : onlineState.status === 'connecting' ? 'Connecting to the game server…'
      : onlineState.status === 'waiting' ? `Room ${onlineState.code} · Waiting for the second player`
      : onlineState.status === 'paused' ? 'Game paused · waiting for a player to reconnect'
      : onlineState.status === 'disconnected' ? 'Connection lost · game state is paused'
      : onlineState.status === 'finished' ? onlineState.outcome || 'Game finished'
      : `${onlineState.myColor === onlineState.turn ? 'Your move' : 'Opponent’s move'} · ${onlineState.turn === 'w' ? 'White' : 'Black'} to move`
    : localStatus;

  const focusBoard = gameFullscreen && page === 'Play' && isLiveGame && !showSettings && (gameMode !== 'online' || onlineState?.status === 'active');
  const analysisMode = page === 'Review' && reviewGameSelected;
  const reviewHeaders = game.getHeaders();
  const analysisBlack = reviewHeaders.Black && reviewHeaders.Black !== '?' && reviewHeaders.Black !== '-' ? reviewHeaders.Black : 'Black';
  const analysisWhite = reviewHeaders.White && reviewHeaders.White !== '?' && reviewHeaders.White !== '-' ? reviewHeaders.White : 'White';
  return <div className={`app-shell${focusBoard?' game-focus-mode':''}${analysisMode?' analysis-mode':''}`}>
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark">♞</span><span>BEYOND<br/>THE BOARD</span></div>
      <nav>{[['Home','⌂'],['Play','♟'],['Review','⌕'],['Studies','▤'],['Journey','↗'],['Training','✧'],['Community','♙']].map(([name,icon])=><button key={name} className={page===name?'nav-item active':'nav-item'} onClick={()=>{setGameFullscreen(false);if(name==='Review')openReviewLibrary();else setPage(name)}}><span>{icon}</span>{name==='Journey'?'Chess Journey':name==='Review'?'Game Review':name}</button>)}<button className={`nav-item settings-nav${page==='Settings'?' active':''}`} onClick={()=>{setGameFullscreen(false);setPage('Settings')}} aria-label="Settings"><span aria-hidden="true">⚙</span>Settings</button></nav>
      <div className="sidebar-bottom"><span className="demo-dot"/> {clubAccount?'UMaT Chess Club':'Personal workspace'} <small>{clubAccount?`Signed in as ${clubAccount.role}`:'Local play · browser saved'}</small></div>
    </aside>
    <main className="main-content">
      <header className="topbar"><div className="crumb">YOUR CHESS JOURNEY <span>/</span> {page.toUpperCase()}</div><div className="topbar-right"><span className="engine-status"><i className={engineReady?'status-dot':'status-dot pending'}/>{engineState}</span>{!appInstalled&&<button className="install-app-button" onClick={installApp} aria-label="Install Beyond the Board">⇩ <span>Install</span></button>}<button className="avatar" aria-label={clubAccount?.displayName||'Personal profile'} onClick={()=>setPage('Community')}>{clubAccount?.displayName?.[0]?.toUpperCase()||'A'}</button></div></header>
      <div className="page-wrap">
        {notice && <div className="notice" role="status">{notice}<button onClick={()=>setNotice('')}>Dismiss</button></div>}
        {page==='Settings'&&<SettingsPage account={clubAccount} boardStyle={boardStyle} setBoardStyle={setBoardStyle} pieceStyle={pieceStyle} setPieceStyle={setPieceStyle} computerLevel={computerLevel} setComputerLevel={setComputerLevel} onSignIn={()=>setPage('Community')} onSignOut={signOutOfClub} onOpenReview={()=>setPage('Review')}/>}
        {page==='Home' && <>
          <section className="hero"><div><p className="eyebrow">PLAY · LEARN · BELONG</p><h1>Every game teaches<br/>you something.</h1><p className="hero-copy">Understand your decisions, practise what matters, and make progress you can see.</p><div className="button-row"><button className="btn primary" onClick={startNewGame}>Play a game <span>→</span></button><button className="btn secondary" onClick={()=>setPage('Journey')}>View Chess Journey</button></div></div><div className="hero-art"><div className="hero-orbit">♞</div><div className="hero-quote">“Progress comes from turning experience into practice.”<small>— Beyond the Board</small></div></div></section>
          <section className="metric-grid"><Metric label="Games reviewed" value={trainingProgress.analyzedGames.length} detail="Your completed Stockfish reviews"/><Metric label="Lessons completed" value={Object.values(trainingProgress.lessonCompletions).reduce((sum,count)=>sum+(Number(count)||0),0)} detail="Across your lessons"/><Metric label="Practice solves" value={Object.values(trainingProgress.attempts).reduce((sum,item)=>sum+(Number(item?.solved)||0),0)} detail="Correct training attempts"/></section>
          <section className="two-col"><div className="panel next-lesson"><div className="panel-heading"><div><p className="eyebrow">RECOMMENDED NEXT</p><h2>{trainingDone?'Keep building tactical vision':'Defending against threats'}</h2></div><span className="icon-tile">◎</span></div><p>Practise checking your opponent’s forcing replies before choosing your own move.</p><div className="lesson-meta"><span>◷ 5 minutes</span><span>·</span><span>Beginner friendly</span></div><button className="btn primary" onClick={()=>setPage('Training')}>Start lesson →</button></div><div className="panel recent"><div className="panel-heading"><h2>Current game</h2><button className="text-button" onClick={openReviewLibrary}>Open review →</button></div>{history.length?<div className="game-row"><div className="mini-board">♜♞♟</div><div className="game-details"><strong>{gameOutcome||'Game in progress'}</strong><small>{Math.ceil(history.length/2)} moves · current session</small></div><button className="btn small secondary" onClick={openGameReview}>Review</button></div>:<p className="muted">No game in this session yet. Start a game or import a PGN to review one.</p>}<button className="btn small secondary" onClick={()=>openImportModal()}>Import a PGN</button></div></section>
          <section className="panel loop-panel"><div><p className="eyebrow">THE PRACTICE-TO-PLAY LOOP</p><h2>Make every game count.</h2></div><div className="loop-steps">{[['01','Play','Make decisions'],['02','Understand','Review key moments'],['03','Practise','Train a specific skill'],['04','Verify','Track patterns over time']].map(([n,t,d])=><div className="loop-step" key={n}><span>{n}</span><strong>{t}</strong><small>{d}</small></div>)}</div></section>
        </>}
        {page==='Play' && <>
          {!focusBoard&&<PageTitle eyebrow={gameMode==='online'?'ONLINE GAME':'PLAY'} title="Make your next move." subtitle={gameMode==='online'?(onlineState?.status==='active'?`Server-validated ${onlineState?.timeControl?.label||'timed play'} · clocks are above the board`:'Choose a time control and create or join a friend room.'):'A local chessboard with legal move validation. Create a room to play a friend online.'} actions={isLiveGame&&(gameMode!=='online'||onlineState?.status==='active')?<button className="btn secondary" onClick={()=>setGameFullscreen(true)}>Focus board ⛶</button>:null}/>}
          {!focusBoard&&<div className="play-mode-switch" role="group" aria-label="Choose how to play"><button className={gameMode==='online'?'selected':''} aria-pressed={gameMode==='online'} onClick={()=>{if(gameMode!=='online'){if(onlineSocketRef.current)leaveOnline();setOnlineState(null);setOnlineConnecting(false);setGameMode('online');setIsLiveGame(false);setGameOutcome('');setGameFullscreen(false);}}}>Play a friend online</button><button className={gameMode!=='online'?'selected':''} aria-pressed={gameMode!=='online'} onClick={()=>{if(gameMode==='online'){if(onlineSocketRef.current)leaveOnline();setGameMode('computer');setIsLiveGame(false);setGameFullscreen(false);}else setGameMode('computer');}}>Play computer</button></div>}
          {!focusBoard&&gameMode==='online'&&<section className="panel online-setup-inline"><div className="panel-heading"><div><p className="eyebrow">PLAY A FRIEND ONLINE</p><h2>Start or join a room</h2></div></div><p className="muted">Choose a time control, then create a room or enter a friend’s code.</p>{onlineConnecting&&<p className="online-setup-status" role="status">Connecting to the game server…</p>}{onlineState?.code&&<div className="room-code"><span>Share this room code</span><strong>{onlineState.code}</strong><small>{onlineState.status==='waiting'?'Waiting for your friend to join.':`${onlineState.players||2} players connected.`}</small></div>}<label className="time-control-picker">Time control<select aria-label="Choose time control" value={timeControlId} onChange={event=>setTimeControlId(event.target.value)} disabled={onlineConnecting||Boolean(onlineState?.code)}>{TIME_CONTROLS.map(control=><option key={control.id} value={control.id}>{control.label}</option>)}</select></label><div className="online-setup-actions">{!onlineState?.code&&<button className="btn primary" onClick={()=>connectOnline('create')} disabled={onlineConnecting}>Create room</button>}<div className="join-room"><input aria-label="Room code" value={roomCodeInput} onChange={event=>setRoomCodeInput(event.target.value.toUpperCase())} placeholder="Enter room code" maxLength={8} disabled={onlineConnecting||Boolean(onlineState?.code)}/><button className="btn secondary" onClick={()=>connectOnline('join',roomCodeInput)} disabled={onlineConnecting||Boolean(onlineState?.code)||roomCodeInput.trim().length!==8}>Join</button></div></div>{onlineState?.code&&<button className="text-button" onClick={leaveOnline}>Cancel room</button>}</section>}
          <section className={`play-layout${gameMode==='online'?' play-layout-online':''}`}>
            <div className="panel board-panel">
              <div className="board-top"><div><strong>{gameMode==='online'?'Online game':gameMode==='computer'?'Play computer':'Local two-player'}</strong><small>{browsingPast?`Browsing after ${playViewPly} plies · use ← / → to navigate`:computerBusy?'Computer is thinking…':status}</small></div><div className="board-top-actions">{gameMode!=='online'&&<><select aria-label="Game mode" className="mode-select" value={gameMode} disabled={reviewBusy} onChange={e=>{setGameMode(e.target.value);startNewGame();}}><option value="computer">Play computer</option><option value="local">Local two-player</option></select><select aria-label="Play as" className="mode-select" value={colorChoice} disabled={reviewBusy} onChange={e=>choosePlayerColor(e.target.value)}><option value="w">White</option><option value="b">Black</option><option value="random">Random</option></select></>}{focusBoard&&<button className="settings-button" onClick={()=>setShowSettings(true)} aria-label="Open game settings"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Z"/><path d="m19.4 13.5 1.1.9-1.4 2.4-1.4-.5a7.8 7.8 0 0 1-1.5.9l-.2 1.5h-2.8l-.3-1.5a7.8 7.8 0 0 1-1.5-.9l-1.4.5-1.4-2.4 1.1-.9a7 7 0 0 1 0-1.8l-1.1-.9 1.4-2.4 1.4.5a7.8 7.8 0 0 1 1.5-.9l.3-1.5h2.8l.2 1.5a7.8 7.8 0 0 1 1.5.9l1.4-.5 1.4 2.4-1.1.9a7 7 0 0 1 0 1.8Z"/></svg><span>Settings</span></button>}{focusBoard&&<button className="btn secondary small exit-focus" onClick={()=>setGameFullscreen(false)}>Exit focus</button>}{history.length>0&&<span className="pill">{history.length} plies</span>}</div></div>
              {!isLiveGame&&<div className="result-banner">No live game is in progress. Start a new game to enable play controls.</div>}
              {gameOutcome&&<div className="result-banner" role="status">{gameOutcome}</div>}
              {isLiveGame&&!gameOutcome&&game.isGameOver()&&!claimableDraw&&<div className="result-banner" role="status">{status}</div>}
              {gameMode==='online'&&onlineState?.clocks&&<div className="online-clocks board-clocks" aria-label="Game clocks"><div className={onlineState?.turn==='w'&&onlineState?.status==='active'?'clock-active':''}><span>White</span><strong>{formatClock(onlineState?.clocks?.w)}</strong></div><div className={onlineState?.turn==='b'&&onlineState?.status==='active'?'clock-active':''}><span>Black</span><strong>{formatClock(onlineState?.clocks?.b)}</strong></div><small>{onlineState?.timeControl?.label||'Game clock'}</small></div>}
              {focusBoard&&<div className="focus-material" aria-label={material.difference===0?'Material equal':`${material.difference>0?'White':'Black'} ahead by piece difference`}><span>Material</span><strong>{material.difference===0?'Equal':`${material.difference>0?'White':'Black'} ahead`}</strong>{piecesForMaterialAdvantage(material.difference).map((type,index)=><i key={`${type}-${index}`} className={`material-piece ${material.difference>0?'black-piece':'white-piece'}`} aria-hidden="true"><PieceGlyph color={material.difference>0?'b':'w'} type={type}/></i>)}</div>}
              <div className={'chessboard board-'+boardStyle+' pieces-'+pieceStyle} role="grid" aria-label="Chessboard">{board.map((row,r)=>row.map((piece,c)=>{const square='abcdefgh'[playerColor==='b'?7-c:c]+(playerColor==='b'?r+1:8-r); const light=(r+c)%2===0; const legal=targets.includes(square);const onlineLocked=gameMode==='online'&&(!onlineState||onlineState.status!=='active'||onlineState.myColor!==game.turn());return <button key={square} role="gridcell" aria-label={square+' '+(piece?piece.color==='w'?'white':'black':'')+' '+(piece?piece.type:'')} className={'square '+(light?'light':'dark')+' '+(selected===square?'selected':'')+' '+(legal?'legal-target':'')} disabled={!isLiveGame||Boolean(gameOutcome)||game.isGameOver()||computerBusy||reviewBusy||onlineLocked||browsingPast} onClick={()=>selectSquare(square)}>{c===0&&<span className="rank-label">{playerColor==='b'?r+1:8-r}</span>}{r===7&&<span className="file-label">{'abcdefgh'[playerColor==='b'?7-c:c]}</span>}{piece&&<span className={'piece '+(piece.color==='w'?'white-piece':'black-piece')}><PieceGlyph color={piece.color} type={piece.type}/></span>}{legal&&<i className="target-dot"/>}</button>}))}</div>
              <div className="board-controls"><button className="btn secondary" onClick={gameMode==='online'?leaveOnline:startNewGame} disabled={reviewBusy}>{gameMode==='online'?'Leave online game':'New game'}</button><button className="btn secondary" onClick={downloadPgn} disabled={!history.length}>Export PGN</button>{focusBoard&&history.length>0&&<button className="btn secondary" onClick={openGameReview}>Review game</button>}{gameMode==='computer'&&<button className="btn primary" disabled={!engineReady||!isLiveGame||Boolean(gameOutcome)||game.isGameOver()||computerBusy||reviewBusy||game.turn()===playerColor} onClick={playComputer}>{computerBusy?'Thinking…':'Request computer move'}</button>}</div>
              {focusBoard&&gameMode==='online'&&onlineState?.status==='active'&&<button className="btn danger focus-resign" onClick={resignOnline}>Resign</button>}
              {focusBoard&&gameMode!=='online'&&isLiveGame&&!gameOutcome&&(!game.isGameOver()||claimableDraw)&&<div className="game-controls focus-game-controls"><button className="btn secondary" onClick={offerDraw} disabled={game.isGameOver()}>Offer draw</button><button className="btn secondary" onClick={claimDraw} disabled={!claimableDraw}>Claim draw</button><button className="btn danger" onClick={resignGame} disabled={game.isGameOver()}>Resign</button></div>}
              {focusBoard&&drawOfferBy&&gameMode==='local'&&isLiveGame&&!gameOutcome&&<div className="draw-offer"><p>{drawOfferBy==='w'?'White':'Black'} has offered a draw. Accept?</p><div className="offer-actions"><button className="btn primary" onClick={()=>respondToDrawOffer(true)}>Accept draw</button><button className="btn secondary" onClick={()=>respondToDrawOffer(false)}>Decline</button></div></div>}
            </div>
            <div className="panel side-panel">
              <h2>Game details</h2><p className="muted">{status}</p>
              {isLiveGame&&<div className="material-panel" aria-live="polite"><div className="panel-heading"><h3>Material balance</h3><span className="material-edge">{material.difference===0?'Equal':`${material.difference>0?'White':'Black'} ahead`}</span></div><div className="material-difference" aria-label={material.difference===0?'Material is equal':`${material.difference>0?'White':'Black'} advantage, shown as equivalent pieces`}>{piecesForMaterialAdvantage(material.difference).length?piecesForMaterialAdvantage(material.difference).map((type,index)=><span key={`${type}-${index}`} className={`material-piece ${material.difference>0?'black-piece':'white-piece'}`} aria-hidden="true"><PieceGlyph color={material.difference>0?'b':'w'} type={type}/></span>):<span className="material-level">No material difference</span>}</div><small>Advantage shown with piece symbols instead of a point total.</small></div>}
              {gameMode==='online'?<div className="online-box"><p className="eyebrow">FRIEND ROOM · {onlineState?.timeControl?.label||'TIME CONTROL'}</p>{onlineState?.code&&<div className="room-code"><span>Share this room code</span><strong>{onlineState.code}</strong></div>}{onlineState?.myColor&&<p className="tiny muted">You are {onlineState.myColor==='w'?'White':'Black'} · {onlineState.players||1} of 2 players connected.</p>}{onlineState?.status==='active'&&<button className="btn danger full" onClick={resignOnline}>Resign</button>}{onlineConnecting&&<p className="tiny muted">Connecting…</p>}</div>:<div className="online-box"><p className="eyebrow">PLAY A FRIEND ONLINE</p><p className="tiny muted">Create a room and share its code. Both players connect to the game server; clocks are checked on the server.</p><label className="time-control-picker">Time control<select aria-label="Choose time control" value={timeControlId} onChange={event=>setTimeControlId(event.target.value)}>{TIME_CONTROLS.map(control=><option key={control.id} value={control.id}>{control.label}</option>)}</select></label><button className="btn secondary full" onClick={()=>connectOnline('create')} disabled={onlineConnecting}>Create room</button><div className="join-room"><input aria-label="Room code" value={roomCodeInput} onChange={e=>setRoomCodeInput(e.target.value.toUpperCase())} placeholder="Enter room code" maxLength={8}/><button className="btn primary" onClick={()=>connectOnline('join',roomCodeInput)} disabled={onlineConnecting||roomCodeInput.trim().length!==8}>Join</button></div></div>}
              <p className="tiny muted player-identity">Anonymous player ID · {playerId.slice(0,8)} · saved in this browser</p>
              <div className="saved-games"><div className="panel-heading"><h3>Saved friend games</h3><button className="text-button" onClick={refreshSavedGames}>Refresh</button></div>{savedOnlineGames.length?savedOnlineGames.map(savedGame=><div className="saved-game-row" key={savedGame.code}><div><strong>{savedGame.color==='w'?'White':'Black'} · {savedGame.code}</strong><small>{savedGame.status==='finished'?`Finished${savedGame.outcome?` · ${savedGame.outcome}`:''}`:savedGame.status==='paused'?'Paused · ready to resume':savedGame.status==='waiting'?'Waiting for an opponent':'In progress'}</small></div><button className="btn small secondary" onClick={()=>openSavedOnlineGame(savedGame)} disabled={savedGame.status==='active'}>{savedGame.status==='finished'?'Review':savedGame.status==='active'?'In progress':'Resume'}</button></div>):<p className="tiny muted">Your online games will appear here.</p>}</div>
              {gameMode!=='online'&&isLiveGame&&!gameOutcome&&(!game.isGameOver()||claimableDraw)&&<div className="game-controls"><button className="btn secondary" onClick={offerDraw} disabled={game.isGameOver()} title={gameMode==='computer'?'Stockfish does not negotiate draw offers in this prototype.':''}>Offer draw</button><button className="btn secondary" onClick={claimDraw} disabled={!claimableDraw}>Claim draw</button><button className="btn danger" onClick={resignGame} disabled={game.isGameOver()}>Resign</button></div>}
              {drawOfferBy&&gameMode==='local'&&isLiveGame&&!gameOutcome&&<div className="draw-offer"><p>{drawOfferBy==='w'?'White':'Black'} has offered a draw. Accept?</p><div className="offer-actions"><button className="btn primary" onClick={()=>respondToDrawOffer(true)}>Accept draw</button><button className="btn secondary" onClick={()=>respondToDrawOffer(false)}>Decline</button></div></div>}
              {history.length>0&&(!isLiveGame||Boolean(gameOutcome)||game.isGameOver())&&<button className="text-button play-history-toggle" aria-expanded={showPlayHistory} onClick={()=>setShowPlayHistory(value=>!value)}>{showPlayHistory?'Hide moves':'Show moves'} · {Math.ceil(history.length/2)}</button>}
              {(showPlayHistory||Boolean(isLiveGame&&!gameOutcome&&!game.isGameOver()))&&<div className="move-list">{history.length?history.reduce((acc,m,i)=>{if(i%2===0)acc.push({num:Math.floor(i/2)+1,w:m.san,b:history[i+1]?.san});else acc[acc.length-1].b=m.san;return acc},[]).map(m=><button className={`move-line ${Math.ceil(playViewPly/2)===m.num?'move-line-active':''}`} key={m.num} onClick={()=>setPlayViewPly(Math.min(history.length,m.num*2))}><span>{m.num}.</span><strong>{m.w}</strong><strong>{m.b||'…'}</strong></button>):<p className="empty-state">Select a piece, then a highlighted destination. Or ask Stockfish to play a move.</p>}</div>}
              <button className="btn primary full" onClick={openGameReview}>Review this game →</button><p className="tiny muted">{gameMode==='online'?'Moves are validated by the server; the room code is only an invitation, with no account or rating.':`Legal moves and draw claims use chess.js. ${gameMode==='computer'?'Stockfish replies automatically after your move.':'Both sides can move on this device.'}`}</p>
            </div>
          </section>
        </>}
        {page==='Review'&&!reviewGameSelected&&<>
          <PageTitle eyebrow="GAME REVIEW" title="Choose a game to review." subtitle="Select a game to open its board and move history. Moves stay hidden until you open a game." actions={<button className="btn secondary" onClick={()=>openImportModal()}>Import PGN / FEN</button>}/>
          <GameAccountImports onImport={loadPgn}/>
          <section className="review-library">
            {history.length>0&&<button className="review-game-card" onClick={()=>{setReviewGameSelected(true);setReviewPositionPly(history.length);}}><span className="review-game-icon">♟</span><span className="review-game-copy"><strong>{gameOutcome||'Previous game'}</strong><small>{gameMode==='online'?'Friend game':gameMode==='computer'?'Play computer':'Local game'} · {Math.ceil(history.length/2)} moves</small></span><span className="review-game-open">Open game →</span></button>}
            {savedOnlineGames.filter(saved=>saved.status==='finished'&&saved.pgn).map(saved=><button key={saved.code} className="review-game-card" onClick={()=>openSavedOnlineGame(saved)}><span className="review-game-icon">♜</span><span className="review-game-copy"><strong>{saved.outcome||'Friend game'}</strong><small>{saved.color==='w'?'White':'Black'} · {saved.code} · finished</small></span><span className="review-game-open">Open game →</span></button>)}
            {!history.length&&!savedOnlineGames.some(saved=>saved.status==='finished'&&saved.pgn)&&<div className="panel review-library-empty"><p>No previous games are available in this browser yet.</p><button className="btn primary" onClick={()=>openImportModal()}>Import a game</button></div>}
          </section>
        </>}
        {page==='Review'&&reviewGameSelected&&<>
          <PageTitle eyebrow="GAME ANALYSIS" title="Review your game." subtitle="Select a move to inspect the position and compare it with Stockfish’s recommendation." actions={<div className="button-row"><button className="btn secondary" onClick={()=>setReviewGameSelected(false)}>Games</button><button className="btn secondary" onClick={returnFromReview}>{reviewOrigin==="Play"?"Back to game":"Back"}</button><button className="btn secondary" onClick={()=>openImportModal()} disabled={reviewBusy}>Import</button></div>}/>
          <section className="review-layout">
            <div className="panel review-board-panel">
              <div className="panel-heading"><div><h2>Position explorer</h2><p className="muted">{Math.ceil(history.length/2)} {Math.ceil(history.length/2)===1?'move':'moves'} in this game</p></div><span className="pill">{reviewBusy?`${review.length}/${history.length} plies reviewed`:review.length?`${review.length} analysed`:'Not analysed'}</span></div>
              <div className="review-board-with-eval"><div className="evaluation-bar" aria-label={activeReviewScore?`Evaluation ${formatReviewScore(activeReviewScore)} from White’s perspective`:'Evaluation unavailable until analysis is run'}><div className="evaluation-white" style={{height:`${whiteEvalPercent}%`}}/><span>{activeReviewScore?formatReviewScore(activeReviewScore):'—'}</span></div><div className="review-board-mini"><div className={'chessboard compact board-'+boardStyle+' pieces-'+pieceStyle}>{board.map((row,r)=>row.map((piece,c)=><div key={`${r}-${c}`} className={`square ${(r+c)%2===0?'light':'dark'}`}>{piece&&<span className={`piece ${piece.color==='w'?'white-piece':'black-piece'}`}><PieceGlyph color={piece.color} type={piece.type}/></span>}</div>))}</div></div></div>
              <div className="analysis-player-strip"><div><small>BLACK</small><strong>{analysisBlack}</strong></div><div className="analysis-result">{gameOutcome||reviewHeaders.Result||'Analysis'}</div><div><small>WHITE</small><strong>{analysisWhite}</strong></div></div>
              <div className="review-game-moves"><div className="analysis-moves-heading"><strong>Moves</strong><small>Select a move to inspect that position</small></div>{history.length?history.reduce((rows,move,index)=>{if(index%2===0)rows.push({number:Math.floor(index/2)+1,white:move,black:history[index+1]||null,whiteIndex:index,blackIndex:index+1});return rows},[]).map(row=><div className="analysis-move-row" key={row.number}><span className="analysis-move-number">{row.number}.</span><button className={reviewPositionPly===row.whiteIndex+1?'selected':''} onClick={()=>setReviewPositionPly(row.whiteIndex+1)}><strong>{row.white.san}</strong><small>{review[row.whiteIndex]?.afterScore?formatReviewScore(review[row.whiteIndex].afterScore):''}</small></button>{row.black?<button className={reviewPositionPly===row.blackIndex+1?'selected':''} onClick={()=>setReviewPositionPly(row.blackIndex+1)}><strong>{row.black.san}</strong><small>{review[row.blackIndex]?.afterScore?formatReviewScore(review[row.blackIndex].afterScore):''}</small></button>:<span/>}</div>):<p className="empty-state">No moves in this game.</p>}</div>
              <div className="move-navigation"><button className="btn secondary small" onClick={()=>setReviewPositionPly(ply=>Math.max(0,ply-1))} disabled={!reviewPositionPly}>← Previous</button><span>{reviewPositionPly} / {history.length} plies · ← / → keys</span><button className="btn secondary small" onClick={()=>setReviewPositionPly(ply=>Math.min(history.length,ply+1))} disabled={reviewPositionPly>=history.length}>Next →</button></div>
              <div className="button-row"><button className="btn primary" onClick={runReview} disabled={reviewBusy||computerBusy||!history.length||!engineReady}>{reviewBusy?'Reviewing moves…':'Run Stockfish review'}</button><button className="btn secondary" onClick={()=>{setReview([]);setReviewError('')}} disabled={reviewBusy}>Clear review</button></div>
              {reviewError&&<p className="error-text">{reviewError}</p>}
              <details className="review-results" open={!analysisMode}>{review.length>0&&<><summary>Move-by-move engine analysis · {review.length} positions</summary><div className="panel-heading"><h3>Evaluation details</h3><span className="muted">White perspective · depth {REVIEW_DEPTH}</span></div><div className="review-list">{review.map(r=><button key={r.ply} className={`review-move ${reviewPositionPly===r.ply?'chosen':''}`} onClick={()=>setReviewPositionPly(r.ply)}><span>{Math.ceil(r.ply/2)}{r.color==='w'?'.':'…'}</span><strong>{r.san}</strong><span className="eval">{formatReviewScore(r.beforeScore)}</span><span className="eval">{formatReviewScore(r.afterScore)}</span><small>{r.severity?`${r.severity} · `:''}{r.lossCp===null?'Mate evaluation or score unavailable; see before and after scores.':`Estimated loss for ${r.color==='w'?'White':'Black'}: ${r.lossCp} cp.`} {r.beforeScore?.pv?`Before line: ${r.beforeScore.pv}`:''}</small></button>)}</div></>}</details>
            </div>
            <div className="panel insight-panel"><p className="eyebrow">REVIEW INSIGHT</p><h2>{currentReview?`Move ${currentReview.ply}: ${currentReview.san}`:reviewPositionPly===0&&history.length?'Starting position':'Start with a real game'}</h2>{currentReview?<><p className="muted">Both positions use Stockfish depth {REVIEW_DEPTH}. Scores are normalized to White’s perspective; centipawn loss is shown only when both scores are centipawns.</p><div className="evaluation-card"><span>Position before the move · White perspective</span><strong>{formatReviewScore(currentReview.beforeScore)}</strong><small>{currentReview.beforeScore?.pv?`Best line: ${currentReview.beforeScore.pv}`:'No principal variation returned.'}</small><span>Position after the move · White perspective</span><strong>{formatReviewScore(currentReview.afterScore)}</strong><small>{currentReview.afterScore?.pv?`Best line: ${currentReview.afterScore.pv}`:'No principal variation returned.'}</small><span>{currentReview.lossCp===null?'Centipawn loss unavailable for mate scores.':`Estimated loss for ${currentReview.color==='w'?'White':'Black'}: ${currentReview.lossCp} cp`}</span></div><div className="move-quality-card"><div><span>Chess.com-style move category</span><strong>{currentReview.quality||'Not analysed'}</strong></div><p>{describeMoveImpact(currentReview)}</p><small>Local Stockfish estimate. Labels such as Brilliant, Great, and Book need extra opening or tactical evidence.</small></div>{currentReview.severity&&<div className="evidence-box"><strong>{currentReview.severity}: what changed</strong><p>The engine’s estimate shifted by {currentReview.lossCp} centipawns against {currentReview.color==='w'?'White':'Black'} after {currentReview.san}. This estimates the position change; it does not identify a specific tactic by itself.</p>{currentReview.bestMove?<p>{currentReview.bestMove.san===currentReview.san?'Stockfish’s candidate matches the move played.':<>Candidate alternative: <strong>{currentReview.bestMove.san}</strong></>}{currentReview.bestMove.line.length>1?` · line: ${currentReview.bestMove.line.join(' ')}`:''}</p>:<p>Stockfish did not return a legal principal-variation move for this position.</p>}</div>}{currentReview.severity&&currentReview.bestMove&&currentReview.bestMove.san!==currentReview.san&&<ReviewRetry key={currentReview.ply} item={currentReview}/>}<ReviewShareCard item={currentReview} pgn={game.pgn()} note={currentReviewNote} onNoteChange={value=>setReviewNotes(previous=>({...previous,[currentReviewNoteKey]:value}))}/><CoachFeedbackCard positionKey={currentPositionKey} entry={currentCoachFeedback} sourceGameId={reviewFingerprint(game.pgn())} sourceObservation={{lossCp:currentReview.lossCp,severity:currentReview.severity}} onSave={saveCoachFeedback} onToggleApplied={setCoachAdviceApplied}/>{clubAccount?.role==="member"&&review.length>0&&<div className="club-share-panel"><p className="muted">This game and move review stay on this device until you choose to share them with your coach.</p><button className="btn primary" onClick={shareReviewedGame} disabled={clubShareBusy||reviewBusy||review.length!==history.length}>{clubShareBusy?"Sharing…":clubMemberGames.some(saved=>saved.pgn===game.pgn())?"Update shared review":"Share with coach"}</button>{clubShareMessage&&<p className="share-status" role="status">{clubShareMessage}</p>}</div>}<button className="btn secondary full" onClick={()=>openSkillTraining('tactics')}>Connect to Chess Journey →</button></>:<><p>{reviewPositionPly===0?'The board shows the position before the first move. Use the arrow keys to step through the game.':'Play a few moves or import a PGN. The review replays the move history and evaluates both sides of each move.'}</p><div className="empty-steps"><span>1</span><div><strong>Play or import</strong><small>Use the live board or load a PGN.</small></div></div><div className="empty-steps"><span>2</span><div><strong>Run paired evaluations</strong><small>Each position before and after a move is analysed at the same depth.</small></div></div><div className="empty-steps"><span>3</span><div><strong>Practise a pattern</strong><small>Use review evidence to choose a training path.</small></div></div></>}</div>
          </section>
        </>}        {page==='Studies' && <><PageTitle eyebrow="STUDY NOTEBOOK" title="Keep the positions worth revisiting." subtitle="Save a position with your own note, then reopen it later for review. Use ← / → to move through the current game before saving."/><section className="study-layout"><div className="panel study-capture"><div className="panel-heading"><div><h2>Current position</h2><p className="muted">After {Math.min(playViewPly,history.length)} of {history.length} plies · saved locally in this browser</p></div></div><div className="review-board-mini"><div className="chessboard compact">{board.map((row,r)=>row.map((piece,c)=><div key={`${r}-${c}`} className={`square ${(r+c)%2===0?'light':'dark'}`}>{piece&&<span className={`piece ${piece.color==='w'?'white-piece':'black-piece'}`}><PieceGlyph color={piece.color} type={piece.type}/></span>}</div>))}</div></div><div className="move-navigation"><button className="btn secondary small" onClick={()=>setPlayViewPly(ply=>Math.max(0,ply-1))} disabled={!playViewPly}>← Previous</button><span>{Math.min(playViewPly,history.length)} / {history.length} plies</span><button className="btn secondary small" onClick={()=>setPlayViewPly(ply=>Math.min(history.length,ply+1))} disabled={playViewPly>=history.length}>Next →</button></div><label className="field-label" htmlFor="study-title">Study title</label><input id="study-title" className="study-input" value={studyTitle} onChange={event=>setStudyTitle(event.target.value)} placeholder="e.g. A better defence on move 12"/><label className="field-label" htmlFor="study-note">Your note</label><textarea id="study-note" className="study-note" value={studyNote} onChange={event=>setStudyNote(event.target.value)} placeholder="What do you want to remember about this position?" rows={3}/><button className="btn primary full" onClick={saveStudyPosition}>Save position and note</button></div><div className="panel study-saved"><div className="panel-heading"><div><h2>Saved studies</h2><p className="muted">{studyEntries.length} saved position{studyEntries.length===1?'':'s'}</p></div></div>{studyEntries.length?studyEntries.map(entry=><article className="study-entry" key={entry.id}><div><strong>{entry.title}</strong><small>{new Date(entry.savedAt).toLocaleDateString()} · {entry.note||'No note added'}</small></div><div className="button-row"><button className="btn small secondary" onClick={()=>openStudyEntry(entry)}>Open in review</button><button className="btn small secondary" onClick={()=>deleteStudyEntry(entry.id)} aria-label={`Delete ${entry.title}`}>Delete</button></div></article>):<p className="empty-state">Save a position from a game to start your notebook. Stored studies stay in this browser and are not shared with Lichess.</p>}<small className="lichess-credit">Inspired by Lichess Studies; entries stay in this browser and are not shared with Lichess.</small></div></section></>}
        {page==='Journey' && <><PageTitle eyebrow="IMPROVE" title="Chess Journey" subtitle="Understand your strengths, inspect evidence, and choose what to practise next."/><section className="metric-grid journey-metrics"><Metric label="Reviewed games" value={trainingProgress.analyzedGames.length||'0'} detail="Saved across sessions"/><Metric label="Current rating" value="—" detail="No rating system connected"/><Metric label="Flagged patterns" value={trainingProgress.patterns.length||'0'} detail="Positions linked to training"/></section><section className="journey-layout"><div className="panel"><div className="panel-heading"><div><h2>Recurring patterns</h2><p className="muted">Counts are based on Stockfish review findings across distinct games.</p></div></div>{SKILLS.map(s=>{const count=countSkillPatternGames(s.id);return <button key={s.id} className={`skill-row ${skill===s.id?'selected-skill':''}`} onClick={()=>setSkill(s.id)}><span className="skill-dot" style={{background:s.color}}/><span className="skill-main"><strong>{s.name}</strong><small>{count} reviewed game{count===1?'':'s'} flagged</small><span className="bar"><i style={{width:`${Math.min(100,count*25)}%`,background:s.color}}/></span></span><span className="chevron">›</span></button>})}</div><div className="panel"><p className="eyebrow">YOUR NEXT STEP</p><h2>{SKILLS.find(s=>s.id===skill)?.name}</h2><p>{SKILLS.find(s=>s.id===skill)?.note}</p><div className="evidence-box"><strong>Evidence status</strong><p>{skillPatternGames?`This pattern has been flagged in ${skillPatternGames} reviewed game${skillPatternGames===1?'':'s'}. Skill labels are estimates based on move and position features.`:'No positions for this skill have been flagged yet. Run a Stockfish review to build evidence.'}</p><button className="text-button" onClick={()=>setPage('Review')}>Open game review →</button></div><button className="btn primary full" onClick={()=>openSkillTraining(skill)}>Practise this skill →</button></div></section><CoachAdviceProgress entries={coachFeedback}/><section className="panel loop-panel"><div><p className="eyebrow">PROGRESS PRINCIPLE</p><h2>Evidence before scores.</h2><p className="muted">Every saved pattern links to a reviewed position, engine alternative and practice attempt.</p></div></section></>}
        {page==='Training' && <><PageTitle eyebrow="TRAINING STUDIO" title="Practise with purpose." subtitle="Choose a short lesson, then build your tactical eye with more than one puzzle."/><section className="training-layout"><div className="panel training-main"><div className="panel-heading lesson-heading"><div className="lesson-prompt"><div className="lesson-number">LESSON {String(trainingLessonIndex+1).padStart(2,'0')} · {TRAINING_LESSONS[trainingLessonIndex].title.toUpperCase()}</div><h2>{TRAINING_LESSONS[trainingLessonIndex].prompt}</h2></div><select aria-label="Choose a lesson" className="lesson-picker" value={trainingLessonIndex} onChange={event=>{setTrainingLessonIndex(Number(event.target.value));setTrainingAnswer('');setTrainingFeedback('')}}>{TRAINING_LESSONS.map((lesson,index)=><option key={lesson.id} value={index}>{String(index+1).padStart(2,'0')} · {lesson.title}</option>)}</select></div><div className="answer-list">{TRAINING_LESSONS[trainingLessonIndex].options.map((option,index)=><label key={option} className={`answer-option ${trainingAnswer===String(index)?'answer-selected':''}`}><input type="radio" name="answer" value={index} checked={trainingAnswer===String(index)} onChange={()=>{setTrainingAnswer(String(index));setTrainingFeedback('')}}/><span className="answer-letter">{String.fromCharCode(65+index)}</span><span>{option}</span></label>)}</div>{trainingFeedback&&<div className={trainingFeedback.startsWith('Correct')?'feedback good':'feedback'}>{trainingFeedback}</div>}<div className="button-row"><button className="btn primary" disabled={!trainingAnswer} onClick={()=>{if(Number(trainingAnswer)===TRAINING_LESSONS[trainingLessonIndex].correct){setTrainingFeedback(`Correct. ${TRAINING_LESSONS[trainingLessonIndex].explanation}`);completeLesson(TRAINING_LESSONS[trainingLessonIndex].id)}else setTrainingFeedback('Not quite. Try the hint and review the choices.')}}>Check answer</button><button className="btn secondary" onClick={()=>setTrainingFeedback(`Hint: ${TRAINING_LESSONS[trainingLessonIndex].hint}`)}>Show hint</button></div></div><div className="panel"><p className="eyebrow">WHY THIS LESSON?</p><h2>{SKILLS.find(s=>s.id===skill)?.name}</h2><p>{SKILLS.find(s=>s.id===skill)?.note}</p><div className="evidence-box"><strong>Evidence from your reviews</strong><p>{skillPatternGames?`This pattern has appeared in ${skillPatternGames} reviewed game${skillPatternGames===1?'':'s'}.`:'No positions for this skill have been flagged yet. Review a game to look for one.'}</p><small>{TRAINING_LESSONS[trainingLessonIndex].title}: {trainingProgress.lessonCompletions[TRAINING_LESSONS[trainingLessonIndex].id]||0} completed</small></div><button className="btn secondary full" onClick={()=>setPage('Journey')}>Back to Chess Journey</button></div></section><SpacedPracticePanel drill={trainingDrill} isDue={trainingDrillIsDue} dueCount={dueScheduledDrills.length} nextScheduled={nextScheduledDrill} masteredDrill={masteredLatestDrill} attempts={trainingDrillAttempts||nextScheduledAttempts} patternCount={trainingProgress.patterns.length} analyzedCount={trainingProgress.analyzedGames.length} onAttempt={recordPracticeAttempt} onOpenReview={()=>setPage('Review')} /><TacticalPuzzlePractice/></>}
        {page==='Community' && <><PageTitle eyebrow="UMAT CHESS CLUB" title="Learn together." subtitle="Members can send games for your review and choose separately whether to share their learning progress." actions={clubAccount?<button className="btn secondary" onClick={signOutOfClub}>Sign out · {clubAccount.displayName}</button>:null}/>{!clubAccount?<ClubSignIn onSignedIn={signIntoClub} busy={clubBusy} message={clubMessage}/>:clubAccount.role==='coach'?<><TournamentPanel/><CoachClubDashboard members={clubMembers} games={clubMemberGames} resources={clubResources} onAddResource={addClubResource} onRemoveResource={removeClubResource} progressRecord={clubMemberProgress} selectedMember={selectedClubMember} onCreateInvite={createClubInvite} onSelectMember={openClubMember} inviteCode={clubInviteCode} resetCode={clubResetCode} onResetMember={createClubPasswordReset} onOpenGame={openClubSharedGame} onSaveFeedback={saveCoachGameFeedback} loading={clubBusy} message={clubMessage}/></>:<><TournamentPanel/><section className="metric-grid journey-metrics"><Metric label="Games sent to coach" value={clubMemberGames.length} detail="Visible to your club coach"/><Metric label="Practice reviews" value={trainingProgress.analyzedGames.length} detail="Saved on this device"/><Metric label="Flagged moments" value={trainingProgress.patterns.length} detail="From Stockfish reviews"/></section><section className="panel"><p className="eyebrow">MEMBER SPACE</p><h2>Welcome, {clubAccount.displayName}.</h2><p className="muted">Games stay private until you send them. Your coach can receive games played here or PGNs from another chess app; engine analysis is optional.</p><ClubLibrary/><section className="panel club-submit-panel"><div className="panel-heading"><div><p className="eyebrow">SEND A GAME</p><h3>Share a game with your coach</h3></div><span className="icon-tile">↗</span></div>{history.length>0&&<div className="club-submit-current"><div><strong>Current game in Beyond the Board</strong><small>{Math.ceil(history.length/2)} moves · {isLiveGame&&!gameOutcome?'game in progress':'ready to share'}</small></div><button className="btn primary" onClick={shareCurrentGameToCoach} disabled={clubShareBusy}>{clubShareBusy?'Sending…':clubMemberGames.some(saved=>saved.pgn===game.pgn())?'Update submitted game':'Send current game'}</button></div>}<label className="field-label" htmlFor="club-game-pgn">Or paste a game PGN from Chess.com, Lichess, or another app</label><textarea id="club-game-pgn" className="club-game-pgn-input" value={clubGamePgn} onChange={event=>setClubGamePgn(event.target.value)} placeholder={'[Event "Online game"]\n1. e4 e5 2. Nf3 Nc6'} rows={6} maxLength={250000}/><div className="button-row"><button className="btn primary" onClick={submitPgnGameToCoach} disabled={clubShareBusy||!clubGamePgn.trim()}>{clubShareBusy?'Sending…':'Send PGN to coach'}</button><small className="muted">This sends only the game move history. Engine review is optional; learning progress is shared separately.</small></div>{clubShareMessage&&<p className="share-status" role="status">{clubShareMessage}</p>}</section><div className={`evidence-box member-progress-share${clubMemberProgress?.progress ? ' is-shared' : ''}`}><strong>{clubMemberProgress?.progress ? (JSON.stringify(clubMemberProgress.progress)===JSON.stringify(trainingProgress) ? 'Progress shared with your coach' : 'Your progress has changed since sharing') : 'Share learning progress'}</strong><p>Your account has {trainingProgress.analyzedGames.length} reviewed games, {trainingProgress.patterns.length} flagged moments, {Object.values(trainingProgress.lessonCompletions).reduce((sum,count)=>sum+(Number(count)||0),0)} lesson completions, and {Object.values(trainingProgress.attempts).reduce((sum,item)=>sum+(Number(item?.solved)||0),0)} practice solves.</p><label className="club-consent"><input type="checkbox" checked={clubProgressConsent} onChange={event=>setClubProgressConsent(event.target.checked)}/> I reviewed these totals and want to share this account’s progress with my coach.</label><button className="btn primary" onClick={shareLearningProgress} disabled={!clubProgressConsent||clubProgressBusy||(!!clubMemberProgress?.progress&&JSON.stringify(clubMemberProgress.progress)===JSON.stringify(trainingProgress))}>{clubProgressBusy?'Sharing…':clubMemberProgress?.progress?'Share updated progress':'Share learning progress with coach'}</button>{clubMemberProgress?.updatedAt&&<small>Last shared {new Date(clubMemberProgress.updatedAt).toLocaleString()}.</small>}{clubProgressMessage&&<p className="share-status" role="status">{clubProgressMessage}</p>}</div><div className="panel-heading"><h3>Your submitted games</h3><div className="button-row"><button className="btn small secondary" onClick={refreshClubMemberGames} disabled={clubBusy}>{clubBusy?"Refreshing…":"Refresh feedback"}</button><button className="text-button" onClick={()=>{setShowClubDelete(value=>!value);setClubDeletePassword(String())}} disabled={clubBusy}>Delete club account and shared games</button></div></div>{showClubDelete&&<div className="evidence-box"><label className="field-label">Enter your password to confirm<input type="password" autoComplete="current-password" value={clubDeletePassword} onChange={event=>setClubDeletePassword(event.target.value)}/></label><button className="btn danger" onClick={deleteClubAccount} disabled={clubBusy||!clubDeletePassword}>Permanently delete account and shared games</button></div>}{clubMemberGames.length?clubMemberGames.map(item=><article className="club-game-row" key={item.game_hash}><div><strong>{item.outcome||'Game review'}</strong><small>{item.mode} · shared {new Date(item.reviewed_at).toLocaleString()} · {item.review?.length?`${item.review.length} engine review records`:'PGN sent · analysis optional'}</small></div><details><summary>View full move history</summary><pre>{item.pgn}</pre></details>{(item.coach_feedback||item.coach_focus)&&<div className="member-coach-guidance"><strong>Guidance from your coach</strong>{item.coach_focus&&<p>Practice focus: {({threats:"Defending against threats",tactics:"Tactical scan",pawns:"Pawn structure",endgames:"Endgame technique"})[item.coach_focus]||item.coach_focus}</p>}{item.coach_focus&&<button className="btn primary small" onClick={()=>openSkillTraining(item.coach_focus)}>Practise this focus →</button>}{item.coach_feedback&&<p>{item.coach_feedback}</p>}<small>{item.member_acknowledged_at?`You marked this as worked on ${new Date(item.member_acknowledged_at).toLocaleDateString()}.`:`Sent ${new Date(item.coach_feedback_at).toLocaleDateString()}.`}</small>{!item.member_acknowledged_at&&<button className="btn secondary small" onClick={()=>acknowledgeCoachFeedback(item.game_hash)} disabled={clubBusy}>I’ve worked on this</button>}</div>}</article>):<p className="muted">No games submitted yet. Send a current game or paste a PGN above to share one with your coach.</p>}</section></>}</>}
      </div>
    </main>
    {showSettings&&<div className="modal-backdrop" role="presentation" onClick={event=>{if(event.target===event.currentTarget)setShowSettings(false)}}><div className="modal game-settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title"><div className="panel-heading"><div><p className="eyebrow">YOUR GAME</p><h2 id="settings-title">Settings</h2></div><button className="close-button" onClick={()=>setShowSettings(false)} aria-label="Close settings">×</button></div><section className="settings-section"><h3>Board appearance</h3><label className="settings-field">Board squares<select aria-label="Board style" value={boardStyle} onChange={event=>setBoardStyle(event.target.value)}><option value="green">Tournament green</option><option value="sage">Sage and cream</option><option value="blue">Ocean blue</option><option value="walnut">Walnut</option></select></label><div className="board-style-preview" aria-hidden="true"><span className={`preview-checker preview-${boardStyle}`}><i/><i/><i/><i/></span><span>{boardStyle==='green'?'Tournament green':boardStyle==='sage'?'Sage and cream':boardStyle==='blue'?'Ocean blue':'Walnut'}</span></div><label className="settings-field">Chess pieces<select aria-label="Piece style" value={pieceStyle} onChange={event=>setPieceStyle(event.target.value)}><option value="classic">Classic</option><option value="outlined">Tournament outline</option><option value="contrast">High contrast</option></select></label><div className={`piece-style-preview pieces-${pieceStyle}`} aria-label="Piece preview"><span className="white-piece">♙ ♘ ♖ ♕</span><span className="black-piece">♟ ♞ ♜ ♛</span></div></section>{gameMode==='computer'&&<section className="settings-section"><h3>Computer opponent</h3><label className="settings-field">Playing strength<select aria-label="Computer level" value={computerLevel} onChange={event=>setComputerLevel(event.target.value)}>{COMPUTER_LEVELS.map(level=><option key={level.id} value={level.id}>{level.label}</option>)}</select></label><p className="settings-help">{COMPUTER_LEVELS.find(level=>level.id===computerLevel)?.note}</p>{computerLevel==='adaptive'&&<p className="adaptive-strength">Current adaptive strength <strong>Level {adaptiveSkill}</strong><br/><small>Changes after completed games on this device.</small></p>}</section>}<div className="settings-actions"><button className="btn primary" onClick={()=>setShowSettings(false)}>Done</button></div></div></div>}
        {showImport&&<div className="modal-backdrop" role="presentation" onClick={(e)=>{if(e.target===e.currentTarget)setShowImport(false)}}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="import-title"><div className="panel-heading"><h2 id="import-title">Import a game or position</h2><button className="close-button" onClick={()=>setShowImport(false)} aria-label="Close">×</button></div><p className="muted">PGN includes the moves needed for full game review. FEN contains only one position.</p><label className="field-label">PGN game</label><textarea value={pgnInput} onChange={e=>{setPgnInput(e.target.value);setImportError("")}} placeholder={'[Event "Casual game"]\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6'} rows={5}/>{importError&&<p className="error-text import-error" role="alert">{importError}</p>}<button className="btn primary full" onClick={loadPgn} disabled={!pgnInput.trim()}>Load PGN</button><div className="divider-label"><span>OR</span></div><label className="field-label">FEN position</label><input value={fenInput} onChange={e=>{setFenInput(e.target.value);setImportError("")}} placeholder="Paste a valid FEN string"/><button className="btn secondary full" onClick={loadFen} disabled={!fenInput.trim()}>Load FEN</button></div></div>}
  </div>;
}
function Metric({label,value,detail}) { return <div className="metric-card"><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>; }
function PageTitle({eyebrow,title,subtitle,actions}) { return <section className="page-title"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p>{subtitle}</p></div>{actions}</section>; }

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js', { scope:'/' }).catch(() => {}));
}

createRoot(document.getElementById('root')).render(<App/>);
