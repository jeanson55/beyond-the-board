# Beyond the Board — web MVP starter

A responsive React/Vite chess app prototype with local play, server-validated friend rooms, PGN/FEN import, a local Stockfish worker, game review, and a training/journey flow.

## Run locally

Requirements: Node.js 18+ and npm.

```bash
npm install
npm run dev
```

Open the local URL printed by Vite. `npm run dev` starts the game server on port 3001 as well. For a production build and server:

```bash
npm run build
npm start
```

Run the regression suite with `npm test`. The suite uses Node's built-in test runner; the server integration tests start isolated temporary game servers on dynamic ports.

## What works in this build

- Responsive Home, Play, Game Review, Chess Journey, Training, and Community screens.
- Legal move selection and validation via `chess.js`.
- Live material totals and the current material edge during local and online games, using standard piece values.
- Play a move against Stockfish when the bundled engine worker starts successfully.
- Stockfish 17.1.0 lite single-threaded JS and WASM assets are imported together and verified in the production preview.
- Create a friend room, share its code, and join as the second player. The Node server owns the game state, validates each move with `chess.js`, and runs a five-minute clock for each player.
- Keep an anonymous player ID in this browser, reclaim the same seat after reconnecting, and pause unfinished rooms when the server restarts.
- Save online games in `data/games.json`; list them by player ID, resume unfinished games, and reopen completed games for review.
- Load a PGN game or FEN position and export the current game as PGN.
- Request local Stockfish position evaluations for the moves in a game review.
- Navigate from a review to a skill path and complete a sample training exercise.
- Restore the current game's full move history (PGN and replayable moves), position, and training progress from browser storage after a reload.
- Local games and Stockfish analysis remain in the browser. Online games are sent to and stored by the game server.
- Optional UMaT club accounts with single-use invite codes, member consent, coach sign-in and member roster.
- Submit full PGNs and move-by-move Stockfish review to the club coach after running a review while signed in. Coach dashboard shows recent member-side estimated loss trends and full game histories.
- Coach-issued one-time password reset codes and member account/shared-game deletion.

## Current limitations

- Club accounts require PostgreSQL and a configured `COACH_PASSWORD`; online friend-room state remains in a JSON file on the server.
- Player IDs are anonymous browser-local identifiers, not verified accounts. The ID is used to list games and reclaim a seat, so treat it as private. Clearing site data loses the ID needed to reclaim saved games; room codes are invitations, not authentication. Back up `data/games.json`. Use a TLS reverse proxy before exposing a deployment outside a trusted network.
- Local games, studies, coach notes, and training progress stay in browser storage by default. Members can explicitly share reviewed games and, separately, learning progress with the coach. Shared learning progress is a snapshot from the device at the time of confirmation.
- Training progress uses demo values. Skill categories are illustrative and are not validated skill scores.
- The Stockfish asset filenames include package hashes. Keep the exact package version pinned and update both imports in `src/main.jsx` when intentionally upgrading Stockfish.
- First installation needs internet access to fetch npm packages. Google Fonts are optional and fall back to system fonts if unavailable.

## Suggested next engineering tasks

1. Add retention and member export controls for shared learning-progress snapshots.
2. Add automated retention and export controls for saved online games and submitted club reviews.

See [DEPLOYMENT.md](DEPLOYMENT.md) for Railway pilot settings, storage requirements, and release checks. Use [.env.example](.env.example) for local configuration names; keep real secrets out of source control.
