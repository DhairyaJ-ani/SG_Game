'use strict';

// ============================================================================
// botController.js — simple heuristic bot decisions (bot-ai-001).
//
// Per STS.md "Bots": bots are players[] entries with isBot:true and no real
// socket. This module is PURE decision logic over the game state — it owns no
// timers, no sockets, no store. backend/index.js schedules bot turns after
// state-mutating actions (room-lock pipeline) and calls the SAME gameActions
// functions a real socket event would call, on the bot's behalf.
//
// Heuristics per SRS.md "Bots" (keep it simple — the goal is filling seats
// for QA, not competitive AI). Explicitly OUT of scope: real deception /
// bluffing, lie-tracking, memory of specific claims, coordinated Fascist
// strategy. Bots use only their OWN role (which every player legitimately
// knows) plus public state; no per-player history is tracked anywhere.
//
// Every decision function takes an injectable rng (default Math.random) so
// tests can seed it deterministically (same convention as the existing
// gameLogic/gameActions test suites).
// ============================================================================

const logic = require('./gameLogic');

// Probability knobs (SRS: "vote Ja more often early game", "Fascist-aligned
// bots occasionally enact Fascist policies but not always").
const PROBABILITIES = Object.freeze({
  FASCIST_JA: 0.8, // Fascist-aligned bots push governments through most of the time
  FASCIST_JA_SUSPICIOUS: 0.5,
  LIBERAL_JA_EARLY: 0.6, // <3 policies enacted: Ja more often (SRS "early game")
  LIBERAL_JA_LATE: 0.5,
  LIBERAL_JA_SUSPICIOUS: 0.25,
  FASCIST_ENACT_FASCIST: 0.6, // Fascist chancellor enacts Fascist only OCCASIONALLY
});

function isFascistAligned(player) {
  return !!player && (player.role === 'fascist' || player.role === 'hitler');
}

// "Suspicious history" proxy — the SRS allows a simple heuristic here (e.g.
// Fascist-policy-enactment count by that player as Chancellor), but no
// per-player enactment history exists in the game state and none is added
// (out of scope). Stateless proxy: the nominee was the last ELECTED Chancellor
// AND 3+ Fascist policies are already enacted — no bot trusts that combination
// late in the game.
function nomineeIsSuspicious(game) {
  return (
    game.presidentCandidateId != null &&
    game.presidentCandidateId === game.lastElectedChancellorId &&
    game.fascistPolicies >= 3
  );
}

function pickOne(list, rng) {
  return list[Math.floor(rng() * list.length)];
}

// --- Voting ---------------------------------------------------------------
// SRS: "vote Ja more often early game and for players with no suspicious
// history; vote based on simple role-consistent logic".
function decideVote(game, player, rng) {
  const suspicious = nomineeIsSuspicious(game);
  let pJa;
  if (isFascistAligned(player)) {
    pJa = suspicious ? PROBABILITIES.FASCIST_JA_SUSPICIOUS : PROBABILITIES.FASCIST_JA;
  } else if (suspicious) {
    pJa = PROBABILITIES.LIBERAL_JA_SUSPICIOUS;
  } else {
    const enacted = game.liberalPolicies + game.fascistPolicies;
    pJa = enacted < 3 ? PROBABILITIES.LIBERAL_JA_EARLY : PROBABILITIES.LIBERAL_JA_LATE;
  }
  return rng() < pJa ? 'ja' : 'nein';
}

// --- Nomination -----------------------------------------------------------
// SRS: "nominate a somewhat-random eligible Chancellor (not pure random —
// avoid obviously bad picks, but no real deception/bluffing logic required)".
// Obvious bad pick: nominating Hitler while <3 Fascist policies are enacted
// hands the Liberals a free Execution win later. Bots who KNOW Hitler
// (Fascists always do; Hitler knows themself) avoid that; everyone else can
// tell no difference and picks at random among the eligible.
function decideNominationTarget(game, president, rng) {
  const eligible = game.players.filter((p) => logic.isChancellorEligible(game, p.id));
  if (eligible.length === 0) return null; // defensive: unreachable in a legal game
  const knowsHitler = president.role === 'fascist' || president.role === 'hitler';
  if (knowsHitler && game.fascistPolicies < 3) {
    const safe = eligible.filter((p) => p.role !== 'hitler');
    if (safe.length > 0) return pickOne(safe, rng).id;
  }
  return pickOne(eligible, rng).id;
}

// --- Legislative session: President's discard ------------------------------
// The President discards 1 of 3; the Chancellor then enacts 1 of the remaining
// 2. Liberal-aligned bots keep Liberal tiles (so the Chancellor CAN enact one);
// Fascist-aligned bots keep Fascist tiles. No preference -> random index.
function decidePresidentDiscard(game, player, rng) {
  const tiles = game.presidentCards; // always 3 in this phase (auto-draw)
  const liberalIdx = tiles.indexOf('liberal');
  const fascistIdx = tiles.indexOf('fascist');
  if (isFascistAligned(player)) {
    if (liberalIdx >= 0) return liberalIdx; // dump the Liberal
  } else if (fascistIdx >= 0) {
    return fascistIdx; // dump a Fascist, keep Liberals for the Chancellor
  }
  return Math.floor(rng() * tiles.length); // all tiles identical: no preference
}

// --- Legislative session: Chancellor's enact --------------------------------
// SRS: "Liberal-aligned bots prefer enacting Liberal policies when they have a
// choice; Fascist-aligned bots occasionally enact Fascist policies but not
// always". Returns the index to DISCARD (the other tile is enacted).
function decideChancellorDiscard(game, player, rng) {
  const tiles = game.chancellorCards; // always 2 in this phase
  const hasLiberal = tiles.includes('liberal');
  const hasFascist = tiles.includes('fascist');
  if (hasLiberal && hasFascist) {
    let enactLiberal;
    if (isFascistAligned(player)) {
      enactLiberal = rng() >= PROBABILITIES.FASCIST_ENACT_FASCIST; // 40% of the time
    } else {
      enactLiberal = true; // Liberal-aligned: always enact the Liberal when there is a choice
    }
    const enactIdx = enactLiberal ? tiles.indexOf('liberal') : tiles.indexOf('fascist');
    return enactIdx === 0 ? 1 : 0; // discard the OTHER tile
  }
  return 0; // both tiles identical: whichever is discarded, the same tile enacts
}

// --- Executive powers --------------------------------------------------------
// SRS: "use Investigate/Execution/Special Election powers on a plausible-but-
// simple heuristic (e.g. random eligible target)". No strategy beyond legality.
function decidePowerAction(game, player, rng) {
  const living = logic.livingPlayers(game);
  switch (game.pendingPower) {
    case 'investigate': {
      // No player may be investigated twice per game (SRS); <=2 investigations
      // can ever occur in one game, so a fresh target always exists — the null
      // guard below is unreachable defensive coding, not a real path.
      const fresh = living.filter((p) => !game.investigatedPlayerIds.includes(p.id));
      if (fresh.length === 0) return null;
      return { eventName: 'use_investigate', payload: { targetId: pickOne(fresh, rng).id } };
    }
    case 'special_election': {
      // SRS: ANY OTHER living player (self excluded, incl. term-limited ones).
      const others = living.filter((p) => p.id !== player.id);
      if (others.length === 0) return null;
      return { eventName: 'use_special_election', payload: { targetId: pickOne(others, rng).id } };
    }
    case 'execution': {
      // Self-execution is allowed (planner ruling A4); a living player always
      // exists while the game is unfinished.
      if (living.length === 0) return null;
      return { eventName: 'use_execution', payload: { targetId: pickOne(living, rng).id } };
    }
    case 'policy_peek':
      // The peek was delivered privately to a socket that does not exist for a
      // bot President; acknowledging is the complete resolution (SRS: tiles
      // returned unchanged, deck untouched).
      return { eventName: 'acknowledge_policy_peek', payload: {} };
    default:
      return null;
  }
}

// ============================================================================
// planBotAction(game, rng) — the single entry point index.js schedules on.
//
// Returns null when no bot must act in the current phase/state, else
// { playerId, eventName, payload } for the ONE bot whose turn it is. The
// one-at-a-time contract (index.js schedules the next bot only after the
// previous action's room-lock task has finished) is what keeps a scheduled
// action from being invalidated in flight: every phase has a single actor seat
// (voting is append-only — extra votes never change a pending bot's own vote),
// and real players acting in a bot's phase are rule-rejected without mutating
// state.
//
// NOTE: bots never use the VETO. SRS makes it optional ("may instead ... VETO"),
// so skipping it is fully legal and avoids two-party coordination between bot
// seats.
// ============================================================================
function planBotAction(game, rng = Math.random) {
  if (game.phase === 'nominating') {
    const presidentId = logic.effectivePresidentId(game);
    const president = logic.findPlayer(game, presidentId);
    if (!president || !president.isBot) return null;
    const chancellorId = decideNominationTarget(game, president, rng);
    if (!chancellorId) return null;
    return { playerId: presidentId, eventName: 'nominate_chancellor', payload: { chancellorId } };
  }

  if (game.phase === 'voting') {
    // Deterministic order: the first living bot that has not voted yet
    // (players[] = seating order). Human votes interleave freely — extra
    // votes never invalidate a pending bot's own vote.
    const voter = game.players.find((p) => p.isAlive && p.isBot && !p.hasVoted);
    if (!voter) return null;
    return { playerId: voter.id, eventName: 'cast_vote', payload: { vote: decideVote(game, voter, rng) } };
  }

  if (game.phase === 'legislative_president') {
    const presidentId = logic.effectivePresidentId(game);
    const president = logic.findPlayer(game, presidentId);
    if (!president || !president.isBot) return null;
    // presidentCards is always 3 in this phase (automatic draw on entry);
    // guard the degenerate legacy case rather than plan an invalid index.
    if (game.presidentCards.length !== 3) return null;
    return {
      playerId: presidentId,
      eventName: 'president_discard',
      payload: { cardIndex: decidePresidentDiscard(game, president, rng) },
    };
  }

  if (game.phase === 'legislative_chancellor') {
    const chancellor = logic.findPlayer(game, game.chancellorId);
    if (!chancellor || !chancellor.isBot) return null;
    if (game.chancellorCards.length !== 2) return null;
    return {
      playerId: chancellor.id,
      eventName: 'chancellor_discard',
      payload: { cardIndex: decideChancellorDiscard(game, chancellor, rng) },
    };
  }

  if (game.phase === 'executive_action') {
    const presidentId = logic.effectivePresidentId(game);
    const president = logic.findPlayer(game, presidentId);
    if (!president || !president.isBot) return null;
    const action = decidePowerAction(game, president, rng);
    if (!action) return null;
    return { playerId: presidentId, eventName: action.eventName, payload: action.payload };
  }

  return null; // 'waiting' / 'finished': nobody acts
}

module.exports = {
  PROBABILITIES,
  isFascistAligned,
  nomineeIsSuspicious,
  decideVote,
  decideNominationTarget,
  decidePresidentDiscard,
  decideChancellorDiscard,
  decidePowerAction,
  planBotAction,
};