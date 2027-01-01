import { createHash, createPublicKey, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual, verify as verifySignature } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';

const { Pool } = pg;
const scrypt = promisify(scryptCallback);
const pool = process.env.DATABASE_URL ? new Pool({ connectionString:process.env.DATABASE_URL, max:5 }) : null;
const production = process.env.NODE_ENV === 'production';
const sessions = new Map();
const rateLimits = new Map();
const sessionMaxAge = 14 * 24 * 60 * 60;
const googleAuthStates = new Map();
let googleJwksCache = { keys:[], expiresAt:0 };
let databaseReady = false;

const hash = value => createHash('sha256').update(value).digest('hex');
const json = (response,status,body,headers={}) => {
  response.writeHead(status,{ 'content-type':'application/json; charset=utf-8','cache-control':'no-store',...headers });
  response.end(JSON.stringify(body));
};
const cookieOptions = `Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionMaxAge}${production?'; Secure':''}`;

export async function initializeClubDatabase() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS club_invites (
      code_hash TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL, claimed_at TIMESTAMPTZ,
      max_uses INTEGER NOT NULL DEFAULT 1, use_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS club_members (
      id UUID PRIMARY KEY, username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL,
      password_salt TEXT NOT NULL, password_hash TEXT NOT NULL,
      consent_at TIMESTAMPTZ NOT NULL, consent_version TEXT NOT NULL DEFAULT 'club-monitoring-v2', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS club_sessions (
      token_hash TEXT PRIMARY KEY, member_id UUID REFERENCES club_members(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('member','coach')), expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS club_password_resets (
      code_hash TEXT PRIMARY KEY, member_id UUID NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS club_games (
      id BIGSERIAL PRIMARY KEY, member_id UUID NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
      game_hash TEXT NOT NULL, pgn TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT 'unknown',
      reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(), review JSONB NOT NULL DEFAULT '[]'::jsonb,
      coach_feedback TEXT NOT NULL DEFAULT '', coach_focus TEXT NOT NULL DEFAULT '', coach_feedback_at TIMESTAMPTZ,
      member_acknowledged_at TIMESTAMPTZ,
      UNIQUE(member_id,game_hash)
    );
    CREATE TABLE IF NOT EXISTS club_progress (
      member_id UUID PRIMARY KEY REFERENCES club_members(id) ON DELETE CASCADE,
      progress JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS club_resources (
      id UUID PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('book','video')),
      title TEXT NOT NULL, url TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS online_games (
      code TEXT PRIMARY KEY, record JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS club_tournaments (
      id UUID PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      starts_at TIMESTAMPTZ NOT NULL, capacity INTEGER, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS club_tournament_entries (
      tournament_id UUID NOT NULL REFERENCES club_tournaments(id) ON DELETE CASCADE,
      member_id UUID NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
      registered_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(tournament_id,member_id)
    );
    CREATE INDEX IF NOT EXISTS club_games_member_recent ON club_games(member_id, reviewed_at DESC);
    CREATE INDEX IF NOT EXISTS club_tournaments_date ON club_tournaments(starts_at);
  `);
  await pool.query('ALTER TABLE club_members ALTER COLUMN password_salt DROP NOT NULL, ALTER COLUMN password_hash DROP NOT NULL');
  await pool.query("ALTER TABLE club_members ALTER COLUMN consent_version SET DEFAULT 'club-monitoring-v2'");
  await pool.query('ALTER TABLE club_members ADD COLUMN IF NOT EXISTS email TEXT, ADD COLUMN IF NOT EXISTS google_sub TEXT, ADD COLUMN IF NOT EXISTS username_needs_choice BOOLEAN NOT NULL DEFAULT false');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS club_members_google_sub_unique ON club_members(google_sub) WHERE google_sub IS NOT NULL');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS club_members_email_unique ON club_members(email) WHERE email IS NOT NULL');
  await pool.query('ALTER TABLE club_invites ADD COLUMN IF NOT EXISTS max_uses INTEGER NOT NULL DEFAULT 1');
  await pool.query('ALTER TABLE club_invites ADD COLUMN IF NOT EXISTS use_count INTEGER NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE club_games ADD COLUMN IF NOT EXISTS coach_feedback TEXT NOT NULL DEFAULT \'\'');
  await pool.query('ALTER TABLE club_games ADD COLUMN IF NOT EXISTS coach_focus TEXT NOT NULL DEFAULT \'\'');
  await pool.query('ALTER TABLE club_games ADD COLUMN IF NOT EXISTS coach_feedback_at TIMESTAMPTZ');
  await pool.query('ALTER TABLE club_games ADD COLUMN IF NOT EXISTS member_acknowledged_at TIMESTAMPTZ');
  await pool.query(`UPDATE club_invites SET expires_at=created_at+interval '100 days'
    WHERE max_uses>1 AND claimed_at IS NULL AND expires_at>now()
      AND expires_at<created_at+interval '100 days'`);
  databaseReady = true;
}

export async function readOnlineGames() {
  if (!pool) return null;
  const { rows } = await pool.query('SELECT record FROM online_games ORDER BY updated_at');
  return rows.map(row => row.record);
}

export async function writeOnlineGames(games) {
  if (!pool) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM online_games');
    for (const game of games) {
      await client.query('INSERT INTO online_games(code,record,updated_at) VALUES($1,$2::jsonb,now()) ON CONFLICT(code) DO UPDATE SET record=EXCLUDED.record,updated_at=EXCLUDED.updated_at', [game.code, JSON.stringify(game)]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function readCookie(request,name) {
  const raw=request.headers.cookie||'';
  for (const pair of raw.split(';')) {
    const [key,...value]=pair.trim().split('=');
    if (key===name) return decodeURIComponent(value.join('='));
  }
  return '';
}

async function readBody(request) {
  let body='';
  for await (const chunk of request) {
    body+=chunk;
    if (body.length>1_000_000) throw Object.assign(new Error('Request is too large.'),{status:413});
  }
  try { return JSON.parse(body||'{}'); }
  catch { throw Object.assign(new Error('Request body must be valid JSON.'),{status:400}); }
}

function allowedOrigin(request) {
  if (!production) return true;
  const origin=request.headers.origin;
  if(!origin)return request.method==='GET';
  try{return Boolean(request.headers.host&&new URL(origin).host===request.headers.host);}
  catch{return false;}
}

function rateLimited(request) {
  const now=Date.now();
  const ip=request.headers['x-forwarded-for']?.split(',')[0]?.trim()||request.socket.remoteAddress||'unknown';
  const recent=(rateLimits.get(ip)||[]).filter(time=>now-time<15*60_000);
  recent.push(now); rateLimits.set(ip,recent);
  if (rateLimits.size>2000) for (const [key,times] of rateLimits) if (!times.length||now-times.at(-1)>15*60_000) rateLimits.delete(key);
  return recent.length>12;
}

async function createSession(response,role,memberId=null) {
  const token=randomBytes(32).toString('base64url');
  await pool.query('INSERT INTO club_sessions(token_hash,member_id,role,expires_at) VALUES($1,$2,$3,now()+($4 * interval \'1 second\'))',[hash(token),memberId,role,sessionMaxAge]);
  response.setHeader('set-cookie',`btb_session=${encodeURIComponent(token)}; ${cookieOptions}`);
}

async function currentSession(request) {
  const token=readCookie(request,'btb_session');
  if (!token||!pool) return null;
  const cached=sessions.get(hash(token));
  if (cached&&cached.expiresAt>Date.now()) return cached;
  const { rows }=await pool.query(`SELECT s.role,s.member_id,s.expires_at,m.username,m.display_name,m.email,m.username_needs_choice
    FROM club_sessions s LEFT JOIN club_members m ON m.id=s.member_id
    WHERE s.token_hash=$1 AND s.expires_at>now()`,[hash(token)]);
  const row=rows[0]; if (!row) return null;
  const value={role:row.role,memberId:row.member_id,username:row.username||'coach',displayName:row.display_name||'Coach',email:row.email||null,usernameNeedsChoice:Boolean(row.username_needs_choice),expiresAt:new Date(row.expires_at).getTime()};
  sessions.set(hash(token),value); return value;
}

async function sendInvite(response) {
  const code=randomBytes(9).toString('base64url').toUpperCase();
  const maxUses=100;
  await pool.query('INSERT INTO club_invites(code_hash,expires_at,max_uses) VALUES($1,now()+interval \'100 days\',$2)',[hash(code),maxUses]);
  json(response,201,{code,expiresInDays:100,maxUses});
}

async function sendPasswordReset(response,memberId) {
  const code=randomBytes(9).toString('base64url').toUpperCase();
  await pool.query('DELETE FROM club_password_resets WHERE member_id=$1 AND used_at IS NULL',[memberId]);
  await pool.query('INSERT INTO club_password_resets(code_hash,member_id,expires_at) VALUES($1,$2,now()+interval \'2 hours\')',[hash(code),memberId]);
  json(response,201,{code,expiresInHours:2});
}

function clearMemberSessions(memberId) {
  for(const [tokenHash,session] of sessions)if(session.memberId===memberId)sessions.delete(tokenHash);
}

function cleanClubProgress(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const strings=items=>Array.isArray(items)?items.filter(item=>typeof item==='string').slice(-200):[];
  const patterns=Array.isArray(value.patterns)?value.patterns.slice(-400).filter(item=>item&&typeof item==='object').map(item=>({
    gameId:String(item.gameId||'').slice(0,80),skillId:['threats','tactics','pawns','endgames'].includes(item.skillId)?item.skillId:'other',
    severity:['Blunder','Mistake','Inaccuracy'].includes(item.severity)?item.severity:null,
    lossCp:Number.isFinite(item.lossCp)?Math.max(0,Math.min(10000,Math.round(item.lossCp))):null,
  })):[];
  const attempts={};
  if(value.attempts&&typeof value.attempts==='object'&&!Array.isArray(value.attempts))for(const [key,attempt] of Object.entries(value.attempts).slice(0,200)){
    if(!attempt||typeof attempt!=='object')continue;
    attempts[String(key).slice(0,120)]={attempts:Math.max(0,Math.min(100000,Number(attempt.attempts)||0)),solved:Math.max(0,Math.min(100000,Number(attempt.solved)||0)),streak:Math.max(0,Math.min(100000,Number(attempt.streak)||0)),lastCorrect:Boolean(attempt.lastCorrect),lastAttemptAt:typeof attempt.lastAttemptAt==='string'?attempt.lastAttemptAt.slice(0,40):null};
  }
  const scheduledDrills=Array.isArray(value.scheduledDrills)?value.scheduledDrills.slice(-200).filter(item=>item&&typeof item==='object').map(item=>({
    id:String(item.id||'').slice(0,120),status:['scheduled','mastered'].includes(item.status)?item.status:'scheduled',
    streak:Math.max(0,Math.min(100000,Number(item.streak)||0)),dueAt:typeof item.dueAt==='string'?item.dueAt.slice(0,40):null,
  })):[];
  const lessonCompletions={};
  if(value.lessonCompletions&&typeof value.lessonCompletions==='object'&&!Array.isArray(value.lessonCompletions))for(const [key,count] of Object.entries(value.lessonCompletions).slice(0,50))lessonCompletions[String(key).slice(0,80)]=Math.max(0,Math.min(100000,Number(count)||0));
  return {analyzedGames:strings(value.analyzedGames),patterns,attempts,scheduledDrills,lessonCompletions};
}

function googleConfig() {
  return {
    clientId:process.env.GOOGLE_CLIENT_ID||'',
    clientSecret:process.env.GOOGLE_CLIENT_SECRET||'',
    redirectUri:process.env.GOOGLE_REDIRECT_URI||'',
    domain:(process.env.GOOGLE_ALLOWED_DOMAIN||'st.umat.edu.gh').trim().toLowerCase().replace(/^@/,''),
  };
}

async function verifyGoogleIdToken(token,nonce,config) {
  const parts=String(token||'').split('.');
  if(parts.length!==3)throw new Error('Google returned an invalid sign-in token.');
  const header=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
  const claims=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
  if(header.alg!=='RS256'||!header.kid)throw new Error('Google token signature type was not accepted.');
  if(googleJwksCache.expiresAt<Date.now()){
    const response=await fetch('https://www.googleapis.com/oauth2/v3/certs',{signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw new Error('Could not verify the Google sign-in token.');
    const cacheControl=response.headers.get('cache-control')||'';const maxAge=Number(cacheControl.match(/max-age=(\d+)/)?.[1]||3600);
    googleJwksCache={keys:(await response.json()).keys||[],expiresAt:Date.now()+maxAge*1000};
  }
  const jwk=googleJwksCache.keys.find(item=>item.kid===header.kid&&item.alg==='RS256');
  if(!jwk||!verifySignature('RSA-SHA256',Buffer.from(`${parts[0]}.${parts[1]}`),createPublicKey({key:jwk,format:'jwk'}),Buffer.from(parts[2],'base64url')))throw new Error('Google token signature could not be verified.');
  const now=Math.floor(Date.now()/1000);
  if(!['accounts.google.com','https://accounts.google.com'].includes(claims.iss)||claims.aud!==config.clientId||claims.exp<=now||claims.iat>now+60||claims.nonce!==nonce)throw new Error('Google sign-in token is expired or did not match this request.');
  if(claims.email_verified!==true||String(claims.hd||'').toLowerCase()!==config.domain||String(claims.email||'').toLowerCase().split('@').at(-1)!==config.domain)throw new Error(`Use a verified @${config.domain} student email address.`);
  return claims;
}

export async function handleClubRequest(request,response) {
  const url=new URL(request.url||'/',`http://${request.headers.host||'localhost'}`);
  const path=url.pathname;
  if (!path.startsWith('/api/club/')&&!path.startsWith('/api/coach/')) return false;
  if (request.method==='OPTIONS') { response.writeHead(204,{ 'access-control-allow-methods':'GET, POST, PUT, OPTIONS','access-control-allow-headers':'content-type' });response.end();return true; }
  if (!pool||!databaseReady) { json(response,503,{error:'Club accounts are not configured. Connect the club database and restart the service.'});return true; }
  if (!allowedOrigin(request)) { json(response,403,{error:'Requests must come from this app.'});return true; }

  try {
    const session=await currentSession(request);
    if(path==='/api/club/google/start'&&request.method==='GET') {
      const config=googleConfig();
      if(!config.clientId||!config.clientSecret||!config.redirectUri||!config.domain){json(response,503,{error:'Google sign-in is not configured yet. Add the Google OAuth client and callback settings to the app service.'});return true;}
      const username=String(url.searchParams.get('username')||'').trim().toLowerCase();
      const displayName=String(url.searchParams.get('displayName')||'').trim();
      const signup=url.searchParams.get('signup')==='1';
      if(signup&&(!/^[a-z0-9._-]{3,24}$/.test(username)||displayName.length<2||displayName.length>80||url.searchParams.get('consent')!=='1')){json(response,400,{error:'Choose your username and display name, then accept the club sharing notice before continuing.'});return true;}
      const state=randomBytes(24).toString('base64url');const nonce=randomBytes(24).toString('base64url');
      for(const [key,value] of googleAuthStates)if(value.expiresAt<Date.now())googleAuthStates.delete(key);
      googleAuthStates.set(state,{nonce,signup:signup?{username,displayName,consent:true}:null,expiresAt:Date.now()+10*60_000});
      response.setHeader('set-cookie',`btb_google_state=${encodeURIComponent(state)}; Path=/api/club/google; HttpOnly; SameSite=Lax; Max-Age=600${production?'; Secure':''}`);
      const authorization=new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authorization.searchParams.set('client_id',config.clientId);authorization.searchParams.set('redirect_uri',config.redirectUri);
      authorization.searchParams.set('response_type','code');authorization.searchParams.set('scope','openid email profile');
      authorization.searchParams.set('state',state);authorization.searchParams.set('nonce',nonce);authorization.searchParams.set('hd',config.domain);
      response.writeHead(302,{location:authorization.href});response.end();return true;
    }
    if(path==='/api/club/google/callback'&&request.method==='GET') {
      const config=googleConfig();const state=url.searchParams.get('state')||'';const flow=googleAuthStates.get(state);googleAuthStates.delete(state);
      if(!state||readCookie(request,'btb_google_state')!==state||!flow||flow.expiresAt<Date.now()||url.searchParams.has('error')){json(response,400,{error:'Google sign-in was cancelled or expired. Start again from the app.'});return true;}
      const code=url.searchParams.get('code')||'';if(!code){json(response,400,{error:'Google did not return a sign-in code.'});return true;}
      const tokenResponse=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code,client_id:config.clientId,client_secret:config.clientSecret,redirect_uri:config.redirectUri,grant_type:'authorization_code'}),signal:AbortSignal.timeout(10000)});
      const tokenBody=await tokenResponse.json();if(!tokenResponse.ok||!tokenBody.id_token)throw new Error('Google could not complete sign-in. Check the OAuth callback configuration.');
      const claims=await verifyGoogleIdToken(tokenBody.id_token,flow.nonce,config);const email=String(claims.email).toLowerCase();
      let member=(await pool.query('SELECT id,username,display_name FROM club_members WHERE google_sub=$1',[claims.sub])).rows[0];
      if(!member){
        const emailMatch=(await pool.query('SELECT id,username,display_name FROM club_members WHERE email=$1',[email])).rows[0];
        if(emailMatch){await pool.query('UPDATE club_members SET google_sub=$1 WHERE id=$2',[claims.sub,emailMatch.id]);member=emailMatch;}
      }
      if(!member){
        const signup=flow.signup;
        if(!signup){json(response,409,{error:'This Google account is not registered. Choose “Create an account” and continue with your student email.'});return true;}
        const id=randomUUID();
        const result=await pool.query(`INSERT INTO club_members(id,username,display_name,password_salt,password_hash,consent_at,email,google_sub,username_needs_choice)
          VALUES($1,$2,$3,NULL,NULL,now(),$4,$5,false) RETURNING id,username,display_name`,[id,signup.username,signup.displayName,email,claims.sub]);
        member=result.rows[0];
      } else if(!member.email) await pool.query('UPDATE club_members SET email=$1 WHERE id=$2',[email,member.id]);
      await createSession(response,'member',member.id);
      const cookies=response.getHeader('set-cookie');response.setHeader('set-cookie',[...(Array.isArray(cookies)?cookies:[cookies]),`btb_google_state=; Path=/api/club/google; HttpOnly; SameSite=Lax; Max-Age=0${production?'; Secure':''}`]);
      response.writeHead(302,{location:'/'});response.end();return true;
    }
    if (path==='/api/club/me'&&request.method==='GET') {
      if (!session) { json(response,401,{error:'Sign in to continue.'});return true; }
      json(response,200,{role:session.role,memberId:session.memberId,username:session.username,displayName:session.displayName,email:session.email||null,usernameNeedsChoice:session.usernameNeedsChoice||false});return true;
    }
    if(path==='/api/club/tournaments'&&request.method==='GET') {
      if(!['member','coach'].includes(session?.role)){json(response,401,{error:'Club sign-in is required.'});return true;}
      const {rows}=await pool.query(`SELECT t.id,t.title,t.description,t.starts_at,t.capacity,t.status,t.created_at,
        COUNT(e.member_id)::int AS registered_count,
        COALESCE(BOOL_OR(e.member_id=$1),false) AS registered,
        COALESCE(JSON_AGG(JSON_BUILD_OBJECT('username',m.username,'displayName',m.display_name,'registeredAt',e.registered_at)) FILTER (WHERE e.member_id IS NOT NULL),'[]'::json) AS participants
        FROM club_tournaments t LEFT JOIN club_tournament_entries e ON e.tournament_id=t.id
        LEFT JOIN club_members m ON m.id=e.member_id GROUP BY t.id ORDER BY t.starts_at`,[session.memberId]);
      json(response,200,{tournaments:rows.map(item=>({...item,participants:session.role==='coach'?item.participants:undefined}))});return true;
    }
    if(path==='/api/coach/tournaments'&&request.method==='POST') {
      if(session?.role!=='coach'){json(response,401,{error:'Coach access is required.'});return true;}
      const body=await readBody(request);const title=String(body.title||'').trim();const description=String(body.description||'').trim();const startsAt=new Date(body.startsAt);const capacity=body.capacity===''||body.capacity===null||body.capacity===undefined?null:Number(body.capacity);
      if(title.length<3||title.length>120||description.length>1000||!Number.isFinite(startsAt.getTime())||startsAt.getTime()<Date.now()||capacity!==null&&(!Number.isInteger(capacity)||capacity<2||capacity>500)){json(response,400,{error:'Enter a tournament title, a future date, an optional description, and a capacity between 2 and 500.'});return true;}
      const {rows}=await pool.query('INSERT INTO club_tournaments(id,title,description,starts_at,capacity) VALUES($1,$2,$3,$4,$5) RETURNING id,title,description,starts_at,capacity,status,created_at',[randomUUID(),title,description,startsAt.toISOString(),capacity]);
      json(response,201,{tournament:{...rows[0],registered_count:0,registered:false,participants:[]}});return true;
    }
    const closeTournament=path.match(/^\/api\/coach\/tournaments\/([0-9a-f-]+)$/i);
    if(closeTournament&&request.method==='PUT') {
      if(session?.role!=='coach'){json(response,401,{error:'Coach access is required.'});return true;}
      const body=await readBody(request);const status=body.status==='closed'?'closed':body.status==='open'?'open':'';
      if(!status){json(response,400,{error:'Choose whether registration is open or closed.'});return true;}
      const {rows}=await pool.query('UPDATE club_tournaments SET status=$1 WHERE id=$2 RETURNING id,status',[status,closeTournament[1]]);
      if(!rows.length){json(response,404,{error:'Tournament not found.'});return true;}
      json(response,200,{tournament:rows[0]});return true;
    }
    const tournamentEntry=path.match(/^\/api\/club\/tournaments\/([0-9a-f-]+)\/(register|withdraw)$/i);
    if(tournamentEntry&&request.method==='POST') {
      if(session?.role!=='member'){json(response,401,{error:'Member sign-in is required to register.'});return true;}
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        const {rows}=await client.query('SELECT id,status,capacity FROM club_tournaments WHERE id=$1 FOR UPDATE',[tournamentEntry[1]]);
        const tournament=rows[0];
        if(!tournament){await client.query('ROLLBACK');json(response,404,{error:'Tournament not found.'});return true;}
        if(tournamentEntry[2]==='register'){
          if(tournament.status!=='open'){await client.query('ROLLBACK');json(response,409,{error:'Registration is closed for this tournament.'});return true;}
          const count=await client.query('SELECT COUNT(*)::int AS total FROM club_tournament_entries WHERE tournament_id=$1',[tournament.id]);
          if(tournament.capacity&&count.rows[0].total>=tournament.capacity){await client.query('ROLLBACK');json(response,409,{error:'This tournament has reached capacity.'});return true;}
          await client.query('INSERT INTO club_tournament_entries(tournament_id,member_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[tournament.id,session.memberId]);
        }else await client.query('DELETE FROM club_tournament_entries WHERE tournament_id=$1 AND member_id=$2',[tournament.id,session.memberId]);
        await client.query('COMMIT');json(response,200,{ok:true,registered:tournamentEntry[2]==='register'});return true;
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }
    if (path==='/api/club/logout'&&request.method==='POST') {
      const token=readCookie(request,'btb_session');if (token) await pool.query('DELETE FROM club_sessions WHERE token_hash=$1',[hash(token)]);
      sessions.delete(hash(token));response.setHeader('set-cookie',`btb_session=; ${cookieOptions}; Max-Age=0`);json(response,200,{ok:true});return true;
    }
    if(path==='/api/club/reset-password'&&request.method==='POST') {
      if(rateLimited(request)){json(response,429,{error:'Too many sign-in attempts. Wait 15 minutes and try again.'});return true;}
      const body=await readBody(request);const code=String(body.code||'').trim().toUpperCase();const password=String(body.password||'');
      if(!code||password.length<10||password.length>200){json(response,400,{error:'Enter a valid reset code and a new password of at least 10 characters.'});return true;}
      const client=await pool.connect();
      try{
        await client.query('BEGIN');const result=await client.query('SELECT code_hash,member_id FROM club_password_resets WHERE code_hash=$1 AND used_at IS NULL AND expires_at>now() FOR UPDATE',[hash(code)]);
        const reset=result.rows[0];if(!reset){await client.query('ROLLBACK');json(response,400,{error:'That reset code is invalid, expired, or already used.'});return true;}
        const salt=randomBytes(16).toString('hex');const passwordHash=(await scrypt(password,salt,64)).toString('hex');
        await client.query('UPDATE club_members SET password_salt=$1,password_hash=$2 WHERE id=$3',[salt,passwordHash,reset.member_id]);
        await client.query('UPDATE club_password_resets SET used_at=now() WHERE code_hash=$1',[reset.code_hash]);
        await client.query('DELETE FROM club_sessions WHERE member_id=$1',[reset.member_id]);await client.query('COMMIT');clearMemberSessions(reset.member_id);json(response,200,{ok:true});return true;
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }
    if(path==='/api/club/delete-account'&&request.method==='POST') {
      if(session?.role!=='member'){json(response,401,{error:'Member sign-in is required.'});return true;}
      const body=await readBody(request);const {rows}=await pool.query('SELECT password_salt,password_hash FROM club_members WHERE id=$1',[session.memberId]);
      const member=rows[0];const supplied=Buffer.from(await scrypt(String(body.password||''),member.password_salt,64));const expected=Buffer.from(member.password_hash,'hex');
      if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected)){json(response,401,{error:'Password did not match. Account data was not deleted.'});return true;}
      await pool.query('DELETE FROM club_members WHERE id=$1',[session.memberId]);const token=readCookie(request,'btb_session');sessions.delete(hash(token));clearMemberSessions(session.memberId);
      response.setHeader('set-cookie',`btb_session=; ${cookieOptions}; Max-Age=0`);json(response,200,{ok:true});return true;
    }
    if (path==='/api/club/register'&&request.method==='POST') {
      if (rateLimited(request)) { json(response,429,{error:'Too many sign-in attempts. Wait 15 minutes and try again.'});return true; }
      const body=await readBody(request);
      const username=String(body.username||'').trim().toLowerCase();
      const displayName=String(body.displayName||'').trim();
      const password=String(body.password||''); const code=String(body.inviteCode||'').trim().toUpperCase();
      if (!/^[a-z0-9._-]{3,24}$/.test(username)||displayName.length<2||displayName.length>80||password.length<10||password.length>200||!code||body.consent!==true) {
        json(response,400,{error:'Enter a 3–24 character username, display name, password of at least 10 characters, valid invite code, and accept the club data-sharing notice.'});return true;
      }
      const client=await pool.connect();
      try {
        await client.query('BEGIN');
        const invite=await client.query('SELECT code_hash FROM club_invites WHERE code_hash=$1 AND claimed_at IS NULL AND expires_at>now() AND use_count<max_uses FOR UPDATE',[hash(code)]);
        if (!invite.rowCount) { await client.query('ROLLBACK');json(response,400,{error:'That invite code is invalid, expired, or has reached its member limit.'});return true; }
        const id=randomBytes(16);id[6]=(id[6]&0x0f)|0x40;id[8]=(id[8]&0x3f)|0x80;const memberId=`${id.toString('hex').slice(0,8)}-${id.toString('hex').slice(8,12)}-${id.toString('hex').slice(12,16)}-${id.toString('hex').slice(16,20)}-${id.toString('hex').slice(20)}`;
        const salt=randomBytes(16).toString('hex');const passwordHash=(await scrypt(password,salt,64)).toString('hex');
        await client.query('INSERT INTO club_members(id,username,display_name,password_salt,password_hash,consent_at) VALUES($1,$2,$3,$4,$5,now())',[memberId,username,displayName,salt,passwordHash]);
        await client.query(`UPDATE club_invites SET use_count=use_count+1,
          claimed_at=CASE WHEN use_count+1>=max_uses THEN now() ELSE NULL END WHERE code_hash=$1`,[hash(code)]);
        await client.query('COMMIT');await createSession(response,'member',memberId);json(response,201,{role:'member',memberId,username,displayName});return true;
      } catch(error) { await client.query('ROLLBACK');if(error.code==='23505'){json(response,409,{error:'That username is already in use.'});return true;}throw error; }
      finally { client.release(); }
    }
    if ((path==='/api/club/login'||path==='/api/coach/login')&&request.method==='POST') {
      if (rateLimited(request)) { json(response,429,{error:'Too many sign-in attempts. Wait 15 minutes and try again.'});return true; }
      const body=await readBody(request);
      if(path==='/api/coach/login') {
        const secret=process.env.COACH_PASSWORD||'';
        const supplied=String(body.password||'');
        if(secret.length<16||supplied.length!==secret.length||!timingSafeEqual(Buffer.from(supplied),Buffer.from(secret))){json(response,401,{error:'Coach sign-in failed. Check the deployment’s COACH_PASSWORD setting.'});return true;}
        await createSession(response,'coach');json(response,200,{role:'coach',username:'coach',displayName:'Coach'});return true;
      }
      const username=String(body.username||'').trim().toLowerCase();const password=String(body.password||'');
      const {rows}=await pool.query('SELECT id,username,display_name,password_salt,password_hash FROM club_members WHERE username=$1',[username]);
      const member=rows[0];
      if(!member||!member.password_salt||!member.password_hash){json(response,401,{error:'Sign-in failed. Check your username and password, or use Google sign-in for this account.'});return true;}
      const supplied=Buffer.from(await scrypt(password,member.password_salt,64));const expected=Buffer.from(member.password_hash,'hex');
      if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected)){json(response,401,{error:'Sign-in failed. Check your username and password.'});return true;}
      await createSession(response,'member',member.id);json(response,200,{role:'member',memberId:member.id,username:member.username,displayName:member.display_name});return true;
    }
    if(path==='/api/coach/invites'&&request.method==='POST') {
      if(session?.role!=='coach'){json(response,401,{error:'Coach access is required.'});return true;}await sendInvite(response);return true;
    }
    if(path==='/api/club/resources'&&request.method==='GET') {
      if(!['member','coach'].includes(session?.role)){json(response,401,{error:'Club sign-in is required.'});return true;}
      const {rows}=await pool.query('SELECT id,kind,title,url,note,created_at FROM club_resources ORDER BY created_at DESC LIMIT 200');
      json(response,200,{resources:rows});return true;
    }
    if(path==='/api/coach/resources'&&request.method==='POST') {
      if(session?.role!=='coach'){json(response,401,{error:'Coach access is required.'});return true;}
      const body=await readBody(request);const kind=String(body.kind||'');const title=String(body.title||'').trim();const urlText=String(body.url||'').trim();const note=String(body.note||'').trim();
      let parsedUrl;try{parsedUrl=new URL(urlText);}catch{}
      if(!['book','video'].includes(kind)||title.length<2||title.length>120||!parsedUrl||parsedUrl.protocol!=='https:'||note.length>500){json(response,400,{error:'Enter a title, a valid HTTPS link, and an optional note of up to 500 characters.'});return true;}
      const id=randomBytes(16);id[6]=(id[6]&0x0f)|0x40;id[8]=(id[8]&0x3f)|0x80;const resourceId=`${id.toString('hex').slice(0,8)}-${id.toString('hex').slice(8,12)}-${id.toString('hex').slice(12,16)}-${id.toString('hex').slice(16,20)}-${id.toString('hex').slice(20)}`;
      const {rows}=await pool.query('INSERT INTO club_resources(id,kind,title,url,note) VALUES($1,$2,$3,$4,$5) RETURNING id,kind,title,url,note,created_at',[resourceId,kind,title,parsedUrl.href,note]);
      json(response,201,{resource:rows[0]});return true;
    }
    const removeResource=path.match(/^\/api\/coach\/resources\/([0-9a-f-]+)$/i);
    if(removeResource&&request.method==='DELETE') {
      if(session?.role!=='coach'){json(response,401,{error:'Coach access is required.'});return true;}
      const {rowCount}=await pool.query('DELETE FROM club_resources WHERE id=$1',[removeResource[1]]);
      if(!rowCount){json(response,404,{error:'Resource not found.'});return true;}
      json(response,200,{ok:true});return true;
    }
    const resetMember=path.match(/^\/api\/coach\/members\/([0-9a-f-]+)\/reset-password$/i);
    if(resetMember&&request.method==='POST') {
      if(session?.role!=='coach'){json(response,401,{error:'Coach access is required.'});return true;}
      const found=await pool.query('SELECT id FROM club_members WHERE id=$1',[resetMember[1]]);
      if(!found.rowCount){json(response,404,{error:'Member not found.'});return true;}await sendPasswordReset(response,resetMember[1]);return true;
    }
    if(path==='/api/coach/members'&&request.method==='GET') {
      if(session?.role!=='coach'){json(response,401,{error:'Coach access is required.'});return true;}
      const {rows}=await pool.query(`SELECT m.id,m.username,m.display_name,m.email,m.created_at,COUNT(g.id)::int AS reviewed_games,MAX(g.reviewed_at) AS last_reviewed_at
        FROM club_members m LEFT JOIN club_games g ON g.member_id=m.id GROUP BY m.id ORDER BY m.display_name`);
      json(response,200,{members:rows});return true;
    }
    const coachGameFeedback=path.match(/^\/api\/coach\/members\/([0-9a-f-]+)\/games\/([a-f0-9]{64})\/feedback$/i);
    if(coachGameFeedback&&request.method==='PUT') {
      if(session?.role!=='coach'){json(response,401,{error:'Coach access is required.'});return true;}
      const body=await readBody(request);const feedback=String(body.feedback||'').trim();const focus=String(body.focus||'');
      if(feedback.length>2000||!['','threats','tactics','pawns','endgames'].includes(focus)||(!feedback&&!focus)){
        json(response,400,{error:'Add a short coaching note or choose a practice focus.'});return true;
      }
      const {rows}=await pool.query(`UPDATE club_games SET coach_feedback=$1,coach_focus=$2,coach_feedback_at=now(),member_acknowledged_at=NULL
        WHERE member_id=$3 AND game_hash=$4 RETURNING coach_feedback,coach_focus,coach_feedback_at,member_acknowledged_at`,
        [feedback,focus,coachGameFeedback[1],coachGameFeedback[2].toLowerCase()]);
      if(!rows.length){json(response,404,{error:'Shared game not found for this member.'});return true;}
      json(response,200,{feedback:rows[0]});return true;
    }
    const coachGames=path.match(/^\/api\/coach\/members\/([0-9a-f-]+)\/games$/i);
    if(coachGames&&request.method==='GET') {
      if(session?.role!=='coach'){json(response,401,{error:'Coach access is required.'});return true;}
      const {rows}=await pool.query('SELECT game_hash,pgn,outcome,mode,reviewed_at,review,coach_feedback,coach_focus,coach_feedback_at,member_acknowledged_at FROM club_games WHERE member_id=$1 ORDER BY reviewed_at DESC LIMIT 100',[coachGames[1]]);
      json(response,200,{games:rows});return true;
    }
    if(path==='/api/club/games'&&request.method==='GET') {
      if(session?.role!=='member'){json(response,401,{error:'Member sign-in is required.'});return true;}
      const {rows}=await pool.query('SELECT game_hash,pgn,outcome,mode,reviewed_at,review,coach_feedback,coach_focus,coach_feedback_at,member_acknowledged_at FROM club_games WHERE member_id=$1 ORDER BY reviewed_at DESC LIMIT 100',[session.memberId]);json(response,200,{games:rows});return true;
    }
    const acknowledgeGame=path.match(/^\/api\/club\/games\/([a-f0-9]{64})\/acknowledge$/i);
    if(acknowledgeGame&&request.method==='POST') {
      if(session?.role!=='member'){json(response,401,{error:'Member sign-in is required.'});return true;}
      const {rows}=await pool.query(`UPDATE club_games SET member_acknowledged_at=now()
        WHERE member_id=$1 AND game_hash=$2 AND (coach_feedback<>'' OR coach_focus<>'')
        RETURNING member_acknowledged_at`,[session.memberId,acknowledgeGame[1].toLowerCase()]);
      if(!rows.length){json(response,404,{error:'No coach guidance was found for this shared game.'});return true;}
      json(response,200,{acknowledgedAt:rows[0].member_acknowledged_at});return true;
    }
    if(path==='/api/club/progress'&&request.method==='GET') {
      if(session?.role!=='member'){json(response,401,{error:'Member sign-in is required.'});return true;}
      const {rows}=await pool.query('SELECT progress,updated_at FROM club_progress WHERE member_id=$1',[session.memberId]);
      json(response,200,{progress:rows[0]?.progress||null,updatedAt:rows[0]?.updated_at||null});return true;
    }
    if(path==='/api/club/progress'&&request.method==='PUT') {
      if(session?.role!=='member'){json(response,401,{error:'Member sign-in is required.'});return true;}
      const body=await readBody(request);const progress=cleanClubProgress(body.progress);
      if(!progress){json(response,400,{error:'Learning progress must be a valid progress record.'});return true;}
      await pool.query(`INSERT INTO club_progress(member_id,progress) VALUES($1,$2::jsonb)
        ON CONFLICT(member_id) DO UPDATE SET progress=EXCLUDED.progress,updated_at=now()`,[session.memberId,JSON.stringify(progress)]);
      json(response,200,{ok:true,updatedAt:new Date().toISOString()});return true;
    }
    const coachProgress=path.match(/^\/api\/coach\/members\/([0-9a-f-]+)\/progress$/i);
    if(coachProgress&&request.method==='GET') {
      if(session?.role!=='coach'){json(response,401,{error:'Coach access is required.'});return true;}
      const {rows}=await pool.query('SELECT progress,updated_at FROM club_progress WHERE member_id=$1',[coachProgress[1]]);
      json(response,200,{progress:rows[0]?.progress||null,updatedAt:rows[0]?.updated_at||null});return true;
    }
    if(path==='/api/club/games'&&request.method==='POST') {
      if(session?.role!=='member'){json(response,401,{error:'Member sign-in is required.'});return true;}
      const body=await readBody(request);const pgn=String(body.pgn||'');
      if(!pgn||pgn.length>250_000){json(response,400,{error:'Game history is missing or too large.'});return true;}
      const gameHash=hash(pgn);const review=Array.isArray(body.review)?body.review.slice(0,500):[];
      const {rows}=await pool.query(`INSERT INTO club_games(member_id,game_hash,pgn,outcome,mode,review)
        VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(member_id,game_hash) DO UPDATE SET outcome=EXCLUDED.outcome,mode=EXCLUDED.mode,review=EXCLUDED.review,reviewed_at=now()
        RETURNING game_hash,coach_feedback,coach_focus,coach_feedback_at,member_acknowledged_at`,
        [session.memberId,gameHash,pgn,String(body.outcome||'').slice(0,120),['computer','local','online','imported'].includes(body.mode)?body.mode:'unknown',JSON.stringify(review)]);
      json(response,201,{ok:true,...rows[0]});return true;
    }
    json(response,404,{error:'Club endpoint not found.'});return true;
  } catch(error) {
    console.error(`Club request failed: ${error.message}`);
    if(error.code==='23505'){json(response,409,{error:'That username or email is already registered. Choose another username and try again.'});return true;}
    json(response,error.status||500,{error:error.status?error.message:'Club service encountered an error.'});return true;
  }
}

export async function clubDatabaseHealth() {
  if(!pool)return {configured:false,ready:false};
  if(!databaseReady)return {configured:true,ready:false};
  try { await pool.query('SELECT 1');return {configured:true,ready:true}; }
  catch { return {configured:true,ready:false}; }
}
