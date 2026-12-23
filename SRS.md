# Software Requirements Specification — Secret Hitler (web, 3D)

## Purpose
A web-based, real-time multiplayer implementation of Secret Hitler
(5-10 players), with an interactive 3D board (Balatro-style angled
camera, camera movement), simple heuristic bots to fill empty seats
for QA testing, and 3D assets generated via an agent-driven pipeline
(Sculta).

## Scope for this build
IN scope: full correct game-state-machine (election, legislative
session, executive action, veto power, win conditions, term limits,
election tracker/chaos), Socket.io real-time sync, web frontend
(React + Three.js/react-three-fiber) with an interactive 3D scene,
simple heuristic bots, 3D asset generation for board/pieces/table.
OUT of scope (do not build without explicit sign-off): the existing
React Native/Expo mobile client (left as-is, not touched), rebalancing
option for 6/7/9 player games (optional house rule — build the
standard, non-rebalanced game first), spectator mode, persistent
accounts/auth beyond a username+room code, chat moderation.

## Roles and setup

| Players | Liberals | Fascists (+Hitler) | Hitler knows Fascists? |
|---|---|---|---|
| 5 | 3 | 1+H | YES (mutual — only 2 fascists total) |
| 6 | 4 | 1+H | YES (mutual) |
| 7 | 4 | 2+H | NO |
| 8 | 5 | 2+H | NO |
| 9 | 5 | 3+H | NO |
| 10 | 6 | 3+H | NO |

Fascists (non-Hitler) always know who Hitler is, in every player count.
In 5-6 player games specifically, Hitler and the one other Fascist
know each other (confirmed, both directions). In 7-10 player games,
Hitler does NOT know who the other Fascists are.

Deck: 6 Liberal policy tiles, 11 Fascist policy tiles, shuffled
together at game start into one deck. No rebalancing (standard rules).

## Round structure

### 1. Election
- President placard passes to the next player in seating order at
  the start of every new round, EXCEPT immediately after a Special
  Election (see Executive Action below).
- President nominates any ELIGIBLE player as Chancellor.
  - Eligibility: the most recently ELECTED President and the most
    recently ELECTED Chancellor are both ineligible to be nominated
    as Chancellor (term limits). This refers to the last ELECTED
    pair, not merely the last nominated pair.
  - Term limits only restrict Chancellor nominations — anyone,
    including someone who was just Chancellor, may become President.
  - SPECIAL CASE: if exactly 5 players remain alive in the game, only
    the most recently elected CHANCELLOR is ineligible; the most
    recently elected President MAY be renominated as Chancellor.
  - Election Tracker reaching 3 (Chaos) resets/forgets all existing
    term limits (see below).
- All living players (including the President and Chancellor
  candidate) vote Ja (yes) or Nein (no) simultaneously (secret ballot
  until all votes are in, then reveal together).
- Majority Ja (strictly more than half of living players) -> government
  elected. Tie or majority Nein -> government fails.
- On government FAILURE: Election Tracker +1. President placard moves
  to the next player (new round begins, no policy enacted).
- On Election Tracker reaching 3: immediately reveal and enact the top
  policy tile from the deck (no Legislative Session). Any power that
  policy would normally grant is IGNORED. Election Tracker resets to 0.
  All existing term limits are forgotten (everyone becomes eligible
  again). If the deck has fewer than 3 tiles after this, reshuffle
  discard into deck first.
- On government SUCCESS: if 3 or more Fascist policies have ALREADY
  been enacted (before this vote) AND the elected Chancellor is
  Hitler -> GAME OVER, Fascists win immediately. (Do not proceed to
  Legislative Session in this case.) Otherwise, proceed to Legislative
  Session.
- Any time a new policy is enacted for ANY reason (normal enactment,
  Chaos auto-enactment, or a successful Veto), the Election Tracker
  resets to 0.

### 2. Legislative Session
- President draws top 3 tiles from the deck (secretly), discards 1
  face-down (to discard pile), passes remaining 2 to Chancellor.
- Chancellor secretly discards 1 of the 2, enacts the other by placing
  it face-up on the corresponding track (Liberal or Fascist).
- Neither President nor Chancellor's discarded tiles are ever revealed
  to the table.
- If fewer than 3 tiles remain in the deck at the END of a Legislative
  Session, reshuffle the discard pile into a new deck (discard pile
  becomes the new deck, shuffled; it is empty afterward).
- VETO POWER (unlocks permanently once the 5th Fascist policy has been
  enacted, for ALL subsequent Legislative Sessions): after the
  Chancellor would normally choose which of the 2 remaining tiles to
  enact, both President and Chancellor may instead secretly agree to
  VETO -- if BOTH agree, all 3 original tiles are discarded (none
  enacted), the President placard passes to the next player as usual,
  and this counts as an inactive government (Election Tracker +1,
  same as a failed vote). If either does not agree to veto, the normal
  enactment proceeds instead.

### 3. Executive Action
- If the just-enacted Fascist policy grants a power (per the table
  below), the President MUST use it before the next round's Election
  can begin. Powers are single-use (never stack, never roll over).
  If the enacted policy (Liberal, or a Fascist policy granting no
  power) triggers nothing, begin the next round's Election
  immediately.
- Powers unlock based on how many Fascist policies have been enacted
  TOTAL so far (cumulative), per this table -- COMPILED from community
  references, not verbatim-sourced from a single official document;
  double-check if anything about it seems inconsistent during build:

| Fascist policy # enacted | 5-6 players | 7-8 players | 9-10 players |
|---|---|---|---|
| 1st | none | none | Investigate Loyalty |
| 2nd | none | Investigate Loyalty | Investigate Loyalty |
| 3rd | Policy Peek | Special Election | Special Election |
| 4th | Execution | Execution | Execution |
| 5th | Execution | Execution | Execution |

  - **CLARIFICATION (2026-12-23):** the Election term-limit special case
    ("exactly 5 players remain alive") is extended to **5 OR FEWER** players
    alive — at 3-4 alive the original wording could leave an empty eligible
    pool with no recovery, so with <=5 alive only the last elected Chancellor
    is ineligible and the last elected President may be renominated.

  - **Investigate Loyalty**: President picks a player; that player's
    Party Membership (Liberal or Fascist -- NEVER whether they are
    specifically Hitler) is shown to the President only. No player
    may be investigated more than once in the same game. The
    President may lie about or withhold the result from the table.
  - **Call Special Election**: President picks ANY other living
    player (including term-limited ones) to be the NEXT Presidential
    Candidate. This does not skip anyone in the normal rotation -- the
    normal rotation simply pauses for one round and resumes, after
    this Special Election round concludes, starting from the player
    to the right of whoever CALLED the Special Election (not from the
    player who was the special-election President).
  - **Policy Peek**: President looks at the top 3 tiles of the deck
    in their current order, then returns them unchanged (no
    reordering, no discarding).
  - **Execution**: President picks a living player and eliminates
    them. If the executed player is Hitler -> GAME OVER, Liberals win
    immediately. Otherwise the table is NOT told whether the executed
    player was Liberal or Fascist. Executed players are removed from
    the game entirely (no further votes, nominations, or chat).

## Win conditions (check after every policy enactment and every
## successful election, in this priority order)
1. Hitler is executed -> Liberals win, game ends immediately.
2. Hitler is elected Chancellor with 3+ Fascist policies already
   enacted (checked at the moment of election success, before
   Legislative Session) -> Fascists win, game ends immediately.
3. 5 Liberal policies enacted -> Liberals win.
4. 6 Fascist policies enacted -> Fascists win.
If none of these hold, the game continues to the next round.

## Bots (simple heuristic, fill empty seats for QA)
- Bots vote Ja/Nein using simple heuristics (e.g.: vote Ja more often
  early game and for players with no suspicious history; vote based on
  simple role-consistent logic -- Liberal-aligned bots prefer enacting
  Liberal policies when they have a choice as Chancellor, Fascist-
  aligned bots occasionally enact Fascist policies but not always).
- Bots as President nominate a somewhat-random eligible Chancellor
  (not pure random -- avoid obviously bad picks, but no real
  deception/bluffing logic required).
- Bots as Chancellor/President in Legislative Session pick policies
  per simple role-consistent logic above, not perfectly optimal play.
- Bots use Investigate/Execution/Special Election powers on a
  plausible-but-simple heuristic (e.g. random eligible target).
- Explicitly OUT of scope: real deception/bluffing, lie-tracking,
  memory of specific claims, coordinated Fascist strategy. The goal is
  "fills seats so QA can test full game flow," not competitive AI.

## 3D / UI requirements
- Interactive 3D board scene, Balatro-style: angled camera view,
  camera movement/transitions between game phases (e.g. pan toward
  the Legislative Session cards during that phase, pull back to show
  the whole table during voting).
- 3D models for: the game table, player seats/avatars (simple), the
  Liberal and Fascist policy tracks/boards (varying by player count
  per the table above), policy tiles, the election tracker.
- Models generated via Sculta (agent-driven pipeline) wherever
  feasible; existing 2D asset folders (Boards, Election, Memberships,
  Piles, Policies, Roles) may be used as reference/texture source but
  are not the final in-game assets for the 3D build.

## Non-functional
- Real-time sync via Socket.io; game state is server-authoritative
  (clients never decide outcomes locally -- all votes, role info, and
  policy draws happen server-side).
- Role information (own role, Fascist teammates' identities where
  applicable) must NEVER be sent to a client who shouldn't see it --
  this is a server-side filtering responsibility, not a client-side
  "hide it in the UI" responsibility.
