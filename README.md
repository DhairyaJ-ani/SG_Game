# Secret Hitler

## Layout

- `backend/` — Node/Express/Socket.io/Mongoose game server. The
  server-authoritative game-state-machine (election, legislative
  session, executive powers, win conditions) and bot controller live
  here. See `backend/`'s own test suite (`node --test backend/test/`)
  for verification.
- `web/` — new web frontend (Vite + React + socket.io-client), built
  against `backend/`'s real-time contract. Currently a 2D scaffold;
  a later milestone replaces it with a 3D scene
  (react-three-fiber/Sculta assets) per `ARCHITECTURE.md`.
- `App.js`, `app.json`, `screens/`, root `assets/`, root
  `package.json` — the **existing Expo/React Native mobile app**.
  Out of scope for the current web+3D rebuild (per `SRS.md`) — left
  as-is, not touched by this work.

## Docs

- `SRS.md` — requirements (rules, scope).
- `STS.md` — technical spec (schema, socket contract, security rules).
- `ARCHITECTURE.md` — build sequence and risk tiering for this rebuild.
- `AGENT_PERFORMANCE.md` — dispatch log for agent-assisted work on
  this rebuild.

## Running the backend

```bash
cd backend && npm install && node index.js
```

### CORS_ORIGIN (required before any public deployment)

By default the server allows **all origins** (`*`) — fine for local dev, but
it must be locked down before deploying anywhere public. Set `CORS_ORIGIN`
to a comma-separated list of allowed frontend origins (e.g. your real Vercel
URL); it is enforced by both the Express HTTP layer and Socket.io, and the
server logs a startup warning while it is unset:

```bash
CORS_ORIGIN="https://your-app.vercel.app,https://www.your-domain.com" node index.js
```

(A `.env` file works too — `dotenv` is loaded at startup.) Note: `join_room`
also caps `roomId`/`username` at 40 characters (pre-deploy security review —
unbounded-string vector).

### Running without MongoDB

Set `LOCAL_MODE=1` (or `LOCAL_MODE=true`) to skip MongoDB entirely — no
`mongoose.connect` is attempted and the server runs on an in-memory store.
Game state lives only in process memory and is **not** persisted across
restarts (acceptable for local dev and bot/QA games):

```bash
cd backend && LOCAL_MODE=1 node index.js
```

Without `LOCAL_MODE`, the server starts against MongoDB as usual. If the
connection fails or times out after 5 seconds, it logs the error and
**automatically falls back to the in-memory store for that process
lifetime** (state again not persisted across restarts) instead of letting
store calls hang forever against the dead Mongoose connection — the server
keeps serving Socket.io either way.

## Running the web frontend

```bash
cd web && npm install && npm run dev
```

Set `VITE_BACKEND_URL` (see `web/.env.example`) if the backend isn't
at the default `http://localhost:3000`.