# Beyond the Board: deployment readiness

## Recommended pilot host

Use one Railway Node service for the web app and WebSocket game server, plus Railway PostgreSQL for member accounts, club invites, submitted game records, coach review metrics, and explicitly shared learning progress. Start with Railway Hobby; its current base subscription is $5/month and resource consumption is usage-based, so monitor usage as the club grows. Railway supports WebSockets and managed PostgreSQL. Configure database backups and complete a restore drill before sharing real club data. [Railway plans and pricing](https://docs.railway.com/pricing/plans), [WebSocket support](https://docs.railway.com/guides/sse-vs-websockets), [PostgreSQL](https://docs.railway.com/databases/postgresql), [backup and restore](https://docs.railway.com/guides/postgres-backups-restores).

For the first pilot, a Railway-provided HTTPS domain is sufficient; add a UMaT domain only if the University can provide one. Keep one app instance until game sessions and authentication are stored in shared database-backed state.

## Current status

The app can be hosted as a single Node.js service that serves the built Vite app and handles WebSocket games. The club pilot has one-time invite codes, member accounts, coach sign-in, member roster, full submitted PGNs and move reviews, consent notice, coach-issued password reset codes, and member account/game deletion. Passwords are stored as scrypt hashes; browser sessions use HttpOnly cookies. Members explicitly submit each game by pressing **Share with coach** after review. It also supports Google sign-in restricted to verified `st.umat.edu.gh` accounts, coach-created tournaments with persistent member registration, and public Chess.com games imported into local Stockfish review.

Club account data requires PostgreSQL and a coach password secret. Until those deployment settings are configured and the account flow is exercised against the provisioned database, the app is not yet ready for member invitations. Computer/local games, studies, and coach notes remain browser-local. Lesson and spaced-practice history also stays on the device until a member explicitly confirms and shares it from the club page. Submitted game history and move-by-move engine review are shared separately when the member submits a reviewed game. The existing friend-room list still uses anonymous browser IDs and a JSON file, so it needs the persistent volume described below.

## Hosting requirements once club access is implemented

- Node.js 18 or newer, with `npm run build` followed by `npm start`.
- A long-running Node service with WebSocket upgrade support on `/ws`.
- HTTPS at the public address (the browser then uses secure WebSockets).
- Persistent writable storage for game records, or a managed database. The current `data/games.json` file is not durable on hosts that replace the service filesystem during restarts or deploys.
- A health check at `/health` and a backup/restore plan for game history.
- A production domain and a decision on who is allowed to create accounts and join the club.

For the Railway pilot, configure the Node service with build command `npm run build`, start command `npm start`, health path `/health`, and one replica. Add a PostgreSQL service and attach a persistent volume mounted at `/data` for existing online friend-room files. Set `DATABASE_URL` to the private PostgreSQL reference, `COACH_PASSWORD` to a random secret of at least 16 characters, `NODE_ENV=production`, and `GAME_DATA_FILE=/data/games.json`. Railway provides `PORT`. Generate an HTTPS domain and keep the app and API on the same origin. Do not use a free/ephemeral filesystem for the online game JSON file.

The server reads `PORT`, `DATABASE_URL`, `COACH_PASSWORD`, Google OAuth settings (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, and `GOOGLE_ALLOWED_DOMAIN`), and `GAME_DATA_FILE` from the environment. In Google Cloud, register the exact HTTPS callback URL `/api/club/google/callback` as an authorized redirect URI. Keep the client secret in the host's secret manager. The callback validates Google's signed ID token, audience, expiry, nonce, verified email, and hosted-domain claim. The allowed domain defaults to `st.umat.edu.gh`; set the approved student domain without the `@` prefix if it changes. See [.env.example](.env.example) for variable names; never deploy real secrets from that example file.

## Club launch gates

1. Create a private source repository or choose a direct deploy route; this workspace currently has no Git remote or Railway account connection.
2. Provision Railway PostgreSQL and the Node service; set the coach password and storage variables, and ensure `/health` reports the database ready.
3. Set scheduled database backups and the persistent `/data` volume for friend-room JSON; run a restore drill.
4. Run the auth flow against PostgreSQL: generate an invite as coach, register and sign in as a member, submit/review a game, explicitly share learning progress, and confirm the coach can see both without accessing another member's records.
5. Verify reset-code expiry/use-once behavior, account deletion, HTTPS cookies, and two-player WebSocket game continuity before inviting members.

The app is ready for deployment configuration and a private staging pilot. Do not distribute member invite codes until the database, coach secret, backup, and staging checks above are complete.
