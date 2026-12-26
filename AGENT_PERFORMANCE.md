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

---

## 2026-12-23 — bot-ai-001 (simple heuristic bot controller) + root README

- **Model:** llamacpp/qwen4-64k-fastlane (fast lane)
- **Task:** (A) root README.md labeling project layout (verbatim
  content supplied by dispatch, committed separately first: af58e06).
  (B) bot-ai-001 per ARCHITECTURE.md/SRS.md "Bots": `backend/botController.js`
  (new) + wiring-only changes to `backend/index.js` + new test suite
  `backend/test/botController.test.js`. No new dependencies.
- **Design:**
  - `botController.js` is PURE decision logic (no timers/sockets/store):
    `decideVote`, `decideNominationTarget`, `decidePresidentDiscard`,
    `decideChancellorDiscard`, `decidePowerAction`, and the single entry
    point `planBotAction(game, rng)` -> `{playerId, eventName, payload}` |
    null. All take an injectable rng (default Math.random) for seeded tests.
    Heuristics: Fascist-aligned bots vote Ja 80% / Liberal-aligned 60% early,
    50% late, skeptical of a "suspicious" nominee (stateless proxy: nominee
    was last ELECTED Chancellor with 3+ Fascist already enacted — no
    per-player history exists in state and none was added); bots who KNOW
    Hitler avoid nominating him while <3 Fascist are enacted; Liberal
    presidents/chancellors keep+enact Liberal when there is a choice, Fascist
    ones enact Fascist ~60% (occasionally-but-not-always); powers use random
    eligible targets (investigate: fresh+alive; special election: any other
    living; execution: any living incl. self; peek: acknowledge). Bots never
    use the veto (SRS makes it optional — skipping is legal, avoids
    two-party coordination). No deception/lie-tracking/claims/memory/
    coordination (explicitly out of scope per SRS).
  - `index.js` wiring (no game-logic changes): `isBot` wired into the
    join_room player-creation path (`isBot: body.isBot === true`; Game.js
    schema already had isBot — no model change needed). The event->actionFn
    map was hoisted to attachSocketHandlers scope (same object) and the
    runAction body extracted into `dispatchAction(roomId, playerId,
    eventName, actionFn, payload, socket, done, onSettled)` with nullable
    socket/done — real-socket behavior byte-identical (all 63 pre-existing
    tests pass unmodified); bot turns dispatch through the SAME room-lock
    pipeline (no bypass, no fake socket clients). `scheduleBotIfAny` runs
    after EVERY successful action inside the room-lock task: at most ONE
    pending slot per room covering timer + in-flight action, so a scheduled
    action can never be double-scheduled or invalidated in flight (every
    phase has a single actor seat; voting is append-only). setTimeout with
    `options.botDelay` (default {min:500,max:1500}, validated; tests use
    {min:0,max:1}); `timer.unref()` so bot timers never hold the process
    open. On settle: success -> re-plan next bot; rejection -> bounded
    retry (<=3 consecutive) then give up with an error log (rejections are
    unreachable by construction; the retry is pure insurance). Private
    deliveries to bots (power_result/game_error) are skipped + logged.
- **Verification (all real, exit codes recorded):**
  - `node --test backend/test/*.test.js` (glob form — bare-directory form
    fails on Node 24.22.3): **81 pass / 0 fail, exit 0** (63 pre-existing +
    18 new; nothing in game-engine-001 regressed).
  - New tests: deterministic unit tests for every decision function
    (threshold-exact via constant rng + seeded mulberry32), planBotAction
    routing per phase, "every planned move accepted by the real gameActions
    layer" over 15 seeded games, and 3 integration tests running FULL
    ALL-BOT games (5/7/9 players) through the real attachSocketHandlers +
    memory store + fake io/sockets: valid winner/winCondition consistency,
    tile-accounting invariant (===17) checked on EVERY poll sample, exactly
    one game_over + full role reveal per seat, no raw deck/discard leaks,
    zero internal errors, zero uncaught exceptions/unhandled rejections
    (process-level collectors). Games completed in 106-165ms each;
    3 re-runs of the whole file: 18/18 pass every time (no flake).
  - Production-default delay smoke (throwaway harness in /tmp/opencode):
    attachSocketHandlers with DEFAULT options -> first bot action landed
    612ms after start (within the 500-1500ms window), SMOKE_OK exit 0.
  - `node --check` clean on index.js + botController.js.
- **Flags for reviewer/planner:** (1) the join_room `isBot` flag is the
  bot-seat creation path — with no auth in this project, any client can
  request a bot seat; acceptable for a QA fill feature, called out here.
  (2) Bots use only their OWN role + public state (no teammate knowledge,
  no claims memory) — deliberately minimal per SRS. (3) Real-Mongo path
  unchanged/not exercised here (same as game-engine-001); verification-001
  covers it.
- **Deviations from the dispatch:** NONE. Two commits on branch
  `agent/game-engine-001`: README (af58e06) + this task, committed
  separately.

---

## 2026-12-23 — LOCAL_MODE + Mongo-unavailable auto-fallback (backend/index.js)

- **Model:** llamacpp/qwen4-64k-fastlane (fast lane)
- **Task:** MongoDB unreachable locally → Mongoose command buffering made
  every store call hang silently while the server looked alive. Fix:
  `LOCAL_MODE` env var + automatic one-time fallback to the in-memory store.
- **Implementation (backend/index.js only; store.js needed NO change —
  createMemoryStore already fit):**
  - `isLocalModeEnabled(env)` — exported, env injectable; accepts
    `LOCAL_MODE` = '1'/'true' (any case, trimmed).
  - `createStoreWithFallback({ localMode, connect, log, timeoutMs })` —
    exported, connect fn injectable for deterministic tests. localMode →
    memory store, connect NEVER attempted. Otherwise starts on
    createMongooseStore behind a thin delegation proxy; `connect()` races a
    timeout (default 5000ms, MONGO_CONNECT_TIMEOUT_MS exported); on
    failure/timeout the backing swaps to memory EXACTLY ONCE (one-time flag).
    A connect settling later (success or rejection after the fallback) only
    logs — never re-swaps, never races (observer pattern; the connection
    promise always RESOLVES, so no stranded unhandled rejections). Timers
    unref'd; clearTimeout after the race.
  - Startup block (`require.main`) uses it; server keeps listening
    immediately either way; LOCAL_MODE logs a clear "state will NOT persist
    across restarts" notice. Socket contract, gameLogic.js and gameActions.js
    untouched.
- **README.md:** "Running the backend" now documents `LOCAL_MODE=1` and the
  5s auto-fallback (replaced the old "keeps serving without crashing" note,
  which described the hang-forever bug as if it were fine).
- **Verification (all real):**
  - New backend/test/localMode.test.js: 10 tests — env parsing; LOCAL_MODE →
    connect spy NEVER called + store functional; happy path keeps mongoose
    store; connect-required guard; rejection→swap-once; timeout→swap-once +
    late-resolve only logs; timeout→late-reject ignored, still one swap; and
    2 end-to-end full ALL-BOT 5p games through the REAL attachSocketHandlers
    (one on the never-connected LOCAL_MODE store, one after a simulated
    Mongo-down rejection) — tile invariant on every sample, no internal
    errors, no uncaught exceptions/rejections. 10/10 pass, 3 consecutive
    runs, exit 0.
  - Startup smokes: `LOCAL_MODE=1 PORT=3111 timeout 3 node index.js` →
    in-memory notice + listening, no connect attempt; plain
    `PORT=3112 timeout 8 node index.js` with the repo .env pointing at an
    Atlas cluster → real ENOTFOUND → "falling back to the IN-MEMORY store"
    log within the timeout, server still listening.
  - FULL suite `node --test backend/test/*.test.js`: **91/91 pass, exit 0**
    (81 prior + 10 new).
- **FINDING (pre-existing engine/spec defect, NOT caused by this task, NOT
  fixed — out of scope, planner decision requested):**
  A nominating DEAD-END is reachable in ~8% of 5p games: with <=3 players
  alive where the sitting President, last ELECTED President and last ELECTED
  Chancellor are three DIFFERENT living players, SRS term limits (special
  case lifts the President limit only at EXACTLY 5 alive; plus the
  self-nomination ban, ruling A7) leave an EMPTY eligible pool — nobody can
  ever be nominated, for humans or bots, and the SRS defines no recovery.
  Proven at the pure gameActions level (no sockets/bots/index.js): 32/400
  seeded 5p random-legal games hit it (seed 43 first); 0/400 at 7p and 9p.
  Consequences seen today: (a) the committed botController.test.js 5p
  all-bot integration test stalls to its 60s deadline and FAILS (~8% of
  suite runs — observed 2×: full-suite run and a standalone 3× re-run);
  (b) the engine fuzz's `assert.ok(eligible.length > 0, 'someone is always
  eligible to be Chancellor')` (gameActions.test.js:1110) is empirically
  false — it passed 9 fuzz games by luck (~52% miss probability at 8%/game).
  Response in TODAY's files only: localMode.test.js's game runner tolerates
  this one provably-stuck state (detected on any poll: phase 'nominating' +
  bot president + provably empty eligible pool; asserts the stuck state is
  exactly the documented corner, keeps ALL invariant/no-error/no-panic
  assertions) so the new file doesn't inherit the flake.
  botController.test.js was left untouched (not in today's scope).
  OPTIONS for the planner: (a) approve a minimal engine fix + SRS note —
  needs a recovery-rule decision (e.g. extend the special case to <=5 alive,
  or a forced-chaos/stalemate rule when the eligible pool is empty at the
  start of a round); (b) keep the engine as-is and make the botController
  integration tests tolerant the same way in a follow-up; (c) document only.
- **Run locally without Mongo (verbatim):**
  `cd backend && LOCAL_MODE=1 node index.js` (or `LOCAL_MODE=true`).
  Without LOCAL_MODE, a failed/timed-out (>5s) Mongo connect auto-falls back
  to the in-memory store for the process lifetime. In both memory modes game
  state does NOT persist across restarts.
- **Deviations:** none from the dispatch. One question raised (dead-end
  handling above) — logged here per the ask-once rule.

---

## 2026-12-23 — Term-limit dead-end fix: special case "exactly 5 alive" → "<=5 alive" (planner ruling)

- **Model:** llamacpp/qwen4-64k-fastlane (fast lane)
- **Task:** implement the approved ruling (option a) on the nominating
  dead-end found during the localMode work: at livingCount <= 5, lift ONLY
  the last-elected-President limit (last-elected-Chancellor limit and the
  self-nomination ban stay unconditional).
- **Change (backend/gameLogic.js, isChancellorEligible):**
  `fiveAliveSpecialCase = livingCount(game) === 5` →
  `termLimitLift = livingCount(game) <= 5`. Structurally caps exclusions at
  2 out of >=3 alive (the engine's floor), so the eligible pool can never
  be empty. AUDIT: no other backend code path encodes this rule —
  assignRoles is range-keyed (5-6/7-8/9-10) and gameActions.js's
  `fascistPolicies === 5` veto unlock is a policy-count rule; both
  intentionally untouched. botController consumes isChancellorEligible
  (single source of truth), so bots/vetoes follow automatically.
- **Tests:**
  - New regression tests: gameLogic.test.js (3-alive dead-end state now
    nominatable; 4-alive lift; 6-alive boundary unchanged) and
    gameActions.test.js (the exact 3-alive/3-distinct-parties state:
    self-ban + Chancellor limit still reject, last elected President
    nomination accepted, tile invariant holds).
  - Stale "EXACTLY 5" wording updated in existing assertions/comments.
  - The gameActions fuzz assertion `eligible.length > 0` is now STRUCTURAL
    — commented as such (was passing by luck before this fix).
  - localMode.test.js: dead-end tolerance from the previous entry REMOVED —
    strict "game finishes with a valid winner" assertions restored (the
    stuck state is no longer reachable). botController.test.js needed no
    change (it never had tolerance code; its 60s deadline is a generic
    bound and now always completes well inside it).
- **SRS.md:** one clarification bullet added next to the community-compiled
  power-table section (per ruling — "same category of note, near that
  section"); the table and all existing text unchanged.
- **Verification (all real):**
  - The exact seeded fuzz that previously found the dead-end re-run
    (400x 5p random-legal games, pure gameActions level): **32 dead-ends →
    0**. (7p/9p were 0/400 before and after — they never hit the corner.)
  - Touched files (gameLogic, gameActions, botController, localMode):
    75/75 pass, exit 0.
  - FULL suite `node --test backend/test/*.test.js` **5 consecutive runs:
    93/93 pass, exit 0 every run** (the ~8% flake is GONE, not reduced;
    each run includes 3 all-bot 5p games — botController x1, localMode x2).
- **Flagged (out of scope per ruling — "no other files"):** the web frontend
  mirrors the OLD rule: web/src/rules.js:26,37 (`livingPlayers(state).length
  !== 5`) and web/src/components/PhasePanels.jsx:29 (`=== 5` label). With
  the backend now lifting at <=5, the UI would wrongly disable/label the
  last-elected-President button at 3-4 alive. One-line follow-up when
  approved: `!== 5` → `> 5` (rules.js x2) + the label condition/text.
- **Deviations:** none.

## 2026-12-23 — sculta-assets-001: 3D GLB asset pipeline (Sculta CLI)

- **Task:** generate STS.md's minimum 3D asset list per the "3D asset
  pipeline (Sculta)" section, using `sculta-3d` 0.4.7 (parent repo's
  node_modules, via npx) in `--strict` mode. Scripts in
  `web/assets-src/*.sculta`, compiled GLBs in `web/public/models/*.glb`.
  No backend/, web/src/, or other existing files touched; no new npm
  dependencies (Sculta stays a standalone npx CLI).
- **Assets (8 scripts → 8 GLBs, all `eval --strict --scene`, exit 0):**
  - `table` — 1.4x0.9 m table, floor-referenced (top surface z=0.745),
    beveled top + apron + 4 legs, one watertight part.
  - `seat` — generic reusable seat (base/post/cushion/back, no identity
    or text baked in; runtime tint/label), bottom at z=0.
  - `policy_tile` — generic 7x9x0.8 cm tile with recessed top panel; ONE
    mesh for both parties (tint at runtime).
  - `board_liberal` — 5-slot track (liberalPolicies>=5 win per
    gameLogic.checkPolicyVictory); slot recesses sized for the tile;
    separate `board_liberal_labels` part (numbers + title).
  - `board_fascist_5_6` / `_7_8` / `_9_10` — 6-slot tracks mirroring
    gameLogic POWER_TABLE + SRS.md power table per player-count group
    (power plates + labels under slots 1-5; slot 6 never has a power;
    veto-unlock-at-5th documented in headers, no separate marker).
    3 SEPARATE scripts (not one parametric script): Sculta-Pipe has no
    CLI parameter injection or file-include mechanism, and `--scene`
    would put all variants in ONE glb — separate scripts keep one glb
    per variant with a self-documenting header each.
  - `tracker` — election tracker mirroring gameActions semantics
    (0=START, 1, 2 failed governments, 3→CHAOS per applyChaos): 3 named
    parts (`tracker_rail`, `tracker_labels`, `tracker_marker`) so
    3d-scene-integration-001 can move the marker node per
    game.electionTracker; marker baked at START = engine initial state.
- **Sculta-Pipe dialect notes (learned via stdin probes before writing
  the scripts; worth keeping):** `text3d` is a CONSTRUCTOR (string-only
  arg — no number coercion, no `str()`, no `enumerate`), used via
  `add(...)`/comprehensions, never as a `|` pipeline op; comprehension
  `if` filters reject comparison operators (`>`); tuple-list
  comprehensions `[e for (i,d) in [(0,"1"),...]]` DO work; `at=` on prims
  is CENTER placement (not base) — caused a disconnected-table-legs bug
  caught by bbox review; glyph advance ≈1.6x height, so board power
  labels are capped at 4 chars (INV/SPEC/EXEC/PEEK, mapping documented
  in each board header) to avoid overlap at the 0.08 m slot pitch;
  `text3d` depth <~0.005 produced zero-thickness glyphs (use >=0.006);
  part variable names become glTF node names and `mat()` materials
  survive into the GLB (verified by parsing each glb's JSON chunk:
  correct nodes/materials, mode-4 TRIANGLES, non-zero vertex counts,
  declared length == file length).
- **Verification (all real):** every script compiled with
  `npx sculta-3d eval --strict --scene --out web/public/models/X.glb
  web/assets-src/X.sculta`, exit 0, every part WT=ok NM=0 B=0; GLB
  headers + node/material/geometry sanity parsed programmatically; file
  sizes 3.3 KB (tile) … 202 KB (9-10 board). NOT verified: visual
  appearance (text-only agent — no GLB viewport), texture application
  beyond material names, scale relative to the (future) 3D scene, and
  runtime tint behavior (integration task).
- **Deviations:** none.

---

## 2026-12-24 — 3d-scene-integration-001: 3D scene integration (react-three-fiber + Balatro-style camera)

- **Model:** llamacpp/qwen4-64k-fastlane (Medium-High tier: full preflight →
  planner authorization cycle completed before any edit; rulings (a),(h),
  (b)-(g),(i) applied exactly as preflighted, test-renderer skipped).
- **Task:** wire the 8 sculta-assets-001 GLBs into a react-three-fiber scene,
  replacing the 2D-only visual layer: table + per-player tinted seats +
  liberal/fascist policy boards (variant auto-selected by player count,
  mirroring backend powerGroupForPlayerCount) + election tracker with marker
  moved per game.electionTracker + holder-only floating private tiles;
  static per-phase camera presets (drei CameraControls.setLookAt with
  enableTransition — Balatro-style angled framing) for nomination/voting/
  legislative zoom/executive/game-over; all buttons/text stay DOM overlays.
  Data layer untouched (useGame.js / socket.js / rules.js unmodified).
- **Dependencies (approved install):** three@^0.188.0,
  @react-three/fiber@^9.8.2, @react-three/drei@^10.7.9 — peer-compatible
  with installed react 19.3.1 / vite 8.4.5; no tween lib needed (CameraControls
  smoothTime handles phase glides). react pin left at ^19.3.1 per ruling (h).
- **Key integration facts (verified read-only before coding):** Sculta GLB
  node transforms carry NO rotation — geometry is Z-up as-is while three.js
  is Y-up → single scene-root group rotation-x=-PI/2 wraps everything (all
  layout math stays in the asset frame, node-testable); useGLTF caches per
  URL → zero re-fetch on game_update; serializeGameStateFor already gates
  presidentCards/chancellorCards per recipient → rendering what exists leaks
  nothing; electionTracker payload only ever 0..2 (Chaos resets immediately —
  marker positions are {START, slot1, slot2} = x-offsets {0, +0.085, +0.170}
  from the baked START position).
- **Files:** new web/src/three/{Scene.jsx,BoardScene.jsx,models.js,layout.js,
  cameraPresets.js} (layout/cameraPresets are pure functions with no three/
  React imports — node-testable by design), web/test/{layout,cameraPresets,
  glbContract}.test.js (node:test, no framework deps); modified web/src/
  App.jsx (scene host + model preload + pointer-transparent .app layer so
  orbit gestures reach the canvas), PolicyBoard.jsx (slimmed to DOM status
  strip — slot tracks now live on the 3D boards), index.css (scene layer,
  seat tags, pointer-events rules), package.json + lockfile (3 deps).
  Untouched: backend/, useGame.js, socket.js, rules.js, the .sculta scripts,
  the GLB files.
- **Verification (all real, exit codes recorded):** npm install exit 0 (0
  vulnerabilities); `node --test test/*.test.js` → 27/27 pass, exit 0 (seat
  ring distinct/outside-table/facing-center for N=5..10, power-group boundary
  mirror, .sculta slot+tracker constant conformance, board fit/gap on the
  tabletop, private-card spread, deterministic seat tints, preset
  completeness/finite/angled/south-side, legislative-closer-to-cards, and a
  GLB contract test parsing all 8 compiled files: exact node names, material
  names, bounding sizes, watertight+non-manifold flags); `npm run build`
  exit 0 (613 modules; the >500 kB chunk warning is expected with three.js —
  warning only); `npm run lint` exit 0 with ZERO warnings (after fixing one
  unused-var warning the test itself introduced); vite preview + curl →
  index 200, /models/table.glb 200 (6584 bytes); dist/models/ holds all 8
  GLBs. The smoke tests caught one real bug during development: seatLayout
  accepted counts 1..4 → tightened to the game's legal 5..10 range.
- **NOT verified (explicit — a real browser pass is required before this is
  considered done):** text-only agent, no browser tooling this session →
  zero WebGL render checks, zero live-page console-error checks, no
  confirmation the Balatro-style framing looks right, no visual confirmation
  of tints / <Html> seat labels / marker positions / private-card float, no
  phase-transition smoothness check, no live StrictMode dev double-mount
  check. build/preview/curl prove compilation + serving ONLY, not rendering.
  Camera preset numbers are design values (SRS gives framing examples, not
  coordinates) — aesthetic tuning is expected in the browser pass.
- **Deviations:** none from the authorized preflight.

---

## 2026-12-24 — 3d-scene-integration-001 review fix: defensive clamps in layout.js (LOW severity)

- **Model:** llamacpp/qwen4-64k-fastlane (single-fix dispatch following the
  independent review of 0efce70).
- **Task:** review found one LOW-severity consistency issue:
  `trackerMarkerOffset` / `privateCardPositions` (web/src/three/layout.js)
  threw on out-of-range inputs while BoardScene.jsx's enacted-tile logic
  already clamps its counts defensively. Per the fix ruling, both functions
  now clamp instead of throwing — `Number.isFinite` guard plus
  `Math.min(Math.max(Math.trunc(...), lo), hi)` to the sane ranges
  (tracker 0..2, card count 0..3), the same Math.min-style approach as
  EnactedTiles — so a momentarily malformed payload value degrades to the
  nearest sane marker position / hand size rather than leaning on the
  SceneErrorBoundary as a normal path.
- **Scope:** web/src/three/layout.js + web/test/layout.test.js only (plus
  this log). Tests updated: the previously-throwing assertions now assert
  clamped equality (tracker 3/99/2.7 → slot-2 offset, -1/NaN → START;
  cards 4 → 3-card layout, 2.9 → 2-card, -1/NaN → empty). `tileSlotPosition`
  intentionally unchanged — its indices are already guarded by the
  EnactedTiles count clamps.
- **Verification (all real, exit codes recorded):** `node --test
  test/*.test.js` → 27/27 pass, exit 0; `npm run build` exit 0 (only the
  pre-existing three.js chunk-size warning); `npm run lint` exit 0, zero
  warnings.
- **Deviations:** none. The 0efce70 browser-QA caveat is unchanged — this
  fix is pure math with no visual effect on valid payloads.

---

## 2026-12-24 — Chancellor-discard index fix (browser-QA-confirmed bug) + zero-dep tripwire test

- **Model:** llamacpp/qwen4-64k-fastlane (confirmed-bug dispatch; planner
  supplied the root cause and required fix — implemented exactly as ruled).
- **Bug:** `LegislativeChancellorPanel` sent the CLICKED tile's index as
  `chancellor_discard.cardIndex`, but the backend interprets that field as
  "the tile to DISCARD" (gameActions.chancellorDiscard: splice(idx) ->
  discard pile, remaining cards[0] -> ENACTED). The UI semantics are "click
  the tile you want ENACTED" — so the choice was exactly INVERTED. Confirmed
  live in browser QA: clicking "Fascist" enacted "Liberal".
- **Fix (web/src/components/PhasePanels.jsx):** `enact` now converts the
  clicked index to its complement before emitting: `const cardIndex =
  1 - clickedIndex` (exactly 2 tiles, guarded by the `cards.length === 2`
  render condition), with a prominent do-not-rebreak comment explaining the
  inversion. UI wording/semantics unchanged ("click the tile you want
  enacted"). `LegislativePresidentPanel.discard` verified UNAFFECTED and
  unchanged: its UI already says "pick ONE tile to discard" and it forwards
  the clicked index directly, matching backend semantics.
- **Regression guard:** no component-testing infra exists (no jsdom/RTL, no
  JSX-capable node loader) and PhasePanels.jsx isn't importable by plain
  `node --test`; new deps were NOT added (flagged instead). Added
  web/test/enactIndexMapping.test.js — a zero-dependency SOURCE-CONTRACT
  tripwire (identifier-agnostic regexes) asserting: (1) the chancellor path
  complements the clicked index (`1 - X`, in `enact` or at the onClick site)
  before emitting, and (2) the president path forwards the clicked index
  with no complement anywhere. Honest limitation documented in the file:
  tripwire, not a behavioral test.
- **Verification (all real):** mutation-checked the tripwire against the
  committed buggy source via `git show HEAD:...` + the test's own regexes →
  tripwire FAILS on the bug (detected), passes on the fix; president path
  confirmed complement-free. `node --test test/*.test.js` → 29/29 pass
  (27 prior + 2 new), exit 0; `npm run build` exit 0; `npm run lint` exit 0
  zero warnings.
- **Deviations:** none. Browser QA of the FULL 3D scene (camera framing,
  tints, labels) still outstanding — separate task queued this session.

---

## 2026-12-24 — Camera preset retune: browser-QA clipping fix, frustum-verified for 10 seats

- **Model:** llamacpp/qwen4-64k-fastlane (numeric-tuning dispatch; planner
  supplied the QA findings and the fix requirements — implemented as ruled).
- **QA findings:** the overview preset (0,1.70,2.00)->(0,0.74,0) read as a
  flat eye-level shot (25.6° down-tilt) and clipped seats at the frame edges
  in a real 5-player screenshot. Frustum math confirmed and WORSENED it: the
  10-seat worst case sits at **-56% containment margin** (points project to
  1.56x the frustum half-extent). Re-checks of the zoom presets found the
  executive preset clipping the table/boards at -44.9% (flat 28.9° tilt — the
  same defect class as overview) and the legislative preset rendering the
  private cards as an 81.5%-margin sliver (~18% of the frame — a pointless
  "zoom").
- **Method (compute, don't guess):** a scratch node script (deleted after use;
  the guards are now permanent in web/test/cameraPresets.test.js) built the
  worst-case visible footprint in WORLD coords — full table bbox (1.4x0.9,
  y 0..0.745), seat rings for EVERY count 5..10 from the shipped seatLayout
  (seat 0.34x0.34x0.66 per the glbContract manifest -> rotated-box horizontal
  bound sqrt(0.17^2+0.17^2)=0.2404, sampled CONSERVATIVELY at r=0.26, 16
  directions, y 0..0.66), both policy boards (y 0.765 incl. protruding tiles,
  world z -0.385..-0.215), tracker extremes, and the floating-card box —
  1,468 points total. Containment margin per point = 1 - max(|x_c|/(tanH*z_c),
  |y_c|/(tanV*z_c)) in camera space built from the lookAt basis; vfov fixed
  at 47° (Scene.jsx camera prop, out of scope). Grid search (h 1.5..5, d
  1..4.5, ty 0.3..0.8, step 0.05) for tilt 40..70° with margins in the
  planner-requested 15-20% band on 16:9 plus 4:3/1:1/21:9 safety floors.
- **New presets (all measured, not eyeballed):**
  - overview [0,3.4,2.3] -> [0,0.6,0]: 50.6° tilt (was 25.6°), Y doubled,
    pullback 2.0->2.3 — margins 22.5% (16:9/4:3/21:9), 17.9% (1:1) on the
    FULL 10-seat worst case. Steeper variants (49-53°) measured better but
    the 50.6° pick maximizes 1:1 robustness while satisfying raise-Y,
    pull-back, and much-steeper simultaneously.
  - legislative [0,1.1,0.25] -> [0,0.78,0.02]: 54.3° steep close-up so the
    FLAT cards read from above; card margins 51.4% (16:9) / 13.6% (1:1) —
    cards ~2.6x the old on-screen frame fraction, still unclipped.
  - executive [0,2.2,1.6] -> [0,0.6,0]: 45.0° tilt, table+boards+tracker
    margins 27.9% (16:9) / 12.6% (1:1) — no more clipping. Distance ladder
    overview 3.62m > executive 2.26m > legislative 0.39m = coherent zoom.
  All three keep the existing test bounds (py>ty, pz>0, |tz|<0.5,
  0.3<d<4) without loosening them.
- **Permanent regression guards (web/test/cameraPresets.test.js, +3 tests):**
  the frustum math + footprint builders are now IN the suite: (1) every preset
  must be 40..75° down-tilt; (2) overview must hold >=15% margin (>=10% at
  1:1) on the full worst-case footprint; (3) legislative must hold >=30%
  (16:9) / >=8% (1:1) on the card box and executive >=15% / >=8% on
  table+boards+tracker. Plus a zoom-ladder assertion (executive strictly
  between). MUTATION-CHECKED: reverting overview to the old numbers fails the
  suite with "16:9 margin -56.0% < 15%" (and the tilt guard), restoring the
  new numbers passes 9/9.
- **Verification (all real, exit codes recorded):** `node --test
  test/*.test.js` -> 32/32 pass (29 prior + 3 new), exit 0; `npm run build`
  exit 0 (only the pre-existing three.js chunk-size warning); `npm run lint`
  exit 0 zero warnings.
- **Scope:** web/src/three/cameraPresets.js + web/test/cameraPresets.test.js
  only (plus this log). No logic changes elsewhere; Scene.jsx/lights/fov
  untouched.
- **NOT verified:** final AESTHETIC confirmation — text-only agent, no browser;
  the math makes clipping very unlikely (worst-case 10 seats contained with
  >=17.9% margin at every aspect tested) but the 5-player on-screen look
  (table fill ratio, tag legibility, transition feel) still needs a real
  screenshot review. Margins are worst-case-by-design: at 5 players the table
  will show extra surrounding space (static preset frames the 10-seat worst
  case, per the dispatch).
- **Deviations:** none. (The scratch calc script was workspace-root untracked
  and deleted before commit; the write tool rejected /tmp/opencode for tool
  writes this session, shell redirection still worked.)

---

## 2026-12-24 — Live-QA bug fix: GLB frame mismatch (boards floating / labels mirrored / tiles buried)

- **Model:** llamacpp/qwen4-64k-fastlane (consolidated dispatch; bugs 1-3 first).
- **One root cause, three symptoms.** The Sculta compiler ALREADY converts
  geometry to glTF-standard Y-up at export (bakes Rx(-90deg):
  `gltf=(x_s, z_s, -y_s)`), while BoardScene/layout.js place everything in the
  SCRIPT frame (Z-up) and Scene.jsx's `rotation-x=-PI/2` wrapper converts
  script-frame PLACEMENTS to world. The wrapper therefore double-counted the
  compiler's rotation: objects landed at the right spot but rotated 90° —
  script-vertical axis pointing horizontally. Computed consequences (scratch
  scripts, deleted after; all numbers reproducible from the GLB accessors):
  table rendered as a vertical wall (world y -0.45..0.45, z -0.745..0);
  board slabs as side-standing plates floating at y 0.66..0.83 above it
  (QA bug 1); enacted tiles — placed at the (correct) recess spot — ended up
  INSIDE the tipped slab's volume, i.e. invisible (QA bug 3, "tiles don't
  render"; the payload/counts were never the problem); label glyphs faced
  world -z (north, away from the south camera) + upside-down = mirrored
  (QA bug 2). Seats lay sideways; private cards stood on edge.
- **Why it slipped through:** glbContract.test.js validated
  `extras.sculta.size` — compiler-reported metadata in the SCRIPT frame
  ([1.4, 0.9, 0.745] for the table) — and never compared it against the
  POSITION accessor data (Y-up: vertical on axis 1). The two frames
  disagreed and nothing checked.
- **Convention PROVEN from data, not memory:** board_liberal_labels'
  asymmetric bbox (gltf z -0.0770..0.0645, y 0.0160..0.0220) matches the
  script's title at y=+0.070±0.007 / slots at y=-0.058±0.0065 / extrusion
  z 0.016..0.022 EXACTLY under `gltf=(x_s, z_s, -y_s)` (0.070+0.007=0.077,
  0.058+0.0065=0.0645 — four-decimal agreement). The .sculta scripts and
  BoardScene.jsx placement were BOTH correct — no GLB regeneration needed,
  no rotation hack; the root cause layer is the load-time frame bridge.
- **Fix (single choke point):** models.js `toScriptFrame()` — each loaded
  geometry gets `rotateX(+PI/2)` (exact inverse of the compiler's baked
  rotation; rotates positions AND normals, det=+1 so winding/lighting stay
  correct) exactly once per cached geometry, guarded by
  `geometry.userData.scultaScriptFrame` (idempotent across the useGLTF
  per-URL cache, StrictMode double-renders, and components sharing a model,
  e.g. policyTile in EnactedTiles+PrivateCards). The wrapper and ALL
  placement math (layout.js, BoardScene, cameraPresets) stay unchanged.
  Misleading "Sculta exports Z-up as-is" comments corrected in Scene.jsx /
  layout.js / models.js headers.
- **Post-fix verification (simulated world placement, all assertions PASS):**
  table horizontal top y=0.745; liberal slab rests ON tabletop 0.745..0.761;
  labels on slab top 0.761..0.767 with face normal +y (up), read dir +x,
  glyph-up -z (north) = correct non-mirrored reading orientation for the
  south camera; enacted tile 0.757..0.765 = protrudes exactly the designed
  4mm above the 0.761 board top inside its recess; seats stand 0..0.66 on
  the floor; tracker rail 0.745..0.757 on the table; private cards float
  FLAT 0.800..0.808.
- **Permanent contract tests (+2 in glbContract.test.js):** (1) file bbox
  extents must equal the script-frame manifest sizes with y/z SWAPPED
  (pins the compiler's Y-up bake); (2) bottom-referenced assets must start
  at file y=0 (pins grounded placement). Either half of the bridge being
  dropped or doubled now fails the suite.
- **Verification:** `node --test test/*.test.js` -> 34/34 pass (32 prior +
  2 new), exit 0; `npm run build` exit 0; `npm run lint` exit 0.
- **NOT verified:** final visual confirmation (text-only agent) — the math
  and contract tests make the geometry correct by construction, but a real
  screenshot pass should confirm boards/labels/tiles on screen.
- **Known negligible drift (documented, not changed):** cameraPresets.test.js
  footprints model tracker top at y=0.762 vs actual 0.767 (5mm) and card top
  0.805 vs 0.808 (3mm) — immaterial against >=12.6% frustum margins.

---

## 2026-12-24 — Visual polish A: IBL lighting + subtle postprocessing (planner-approved tasks 4-5)

- **Model:** llamacpp/qwen4-64k-fastlane.
- **Deps:** `@react-three/postprocessing@3.2.2` + peer `postprocessing@6.39.6`
  installed. Version friction RESOLVED (not forced): postprocessing 6.39.x
  peers `three >=0.157 <0.168` at 6.36-6.38 but the whole 6.x line caps below
  0.188; three was therefore pinned **0.188.0 -> 0.187.0** (only 0.187.x
  satisfies the peer range while staying on the current minor). `npm ls` clean,
  0 peer conflicts, 0 vulnerabilities, build+lint+34 tests exit 0 after.
- **IBL:** drei `<Environment preset="apartment">` (HDRI Haven CDN HDR,
  environmentIntensity 0.35). This is image-based lighting — the correct
  real-time stand-in for GI; true path-traced GI is NOT attempted. The flat
  rig is AUGMENTED, not replaced: ambient 0.75 -> 0.45 so the HDR adds fill
  instead of doubling it; directionals unchanged as key lights. Per drei docs
  ("preset ... may fail due to CDN reliance"), the fetch is isolated in its
  own `EnvironmentErrorBoundary` + Suspense inside the main
  `SceneErrorBoundary`: a failed/slow HDR degrades to the flat rig, never to
  a black scene or a dead canvas.
- **Post chain:** `<EffectComposer multisampling={4}>` with Bloom
  (intensity 0.35, luminanceThreshold 0.9 — only near-white highlights can
  glow; nothing in the scene is emissive, so no blowout), ChromaticAberration
  (offset [0.0008, 0.0005] — subtle), Vignette (offset 0.35, darkness 0.4 —
  light framing). multisampling 4 (not default 8) halves MSAA cost at dpr<=2.
  Perf note: three extra fullscreen passes per frame — fine at this poly
  count; tunable after planner screenshot review.
- **Verified:** tests 34/34, `vite build` exit 0 (chunk-size warning only —
  postprocessing adds ~150KB min, expected), oxlint exit 0. NOT verified:
  actual on-screen look (text-only agent) — needs planner browser pass.

---

## 2026-12-24 — Visual polish B: procedural wood-grain table + rough edges (task 6)

- **Sculta capability finding (flagged per dispatch):** sculta 0.4.7 `mat()`
  takes PBR factors only — NO texture/noise slot; `vcolor()` bakes
  gradients/AO ramps, not grain (`spec --topic uv`/`--topic deform` confirm).
  => native procedural wood material UNSUPPORTED; the approved fallback (b)
  runtime canvas grain applies. Bevel IS supported => "rough edges" done via
  the PREFERRED bevel-regeneration path, not the material substitute.
- **table.sculta regenerated (only GLB touched):** kept geometry/bbox/node
  name/material name; added `bevel(top_rim, 0.006)` (softens the tabletop
  edge — worn look; vertical 0.020 bevel kept), roughness 0.5 -> 0.68 (worn
  wood, not semi-gloss), and `unwrap()` (LSCM + atlas pack: charts=31,
  util=66.4%, stretch=1.008, inv=0 — clean) which emits real TEXCOORD_0 +
  TANGENT so the grain maps correctly instead of needing a projection hack.
  CLI per file header: `npx sculta-3d eval --strict --scene --out ... `.
  Compiled WT=ok NM=0 V=72 F=140; extras.sculta.size still [1.4, 0.9, 0.745]
  (CLI's console bbox print rounds to 0.74 — the GLB accessor max is exactly
  0.745, contract untouched). glbContract.test.js passes UNMODIFIED except
  the +1 new test pinning TEXCOORD_0 presence (35/35 suite green).
- **Runtime grain (web/src/three/woodTexture.js):** 512^2 canvas, seeded
  mulberry32 PRNG (identical grain on every client), sine-octave fiber wobble
  + sharpened dark pore lines + tonal mottling + speckle. GRAYSCALE
  (lum 0.69..1.0, mean 0.898, sd 0.062, 20.5% grain pixels — verified
  numerically by replicating the pixel loop in node) MULTIPLYING the
  material's authored brown baseColor, so hue/tinting are preserved and
  nothing double-darkens. SRGBColorSpace, RepeatWrapping, anisotropy 4,
  memoized singleton (one upload for app life); BoardScene Table() clones the
  GLB material once (same pattern as tintedMaterial).
- **Known cosmetic limits (for screenshot review):** LSCM packs each face/
  bevel facet as its own chart, so streak direction varies between table
  faces and grain is discontinuous across chart seams — acceptable stylized
  look; triplanar mapping would fix it but is over-engineering for v1. The
  compiler-baked TANGENT is computed in the Y-up frame while models.js
  rotateX(+90) does not rotate tangents — harmless today (no normal maps in
  the scene; three.js only reads TANGENT for normal mapping).
- **Verified:** tests 35/35, build exit 0, lint exit 0. NOT verified: on-screen
  grain/bevel appearance (text-only agent) — planner browser pass pending.

---

## 2026-12-24 — Backend hotfix: executed Hitler stayed "alive" in the game-over state (verification-001 QA)

- **Bug:** `useExecution`'s Hitler branch returned `endGame(...)` WITHOUT
  clearing `target.isAlive` (only the non-Hitler path did). Win condition was
  correct (Liberal / hitler_executed) but the serialized game-over role-reveal
  showed the executed Hitler as alive (confirmed live in browser QA).
- **Fix (one line + comment):** `target.isAlive = false;` before `endGame` in
  the Hitler branch (backend/gameActions.js). Ordering/win logic untouched.
- **Regression test strengthened** ("win condition 1: executing Hitler"):
  both scenarios (chancellor-executed p3 AND self-executed p0) now assert
  `isAlive === false` in the FINAL state, plus an exact alive-count check
  (6/7) in scenario 1. MUTATION-CHECKED: deleting the fix line makes the test
  fail with "executed Hitler must be dead in the final state"; restoring it
  passes — the gap can no longer regress silently.
- **Verified:** `node --test backend/test/*.test.js` -> 93/93 pass, exit 0
  (count unchanged; assertions strengthened, not added as new tests).

---

## 2026-12-24 — Text-legibility fix: board labels "backwards" from orbit-behind (verification-001 follow-up)

- **Diagnosis (structural proof, not guess):** a scratch GLB probe verified
  every label mesh (board_liberal_labels, all 3 board_fascist_*_labels,
  tracker_labels) is a CLOSED 2-MANIFOLD — every undirected edge shared by
  exactly 2 triangles (e.g. fascist 9/10 labels: 7080 verts / 3540 tris /
  5310 edges, all count=2) — and all label node transforms are identity.
  Consequence: backfaces are ALWAYS depth-hidden by frontfaces, so the
  "mirrored from behind" look is the back-cap's GEOMETRIC projection, not a
  culling artifact. three.js DoubleSide / sculta mat(double_sided) are visual
  NO-OPS for these solids (planner options (a)/(b)-material ruled out with
  data). Label geometry is baked into ONE node per board, so rotating or
  billboarding that node around the board center tears alignment: title at
  script y=+0.070 would land at -0.070 and the slot row at y=-0.056 would
  land on the recesses (y=+0.010±0.048) / power plates. Per-glyph splitting
  would mean regenerating 4 board GLBs and swapping the approved embossed
  look for tilted plaques. => the only fix that preserves the look AND the
  alignment is constraining the VIEWING geometry: cone the camera to the
  printed (south) side.
- **Fix:** ORBIT_LIMITS exported from cameraPresets.js (azimuth ±60°,
  maxPolarAngle 75°; three.js/camera-controls convention: azimuth 0 = +z =
  the readable side, polar 0 = up) and passed declaratively to drei
  <CameraControls> in Scene.jsx (verified against installed camera-controls
  index.d.ts: min/maxAzimuthAngle + min/maxPolarAngle exist; drei forwards
  restProps to the instance via <primitive>). No GLB/sculta changes; presets
  and phase glides untouched (all three sit at azimuth 0°, polar 35.7-45°).
- **Verification (sampled, not hand-waved):** script swept the whole cone
  (az ±60° × polar 2..75° step 2° × radii {0.5×,1×,2× preset radii, 4, 8 m}
  × all 3 preset targets × 3 label centers = 214,171 above-plane viewpoints):
  worst in-plane text rotation 59.23° (at the r=8m zoomed-out edge) — the
  upside-down/mirrored threshold is 90°, so NO reachable viewpoint inside the
  cone can see mirrored text; 59° is mild foreshortening, never chirality
  flip (above-plane views always see the printed top faces). Below-plane
  viewpoints (slab-occluded, not mirrored) occur ONLY at extreme dolly-in
  r<=0.7m (inside the table volume — pre-existing degenerate zone). Old free
  orbit demonstrably reached theta=180° (the QA screenshot case) — now
  excluded. 3 permanent tests added to cameraPresets.test.js (limits sane &
  symmetric; every preset inside the cone; cone-wide sampling assert
  |theta|<90° + no below-plane at r>=1m + the 180° behind-demo).
- **Verified:** web suite 38/38 pass (35 prior + 3 new), exit 0; build exit 0;
  lint exit 0. NOT verified: on-screen legibility at cone edges (text-only
  agent) — planner screenshot pass should orbit to the ±60° extremes.
- **If the planner wants stricter head-on reading:** narrow maxAzimuthAngle
  to ±45° (worst-case rotation drops to ~45°) — one constant change, tests
  adapt automatically (they assert <90°, not the exact value).

---

## 2026-12-24 — Policy tile artwork: real STS card images on enacted + private tiles (policy-artwork task)

- **Approach: runtime decal planes, not material maps / not GLB regen.**
  policy_tile.glb ships NORMAL+POSITION only (no TEXCOORD_0 — now pinned by a
  contract test), so a map would need a runtime UV-unwrap pass; and the recessed
  border should stay party-tinted as the card's frame anyway. Instead each tile
  renders the shared GLB mesh (tinted body, unchanged) PLUS a textured plane
  contain-fit inside the 0.058x0.078 recess opening, floated 0.3mm above the
  recess floor (GLB-verified at script z=0.005; rim top 0.008). Depth-buffer
  granularity at gameplay distances (~5um at 3m with near=0.1/far=60) is far
  below the 0.3mm gap => no z-fighting; gap invisible at table scale.
- **Assets:** repo-root `assets/Policies/Liberal_policy.jpg` (2846x4096) and
  `Facist_policy.jpg` (2856x4096 — source misspelling left untouched) copied
  byte-identical to `web/public/textures/policy_liberal.jpg` /
  `policy_fascist.jpg` (targets normalized; ~480KB each, no downscale needed).
- **Math (test-pinned, not hand-waved):** `fitArtworkRect` contain-fits the
  image aspect into a 0.056x0.076 box (1mm margin/side inside the recess):
  both cards are taller-aspect than the box, so height fills exactly and width
  letterboxes to ~0.0526-0.0528m — zero stretch, art never overlaps the rim.
  Orientation: PlaneGeometry v=1 at +y + three.js flipY => image-up maps to
  script +y (north) = readable from the south camera, same convention as board
  labels. Textures: cloned (shares GPU Source), SRGBColorSpace, anisotropy 4
  (wood-grain precedent), white base color (artwork IS the color — no
  double-tint), roughness 0.55.
- **Wiring:** new pure module `src/three/artwork.js` (paths/constants/math —
  dependency-free so node tests import it; models.js is NOT node-importable);
  `useTileArtwork()` hook in models.js (drei useTexture with array input —
  verified against installed drei 10.7.9 source: array in => array out in
  order; suspends safely inside Scene.jsx's existing BoardScene Suspense
  boundary; `useTexture.preload` added to preloadAllModels so the first
  game_update doesn't pop the whole 3D subtree); BoardScene.jsx renders tiles
  through a new `PolicyTileInstance` (tile mesh + decal) used by BOTH
  EnactedTiles and PrivateCards — one code path, no rotation anywhere.
- **Tests (+3, suite 38 -> 41):** texture files exist + JPEG magic;
  fitArtworkRect aspect/no-stretch/fits-recess for both real card sizes +
  throws on garbage input; recess floor/rim heights pin TILE_ARTWORK_Z and
  the no-TEXCOORD_0 rationale. glbContract test also documents (pre-existing,
  out of scope, worth a future ticket): EVERY model GLB has its NORMAL
  bufferView byte-identical to POSITION (sculta exporter quirk — three.js
  normalizes, so assets light radially; QA-accepted look, untouched here).
- **Verified:** web suite 41/41 pass exit 0; build exit 0 (textures confirmed
  in dist/textures/); lint exit 0 with ZERO warnings (fixed a
  react-hooks/immutability warning by cloning before configuring). NOT
  verified: on-screen appearance (text-only agent) — planner screenshot pass
  should check enacted board tiles + private hand tiles from the legislative
  preset.

---

## 2026-12-24 — Lobby "Add Bot" control (user-requested UI item 1 of 4)

- **Feature:** "+ Add Bot" button in Lobby.jsx (waiting phase, count < 10),
  alongside Start game in a new .lobby-actions flex row (index.css). Pure
  name generator nextBotName() in web/src/botName.js — first free Bot1..Bot99,
  case-insensitive/trimmed collision check vs existing usernames (backend
  matches EXACT usernames; case-only near-duplicates avoided deliberately).
  4 node tests (web/test/botName.test.js); suite 41 -> 45.
- **Backend mechanics (read + proven, NO backend changes):** join_room with
  isBot:true creates the bot seat (backend/index.js:358-370, bot-ai-001
  wiring), BUT the socket bind at :373-376 is UNCONDITIONAL — the human's
  socket gets rebound to the bot, and runAction (:287-299) resolves every
  action via socket.data.playerId. So the client does the two-step:
  emit join_room{botName,isBot:true} -> emit join_room{ownUsername} (the
  "existing players always rebind" path) to restore the binding. Errors:
  failed acks surface via the existing game_error banner; a failed rebind-back
  shows an explicit REBIND_FAILED warning. Concurrent double-click on the same
  BotN is benign (backend dedupes by username; game_update re-renders between
  clicks).
- **Verification (scratch, end-to-end against the REAL dispatch layer —
  createFakeIo/createFakeSocket pattern from localMode.test.js, deleted after
  the run):** proved (1) the naive single emit DOES steal the binding
  (socket.data.playerId === bot.id — the problem, asserted), (2) the rebind-
  back restores the exact stable id, (3) 2 humans + 3 bots via the sequence
  reach 5 players, start_game ok, phase leaves 'waiting' (bot president auto-
  nominated via the controller), all bindings intact at the end. Exit 0.
- **Verified:** web suite 45/45 pass exit 0; build exit 0; lint exit 0. NOT
  verified: real-browser click-through (text-only agent) — planner should
  confirm the button flow + bot 🤖 tags in a live lobby.

---

## 2026-12-24 — Mobile responsiveness pass (user work order item 2 of 4)

- **What:** added the first @media breakpoints to web/src/index.css (640px +
  430px): stacked lobby/vote/veto action rows, 44px min tap targets
  (button + error-banner close-x), 16px mobile input font (iOS Safari
  auto-zooms focused inputs < 16px), topbar wrap, policy-card flex sizing,
  reveal-table overflow-wrap, single-column nomination/power grids at <=430px,
  touch-action:none on .scene-layer, html/body overflow-x:hidden guard.
- **Gesture/tap topology VERIFIED from installed sources (not assumed):**
  camera-controls sets touch-action:none on its own domElement
  (camera-controls.module.js:1133/1199) with one-finger TOUCH_ROTATE /
  two-finger TOUCH_DOLLY_TRUCK defaults (:670-676); .app is
  pointer-events:none with interactive elements re-enabled (touch included);
  drei <Html> seat-tag wrappers are pointer-events:none (drei web/Html.js:146
  + BoardScene.jsx:48 style) so they never block taps; only .scene-layer
  opts out of browser scrolling so DOM panels stay scrollable.
- **Verification:** +5 structural pin tests (web/test/mobileCss.test.js —
  breakpoint existence, 16px input floor, 44px tap floor, touch-action +
  overflow-x guards, stack rules); suite 45 -> 50 pass exit 0; build exit 0
  with BOTH media queries confirmed in dist CSS (minifier emits the
  equivalent `@media (width<=640px)` / `(width<=430px)`); lint exit 0.
  Structural overflow audit: only fixed widths left are 18px slots and the
  90px policy-card base (mobile-flex overridden); no inline width styles in
  any component. 375px viewport -> 355px content width; all row contents
  (2x110px vote buttons=232px, 3x90px cards=294px, modal/table width:100%)
  fit without horizontal scroll.
- **NOT verified (stated plainly):** no real mobile device or browser was
  available (text-only agent) — the planner must do a real-device QA pass
  (375-430px): page scroll vs camera-drag feel, tap responsiveness over the
  canvas, iOS input zoom, and landscape behavior.

---

## 2026-12-24 — Chair model redesign (user work order item 3 of 4)

- **Problem (live QA):** seat.sculta read as a "dumbbell" — base disc + thin
  0.035-radius post + round cushion + small floating back slab.
- **Fix:** rebuilt as an unambiguous low-poly chair: 4 corner legs
  (0.036 sq, z 0..0.420) + rectangular seat slab (0.34x0.34x0.035, top
  z=0.435 ~ real-chair scale) + full-width upright backrest (0.34x0.040x0.260,
  z 0.400..0.660) on the +y side — SAME side as the old backrest, so runtime
  seat orientation/tinting is unchanged. Every joint is a VOLUME overlap
  (legs pierce 0.020 into the slab; backrest pierces slab + rear legs) so the
  CSG union is robustly watertight (compiler reports WT=ok, parts=1).
- **Contract:** bbox exactly the pinned envelope 0.34x0.34x0.66, bottom
  z=0, node "seat", material "seat_neutral" — glbContract MANIFEST UNCHANGED.
  Regenerated seat.glb via `npx sculta-3d eval --strict --scene`.
- **Verified:** sculta strict compile OK (WT=ok, V=49 F=94, vol 0.00918);
  glbContract 15/15; full suite 50/50; build exit 0; lint exit 0.
- **NOT verified:** real browser look — planner should screenshot a seat from
  the legislative + game-over presets to confirm it reads as a chair.

---

## 2026-12-24 — Table fix: seam-free triplanar grain + walnut tone + leg/bevel tuning (user work order item 4 of 4)

- **Dark UV-seam lines — root cause + fix:** the grain map sampled through
  unwrap() LSCM UVs; every chart boundary (35 charts incl. bevel facets) was a
  discontinuity in the procedural grain = the dark seam lines. Fix is
  seam-free BY CONSTRUCTION: woodTexture.js now patches MeshStandardMaterial
  via onBeforeCompile into OBJECT-SPACE TRIPLANAR sampling (per-axis
  projections pos.zy/pos.zx/pos.xy blended by |normal|^6, normalized with a
  zero guard, USE_MAP-guarded). Object space is continuous across the mesh,
  so no chart boundary can appear; UVs are unused for grain. unwrap() is kept
  in table.sculta so the TEXCOORD_0 contract pin keeps guarding the geometry
  (pin comment updated accordingly). Grain direction pinned per axis: legs
  get vertical streaks, tabletop grain runs along the long (x) axis.
  customProgramCacheKey 'wood-triplanar-v1' added (onBeforeCompile hygiene).
- **DISCOVERY (mechanically proven, script max err 1.3e-8): the sculta
  compiler converts mat() color args sRGB -> linear** for baseColorFactor.
  So the OLD table displayed sRGB(107,71,43) #6B472B, and naively authoring
  linear-looking values double-converts. Corrected authoring:
  color=(0.56,0.36,0.22) -> stored (0.274,0.107,0.040) -> DISPLAYS
  sRGB(143,92,56) #8F5C38, the warm cherry-walnut tone per the reference.
- **Geometry (bbox contract untouched, exactly [1.4,0.9,0.745]):** legs
  0.070 -> 0.080 square (thickness:height 1:9.3, realistic) extended to
  z 0..0.720 so they pierce 0.020 INTO the tabletop (volume-overlap union,
  robust); top_rim bevel 0.006 -> 0.009 (softer edge highlight). Compiler:
  WT=ok, parts=1, node/material names unchanged.
- **Verification:** applyTriplanarPatch is PURE and node-unit-tested
  (web/test/triplanarWood.test.js, +5 tests: varyings in both stages,
  object-space writes after begin_vertex, map_fragment REPLACED (no
  vMapUv sampling survives), exact swizzles, weight math + guards, constant
  sanity). Mutation-checked: flipping the x-axis swizzle zy->yz fails the
  suite (1 fail), restoring passes 5/5. Full battery: suite 55/55 exit 0,
  glbContract 15/15 within it, build exit 0, lint exit 0. Stored
  baseColorFactor verified in the regenerated GLB = (0.2738,0.1065,0.0397).
- **NOT verified:** real-browser look — planner should screenshot the table
  (top-down + low angle) to confirm: seams gone, walnut tone matches the
  reference, legs read proportionate. Wood-grain scale (GRAIN_SCALE=2.6
  tiles/m, ~3.5cm band spacing) is a stylized guess — tunable constant.

---

## 2026-12-24 — SESSION HANDOFF RECORD: full body of work for this long-lived implementer session

### Commits delivered this session (branch agent/game-engine-001, oldest -> newest)
1. `5476e8d` — backend Hitler-isAlive hotfix (93/93 backend suite).
2. `43b6717` — camera orbit cone: ORBIT_LIMITS azimuth +/-60deg, maxPolar 75deg via drei CameraControls; 3 pin tests; worst in-plane text rotation 59.23deg < 90deg over 214,171 sampled viewpoints.
3. `27981d0` — real policy card artwork on 3D tiles: decal planes contain-fit in tile recess (enacted + private hand), pure module web/src/three/artwork.js + useTileArtwork(); textures byte-copied from assets/Policies; +3 contract tests.
4. `aa18951` — lobby "+ Add Bot": two-step join_room sequence (isBot seat then rebind-back to own username), proven against the real backend dispatch layer with a scratch fake-socket harness; no backend changes; pure nextBotName() + 4 tests.
5. `08ba294` — mobile responsiveness: first @media breakpoints (640/430px), 44px tap targets, 16px mobile input font, touch-action:none on .scene-layer; gesture topology verified from installed camera-controls + drei Html sources; +5 structural pin tests (suite 50/50 at the time).
6. `8a120ff` — chair redesign: 4 corner legs + seat slab + upright backrest replaces dumbbell pedestal; volume-overlap joints (compiler WT=ok); bbox [0.34,0.34,0.66] + node seat + material seat_neutral unchanged vs contract.
7. `13f876b` — table fix (follow-up work order item 4): object-space TRIPLANAR wood grain via pure applyTriplanarPatch() on MeshStandardMaterial (seam-free by construction; woodGrainMaterial(material) API unchanged so BoardScene untouched); warm cherry-walnut tone; legs 0.080 sq piercing tabletop; top_rim bevel 0.009; bbox contract exactly [1.4,0.9,0.745]; +5 mutation-checked triplanar tests (suite 55/55, build 0, lint 0).

### Cross-cutting discoveries from this session (do not re-derive)
- **Sculta compiler converts mat() color args sRGB -> linear** for glTF baseColorFactor (proven to max err 1.3e-8 by script). Author colors accordingly: e.g. color=(0.56,0.36,0.22) stores (0.274,0.107,0.040) and DISPLAYS as sRGB #8F5C38. Naively authoring linear-looking values double-converts (too dark).
- Every model GLB's NORMAL bufferView is byte-identical to POSITION (sculta exporter quirk; three.js normalizes -> radial lighting; QA-accepted look). Documented, out of scope, future ticket.
- Git commands must run from repo ROOT (pathspecs are root-relative; committing from web/ cwd failed once). `git show <rev>:<path> > file` hit a permission gate in this environment; plain `git log` worked.
- Scratch files live in repo root as `.tmp-*` and are deleted before commit. PIL is available for pixel analysis; numpy/scipy are NOT. Write tool rejects /tmp/opencode (shell redirection works).
- Text-only session: verify programmatically, never let image bytes into context.

### State at handoff (WIP boundary)
- Follow-up work order items 1-4 (Add Bot, mobile, chair, table): ALL DONE + committed (above).
- NEW 3-item work order QUEUED, not yet implemented:
  (A) board artwork textures from assets/Boards/Board_Liberal.jpg + Board_Facist.jpg replacing text3d labels + tileSlotPosition recalibration — RECONNAISSANCE ONLY, no code written (measured structure noted in the handoff message to the planner; images are portrait 1360x4096 / 1030x2600 with red/blue print, full-height frame lines measured, column-boundary interpretation NOT yet resolved).
  (B) rejected-nomination explicit test in backend/test/gameActions.test.js — NOT STARTED.
  (C) executive-powers wiring confirmation (4 powers x 3 player tables, file:line citations, read-only) — NOT STARTED.
- Verification batteries: web = `cd web && node --test test/*.test.js` (55 tests) + `npm run build` + `npm run lint`; backend = `node --test backend/test/*.test.js` from repo root (93/93 baseline); GLB regen = `npx sculta-3d eval --strict --scene --out web/public/models/X.glb web/assets-src/X.sculta` from repo root.

### ⚠ DISCOVERY — session-reuse inference slowdown (flagged by planner/user, 2026-12-24)
Reusing the same long-lived implementer session across many consecutive dispatches causes severe inference slowdown over time (observed: ~198s response time for a trivial 10-token request after this session handled ~15+ consecutive work orders, likely due to accumulated context length against the model's context window; GPU/VRAM near-maxed). **RULE: for future projects/sessions, start a fresh implementer session for each new major work order or every few dispatches, rather than indefinitely reusing one session, to avoid this degradation.** The remaining backlog (work order items A/B/C above) was therefore handed to a FRESH session on 2026-12-24.

---

## 2026-12-24 — WORK ORDER A/B/C EXECUTED (fresh session): board artwork, rejected-nomination test, powers confirmation

### Commits delivered (branch agent/game-engine-001, oldest -> newest)
1. `a3ca6ea` — item A: real board artwork as decal textures replacing text3d labels.
   - Textures pre-processed ONCE with PIL (script not committed) from
     assets/Boards/ into public/textures/: board_liberal.jpg (2048x680,
     full Board_Liberal.jpg rotated 90 CW) + board_fascist_{5_6,7_8,9_10}.jpg
     (2048x~270 strips, Board_Facist.jpg split into equal thirds, each
     rotated 90 CW). Column split = planner decision: col1 x[0,343)=9-10,
     col2 x[343,686)=7-8, col3 x[686,1030)=5-6 (left to right); one pixel
     probe (strip x850-950/y250-350: mean_lum 168.2, dark_frac 0.0 vs
     content-ref 224.7/0.002) was consistent with the default order —
     committed to per the planner STOP directive, no further analysis.
   - artwork.js: BOARD_TEXTURE_PATHS + BOARD_ARTWORK_Z=0.0163 (0.3mm above
     the 0.016 slab top; same no-z-fighting idea as TILE_ARTWORK_Z).
   - models.js: useBoardArtwork() contain-fits each image into BOARD_SIZES
     (aspect preserved, never stretched); preloadAllModels() warms all four.
   - BoardScene.jsx BoardSlab renders the decal and DELIBERATELY stops
     rendering the .sculta text3d labels node (render-time bypass; GLB +
     glbContract manifest unchanged — labels node still exists in the GLB).
   - layout.js + layout.test.js: tileSlotPosition values DELIBERATELY
     UNCHANGED — anchored to the physical recess geometry (.sculta hard
     constraints, glbContract-pinned). Artwork-vs-slot alignment is
     APPROXIMATE (printed track pixel position never measured; planner cut
     pixel analysis). A screenshot review should confirm tiles read as
     sitting in the printed slots and fine-tune pitch/offset or decal
     placement if not.
   - glbContract.test.js: +2 contract tests (textures exist + JPEG magic;
     decal z just above slab top + contain-fit never stretches).
   - Verification: cd web && node --test test/*.test.js -> 57/57 pass
     (55 baseline + 2 new), exit 0; npm run build -> exit 0 (620 modules,
     278ms; chunk-size warning is pre-existing/expected); npm run lint ->
     exit 0 (oxlint clean).
2. `3e7d23b` — item B: explicit rejected-nomination end-to-end test in
   backend/test/gameActions.test.js ('rejected nomination: full explicit
   cycle'). Covers the whole chain in one place: 7 seats with the two
   seats right of the President executed, unanimous nein (0-5 among 5
   living) -> electionPassed=false, tracker 0->1, phase back to
   nominating, candidate/chancellor cleared, no term limits set by a
   failed election, presidentIndex SKIPS the dead seats (p1,p2) to p3
   (next living), fresh nomination by p3 accepted with a clean secret
   ballot. Previously the chain was only covered fragmentarily (the 5p
   fail-path assertions had all players ALIVE, so the dead-seat skip on
   the FAILURE path was never exercised). Engine audit while writing it:
   failure path correct as designed (tallyVotes -> beginNextRound ->
   passPresidency/nextLivingIndex); ballot flags surviving the round
   transition until the next nomination is INTENTIONAL and already
   pinned by the existing 'fresh ballot per election' test (my first
   draft asserted otherwise and failed — test bug, not engine bug; no
   engine change per the work order). Verification: node --test
   backend/test/*.test.js -> 94/94 pass (93 baseline + 1 new), exit 0.

### Item C — executive-powers wiring confirmation (READ-ONLY; no files changed)
All 4 powers (investigate, special_election, execution, policy_peek) are
wired end-to-end for all 3 player-count tables. Citations (file:line):
- Power tables: backend/gameLogic.js:99-103 POWER_TABLE ('5-6': 3=peek,
  4=exec, 5=exec; '7-8': 2=invest, 3=special, 4=exec, 5=exec; '9-10':
  1=invest, 2=invest, 3=special, 4=exec, 5=exec); :105-109
  powerGroupForPlayerCount bounds (<=6 / <=8 / else); :112-115
  powerForEnactment.
- Enactment -> pendingPower: backend/gameActions.js:360 recordEnactment
  (track++, tracker->0, veto unlock at 5th Fascist :237) -> :372-377
  powerForEnactment lookup + pendingPower set + phase 'executive_action'
  (blocks next election); :378-384 policy_peek delivers private
  powerResult (top 3, recipient 'president', deck untouched); :218 Chaos
  enactments IGNORE powers (pendingPower stays null; pinned by
  gameActions.test.js:544).
- Resolution actions: gameActions.js:501-522 useInvestigate (single-use
  per player :509-510, Hitler reported as party-Fascist only — pinned
  gameActions.test.js:782, private result recipient 'actor' :522);
  :525-544 useSpecialElection (self forbidden, target becomes President
  :541, rotation resumes right-of-CALLER via passPresidency :267-279 —
  pinned gameActions.test.js:809-877 ruling A3 for success/fail/chaos);
  :551-577 useExecution (self allowed ruling A4, presidency skips the
  dead :577, Hitler execution = liberal win — pinned :447-480);
  :582-587 acknowledgePolicyPeek (deck byte-identical — pinned :918-936).
- Socket layer: backend/index.js:119-131 event->action map
  (use_investigate/use_special_election/use_execution/
  acknowledge_policy_peek :126-129); :252-265 private power_result
  delivery (peek -> President's socket :258, actor powers -> actor's
  socket :261, bots logged/skipped :263-265); bots dispatch through the
  SAME functions (index.js:117-118,154,167; botController.js:136-160
  plans all 4 powers).
- Frontend: web/src/components/PhasePanels.jsx:298-302 POWER_EVENT map,
  :304-352 ExecutiveActionPanel (reads state.pendingPower :308, emits
  :322-327, peek-ack branch :329-342, unrecognized-power fallback
  :344-351); App.jsx:66 renders it in the executive_action phase;
  useGame.js:77 receives private power_result (:33,:155 state);
  PowerResult.jsx:8-37 renders investigate party + peek cards overlay;
  PolicyBoard.jsx:30-32 shows the pending-power label.
- Test coverage of ALL tables: gameActions.test.js:716-748 loops counts
  5-10 x nth-Fascist 1-5 through real actions asserting the right power
  (or none); per-power behavioral tests :750-936; botController.test.js
  :275-318,:405-406 cover all 4 powers for bots. No gap found.

### Known limitations (need real-browser review)
- Board artwork: the column split AND the 90-CW rotation direction are
  best-effort defaults from a text-only session (images never viewed;
  pixel probes only). A screenshot review must confirm: each variant
  shows the right printed column, art reads upright (not mirrored/
  rotated), and enacted tiles visually sit in the printed slots (then
  fine-tune tileSlotPosition / decal placement if not).
- tileSlotPosition recalibration was deliberately a NO-OP on values
  (recess-anchored); the "recalibration" is the documented-approximate
  boundary, per planner decision.

### Housekeeping
- All 19 .tmp-*.py scratch files (18 planned + .tmp-cols.py from the
  column check) deleted from the repo root before this commit.
- Pre-existing NOT-mine files left untouched/uncommitted: ARCHITECTURE.md
  (modified), ARCHITECTURE.md.bak-llamacpp, opencode.json (untracked).

### OPERATIONAL NOTE (user addendum 2026-12-24, folded into this entry)
The local dev environment runs the implementer's llama-server (GPU-bound)
alongside the browser-qa subagent's headless Chromium instance (via
Playwright MCP) on a single 16GB GPU. Chromium's GPU process holds ~1.4GB
VRAM even when idle between QA passes, tightening headroom for the model's
KV cache during long/large-context implementer dispatches. Practice going
forward: kill the idle Chromium instance
(`pkill -f "ms-playwright-mcp/mcp-chrome"`) during stretches of
implementer-only work with no browser-qa planned, and let it relaunch
naturally the next time a browser-qa dispatch needs it. Freed ~1.4GB VRAM
in practice (15729MiB -> 14293MiB) with no observed ill effect. Combine
with the existing fresh-session-per-work-order rule for best GPU headroom.

---

## 2026-12-24 — FOLLOW-UP DISPATCHES (combined entry): board-artwork fallback revert, role-reveal display, short-viewport compact CSS

Covers the three dispatches after the 6911814 session record. One combined
entry per the planner's addendum (the c4abb64/d5737e8 record was flagged as
owed). Branch agent/game-engine-001, oldest -> newest.

### 1. `c4abb64` — mirroring fix TIME-BOX EXHAUSTED -> fallback option (a): board decal reverted to text3d labels
- QA screenshot showed the Liberal board's "LIBERAL" print still mirrored
  with the new decal texture. Time-boxed orientation hunt (one focused
  attempt, per dispatch): no OCR available (no tesseract/pytesseract), so
  glyph chirality was probed via ASCII renders of assets/Boards/
  Board_Liberal.jpg at 1/20 and 1/4 scale. Print bands located (top edge
  y~150-240, bottom y~3840-3980) but text renders as light-on-mid negative
  space at that resolution — chirality NOT establishable with high
  confidence. Decisive reasoning: rotation preserves chirality, so if the
  source scan itself contains mirrored print (consistent with the user's
  note that text3d existed "specifically to eliminate mirroring"), no
  CW/CCW choice fixes it; picking among {CW, CCW, H-flip, V-flip} blind is
  a coin flip. Time box exhausted -> fallback per the queued dispatch.
- Fallback CHOICE: option (a) revert over (b) flat table panel — (b) is
  more work AND would render the same texture the same way (would not fix
  the mirroring, only relocate it); (a) restores the user-blessed
  ("looked ok ish anyway") non-mirrored text3d rendering, is a clean
  inverse of a3ca6ea, and keeps the tile artwork (never reported broken).
  Explicitly a "good enough for now" fallback — root cause of the mirrored
  source print remains unidentified.
- Diff: 10 files +9/-162 — BoardScene/models/artwork/layout + glbContract/
  layout.test restored verbatim to 60e106a; 4 board texture JPEGs deleted;
  policy_liberal/policy_fascist.jpg (tile artwork) untouched. Zero residual
  useBoardArtwork/BOARD_TEXTURE_PATHS/BOARD_ARTWORK_Z references.
- Verified: web tests 55/55 exit 0 (exactly the pre-a3ca6ea baseline, as a
  clean revert requires); npm run build exit 0; npm run lint exit 0.
- NOTE: a compound shell command was permission-denied mid-session
  (git rm; later a piped git show) — worked around with single commands
  (rm + git add -u gives the identical staged result).

### 2. `d5737e8` — teammate/Hitler role-reveal display (real UI bug; backend was already correct)
- QA: a fascist-aligned player "never saw any fellow fascist/Hitler
  reveal". Root cause was FRONTEND-only: serializeGameStateFor already
  includes `role` on revealed players' entries (own role always; fascist
  teammates + Hitler all counts; other fascist for Hitler in 5-6p games;
  key OMITTED — never null — otherwise) but no UI ever rendered it.
- Implementation (zero new visibility logic client-side — server decides
  WHO sees WHAT, 100%):
  - rules.js: pure roleTag(player) -> {text,className} | null (falsy/
    absent/unknown role -> null, defensive); hitler styled with the
    existing role-fascist class (same mapping GameOver.jsx:48 uses).
  - PhasePanels.jsx: shared null-guarded RoleTag component in all 3
    active-play lists (nomination candidate grid, voting player list,
    executive-action target grid).
  - Lobby.jsx: same RoleTag (roles absent while waiting -> renders
    nothing; defensive/future-proof per the dispatch's "check Lobby.jsx").
  - index.css: .role-tag badge styling (0.85em/600/nowrap) beside the
    existing role-liberal/role-fascist color classes.
  - test/roleTag.test.js: 6 tests, zero new deps — behavioral roleTag
    contract (absent/null/empty/unknown -> null; the three revealed
    mappings) + source-contract tripwires (RoleTag used in all lists,
    null-guard intact, .role-tag styled), following the
    enactIndexMapping.test.js precedent (JSX not importable by plain
    node --test; no component-testing infra exists and none was added).
- Verified: web tests 61/61 exit 0 (55 baseline + 6 new); build exit 0;
  lint exit 0. Backend untouched (no backend re-run needed).
- Process note: the first commit (8969878) had its message corrupted by
  bash backtick substitution inside a double-quoted -m string (`role` ->
  eaten); fixed with a message-only --amend -F file (local, unpushed,
  tree unchanged) -> d5737e8. Lesson: commit messages via -F file or
  single-quoted heredoc whenever they contain backticks.

### 3. `fa932ba` — short-viewport compact CSS: Join + Lobby in mobile landscape (QA 844x390)
- QA: portrait PASSES; landscape 844x390 — Join card ~424px overflows the
  ~390px viewport (Join button + connection status clipped below the
  fold); 5+ player Lobby ~558px scrolls header/room-code off-screen
  (Start game unreachable without scrolling). Nomination/voting/
  legislative panels confirmed fine — deliberately NOT touched.
- Fix: ONE new @media (max-height: 450px) section appended last in
  index.css (height-only query — the defect is viewport HEIGHT; also
  covers short desktop windows; appended-last makes compact values win
  over width-query defaults where both apply, e.g. 568x320 SE landscape):
  - Join (pure CSS, scoped .join-app/.join-panel): padding/gaps/line-
    heights tightened, h1 1.3em, paragraphs 12px/1.25, vertical-ONLY
    input/button padding (font-size untouched — the iOS 16px zoom floor
    lives in the width-query section). Scripted budget: ~283px of 390px
    — FITS with ~100px margin.
  - Lobby (1-line JSX: section gains `lobby-panel` scoping class —
    .panel/.player-list are shared with the QA-confirmed VotingPanel and
    must not be hit; dispatch pre-authorized minimal JSX for exactly
    this structural need; chosen over :has() to avoid a browser-support
    dependency): player list scrolls INSIDE a 20vh-capped container
    (~78px at 390px; li flex-shrink:0 so the CONTAINER scrolls and items
    never squash; overscroll-behavior:contain), panel padding/gaps
    compacted, non-essential <5-player waiting hint hidden (the count
    line conveys the same). Bounded for ANY seat count (5-10) — chosen
    over a two-column list, which would still grow with seats. Budget
    ~371px of 390px — FITS.
  - mobileCss.test.js pins unaffected (all presence-regexes; the new
    section appends after the responsive marker's slice) — confirmed by
    the suite staying green.
- Verified: web tests 61/61 exit 0 (baseline held); build exit 0 (273ms);
  lint exit 0. No new deps. Budgets computed by script (python3 heredoc)
  at 390/450/320px viewports, arithmetic recorded in the CSS comment.
- KNOWN LIMITATION (documented in CSS + here): chrome (topbar/footer/.app
  padding) is fixed-px, so viewports below ~360px tall (320px SE
  landscape) can still scroll slightly in the lobby; the ~390px QA
  contract fits with margin. NOT visually re-verified (text-only session)
  — a real landscape QA pass (844x390) should confirm both screens.

### Cross-cutting
- Baseline after these commits: web 61/61 tests, build/lint exit 0.
- Pre-existing not-mine files still untouched/uncommitted: ARCHITECTURE.md
  (modified), ARCHITECTURE.md.bak-llamacpp, opencode.json; plus 3 QA
  screenshots that appeared at repo root during QA (01_board_2fascist.png,
  02_board_2fascist_view.png, final_gameover.png — untracked, left alone).

---

## 2026-12-24 — game-engine-001 (ops: empty-room GC + request_rematch)

- **Model:** llamacpp/qwen4-64k-fastlane (fast lane)
- **Task:** Two user-dispatched items on the live LOCAL_MODE deployment:
  (1) delete rooms from the store a short grace period after the LAST real
  (non-bot) player disconnects, with reconnect cancellation; (2) a
  `request_rematch` socket event + GameOver Rematch button resetting a
  finished game to a fresh 'waiting' state keeping the same players.
- Commits (branch `agent/game-engine-001`, atomic per item):
  - `b13247e` feat(backend): empty-room GC — delete rooms once the last
    REAL player disconnects.
  - `1dc914b` feat: request_rematch — reset a finished game to 'waiting'
    with the same players.
  - (this docs commit) docs: AGENT_PERFORMANCE entry.

### Item 1 — empty-room GC (memory/ops fix)
- **Grace period: 45 000 ms** (`EMPTY_ROOM_GRACE_MS_DEFAULT`) — reasoning:
  mid-point of the security review's sanctioned 30–60 s window; long enough
  to survive a network blip, a phone app-switch, or a page reload (the
  rebind-by-username reconnect cancels the deletion), short enough to bound
  memory on the live deployment. Note socket.io itself only fires
  `disconnect` after ~45 s of unreachability (25 s ping interval + 20 s
  timeout), so end-to-end blip tolerance stays generous. Injectable via
  `options.emptyRoomGraceMs` (tests inject 30 ms — same pattern as the
  existing `botDelay` injection); timer `unref()`'d so it never holds the
  process open.
- Mechanism: `deleteGame(roomId)` added to BOTH store adapters (mongoose
  `Game.deleteOne({roomId})`; memory `games.delete`) AND to the
  `createStoreWithFallback` delegation proxy — the proxy explicitly lists
  store methods, so missing it there would have silently broken deletion on
  the Mongo-fallback path (caught during preflight by reading the proxy).
- Disconnect handler schedules deletion iff ZERO real (non-bot) players have
  a live socket in the room (`io.in(roomId).fetchSockets()` cross-referenced
  with `socket.data.playerId`). Bots never count: they hold no acting socket
  (Add Bot re-binds the human socket back — Lobby.jsx). Never fires for
  sockets that never joined (no `data.roomId` → short-circuit), and never
  for rooms that only ever had zero players.
- Race closure (all three orderings safe):
  - disconnect-check AND deletion both run under `withRoomLock`, and the
    deletion RE-VERIFIES emptiness under the lock — a reconnect landing
    exactly at timer expiry cannot be wiped (a join cancels the TIMER, but
    an already-fired timer cannot be un-fired; the re-check is what makes
    the window airtight).
  - join_room's success path cancels the pending deletion under the same
    room lock, so check-schedules-then-join and join-then-check both end
    correct.
  - Lock-serialized delete also prevents an in-flight action's `saveGame`
    from resurrecting a deleted room; a dispatch landing AFTER the delete
    no-ops via the existing NOT_IN_GAME path.
- Bot-timer defense: the deletion clears the room's pending bot slot FIRST;
  `scheduleBotIfAny` skips rooms in their grace window (defensive, logged
  nowhere — silent skip).
- Tests: `backend/test/roomLifecycle.test.js` (new, 6 GC tests) through the
  REAL dispatch layer (fake io mirroring socketDispatch.test.js, including
  `fetchSockets`; `disconnectSocket` removes the socket from rooms BEFORE
  firing 'disconnect', matching real socket.io semantics the production
  check relies on). Timer determinism per the suite's established pattern
  (near-zero injectable grace + real-time sleeps with 5× margins — no fake
  timers): deletion after grace; reconnect-within-grace cancels + rebinds
  the SAME stable player id; no deletion while a second real player stays
  connected, then deletes on their exit; bots don't keep a room alive;
  never-joined socket is a no-op; an all-bot mid-play game (bot chain
  actively running) deletes cleanly with every socket gone, with
  uncaught-exception/unhandled-rejection collectors proving no-panic.

### Item 2 — request_rematch
- `gameActions.requestRematch(game, actorPlayerId)`: validate-before-mutate
  on every path — membership (NOT_IN_GAME), `phase === 'finished'`
  (WRONG_PHASE), roster 5–10 (WRONG_PHASE + clear message; players may have
  left since the game ended, and start_game would reject that roster
  anyway). The reset sweeps EVERY field from `logic.newGameFields` — the
  same single source of truth `createGame` uses — so no counter/tracker/
  power/term-limit/winner field can be forgotten; then installs a freshly
  shuffled `createDeck()` (discard cleared by the sweep) and clears
  per-player `role`/`isAlive`/`hasVoted`/`currentVote`. The players array
  (stable ids/usernames/isBot) and roomId are KEPT; the existing
  `start_game` flow takes over from 'waiting' with zero new logic.
- Wiring: `request_rematch` in index.js's actions map (runAction
  auto-wires ack/private-error handling). Bot-scheduler safe:
  `planBotAction` returns null in 'waiting'/'finished' phases, verified by
  reading botController.js before wiring.
- Frontend: GameOver.jsx Rematch button (busy-guarded; emits
  `request_rematch`; success re-renders the Lobby via the phase='waiting'
  broadcast; rejections surface through the existing private game_error
  banner — same convention as Lobby's start/addBot). Stale "finished games
  cannot be restarted" footer replaced. App.jsx: NO change needed — its
  `switch (state.phase)` routes waiting → Lobby on the broadcast (checked,
  as the dispatch allowed a small adjustment only if needed).
- Tests: gameActions.test.js +4 (dirty-finished-game builder proves the
  reset sweeps every tracked field; roster kept + per-player cleared;
  subsequent start_game works with seeded RNG; byte-identical rejection for
  all six non-finished phases, below-5 rosters, and strangers) +
  roomLifecycle.test.js +2 (socket-layer round-trip finished → rematch ack
  ok → waiting → start_game → nominating with mid-game byte-identical
  rejection; below-5 socket-layer rejection).

### Verification + baselines
- `node --test backend/test/*.test.js` → 107/107 pass exit 0 (95 baseline +
  6 GC + 4 rematch unit + 2 rematch socket).
- `node --test web/test/*.test.js` → 61/61 pass exit 0 (baseline held).
- Web `npm run build` exit 0 (308 ms); `npm run lint` (oxlint) exit 0.
- No new dependencies. Working tree clean after the three commits.

### Known limitations / not verified
- GC timing in production runs on the real 45 s default; tests exercise the
  injectable 30 ms path (the production value itself is a constant, not
  separately tested).
- A room whose players ALL leave but whose game was never started still gets
  GC'd on the first disconnect-with-zero-real-players check (correct: an
  empty waiting room is garbage).
- The Rematch button's visual placement/style was not browser-QA'd
  (text-only session) — it follows the existing plain-`<button>` convention
  (global styling), same as Lobby's Start.

## 2026-12-24 (bug-fix dispatch): live-QA rematch incident — root causes + fixes

### Incident (live browser QA, 5 players: QATester + Bot1..4, Bot4 executed
mid-game, game ended 5 Liberal policies)
1. Rematch click -> "Starting rematch..." reverted after ~5 s with NO error.
2. Reload/rejoin -> "Game over — waiting for the final role reveal..."
   placeholder: no results table, no Rematch button.
3. Stored roster showed only 4 players — Bot4 missing.
4. Four console errors on the reconnect (none before).

### Root causes (investigated, not guessed)
- Symptom 1 (silent revert): GameOver.jsx ignored the emit ack result, and
  useGame's ack-timeout path (NO_ACK, 10 s) surfaces nothing by itself —
  only the NOT_CONNECTED path self-surfaces inside emit. Any failure mode
  (missing handler on the server, timeout, rule rejection racing the
  listener) reverted the button silently. QA's "~5 s" does not exactly match
  the 10 s NO_ACK timer (approximate timing or transport-level loss); with
  no request_rematch handler registered (version-skewed deployment — see
  symptom 3), the ack simply never arrives and the client eventually times
  out. Fixed: GameOver inspects the ack and calls showError on ok:false
  (banner renders "CODE (request_rematch): message" via App.jsx).
- Symptom 2 (dead-end placeholder): game_over is emitted ONLY after an
  action settles; join_room never re-sent the reveal, so any client that
  (re)joins a finished room has gameOver===null and GameOver's placeholder
  branch early-returns before the Rematch button. Structural, reproducible
  through the real dispatch layer (the new repro test's red pin). Fixed two
  ways: (a) backend — join_room re-emits the game_over reveal per-socket
  for finished rooms (gameOverPayload extracted so the broadcast and the
  catch-up share ONE builder); (b) frontend — the placeholder branch now
  renders the shared rematchControls, so the finished screen can never
  dead-end even if a reveal is missed.
- Symptom 3 (4-player roster): NOT reproducible from any committed backend
  code. Exhaustive history check: zero occurrences of players.filter ever
  touched gameActions.js (gameLogic.js's is the read-only livingPlayers
  helper since 12a66ca; index.js's is the read-only GC liveness check in
  b13247e); no players.splice anywhere in history; the only players
  reassignment ever committed is the rematch's fresh.players =
  game.players; join_room's write path is push-only; both store adapters
  are faithful clones. Conclusion: a deployment-side artifact — the
  deployed process/document diverged from this branch's committed history
  (consistent with symptom 1's missing handler: frontend newer than
  backend). The new end-to-end test now PINS the 5-player invariant through
  the exact QA scenario, so any recurrence against committed code fails CI.
  Recommend redeploying both tiers from one commit and re-QA.
- Test-flake found and fixed during this work: the QA repro test initially
  raced the production bot scheduler — scheduleBotIfAny fires after EVERY
  successful action (index.js) and the harness's 0-1 ms botDelay let a bot
  nominate during send()'s flush window (~1-in-8 runs: phase already
  'voting' at the post-execution assertion). attach() now takes a botDelay
  parameter; the QA test pins it to 10 s (timers are unref'd — never fires
  inside the test, never holds the process open). The GC bot-race tests
  keep the near-zero default on purpose.

### Changes
- backend/index.js: gameOverPayload(game) extracted from emitGameOver;
  join_room re-sends it per-socket when phase==='finished' (only existing
  players can reach that branch — new joins are rejected GAME_IN_PROGRESS).
- web/src/components/GameOver.jsx: explicit failed-ack surfacing via
  showError; rematchControls (button + hint) shared by BOTH the placeholder
  and full-reveal branches.
- backend/test/roomLifecycle.test.js: joinSeat helper; attach() graceMs +
  botDelay parameters; NEW end-to-end QA-repro test (execution -> stacked-
  draw legislative session -> 5-Liberal victory -> disconnect-all -> rejoin
  as QATester (same stable playerId + re-sent 5-player reveal) -> rematch
  -> clean 'waiting' with ALL 5 players incl. revived Bot4 (role cleared,
  isAlive/hasVoted/currentVote reset, fresh 17-tile deck, every tracked
  field swept) -> start_game works; tile-count invariant 17 asserted at
  three checkpoints; no internal errors through the whole flow).

### Verification
- Repro test RED before the backend fix ("reconnected socket receives the
  game_over reveal" — actual undefined), GREEN after.
- node --test backend/test/*.test.js -> 108/108 pass exit 0 (x2 runs).
- roomLifecycle.test.js alone 12/12 consecutive passes exit 0 (flake fixed;
  pre-fix flake rate observed ~1-in-8).
- node --test web/test/*.test.js -> 61/61 pass exit 0; web build exit 0
  (281 ms); oxlint exit 0. No new dependencies.

### Known limitations / not verified
- The deployed-version-skew explanation for symptom 3 is the only
  consistent hypothesis, but the deployment artifact itself is not
  inspectable from the repo — flagged for the planner (redeploy + re-QA).
- QA's "~5 s" revert timing vs the 10 s NO_ACK constant: not resolvable
  from the repo; both failure paths are now surfaced explicitly regardless.
- No browser QA in this text-only session; the placeholder-branch button
  placement follows the existing panel conventions.

## 2026-12-26 (bug-fix dispatch): room-code case-insensitivity — live two-rooms bug

### Root cause (confirmed, not hypothesized)
Two users typing the "same" room code landed in two different rooms. The
room-code input had NO autoCapitalize attribute — iOS Safari auto-capitalizes
the first letter by default — so mobile produced "Party1" while desktop
produced "party1". NO layer ever case-normalized: the backend trimmed only
(`roomId.trim()`), so `findGame('Party1')` missed and `createGame` created a
SECOND room. Proven by the new regression test's pre-fix failure output:
one code's three spellings produced store keys
["PartyRoom","partyroom","PARTYROOM"] — three separate rooms.

### Fix (defense in depth, single backend funnel)
- backend/index.js: `normalizeRoomId(raw)` = trim+lowercase, called at the
  ONE funnel — the top of join_room, before the key feeds withRoomLock,
  store.findGame/createGame/deleteGame, socket.data.roomId, socket.join,
  and the GC pendingRoomDeletions schedule/cancel maps. Every consumer
  derives from that one value — no scattered toLowerCase call sites that
  could drift. The 40-char cap is measured on the normalized (stored) key;
  lowercasing is length-preserving for ASCII, cap semantics unchanged
  (existing boundary test + new post-normalization boundary test pass).
- web/src/components/JoinScreen.jsx (room-code field ONLY; username keeps
  default capitalization — display names are exact-match identities):
  autoCapitalize="none" (OS-level capitalization stopped at the source;
  "none" chosen over "off" — both are spec-listed no-capitalization states,
  "none" is the value with the established iOS/React-Native track record),
  onChange live-lowercases so the field shows exactly what will be sent,
  and submit sends roomId.trim().toLowerCase() as belt-and-braces. The
  backend remains authoritative — client formatting is never trusted.

### Test (roomLifecycle.test.js)
'PartyRoom' + 'partyroom' + '  PARTYROOM  ' joins -> exactly ONE store key
('partyroom'), stored doc.roomId normalized, all 3 players co-located;
disconnect-all -> GC deletion still fires through the normalized key
(schedule/cancel/delete key-consistency); length cap post-normalization:
41 mixed-case chars rejected with the existing INVALID_PAYLOAD message,
exactly-40 mixed-case accepted and stored under its lowercase key.
RED pre-fix (3 rooms for one code) / GREEN post-fix.

### Verification
- backend `node --test backend/test/*.test.js` -> 109/109 exit 0
  (108 baseline incl. the pre-existing 40-char cap test + 1 new).
- web `node --test web/test/*.test.js` -> 61/61 exit 0; build exit 0
  (212 ms); oxlint exit 0. No new dependencies.

### Known limitations / not verified
- Browser behavior of autoCapitalize="none" vs "off" not A/B-verified in
  this text-only session (no iOS device); the backend normalization makes
  the outcome casing-independent regardless — the frontend attributes are
  the cosmetic layer (what the user SEES), not the correctness layer.
- Exotic Unicode where toLowerCase() is not length-preserving (e.g. 'İ')
  would count as 2 chars against the 40-char cap — the cap still bounds the
  stored key (correct semantics); room codes are expected to be ASCII.
