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

MongoDB is optional for local dev — if unreachable, the server logs a
connection error after Mongoose's selection timeout but keeps serving
Socket.io without crashing.

## Running the web frontend

```bash
cd web && npm install && npm run dev
```

Set `VITE_BACKEND_URL` (see `web/.env.example`) if the backend isn't
at the default `http://localhost:3000`.