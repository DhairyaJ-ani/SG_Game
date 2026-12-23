# Technical Specification — Secret Hitler (web, 3D)

## Stack
- **Backend** (existing, extend): Node.js, Express, Socket.io, Mongoose
  + MongoDB. Reuse `backend/index.js`/`backend/models/Game.js` as the
  starting point — fix/extend, do not rewrite from scratch unless a
  piece is fundamentally incompatible with the real rules (flag if so).
- **Frontend** (new, web — do NOT touch the existing Expo/React Native
  app under the repo root; build this as a new directory, e.g.
  `web/`): React (Vite), `three` + `@react-three/fiber` +
  `@react-three/drei` for the 3D scene, `socket.io-client` for
  real-time sync.
- **3D asset generation**: Sculta (`sculta-3d` npm package, installed
  at `~/Development/Secret Hitler/sculta-3d` — confirm/relocate as
  needed), driven via its CLI (`npx sculta-3d eval --strict --out
  <name>.glb <script>.sculta`) or its MCP server for agent-driven
  generation. Output format: GLB (directly loadable by
  react-three-fiber/three.js, no conversion needed).

## Backend: game-state-machine module (the core, correctness-critical
## piece — see ARCHITECTURE.md for risk tier)

Extend `Game.js` schema (existing fields marked ✓ already present):
- `players[]`: ✓ id, username, role, isAlive. ADD: `hasVoted`,
  `currentVote` (per-round, reset each election), `isBot` (bool).
- `deck[]` / `discard[]`: ✓ present, logic mostly correct already.
- `presidentIndex`: ✓ present (rotation pointer).
- `chancellorId`: ✓ present but currently hardcoded/unused correctly.
  Must be set via real nomination, not `players[0]`.
- ADD: `presidentCandidateId` (nominee, separate from elected
  `chancellorId` until the vote passes).
- ADD: `lastElectedPresidentId`, `lastElectedChancellorId` (for term
  limits — note: schema already has `lastChancellorId`/
  `lastPresidentId` fields but they're dead code; wire them up or
  rename for clarity, your call, just make them real).
- `electionTracker`: ✓ present, currently never modified — must
  increment on failed vote/veto, reset to 0 on any policy enactment.
- `fascistPolicies` / `liberalPolicies`: ✓ present, counters correct.
- ADD: `investigatedPlayerIds[]` (track who's been investigated, for
  the "no player investigated twice" rule).
- ADD: `vetoUnlocked` (bool, set true once 5th Fascist policy enacted).
- ADD: `pendingPower` (string enum: null/'investigate'/'special_election'
  /'policy_peek'/'execution' — set after a Fascist policy enactment
  that grants a power, cleared once the President resolves it; blocks
  the next Election from starting until resolved).
- `phase`: ✓ present as a string — define the FULL exact state enum:
  `'waiting'`, `'nominating'`, `'voting'`, `'legislative_president'`,
  `'legislative_chancellor'`, `'executive_action'`, `'finished'`.
- `winner`: ADD (string enum: null/'liberal'/'fascist').

Socket events (design and implement the full contract — this list is
a minimum, not exhaustive; add what's needed for a complete, correct
implementation per SRS.md):
- Client->Server: `join_room`, `start_game`, `nominate_chancellor`,
  `cast_vote`, `president_discard`, `chancellor_discard`,
  `use_investigate`, `use_special_election`, `acknowledge_policy_peek`,
  `use_execution`, `cast_veto_vote` (president and chancellor each
  send this during the veto-eligible window).
- Server->Client: `game_update` (✓ existing pattern — but MUST be
  filtered per-recipient, never broadcast raw role data to everyone;
  see Security below), `game_over` (winner + reveal all roles),
  `power_result` (investigate result, sent ONLY to the investigating
  President's own socket).

## Security / information-filtering (hard requirement, not optional)
`game_update` (and any full-state broadcast) MUST be transformed
per-socket before sending: each player's own role is visible to
themselves; Fascist teammates and Hitler's identity are visible to
Fascists (and to Hitler too, only in 5-6 player games per SRS.md);
nobody else's role is ever included in what a given socket receives.
Write a single `serializeGameStateFor(game, playerId)` function that
the socket layer always goes through — never emit the raw Mongoose
document to a client.

## Bots (server-side, no real client)
Implement as an internal module that, on a timer/trigger (e.g. a
short delay after a phase change where it's a bot's turn), calls the
SAME internal game-logic functions a real player's socket event would
call — do not create a fake socket client. A bot player is just a
`players[]` entry with `isBot: true` and no real socket attached;
the backend's own bot-controller invokes the relevant action function
directly on that player's behalf per SRS.md's bot heuristics.

## Frontend (web/, new)
- React (Vite) app, `socket.io-client` connecting to the backend.
- 3D scene via `@react-three/fiber` + `@react-three/drei`: load the
  Sculta-generated GLB assets, Balatro-style angled camera with
  smooth transitions between phases (use `drei`'s camera controls or
  a simple tween library — implementer's call, keep it simple).
- 2D UI overlays (vote buttons, role reveal, chat) can be ordinary
  DOM/React components layered over the 3D canvas — do not force
  everything into 3D (e.g. text/buttons as DOM, not 3D meshes).

## 3D asset pipeline (Sculta)
- Scripts live in `web/assets-src/*.sculta` (the declarative pipe
  scripts), compiled to `web/public/models/*.glb` via the Sculta CLI.
- Required assets (minimum): game table, a generic player seat/token
  mesh (reused per player, tinted/labeled differently), Liberal policy
  board, Fascist policy board (3 variants: 5-6/7-8/9-10 player track
  layouts), election tracker piece, a policy tile mesh.
- Use Sculta's `--strict` mode (automatic geometry validation) for
  every generated asset — do not skip validation.

## No-panic / error handling (same discipline as every prior project)
No unhandled promise rejections, no uncaught exceptions crashing the
Socket.io connection for other players in the same room. Invalid
client actions (e.g. casting a vote twice, nominating an ineligible
player) must produce a clean rejection/error event back to that
client, never crash the server process or corrupt game state for
others in the room.
