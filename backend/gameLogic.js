'use strict';

// ============================================================================
// gameLogic.js — pure Secret Hitler rule helpers + per-socket serialization.
//
// NO mongoose / socket.io / I/O imports here: every function is pure over a
// plain game-state object, so the whole rule set is deterministically
// unit-testable without a database (see backend/test/).
//
// createDeck() and assignRoles() are carried over VERBATIM from the original
// backend/index.js (verified correct against the SRS.md role table during
// preflight — do not rewrite).
// ============================================================================

// Full phase state enum (STS.md).
const PHASES = Object.freeze([
  'waiting',
  'nominating',
  'voting',
  'legislative_president',
  'legislative_chancellor',
  'executive_action',
  'finished',
]);

const POWERS = Object.freeze(['investigate', 'special_election', 'policy_peek', 'execution']);

// Helper: Init Deck (verbatim from original index.js — correct: 6 liberal + 11 fascist)
function createDeck() {
  const deck = [];
  for(let i=0; i<6; i++) deck.push('liberal');
  for(let i=0; i<11; i++) deck.push('fascist');
  // Shuffle
  return deck.sort(() => Math.random() - 0.5);
}

// Helper: Assign roles (verbatim from original index.js — correct per SRS:
// 5-6p: 1 Fascist + Hitler, 7-8p: 2 Fascists + Hitler, 9-10p: 3 Fascists + Hitler)
function assignRoles(players) {
  const count = players.length;
  let numFascists = 1;
  if(count >= 7 && count <= 8) numFascists = 2;
  if(count >= 9 && count <= 10) numFascists = 3;

  const roles = ['hitler'];
  for(let i=0; i<numFascists && roles.length < count; i++) roles.push('fascist');
  while(roles.length < count) roles.push('liberal');

  roles.sort(() => Math.random() - 0.5);

  players.forEach((p, index) => {
    p.role = roles[index] || 'liberal';
  });
}

// Same shuffle convention as createDeck/assignRoles (existing code style).
function shuffleInPlace(array) {
  return array.sort(() => Math.random() - 0.5);
}

// Fresh game-state field set — single source of truth for defaults shared by
// the Mongoose store and the in-memory test store.
function newGameFields(roomId) {
  return {
    roomId,
    state: 'waiting',
    players: [],
    deck: [],
    discard: [],
    presidentIndex: 0,
    chancellorId: null,
    presidentCandidateId: null,
    // Term limits: last ELECTED pair (set on vote success, forgotten on Chaos).
    lastElectedPresidentId: null,
    lastElectedChancellorId: null,
    fascistPolicies: 0,
    liberalPolicies: 0,
    electionTracker: 0,
    vetoUnlocked: false,
    pendingPower: null,
    investigatedPlayerIds: [],
    specialElectionActive: false,
    specialElectionCallerId: null,
    presidentVetoVote: null,
    chancellorVetoVote: null,
    phase: 'waiting',
    presidentCards: [],
    chancellorCards: [],
    winner: null,
    winCondition: null,
  };
}

// --- Power unlock table (SRS.md "Executive Action") --------------------------
// Keyed by [player-count group][Nth Fascist policy enacted] -> power | null.
// NOTE (SRS): "COMPILED from community references... double-check if anything
// about it seems inconsistent during build" — verified consistent with the
// published Secret Hitler power table during preflight; no inconsistency found.
const POWER_TABLE = Object.freeze({
  '5-6':  Object.freeze({ 1: null,          2: null,               3: 'policy_peek',      4: 'execution', 5: 'execution' }),
  '7-8':  Object.freeze({ 1: null,          2: 'investigate',      3: 'special_election', 4: 'execution', 5: 'execution' }),
  '9-10': Object.freeze({ 1: 'investigate', 2: 'investigate',      3: 'special_election', 4: 'execution', 5: 'execution' }),
});

function powerGroupForPlayerCount(count) {
  if (count <= 6) return '5-6';
  if (count <= 8) return '7-8';
  return '9-10';
}

// Which power (if any) the Nth enacted Fascist policy grants at this seat count.
function powerForEnactment(playerCount, fascistPolicyNumber) {
  const group = POWER_TABLE[powerGroupForPlayerCount(playerCount)];
  return group[fascistPolicyNumber] || null;
}

// --- Player / rotation helpers -----------------------------------------------

function findPlayer(game, playerId) {
  if (!playerId) return null;
  return game.players.find((p) => p.id === playerId) || null;
}

function livingPlayers(game) {
  return game.players.filter((p) => p.isAlive);
}

function livingCount(game) {
  return game.players.reduce((n, p) => n + (p.isAlive ? 1 : 0), 0);
}

// "Strictly more than half of living players" (SRS) — verified by script:
// 5→3, 6→4, 7→4, 8→5, 9→5, 10→6. Ties (even living counts) fail.
function jaVotesNeeded(game) {
  return Math.floor(livingCount(game) / 2) + 1;
}

// presidentIndex indexes the FULL players array (seating order = join order;
// executed players stay in place with isAlive=false). gameActions maintains
// the invariant that presidentIndex points at a living player between rounds;
// effectivePresidentId() is defensive about transient violations.
function nextLivingIndex(game, fromIndex) {
  const n = game.players.length;
  if (n === 0) return -1;
  for (let step = 1; step <= n; step++) {
    const idx = (((fromIndex + step) % n) + n) % n;
    if (game.players[idx].isAlive) return idx;
  }
  return -1; // nobody alive — game should be over; callers guard.
}

function effectivePresidentId(game) {
  const at = game.players[game.presidentIndex];
  if (at && at.isAlive) return at.id;
  // Defensive: pointer sits on a dead/missing player — take the next living
  // one starting AT the pointer position.
  const idx = nextLivingIndex(game, game.presidentIndex - 1);
  return idx >= 0 ? game.players[idx].id : null;
}

// --- Term limits ---------------------------------------------------------------

// SRS "Election": the most recently ELECTED President and the most recently
// ELECTED Chancellor are both ineligible to be nominated as Chancellor —
// EXCEPT the special case: when 5 OR FEWER players are alive, only the most
// recently elected CHANCELLOR is ineligible (the last elected President MAY be
// renominated). Term limits only ever restrict Chancellor nominations.
//
// CLARIFICATION/EXTENSION (planner ruling, 2026-12-23): the SRS special case
// originally read "exactly 5 players remain alive". At 3-4 living players it
// could leave an EMPTY eligible pool — sitting President (self-nomination ban)
// plus a DISTINCT last-elected pair excludes every living player, and the SRS
// defines no recovery for that state (~8% of 5p games in seeded simulation
// stalled there). Extending the lift to <=5 alive caps exclusions at 2
// (self-ban + last elected Chancellor) out of >=3 living players — 3 alive is
// the engine's floor (max 2 Execution powers per game) — so the pool is
// provably never empty. See the clarification note in SRS.md.
//
// SELF-NOMINATION IS FORBIDDEN (review ruling, 2026-12-23): the canonical
// Secret Hitler rule is that the President nominates one OTHER player as
// Chancellor candidate. SRS.md never stated this explicitly (a spec gap), so
// the sitting President is excluded from eligibility HERE, at EVERY player
// count — including the <=5-alive special case, which lifts only the TERM
// LIMITS, never the self-nomination ban.
function isChancellorEligible(game, playerId) {
  const p = findPlayer(game, playerId);
  if (!p || !p.isAlive) return false;
  // The sitting President may never be nominated as Chancellor. (When the
  // pointer sits on a dead player, effectivePresidentId returns the living
  // player who is ACTING as President — that player is equally barred, which
  // stays consistent with nominateChancellor's actor gate.)
  if (playerId === effectivePresidentId(game)) return false;
  // 5-OR-FEWER-alive special case (ruling 2026-12-23; was "exactly 5"):
  // lifts ONLY the last-elected-President limit, never the self-nomination
  // ban and never the last-elected-Chancellor limit.
  const termLimitLift = livingCount(game) <= 5;
  if (playerId === game.lastElectedChancellorId) return false;
  if (!termLimitLift && playerId === game.lastElectedPresidentId) return false;
  return true;
}

// --- Deck management -------------------------------------------------------------

// SRS reshuffle timing: (a) at the END of a legislative session (after
// enactment or veto resolution), (b) after a Chaos auto-enactment, and
// defensively before any draw/peek. Moves the whole discard pile into the
// deck when the deck holds fewer than 3 tiles.
function reshuffleIfNeeded(game) {
  if (game.deck.length < 3 && game.discard.length > 0) {
    game.deck = game.deck.concat(game.discard);
    game.discard = [];
    shuffleInPlace(game.deck);
    return true;
  }
  return false;
}

// --- Victory checks ---------------------------------------------------------------

// SRS win conditions 3 & 4 (policy-count victories), evaluated in SRS priority
// order (Liberal checked before Fascist). Conditions 1 (Hitler executed) and
// 2 (Hitler elected Chancellor with 3+ Fascists already enacted) are
// event-specific and checked at their trigger points in gameActions.js.
function checkPolicyVictory(game) {
  if (game.liberalPolicies >= 5) return { winner: 'liberal', winCondition: 'liberal_policies' };
  if (game.fascistPolicies >= 6) return { winner: 'fascist', winCondition: 'fascist_policies' };
  return null;
}

// ============================================================================
// serializeGameStateFor(game, playerId) — the ONLY way game state reaches a
// client (STS.md hard requirement: "never emit the raw Mongoose document").
//
// Role visibility (SRS.md):
//  - a player always sees their OWN role;
//  - Fascists (non-Hitler) see Hitler AND every other Fascist, all counts;
//  - Hitler sees the Fascists ONLY in 5-6 player games (mutual knowledge,
//    both directions — there is exactly one other Fascist there);
//  - in 7-10 player games Hitler sees nobody else's role;
//  - nobody else's role is ever included in a given socket's payload.
// The 5-6p mutual-knowledge test uses TOTAL SEAT COUNT, never alive count —
// a 7-player game that drops to 6 alive does NOT grant Hitler Fascist
// knowledge mid-game.
//
// The `role` key is OMITTED (never sent as null) when not known to the
// recipient. Deck/discard contents are secret (counts only). investigatedPlayerIds
// and the secret veto votes are never serialized.
// ============================================================================
function serializeGameStateFor(game, playerId) {
  const recipient = findPlayer(game, playerId);
  const seatCount = game.players.length;
  const hitlerKnowsFascists = seatCount >= 5 && seatCount <= 6;

  function roleKnownToRecipient(other) {
    if (!recipient || !recipient.role) return false;
    if (recipient.role === 'fascist') return other.role === 'fascist' || other.role === 'hitler';
    if (recipient.role === 'hitler') return other.role === 'fascist' && hitlerKnowsFascists;
    return false; // liberal (or unassigned) recipients see nobody else's role
  }

  const living = livingPlayers(game);
  // Secret ballot until all living votes are in, then revealed together (SRS).
  // Vote flags are reset when the NEXT election's voting begins, so once every
  // living player hasVoted the (already-revealed) votes stay visible until then.
  const revealVotes = living.length > 0 && living.every((p) => p.hasVoted);

  const presidentId = effectivePresidentId(game);
  // Private card knowledge: the President's 3 tiles only to the sitting
  // President during his draw/discard step; the Chancellor's 2 tiles only to
  // the elected Chancellor during her choose/enact step.
  const isRecipientPresident = game.phase === 'legislative_president' && recipient != null && recipient.id === presidentId;
  const isRecipientChancellor = game.phase === 'legislative_chancellor' && recipient != null && recipient.id === game.chancellorId;

  const out = {
    roomId: game.roomId,
    phase: game.phase,
    state: game.state,
    players: game.players.map((p) => {
      const entry = {
        id: p.id,
        username: p.username,
        isAlive: p.isAlive,
        isBot: !!p.isBot,
        hasVoted: !!p.hasVoted,
      };
      if (p.role && recipient != null && (p.id === recipient.id || roleKnownToRecipient(p))) {
        entry.role = p.role;
      }
      if (revealVotes && p.hasVoted) entry.currentVote = p.currentVote;
      return entry;
    }),
    yourRole: recipient && recipient.role ? recipient.role : null,
    currentPresidentId: presidentId,
    presidentCandidateId: game.presidentCandidateId || null,
    chancellorId: game.chancellorId || null,
    lastElectedPresidentId: game.lastElectedPresidentId || null,
    lastElectedChancellorId: game.lastElectedChancellorId || null,
    electionTracker: game.electionTracker,
    liberalPolicies: game.liberalPolicies,
    fascistPolicies: game.fascistPolicies,
    vetoUnlocked: !!game.vetoUnlocked,
    pendingPower: game.pendingPower || null,
    specialElectionActive: !!game.specialElectionActive,
    specialElectionCallerId: game.specialElectionCallerId || null,
    // Deck/discard contents are secret — counts only, never the tiles.
    deckCount: game.deck.length,
    discardCount: game.discard.length,
    chancellorCardCount: game.phase === 'legislative_chancellor' ? game.chancellorCards.length : 0,
    winner: game.winner || null,
    winCondition: game.winCondition || null,
  };

  if (isRecipientPresident) out.presidentCards = game.presidentCards.slice();
  if (isRecipientChancellor) out.chancellorCards = game.chancellorCards.slice();

  return out;
}

module.exports = {
  PHASES,
  POWERS,
  POWER_TABLE,
  createDeck,
  assignRoles,
  shuffleInPlace,
  newGameFields,
  powerGroupForPlayerCount,
  powerForEnactment,
  findPlayer,
  livingPlayers,
  livingCount,
  jaVotesNeeded,
  nextLivingIndex,
  effectivePresidentId,
  isChancellorEligible,
  reshuffleIfNeeded,
  checkPolicyVictory,
  serializeGameStateFor,
};