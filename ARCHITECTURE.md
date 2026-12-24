# System Architecture — Secret Hitler (web, 3D)

## Build sequence, by risk tier

1. **game-engine-001** (Medium-High risk — NOT fastlane, use
   qwen4-64k main lane. Justification: this is the single most
   correctness-critical piece — many interacting rules, several
   previously-documented real bugs already found in the existing
   skeleton (no election logic, dead tracker/term-limit fields, no
   win conditions). Same category of risk as poyon's compiler-vm-001,
   which genuinely needed the stronger model's care. Full
   preflight+review required, not the fast-lane shortcut.)
   Implement the full state machine per STS.md: election (nomination,
   voting, term limits, tracker/chaos), legislative session (draw,
   discard, enact, deck reshuffle, veto), executive action (all 4
   powers, exact per-player-count unlock table), win conditions,
   per-socket information filtering. Extend existing `Game.js`/
   `index.js`, do not discard working pieces (deck/role distribution
   logic is already correct).

2. **bot-ai-001** (Low-Medium risk, fastlane — llamacpp/qwen4-64k-fastlane)
   Implement the bot-controller module per SRS.md's heuristic rules.
   Depends on game-engine-001 existing and reviewed first (bots call
   its internal functions directly).

3. **web-frontend-scaffold-001** (Low-Medium risk, fastlane)
   New `web/` Vite+React app, Socket.io-client wiring, basic 2D UI for
   every phase (nomination, voting, legislative session, executive
   action, game-over/role-reveal screen) — no 3D yet, just a working,
   correctly-synced client. This proves the backend contract works
   end-to-end before any 3D complexity is added.

4. **sculta-assets-001** (Medium risk, fastlane — but flag any Sculta
   usage issues immediately rather than improvising workarounds)
   Generate the required GLB assets per STS.md's list using Sculta's
   CLI in `--strict` mode. Deliverable: a working `.sculta` script per
   asset plus the compiled `.glb` output, committed.

5. **3d-scene-integration-001** (Medium-High risk — real design
   judgment on camera behavior/UX, recommend qwen4-64k main lane,
   planner's call based on how (3) and (4) turn out)
   Wire the generated GLB assets into a react-three-fiber scene,
   implement the Balatro-style angled camera + phase transitions,
   replace the 2D-only UI from (3) with the real 3D scene (2D overlays
   for buttons/text remain, per STS.md).

6. **verification-001** (full QA pass, not delegated to the
   implementer — planner + reviewer only)
   Start a real game with 1 real "player" (QA) + bots filling the
   remaining seats (test at multiple player counts: 5, 7, 10, to
   exercise all three power-table variants). Verify every win
   condition triggers correctly, term limits/tracker/veto all behave
   per SRS.md, no role-info leaks to the wrong client (check actual
   network payloads, not just the UI).

## Sequencing
Strictly sequential, single repo, no worktrees (same reasoning as
poyon: no concurrent work means no benefit from isolation, only
overhead) — UNLESS a later task reveals real value in parallelizing
(e.g. frontend scaffold + asset generation could genuinely run
concurrently since they don't depend on each other) — planner's call
if that comes up.

## Mandatory for every dispatch
- AGENT_PERFORMANCE.md entry per dispatch (same discipline as every
  prior project).
- Mandatory commit before stopping.
- Independent review required for game-engine-001 and
  3d-scene-integration-001 specifically (the two Medium-High tasks) —
  do not skip even if the self-report looks clean.
- No panics/unhandled crashes reachable from any client input,
  verified explicitly, not assumed.
