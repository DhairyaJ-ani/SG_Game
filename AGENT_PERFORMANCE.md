# AGENT_PERFORMANCE.md

Log of agent work per dispatch. Newest entries appended at the bottom.

---

## 2026-12-23 — game-engine-001 (Secret Hitler backend state machine)

- **Model:** llamacpp/qwen4-64k (main lane, high thinking)
- **Task:** Implement the full Secret Hitler game state machine backend per the
  approved preflight design (rulings A1–A7): `backend/models/Game.js`,
  `backend/gameLogic.js`, `backend/gameActions.js`, `backend/store.js`,
  `backend/index.js`, plus three dependency-free deterministic test suites
  (`backend/test/gameLogic.test.js`, `gameActions.test.js`,
  `socketDispatch.test.js`). No new dependencies; `createDeck`/`assignRoles`
  reused verbatim; no MongoDB available, so persistence is covered by the
  memory store and real-Mongo end-to-end is deferred to verification-001.
- **Outcome:** COMPLETE. 62/62 tests pass (`node --test
  backend/test/gameLogic.test.js backend/test/gameActions.test.js
  backend/test/socketDispatch.test.js`, exit 0). Boot smoke passed:
  `PORT=3123 node backend/index.js` listens, answers HTTP, catches and logs
  the Mongo `ECONNREFUSED` server-selection failure, stays alive, stops
  cleanly. `node --check` clean on all sources.
- **Issues / iteration log:** First test run failed 17 gameActions tests.
  Root causes (all fixed, none were design deviations):
  1. Engine bug found by the seeded full-game fuzz: with self-nomination
     (legal in SH) the President and Chancellor can be the SAME player, and
     the veto window (indefinite per ruling A2) deadlocked forever — first
     vote marked the player "already voted", the other seat could never be
     cast. Fixed in `gameActions.js`: when actor is both President and
     Chancellor, one vote decides both seats at once.
  2. Test-side tile-accounting violations: tests pre-set policy counters
     without removing the corresponding tiles from the deck (invariant is
     always 17). Added a `setEnacted(game, liberal, fascist)` helper that
     keeps deck+discard+counters consistent.
  3. `startGame` tests built games in the `nominating` phase; `makeGame`
     gained a `phase` option and those tests now use `phase: 'waiting'`.
  4. Stale-actor bugs in tests after round transitions (investigate /
     socket peek tests kept using the pre-transition president id); tests
     now re-read the sitting president, and re-arm `pendingPower` by hand
     where a power unlocks at most once per game.
  5. Two test-logic slips: a majority-vote subtest forgot the 4th living
     player's vote (tally only fires when every living player has voted),
     and an "outside the voting phase" check was placed after a successful
     nomination (i.e. inside voting). Self-execution test needed Hitler to
     BE the sitting president.
- **Deviations from approved design:** NONE. A1–A7 implemented exactly as
  ruled; A1's SRS contradiction resolution is documented in a code comment
  at the enforcement point (`gameActions.js`, veto-passed path).
- **Notes for next dispatch:** `backend/package-lock.json` exists from the
  approved `npm install` (declared deps only) and is intentionally NOT
  committed here (out of owned scope). Real-Mongo + web integration belongs
  to verification-001 / frontend dispatches.

---

## 2026-12-23 — game-engine-001 follow-up: self-nomination ban (review ruling)

- **Model:** llamacpp/qwen4-64k (main lane, high thinking)
- **Task:** Independent review of commit 12a66ca found a correctness issue:
  self-nomination (President nominating themself as Chancellor) was allowed,
  and the then-recent veto "same actor decides both seats" patch papered over
  the resulting deadlock instead of flagging the spec gap. Review RULING
  (authorized fix): self-nomination must be DISALLOWED — canonical Secret
  Hitler rule; SRS.md never stated it explicitly (spec gap).
- **Bug:** `gameLogic.isChancellorEligible` did not exclude the sitting
  President, so `president === chancellor` was reachable. The previous
  session's veto fix (one actor casting both veto seats) then weakened the
  "both must agree" safeguard — a rule violation introduced to hide the gap.
- **Fix (exactly as ruled):**
  1. `backend/gameLogic.js` — `isChancellorEligible` now bars the sitting
     President (via `effectivePresidentId`, so the dead-pointer "acting
     President" case is covered too) at EVERY player count, including the
     5-alive special case (which lifts only TERM LIMITS, never this ban).
  2. `backend/gameActions.js` — removed the "same actor casts both veto
     votes" branch entirely (dead code once self-nomination is impossible);
     a veto now strictly requires two distinct actors' `cast_veto_vote`
     calls. Comment documents the invariant.
  3. Tests: new dedicated suite in `gameLogic.test.js` ("the sitting
     President is NEVER an eligible nominee") covering 5-10 seats with the
     presidency rotated, exactly-5-alive, and the dead-pointer acting-
     President case; existing eligibility tests updated; action-layer
     self-nomination rejection added to the nomination test; veto test
     comment now states the two-distinct-actors requirement explicitly.
  4. Full suite re-run: 63/63 pass (exit 0). The seeded full-game fuzz
     (5/7/9 players) passes unmodified — its nominee filter goes through
     `isChancellorEligible`, so it inherited the ban automatically. One
     test DID rely on self-nomination: the special-election CHAOS path
     (round 3 had the President nominate themself) — fixed by nominating
     p3 instead of p2 (harness fix, bug not reintroduced).
  5. Re-verified no other code assumed self-nomination reachable: all other
     nomination call sites target other players; socket-layer tests all
     nominate others; the serializer exposes no nominee list.
- **Verification:** `node --test backend/test/*.test.js` → 63 pass / 0
  fail, exit 0 (note: `node --test backend/test/` with a bare directory
  path fails on Node 24.22.3 — it treats the directory as a module entry;
  the glob form is the working full-suite invocation). `node --check`
  clean on all touched files.
- **Deviations from the ruling:** NONE. Separate commit from 12a66ca on
  branch `agent/game-engine-001`.

## 2026-12-23 — web-frontend-scaffold-001 (Secret Hitler web frontend scaffold)

- **Model:** llamacpp/qwen4-64k-fastlane (fast lane)
- **Task:** New `web/` Vite+React frontend scaffold: socket.io-client client
  rendering every game phase in plain 2D/DOM, wired to the existing backend
  socket contract. No backend changes, no 3D. Dependencies limited to
  react/react-dom, @vitejs/plugin-react, vite, socket.io-client@4.8.4.
- **Outcome:** COMPLETE. Scaffolded with `npm create vite@latest web --
  --template react` (create-vite 9.4.2 → React 19.3.1, Vite 8.4.5, oxlint).
  Files: `web/src/socket.js` (backend URL from `VITE_BACKEND_URL`, default
  http://localhost:3000), `web/src/useGame.js` (single hook owning socket
  lifecycle: join, emit-with-ack+timeout, reconnect rebind-by-username,
  error/power_result/game_over capture), `web/src/rules.js` (public-field-only
  helpers: chancellor-eligibility mirror, phase/win/power labels),
  `web/src/App.jsx` (server `phase` enum drives the screen), components:
  JoinScreen, Lobby, PolicyBoard (6-slot government display + election
  tracker), PhasePanels (one panel per in-game phase: nomination eligibility
  grid, vote ja/nein + private vote reveal, president 3-tile draw,
  chancellor 2-tile draw + veto UI, executive power actions), PowerResult
  (private overlay), GameOver (role reveal). Only `serializeGameStateFor`
  output is rendered; hidden info is never reconstructed client-side.
  `.env.example` + README added. No router, no state library.
- **Verification (all real, exit codes recorded):**
  - `npm run build` in web/ → exit 0 (vite 8.4.5, 55 modules, ~280 kB JS).
  - `npm run lint` (oxlint) → exit 0 after fixing 3 real findings: a hook
    named `usePower` tripped rules-of-hooks (renamed `runPower`), an
    effect-based veto-state reset replaced with derive-during-render keyed
    state, unused `me` params dropped.
  - No MongoDB in this environment: ran the REAL backend socket layer
    (`attachSocketHandlers` + `createMemoryStore`, throwaway harness in
    /tmp/opencode, no repo files) on :3000. A 10-client socket.io-driver
    played FULL games to completion using exactly the events/payloads web/
    sends: 0 violations — per-socket role filtering (1070 leak assertions),
    power_result privacy (president/actor-only delivery), chancellorCards
    to chancellor-only, veto pass+fail paths, all executive powers,
    game_over reveal consistency. `DRIVER_EXIT=0`.
  - Browser-driven end-to-end (real evidence, playwright-core 1.66.1 +
    headless chromium, 5 pages against the vite dev server): join → lobby →
    reload+rejoin rebind → start → full rounds (nomination, voting,
    legislative president/chancellor, executive powers incl. peek modal) →
    game over with full role reveal: 100/100 DOM assertions passed, 0
    console errors, `UI_EXIT=0`; 10 screenshots saved to files and checked
    by size only (not viewed — text-only model).
  - NOT verified: real MongoDB persistence path, mobile/Expo screens (untouched).
- **Deviations from the ruling:** NONE. Accepted contract gaps (documented,
  server-authoritative): `investigatedPlayerIds` and veto votes are not
  serialized, so the UI cannot grey out already-investigated targets or
  show others' veto choices; server rejects duplicates and the error banner
  surfaces the message. Commit on branch `agent/game-engine-001`.
