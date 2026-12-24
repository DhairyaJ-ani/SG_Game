'use strict';

// ============================================================================
// gameActions.js — the Secret Hitler game state machine, as pure actions.
//
// Every exported action takes (game, actorPlayerId, payload) and returns
// { ok: true, ... } on success or { ok: false, code, message } on rejection.
// Actions validate BEFORE mutating and never throw on rule violations; on the
// rejection path the game object is left byte-identical. No mongoose /
// socket.io imports — deterministic tests drive these directly (and the
// bot-ai-001 dispatch will call these same functions on bots' behalf per
// STS.md, with no fake socket clients).
// ============================================================================

const logic = require('./gameLogic');

// Stable error-code contract for clients (game_error events / ack payloads).
const ERR = Object.freeze({
  NOT_IN_GAME: 'NOT_IN_GAME',
  NOT_IN_ROOM: 'NOT_IN_ROOM',
  WRONG_PHASE: 'WRONG_PHASE',
  NOT_YOUR_TURN: 'NOT_YOUR_TURN',
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  NOT_ELIGIBLE: 'NOT_ELIGIBLE',
  NOT_ALIVE: 'NOT_ALIVE',
  ALREADY_VOTED: 'ALREADY_VOTED',
  ALREADY_INVESTIGATED: 'ALREADY_INVESTIGATED',
  NO_PENDING_POWER: 'NO_PENDING_POWER',
  VETO_LOCKED: 'VETO_LOCKED',
  VETO_ALREADY_VOTED: 'VETO_ALREADY_VOTED',
  VETO_FAILED: 'VETO_FAILED',
  GAME_NOT_STARTED: 'GAME_NOT_STARTED',
  GAME_FINISHED: 'GAME_FINISHED',
  ROOM_FULL: 'ROOM_FULL',
  GAME_IN_PROGRESS: 'GAME_IN_PROGRESS',
  DECK_EXHAUSTED: 'DECK_EXHAUSTED',
  INTERNAL: 'INTERNAL',
});

function fail(code, message) {
  return { ok: false, code, message };
}

function ok(extra) {
  return Object.assign({ ok: true }, extra || {});
}

// ============================================================================
// Game start
// ============================================================================

function startGame(game, actorPlayerId) {
  if (!logic.findPlayer(game, actorPlayerId)) return fail(ERR.NOT_IN_GAME, 'you are not in this game');
  if (game.phase === 'finished') return fail(ERR.GAME_FINISHED, 'game already finished');
  if (game.phase !== 'waiting') return fail(ERR.WRONG_PHASE, `game already started (phase=${game.phase})`);
  if (game.players.length < 5 || game.players.length > 10) {
    return fail(ERR.WRONG_PHASE, `need 5-10 players to start (have ${game.players.length})`);
  }

  // Deck composition + role distribution: the pre-existing, verified-correct
  // helpers (moved verbatim — do not rewrite).
  logic.assignRoles(game.players);

  game.state = 'playing';
  game.phase = 'nominating';
  // All players are alive at start: any seat may hold the first President placard.
  game.presidentIndex = Math.floor(Math.random() * game.players.length);

  // Explicit fresh-state (defensive against reused/legacy rows).
  game.chancellorId = null;
  game.presidentCandidateId = null;
  game.lastElectedPresidentId = null;
  game.lastElectedChancellorId = null;
  game.fascistPolicies = 0;
  game.liberalPolicies = 0;
  game.electionTracker = 0;
  game.vetoUnlocked = false;
  game.pendingPower = null;
  game.investigatedPlayerIds = [];
  game.specialElectionActive = false;
  game.specialElectionCallerId = null;
  game.presidentVetoVote = null;
  game.chancellorVetoVote = null;
  game.presidentCards = [];
  game.chancellorCards = [];
  game.winner = null;
  game.winCondition = null;
  game.players.forEach((p) => { p.hasVoted = false; p.currentVote = null; });

  return ok();
}

// ============================================================================
// Rematch (2026-12-24 user-requested): replay with the SAME players
// ============================================================================

// request_rematch: reset a FINISHED game back to a fresh 'waiting' state so
// the same group can replay without re-joining. The reset sweeps EVERY field
// from logic.newGameFields — the same single source of truth createGame uses —
// so no counter/tracker/power/term-limit/winner field can be forgotten, then
// replaces the deck with a freshly shuffled one and clears per-player state
// (role/isAlive/hasVoted/currentVote). The players array itself is KEPT
// (same stable ids, usernames, isBot flags) and roomId is unchanged, so the
// existing start_game flow takes over from 'waiting' without any new logic.
// Validate-before-mutate: on every rejection path the game is untouched.
function requestRematch(game, actorPlayerId) {
  if (!logic.findPlayer(game, actorPlayerId)) return fail(ERR.NOT_IN_GAME, 'you are not in this game');
  if (game.phase !== 'finished') {
    return fail(ERR.WRONG_PHASE, `rematch is only allowed after the game finishes (phase=${game.phase})`);
  }
  // Player count is re-validated at rematch time (players may have left since
  // the game ended): below 5 (or above 10 — unreachable via join_room's cap,
  // checked defensively) the reset would hand start_game a roster it must
  // reject anyway, so fail clearly HERE instead of silently proceeding.
  if (game.players.length < 5 || game.players.length > 10) {
    return fail(ERR.WRONG_PHASE, `need 5-10 players for a rematch (have ${game.players.length})`);
  }

  const fresh = logic.newGameFields(game.roomId);
  fresh.players = game.players; // KEEP the roster: same ids/usernames/isBot flags
  fresh.deck = logic.createDeck(); // freshly shuffled 17-tile deck; discard cleared
  Object.assign(game, fresh);
  game.players.forEach((p) => { p.role = null; p.isAlive = true; p.hasVoted = false; p.currentVote = null; });
  return ok();
}

// ============================================================================
// Election: nomination
// ============================================================================

function nominateChancellor(game, actorPlayerId, payload) {
  payload = payload || {};
  if (game.phase === 'finished') return fail(ERR.GAME_FINISHED, 'game already finished');
  if (game.phase !== 'nominating') {
    return fail(ERR.WRONG_PHASE, `can only nominate during 'nominating' (phase=${game.phase})`);
  }
  const presidentId = logic.effectivePresidentId(game);
  if (!presidentId || actorPlayerId !== presidentId) {
    return fail(ERR.NOT_YOUR_TURN, 'only the sitting President may nominate a Chancellor');
  }
  const { chancellorId } = payload;
  if (typeof chancellorId !== 'string' || !chancellorId) {
    return fail(ERR.INVALID_PAYLOAD, 'chancellorId (string) required');
  }
  const target = logic.findPlayer(game, chancellorId);
  if (!target) return fail(ERR.NOT_IN_GAME, 'target is not in this game');
  if (!target.isAlive) return fail(ERR.NOT_ALIVE, 'executed players cannot be nominated');
  if (!logic.isChancellorEligible(game, chancellorId)) {
    return fail(ERR.NOT_ELIGIBLE, 'term limits: the most recently ELECTED President/Chancellor cannot be nominated as Chancellor (with the 5-living special case)');
  }

  game.presidentCandidateId = chancellorId;
  game.chancellorId = null;
  // Fresh secret ballot for this election:
  game.players.forEach((p) => { p.hasVoted = false; p.currentVote = null; });
  game.presidentVetoVote = null;
  game.chancellorVetoVote = null;
  game.phase = 'voting';
  return ok();
}

// ============================================================================
// Election: voting
// ============================================================================

function castVote(game, actorPlayerId, payload) {
  payload = payload || {};
  if (game.phase === 'finished') return fail(ERR.GAME_FINISHED, 'game already finished');
  if (game.phase !== 'voting') {
    return fail(ERR.WRONG_PHASE, `can only vote during 'voting' (phase=${game.phase})`);
  }
  const voter = logic.findPlayer(game, actorPlayerId);
  if (!voter) return fail(ERR.NOT_IN_GAME, 'you are not in this game');
  if (!voter.isAlive) return fail(ERR.NOT_ALIVE, 'executed players do not vote');
  if (voter.hasVoted) return fail(ERR.ALREADY_VOTED, 'you already voted this election');
  const vote = payload.vote;
  if (vote !== 'ja' && vote !== 'nein') return fail(ERR.INVALID_PAYLOAD, "vote must be 'ja' or 'nein'");

  voter.hasVoted = true;
  voter.currentVote = vote;

  const living = logic.livingPlayers(game);
  if (living.length > 0 && living.every((p) => p.hasVoted)) {
    return tallyVotes(game);
  }
  return ok();
}

// Internal: resolve a completed vote (all living players have voted).
function tallyVotes(game) {
  const living = logic.livingPlayers(game);
  const jaCount = living.filter((p) => p.currentVote === 'ja').length;
  const needed = logic.jaVotesNeeded(game); // strictly more than half of LIVING players
  const passed = jaCount >= needed;

  if (passed) {
    // Government elected.
    game.chancellorId = game.presidentCandidateId;
    // Term limits track the last ELECTED pair — set at election success. This
    // also governs term limits if this government is later vetoed (it WAS
    // elected by vote, per SRS: "the last ELECTED pair, not merely the last
    // nominated pair").
    game.lastElectedPresidentId = logic.effectivePresidentId(game);
    game.lastElectedChancellorId = game.chancellorId;

    // Win-condition PRIORITY 2 (SRS): Hitler elected Chancellor with 3+ Fascist
    // policies ALREADY enacted (before this vote) -> Fascists win immediately;
    // do not proceed to the Legislative Session.
    const chancellor = logic.findPlayer(game, game.chancellorId);
    if (game.fascistPolicies >= 3 && chancellor && chancellor.role === 'hitler') {
      return endGame(game, 'fascist', 'hitler_chancellor');
    }

    // Legislative Session begins: President draws top 3 tiles (secretly).
    const guard = reshuffleGuard(game);
    if (guard) return guard;
    game.presidentCards = game.deck.splice(0, 3);
    game.phase = 'legislative_president';
    return ok({ electionPassed: true, jaCount, needed });
  }

  // Government failed: Election Tracker +1, placard moves on (new round).
  game.electionTracker += 1;
  if (game.electionTracker >= 3) {
    return applyChaos(game);
  }
  beginNextRound(game);
  return ok({ electionPassed: false, jaCount, needed });
}

// ============================================================================
// Chaos (Election Tracker reaching 3)
// ============================================================================

// Internal: SRS — "On Election Tracker reaching 3: immediately reveal and enact
// the top policy tile from the deck (no Legislative Session). Any power that
// policy would normally grant is IGNORED. Election Tracker resets to 0. All
// existing term limits are forgotten." Also: reshuffle discard into deck first
// if the deck ends up with fewer than 3 tiles.
function applyChaos(game) {
  if (game.deck.length < 1) logic.reshuffleIfNeeded(game); // defensive
  if (game.deck.length < 1) return fail(ERR.DECK_EXHAUSTED, 'no policy tiles remain for Chaos enactment');

  const tile = game.deck.shift();
  // Counts toward the tracks; unlocks the veto if this is the 5th Fascist
  // policy (enactment "for ANY reason"); resets the tracker to 0.
  recordEnactment(game, tile);
  // SRS: "All existing term limits are forgotten" on Chaos — the most recent
  // elected pair become eligible for Chancellor nomination again.
  game.lastElectedPresidentId = null;
  game.lastElectedChancellorId = null;
  // Powers from a Chaos-enacted policy are IGNORED (SRS): pendingPower stays null.

  // Win conditions 3/4 CAN fire on a Chaos enactment.
  const victory = logic.checkPolicyVictory(game);
  if (victory) return endGame(game, victory.winner, victory.winCondition, { chaos: true, enacted: tile });

  logic.reshuffleIfNeeded(game); // SRS reshuffle timing (b): after Chaos
  beginNextRound(game);
  return ok({ chaos: true, enacted: tile });
}

// Internal: register a policy enactment (normal session or Chaos).
function recordEnactment(game, tile) {
  if (tile === 'liberal') {
    game.liberalPolicies += 1;
  } else {
    game.fascistPolicies += 1;
    // Veto unlocks permanently once the 5th Fascist policy has been enacted —
    // however it was enacted (normal session or Chaos).
    if (game.fascistPolicies === 5) game.vetoUnlocked = true;
  }
  // SRS: "Any time a new policy is enacted for ANY reason ... the Election
  // Tracker resets to 0."
  game.electionTracker = 0;
}

// ============================================================================
// Round transitions
// ============================================================================

// Internal: conclude the current round and begin the next election.
function beginNextRound(game) {
  passPresidency(game);
  game.presidentCandidateId = null;
  game.chancellorId = null;
  game.presidentCards = [];
  game.chancellorCards = [];
  game.presidentVetoVote = null;
  game.chancellorVetoVote = null;
  game.phase = 'nominating';
}

// Internal: move the President placard to the next living player in seating
// order — WITH the Special-Election resume rule (SRS "Call Special Election"):
// the normal rotation pauses for one round and resumes, after that round
// concludes, from the player to the RIGHT OF THE CALLER (not from the
// special-election President). Per planner ruling A3, the round counts as
// concluded on success, on failure, AND on a Chaos ending — the resume rule
// applies in all three cases.
function passPresidency(game) {
  if (game.specialElectionActive) {
    const callerIdx = game.players.findIndex((p) => p.id === game.specialElectionCallerId);
    const from = callerIdx >= 0 ? callerIdx : game.presidentIndex;
    const next = logic.nextLivingIndex(game, from);
    if (next >= 0) game.presidentIndex = next;
    game.specialElectionActive = false;
    game.specialElectionCallerId = null;
    return;
  }
  const next = logic.nextLivingIndex(game, game.presidentIndex);
  if (next >= 0) game.presidentIndex = next;
}

// Internal: end the game (win conditions). `extra` is merged into the result
// so the socket layer can emit game_over / log details.
function endGame(game, winner, winCondition, extra) {
  game.winner = winner;
  game.winCondition = winCondition;
  game.phase = 'finished';
  game.state = 'finished';
  game.pendingPower = null;
  // Defensive: no legislative cards are ever in limbo at game end (all call
  // sites already clear them; this keeps the tile-accounting invariant total).
  game.presidentCards = [];
  game.chancellorCards = [];
  return ok(Object.assign({ gameOver: true, winner, winCondition }, extra || {}));
}

// Internal: defensive deck guard before any 3-tile operation. With <=11
// policies enactable before game end, deck+discard >= 7 at every draw point,
// so this only fires on a corrupted/legacy state.
function reshuffleGuard(game) {
  if (game.deck.length < 3) logic.reshuffleIfNeeded(game);
  if (game.deck.length < 3) {
    return fail(ERR.DECK_EXHAUSTED, 'fewer than 3 policy tiles remain and the discard pile is empty');
  }
  return null;
}

// ============================================================================
// Legislative session
// ============================================================================

function presidentDiscard(game, actorPlayerId, payload) {
  payload = payload || {};
  if (game.phase === 'finished') return fail(ERR.GAME_FINISHED, 'game already finished');
  if (game.phase !== 'legislative_president') {
    return fail(ERR.WRONG_PHASE, `can only act during 'legislative_president' (phase=${game.phase})`);
  }
  const presidentId = logic.effectivePresidentId(game);
  if (actorPlayerId !== presidentId) return fail(ERR.NOT_YOUR_TURN, 'only the sitting President may discard here');
  const idx = payload.cardIndex;
  if (!Number.isInteger(idx) || idx < 0 || idx >= game.presidentCards.length) {
    return fail(ERR.INVALID_PAYLOAD, 'cardIndex must be an integer within your 3 tiles');
  }

  const [tile] = game.presidentCards.splice(idx, 1);
  game.discard.push(tile); // face-down; never revealed (SRS)
  game.chancellorCards = game.presidentCards.slice();
  game.presidentCards = [];
  game.presidentVetoVote = null;
  game.chancellorVetoVote = null;
  game.phase = 'legislative_chancellor';
  return ok();
}

function chancellorDiscard(game, actorPlayerId, payload) {
  payload = payload || {};
  if (game.phase === 'finished') return fail(ERR.GAME_FINISHED, 'game already finished');
  if (game.phase !== 'legislative_chancellor') {
    return fail(ERR.WRONG_PHASE, `can only act during 'legislative_chancellor' (phase=${game.phase})`);
  }
  if (!game.chancellorId || actorPlayerId !== game.chancellorId) {
    return fail(ERR.NOT_YOUR_TURN, 'only the elected Chancellor may act here');
  }
  if (game.chancellorCards.length !== 2) {
    return fail(ERR.INTERNAL, 'chancellor does not hold exactly 2 tiles');
  }
  const idx = payload.cardIndex;
  if (!Number.isInteger(idx) || idx < 0 || idx >= game.chancellorCards.length) {
    return fail(ERR.INVALID_PAYLOAD, 'cardIndex must be an integer within the 2 tiles');
  }

  const [tile] = game.chancellorCards.splice(idx, 1);
  game.discard.push(tile); // face-down; never revealed (SRS)
  const enacted = game.chancellorCards[0]; // the remaining tile is enacted face-up
  game.chancellorCards = [];
  game.presidentCards = [];
  game.presidentVetoVote = null;
  game.chancellorVetoVote = null;

  const result = { enacted };
  recordEnactment(game, enacted); // track++, veto unlock at 5th Fascist, tracker -> 0

  // Win conditions priority 3/4 (SRS order).
  const victory = logic.checkPolicyVictory(game);
  if (victory) return endGame(game, victory.winner, victory.winCondition, result);

  // SRS reshuffle timing (a): END of a Legislative Session.
  logic.reshuffleIfNeeded(game);

  // Executive Action: does the enacted Fascist policy grant a power at this
  // seat count? (Powers unlock on the CUMULATIVE number of Fascist policies
  // enacted so far, per the SRS table.)
  const power = enacted === 'fascist'
    ? logic.powerForEnactment(game.players.length, game.fascistPolicies)
    : null;
  if (power) {
    game.pendingPower = power;
    game.phase = 'executive_action'; // blocks the next Election until resolved
    if (power === 'policy_peek') {
      const guard = reshuffleGuard(game);
      if (guard) return guard; // defensive; unreachable in a legal game
      // The peek is delivered ONLY to the President via a private power_result
      // event — never inside a broadcast. Tiles are returned unchanged (SRS).
      result.powerResult = { power: 'policy_peek', cards: game.deck.slice(0, 3), recipient: 'president' };
    }
    return ok(result);
  }

  beginNextRound(game);
  return ok(result);
}

// ============================================================================
// Veto (unlocks permanently once the 5th Fascist policy has been enacted)
// ============================================================================

// SRS: after the Chancellor would normally choose which of the 2 remaining
// tiles to enact, President and Chancellor may instead secretly agree to VETO;
// if BOTH agree, all 3 original tiles are discarded (none enacted) and this
// counts as an inactive government. If either does not agree, normal enactment
// proceeds. No timeout is specified — the room waits indefinitely for both
// decisions (planner ruling A2).
function castVetoVote(game, actorPlayerId, payload) {
  payload = payload || {};
  if (game.phase === 'finished') return fail(ERR.GAME_FINISHED, 'game already finished');
  if (game.phase !== 'legislative_chancellor') {
    return fail(ERR.WRONG_PHASE, `veto can only be decided during the Chancellor's step (phase=${game.phase})`);
  }
  if (!game.vetoUnlocked) {
    return fail(ERR.VETO_LOCKED, 'veto unlocks permanently once the 5th Fascist policy has been enacted');
  }
  const presidentId = logic.effectivePresidentId(game);
  const isPresident = actorPlayerId === presidentId;
  const isChancellor = actorPlayerId === game.chancellorId;
  if (!isPresident && !isChancellor) return fail(ERR.NOT_YOUR_TURN, 'only the President or the Chancellor may vote on a veto');
  if (typeof payload.accept !== 'boolean') return fail(ERR.INVALID_PAYLOAD, 'accept (boolean) required');

  // Once EITHER side has rejected, the veto is dead for this legislative
  // session (SRS: "If either does not agree, normal enactment proceeds").
  // The stored `false` acts as a tombstone so nobody can re-vote their way
  // into a veto after it already failed; the votes are cleared at every
  // session boundary (nomination, President's discard, round transition).
  if (game.presidentVetoVote === false || game.chancellorVetoVote === false) {
    return fail(ERR.VETO_FAILED, 'the veto has already failed for this government');
  }

  // Self-nomination is forbidden (gameLogic.isChancellorEligible), so the
  // President and Chancellor are ALWAYS two distinct players: a veto requires
  // two independent cast_veto_vote calls, one per seat, full stop.
  if (isPresident) {
    if (game.presidentVetoVote !== null) return fail(ERR.VETO_ALREADY_VOTED, 'you already decided the veto');
    game.presidentVetoVote = payload.accept;
  } else {
    if (game.chancellorVetoVote !== null) return fail(ERR.VETO_ALREADY_VOTED, 'you already decided the veto');
    game.chancellorVetoVote = payload.accept;
  }

  // If either rejects, the veto fails and normal enactment proceeds (SRS).
  if (game.presidentVetoVote === false || game.chancellorVetoVote === false) {
    return ok({ vetoFailed: true });
  }

  if (game.presidentVetoVote === true && game.chancellorVetoVote === true) {
    // Veto passed: ALL 3 original tiles are discarded (none enacted). The
    // President's discard already sits in the pile; the Chancellor's 2 go now.
    game.discard.push(...game.chancellorCards);
    game.chancellorCards = [];
    game.presidentCards = [];
    game.presidentVetoVote = null;
    game.chancellorVetoVote = null;

    // =========================================================================
    // NOTE (planner ruling A1, 2026-12-23): a passed veto is treated as an
    // INACTIVE government — electionTracker +1, NO policy enacted, NO tracker
    // reset. This is the deliberate resolution of a GENUINE internal
    // contradiction in SRS.md, not an oversight:
    //   - lines 77-79: "Any time a new policy is enacted for ANY reason
    //     (normal enactment, Chaos auto-enactment, or a successful Veto), the
    //     Election Tracker resets to 0."
    //   - lines 96-98: a veto "counts as an inactive government (Election
    //     Tracker +1, same as a failed vote)" and enacts NO policy ("all 3
    //     original tiles are discarded (none enacted)").
    // The +1 reading is authoritative because a veto enacts no policy at all,
    // which makes the lines 77-79 mention of "a successful Veto" incoherent.
    // =========================================================================
    game.electionTracker += 1;
    if (game.electionTracker >= 3) {
      return applyChaos(game);
    }
    beginNextRound(game);
    return ok({ vetoPassed: true });
  }

  // One decision in, waiting for the other (secret until resolution).
  return ok({ vetoPending: true });
}

// ============================================================================
// Executive powers (single-use; President MUST resolve pendingPower before the
// next Election can begin — enforced by the 'executive_action' phase gate).
// ============================================================================

function requirePendingPower(game, actorPlayerId, expectedPower) {
  if (game.phase === 'finished') return fail(ERR.GAME_FINISHED, 'game already finished');
  if (game.phase !== 'executive_action') {
    return fail(ERR.WRONG_PHASE, `no executive power is pending (phase=${game.phase})`);
  }
  if (game.pendingPower !== expectedPower) {
    return fail(ERR.NO_PENDING_POWER, `pending power is '${game.pendingPower}', not '${expectedPower}'`);
  }
  const presidentId = logic.effectivePresidentId(game);
  if (actorPlayerId !== presidentId) return fail(ERR.NOT_YOUR_TURN, 'only the President may use the executive power');
  return null;
}

function readTargetId(payload) {
  const targetId = payload && payload.targetId;
  if (typeof targetId !== 'string' || !targetId) return { error: fail(ERR.INVALID_PAYLOAD, 'targetId (string) required') };
  return { targetId };
}

function useInvestigate(game, actorPlayerId, payload) {
  const guard = requirePendingPower(game, actorPlayerId, 'investigate');
  if (guard) return guard;
  const { targetId, error } = readTargetId(payload);
  if (error) return error;
  const target = logic.findPlayer(game, targetId);
  if (!target) return fail(ERR.NOT_IN_GAME, 'target is not in this game');
  if (!target.isAlive) return fail(ERR.NOT_ALIVE, 'target is not alive');
  if (game.investigatedPlayerIds.includes(targetId)) {
    return fail(ERR.ALREADY_INVESTIGATED, 'no player may be investigated more than once in the same game');
  }

  game.investigatedPlayerIds.push(targetId);
  // Party Membership ONLY — Hitler is reported as 'fascist', never as Hitler
  // (SRS). Self-investigation is allowed (planner ruling A4: SRS excludes
  // self ONLY for Special Election, whose wording is explicitly "any OTHER
  // living player").
  const party = target.role === 'liberal' ? 'liberal' : 'fascist';
  game.pendingPower = null;
  beginNextRound(game);
  // power_result goes ONLY to the investigating President's own socket.
  return ok({ powerResult: { power: 'investigate', targetId, party, recipient: 'actor' } });
}

function useSpecialElection(game, actorPlayerId, payload) {
  const guard = requirePendingPower(game, actorPlayerId, 'special_election');
  if (guard) return guard;
  const { targetId, error } = readTargetId(payload);
  if (error) return error;
  const target = logic.findPlayer(game, targetId);
  if (!target) return fail(ERR.NOT_IN_GAME, 'target is not in this game');
  if (!target.isAlive) return fail(ERR.NOT_ALIVE, 'target is not alive');
  // SRS: "President picks ANY OTHER living player (including term-limited
  // ones)" — self is explicitly excluded here (planner ruling A4).
  if (targetId === actorPlayerId) return fail(ERR.INVALID_PAYLOAD, 'Special Election requires ANY OTHER living player (self not allowed)');

  const targetIdx = game.players.indexOf(target);
  // The special-election candidate becomes the NEXT President immediately; the
  // normal rotation pauses and passPresidency() resumes it from the RIGHT OF
  // THE CALLER once this round concludes (success, failure, or Chaos — A3).
  game.presidentIndex = targetIdx;
  game.specialElectionActive = true;
  game.specialElectionCallerId = actorPlayerId;
  game.pendingPower = null;
  game.presidentCandidateId = null;
  game.chancellorId = null;
  game.phase = 'nominating';
  return ok();
}

function useExecution(game, actorPlayerId, payload) {
  const guard = requirePendingPower(game, actorPlayerId, 'execution');
  if (guard) return guard;
  const { targetId, error } = readTargetId(payload);
  if (error) return error;
  const target = logic.findPlayer(game, targetId);
  if (!target) return fail(ERR.NOT_IN_GAME, 'target is not in this game');
  if (!target.isAlive) return fail(ERR.NOT_ALIVE, 'target is not alive');
  // Self-execution allowed (planner ruling A4).

  // Win-condition PRIORITY 1 (SRS): executed player is Hitler -> Liberals win,
  // game ends immediately. The executed Hitler must be marked dead HERE too:
  // the game-over role reveal serializes isAlive, and QA (verification-001)
  // caught the executed Hitler showing as "alive" when only the win condition
  // fired (regression test: "win condition 1: executing Hitler" below).
  if (target.role === 'hitler') {
    target.isAlive = false;
    game.pendingPower = null;
    return endGame(game, 'liberal', 'hitler_executed');
  }

  target.isAlive = false;
  // The table is NOT told the executed player's role (SRS) — the serializer
  // never reveals it publicly. (Fascists' pre-existing knowledge of their own
  // teammates is unchanged: they knew those roles while the player was alive.)
  game.pendingPower = null;
  // passPresidency skips dead players, which also covers a self-execution.
  beginNextRound(game);
  return ok({ executedId: targetId });
}

function acknowledgePolicyPeek(game, actorPlayerId) {
  const guard = requirePendingPower(game, actorPlayerId, 'policy_peek');
  if (guard) return guard;
  // Tiles were already shown privately to the President and are returned
  // unchanged (SRS: no reordering, no discarding) — the deck was never touched.
  game.pendingPower = null;
  beginNextRound(game);
  return ok();
}

// ============================================================================
// Legacy compatibility (planner ruling A6)
// ============================================================================

// The original skeleton had a separate `draw_policies` event. The 3-tile draw
// is now AUTOMATIC on entering 'legislative_president' (see tallyVotes), so
// this event remains only as an idempotent no-op for compatibility; it
// defensively draws only if the President's tiles are somehow missing.
function drawPolicies(game, actorPlayerId) {
  if (game.phase === 'finished') return fail(ERR.GAME_FINISHED, 'game already finished');
  if (game.phase !== 'legislative_president') {
    return fail(ERR.WRONG_PHASE, `can only draw during 'legislative_president' (phase=${game.phase})`);
  }
  if (game.presidentCards.length > 0) return ok({ noOp: true }); // already drawn
  const presidentId = logic.effectivePresidentId(game);
  if (actorPlayerId !== presidentId) return fail(ERR.NOT_YOUR_TURN, 'only the sitting President may draw here');
  const guard = reshuffleGuard(game);
  if (guard) return guard;
  game.presidentCards = game.deck.splice(0, 3);
  return ok({ drawn: true });
}

module.exports = {
  ERR,
  startGame,
  requestRematch,
  nominateChancellor,
  castVote,
  presidentDiscard,
  chancellorDiscard,
  castVetoVote,
  useInvestigate,
  useSpecialElection,
  useExecution,
  acknowledgePolicyPeek,
  drawPolicies,
  // Internals — exported for deterministic tests (and reusable by bot-ai-001):
  _internals: {
    tallyVotes,
    applyChaos,
    recordEnactment,
    beginNextRound,
    passPresidency,
    endGame,
    reshuffleGuard,
  },
};