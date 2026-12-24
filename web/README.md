# Secret Hitler — web frontend (scaffold)

React (Vite) + socket.io-client client for the Secret Hitler game engine.
Plain 2D/DOM UI for every game phase — the 3D scene is a later task.

## Run

```sh
# 1. backend (repo root, needs MongoDB or set MONGO_URI)
node ../backend/index.js          # defaults to port 3000

# 2. frontend
npm install
npm run dev                       # http://localhost:5173
```

Backend URL: set `VITE_BACKEND_URL` (see `.env.example`), defaults to
`http://localhost:3000`.

## Build / lint

```sh
npm run build
npm run lint
```

## Structure

- `src/socket.js` — socket.io-client factory + backend URL config
- `src/useGame.js` — socket lifecycle, join/rebind, event capture, action acks
- `src/rules.js` — client-side helpers over PUBLIC state only (eligibility
  mirror, labels); the server remains authoritative for every rule
- `src/App.jsx` — phase-driven router (server `phase` enum decides the screen)
- `src/components/` — JoinScreen, Lobby, PolicyBoard, PhasePanels (one panel
  per phase), PowerResult (private power_result overlays), GameOver (reveal)

Role/deck/veto information is server-filtered (`serializeGameStateFor`);
this client renders exactly what each `game_update` contains and never
reconstructs hidden info.
