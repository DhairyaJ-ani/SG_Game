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
