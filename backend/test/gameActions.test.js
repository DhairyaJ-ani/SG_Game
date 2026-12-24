'use strict';

// ============================================================================
// gameActions.test.js — deterministic state-machine tests.
//
// Games are built as PLAIN objects with hand-assigned roles and hand-stacked
// decks (full control over every tile), so every scenario below is exact —
// no RNG dependence except where a seeded mulberry32 PRNG is installed.
// Run: node --test backend/test/
// ============================================================================

const test = require('node:test');
const assert = require('node:assert');
const logic = require('../gameLogic');
const actions = require('../gameActions');

// --- determinism helpers ------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function withSeededRandom(seed, fn) {
  const orig = Math.random;
  Math.random = mulberry32(seed);
  try {
    return fn();
  } finally {
    Math.random = orig;
  }
}

// --- state builders -------------------------------------------------------------

const FULL_DECK = () => {
  const deck = [];
  for (let i = 0; i < 6; i++) deck.push('liberal');
  for (let i = 0; i < 11; i++) deck.push('fascist');
  return deck;
};

// Build a game with known roles and a hand-stacked deck (deck[0] is the top
// tile). Defaults to the 'nominating' phase with presidentIndex 0; pass
// phase: 'waiting' for games that are about to go through startGame().
function makeGame(opts) {
  const { count, hitler = -1, fascists = [], deck = null, overrides = {}, phase = 'nominating' } = opts;
  const game = logic.newGameFields('t-room');
  game.players = Array.from({ length: count }, (_, i) => ({
    id: `p${i}`,
    username: `P${i}`,
    role: 'liberal',
    isAlive: true,
    hasVoted: false,
    currentVote: null,
    isBot: false,
  }));
  if (hitler >= 0) game.players[hitler].role = 'hitler';
  for (const f of fascists) game.players[f].role = 'fascist';
  game.deck = deck || FULL_DECK();
  game.presidentIndex = 0;
  game.phase = phase;
  game.state = 'playing';
  return Object.assign(game, overrides);
}

// Pre-set the enacted-policy counters CONSISTENTLY with the tile invariant:
// enacted tiles leave the physical piles, so remove the matching tiles from
// the deck (deck+discard+counters must always total 17).
function setEnacted(game, liberal, fascist) {
  game.liberalPolicies = liberal;
  game.fascistPolicies = fascist;
  for (let i = 0; i < liberal; i++) {
    const idx = game.deck.indexOf('liberal');
    assert.ok(idx >= 0, 'setEnacted: deck ran out of liberal tiles');
    game.deck.splice(idx, 1);
  }
  for (let i = 0; i < fascist; i++) {
    const idx = game.deck.indexOf('fascist');
    assert.ok(idx >= 0, 'setEnacted: deck ran out of fascist tiles');
    game.deck.splice(idx, 1);
  }
}

// --- invariant helpers -----------------------------------------------------------

// Tile accounting: every one of the 17 tiles is ALWAYS somewhere —
// deck, discard, in a player's hand (presidentCards/chancellorCards), or
// enacted (counted in liberalPolicies/fascistPolicies). Checked after every
// action in every test below.
function assertTileInvariant(game, label) {
  const total =
    game.deck.length +
    game.discard.length +
    game.presidentCards.length +
    game.chancellorCards.length +
    game.liberalPolicies +
    game.fascistPolicies;
  assert.equal(total, 17, `${label}: tile accounting broken (${total} !== 17)`);
  assert.ok(game.electionTracker >= 0 && game.electionTracker <= 3, `${label}: tracker out of range`);
}

function snapshot(game) {
  return JSON.parse(JSON.stringify(game));
}

// Assert an action rejects cleanly AND leaves the game byte-identical.
function assertRejected(game, fn, expectedCode, label) {
  const before = snapshot(game);
  const res = fn();
  assert.equal(res.ok, false, `${label}: expected rejection`);
  if (expectedCode) assert.equal(res.code, expectedCode, `${label}: wrong code (${res.code})`);
  assert.ok(res.message, `${label}: rejection needs a message`);
  assert.deepEqual(snapshot(game), before, `${label}: state mutated on rejection`);
  return res;
}

// --- flow drivers ------------------------------------------------------------------

function nominate(game, chancellorIdx, actorId) {
  const presidentId = actorId || logic.effectivePresidentId(game);
  const res = actions.nominateChancellor(game, presidentId, { chancellorId: `p${chancellorIdx}` });
  assertTileInvariant(game, 'after nominate');
  return res;
}

// Every living player votes; `jaForAll` decides the outcome in one shot.
// Returns the result of the FINAL vote (which carries the tally outcome).
function voteAll(game, jaForAll) {
  let last = null;
  for (const p of game.players) {
    if (!p.isAlive) continue;
    last = actions.castVote(game, p.id, { vote: jaForAll ? 'ja' : 'nein' });
    assertTileInvariant(game, 'after vote');
    if (game.phase !== 'voting') break; // tally fired (may have ended the game)
  }
  return last;
}

// President discards card `idx` of their 3; returns the result.
function presidentDiscard(game, idx) {
  const presidentId = logic.effectivePresidentId(game);
  const res = actions.presidentDiscard(game, presidentId, { cardIndex: idx });
  assertTileInvariant(game, 'after presidentDiscard');
  return res;
}

// Elected Chancellor discards (enacts the other tile) at `idx` of their 2.
function chancellorDiscard(game, idx) {
  const res = actions.chancellorDiscard(game, game.chancellorId, { cardIndex: idx });
  assertTileInvariant(game, 'after chancellorDiscard');
  return res;
}

// Run one complete election round. `topTiles` (optional) restacks the deck's
// top 3 so the legislative outcome is deterministic. `jaForAll` decides the
// vote. Returns the final result object.
function runRound(game, { chancellorIdx, jaForAll = true, topTiles = null, discardIdx = 0, enactIdx = 0 }) {
  if (topTiles) {
    assert.equal(game.deck.length + game.discard.length + game.presidentCards.length + game.chancellorCards.length + game.liberalPolicies + game.fascistPolicies, 17);
    game.deck = topTiles.concat(game.deck.slice(topTiles.length));
  }
  assert.equal(nominate(game, chancellorIdx).ok, true, 'nomination accepted');
  const voteRes = voteAll(game, jaForAll);
  assert.ok(voteRes.ok || voteRes.gameOver, `vote tally ok (${JSON.stringify(voteRes)})`);
  if (game.phase === 'legislative_president') {
    assert.equal(presidentDiscard(game, discardIdx).ok, true, 'president discard ok');
    const chRes = chancellorDiscard(game, enactIdx);
    assert.ok(chRes.ok || chRes.gameOver, `chancellor enact ok (${JSON.stringify(chRes)})`);
    return chRes;
  }
  return voteRes;
}

// ============================================================================
// start_game gating + setup
// ============================================================================

test('startGame: rejects <5 or >10 players, non-members, and double starts', () => {
  // 4 players — too few.
  let game = makeGame({ count: 4 });
  assertRejected(game, () => actions.startGame(game, 'p0'), actions.ERR.WRONG_PHASE, '4p start');

  // 11 players — too many (join gate also caps at 10, but the action must
  // defend itself).
  game = makeGame({ count: 11 });
  assertRejected(game, () => actions.startGame(game, 'p0'), actions.ERR.WRONG_PHASE, '11p start');

  // Player not in the game.
  game = makeGame({ count: 5 });
  assertRejected(game, () => actions.startGame(game, 'ghost'), actions.ERR.NOT_IN_GAME, 'stranger starts');

  // Valid 5p start (seeded: deterministic roles + first president).
  const started = withSeededRandom(42, () => {
    const g = makeGame({ count: 5, phase: 'waiting' });
    const res = actions.startGame(g, 'p2');
    assertTileInvariant(g, 'after startGame');
    return { res, g };
  });
  assert.equal(started.res.ok, true);
  assert.equal(started.g.phase, 'nominating');
  assert.equal(started.g.state, 'playing');
  assert.ok(started.g.presidentIndex >= 0 && started.g.presidentIndex < 5);
  assert.equal(started.g.players.filter((p) => p.role === 'hitler').length, 1);
  assert.equal(started.g.players.filter((p) => p.role === 'fascist').length, 1, '5p = 1 fascist + hitler');
  assert.equal(started.g.deck.length, 17);

  // Double start rejected.
  assertRejected(started.g, () => actions.startGame(started.g, 'p2'), actions.ERR.WRONG_PHASE, 'double start');
});

test('startGame: role distribution matches the SRS table for 5-10 players', () => {
  const expectedFascists = { 5: 1, 6: 1, 7: 2, 8: 2, 9: 3, 10: 3 };
  for (let count = 5; count <= 10; count++) {
    for (let seed = 1; seed <= 5; seed++) {
      const g = withSeededRandom(seed * 31 + count, () => {
        const game = makeGame({ count, phase: 'waiting' });
        const res = actions.startGame(game, 'p0');
        assert.equal(res.ok, true);
        return game;
      });
      assert.equal(g.players.filter((p) => p.role === 'hitler').length, 1, `${count}p seed ${seed}`);
      assert.equal(g.players.filter((p) => p.role === 'fascist').length, expectedFascists[count], `${count}p seed ${seed}`);
    }
  }
});

// ============================================================================
// Nomination + term limits
// ============================================================================

test('nomination: president-only, alive+in-game targets, term limits at 7 seats', () => {
  const game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });

  // Non-president cannot nominate.
  assertRejected(game, () => actions.nominateChancellor(game, 'p3', { chancellorId: 'p2' }), actions.ERR.NOT_YOUR_TURN, 'non-president nominates');
  // Dead/unknown/missing targets.
  game.players[5].isAlive = false;
  assertRejected(game, () => nominate(game, 5), actions.ERR.NOT_ALIVE, 'dead target');
  game.players[5].isAlive = true;
  assertRejected(game, () => actions.nominateChancellor(game, 'p0', { chancellorId: 'ghost' }), actions.ERR.NOT_IN_GAME, 'unknown target');
  assertRejected(game, () => actions.nominateChancellor(game, 'p0', {}), actions.ERR.INVALID_PAYLOAD, 'missing chancellorId');
  assertRejected(game, () => actions.nominateChancellor(game, 'p0', { chancellorId: 42 }), actions.ERR.INVALID_PAYLOAD, 'non-string chancellorId');
  // Self-nomination is FORBIDDEN (review ruling 2026-12-23): the sitting
  // President may not nominate themself as Chancellor, at any player count.
  assertRejected(game, () => actions.nominateChancellor(game, 'p0', { chancellorId: 'p0' }), actions.ERR.NOT_ELIGIBLE, 'president nominates themself');

  // Round 1 succeeds: p0 (President) elects p1 as Chancellor.
  assert.equal(nominate(game, 1).ok, true);
  assert.equal(voteAll(game, true).ok, true);
  assert.equal(game.phase, 'legislative_president', 'government elected');
  assert.equal(game.chancellorId, 'p1');
  assert.equal(game.lastElectedPresidentId, 'p0', 'term limits track the last ELECTED pair');
  assert.equal(game.lastElectedChancellorId, 'p1');

  // Fresh election: finish the legislative session first (enact a liberal).
  game.deck = ['liberal', 'liberal', 'liberal'].concat(game.deck.slice(3));
  assert.equal(presidentDiscard(game, 0).ok, true);
  assert.equal(chancellorDiscard(game, 0).ok, true);
  assert.equal(game.liberalPolicies, 1);
  assert.equal(game.phase, 'nominating', 'round concluded -> next nomination');
  assert.equal(logic.effectivePresidentId(game), 'p1', 'placard moved on');

  // Now p1 is President. Term limits: p0 (last elected President) and p1
  // (last elected Chancellor... p1 IS the president now; lastElected pair is
  // still p0/p1 from round 1) — at 7 seats BOTH are ineligible.
  assertRejected(game, () => nominate(game, 0), actions.ERR.NOT_ELIGIBLE, 'last elected President limited');
  assertRejected(game, () => nominate(game, 1), actions.ERR.NOT_ELIGIBLE, 'sitting/last elected Chancellor limited');
  assert.equal(nominate(game, 2).ok, true, 'an eligible player can be nominated');
});

test('term limits: the 5-alive special case lifts ONLY the President limit', () => {
  // 7 seats, 2 executed -> exactly 5 alive.
  const game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  game.players[5].isAlive = false;
  game.players[6].isAlive = false;
  game.lastElectedPresidentId = 'p4';
  game.lastElectedChancellorId = 'p3';
  assert.equal(logic.livingCount(game), 5);

  // At exactly 5 alive: the last elected PRESIDENT may be renominated...
  assert.equal(nominate(game, 4).ok, true, '5-alive: last elected President eligible');
  // ...but the last elected Chancellor may NOT.
  const game2 = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  game2.players[5].isAlive = false;
  game2.players[6].isAlive = false;
  game2.lastElectedPresidentId = 'p4';
  game2.lastElectedChancellorId = 'p3';
  assertRejected(game2, () => nominate(game2, 3), actions.ERR.NOT_ELIGIBLE, '5-alive: last elected Chancellor still limited');

  // 6 alive: BOTH limits apply (the special case needs <=5 alive).
  const game3 = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  game3.players[6].isAlive = false;
  game3.lastElectedPresidentId = 'p4';
  game3.lastElectedChancellorId = 'p3';
  assertRejected(game3, () => nominate(game3, 4), actions.ERR.NOT_ELIGIBLE, '6-alive: President limit applies');
  assertRejected(game3, () => nominate(game3, 3), actions.ERR.NOT_ELIGIBLE, '6-alive: Chancellor limit applies');
});

test('regression (dead-end ruling 2026-12-23): the 3-alive/3-distinct-parties state is nominatable, not stuck', () => {
  // The exact stuck state the seeded fuzz hit in ~8% of 5p games (first:
  // seed 43): 3 alive, sitting President + last ELECTED President + last
  // ELECTED Chancellor all DIFFERENT. Under "exactly 5 alive" every living
  // player was ineligible and the game could never advance. The <=5-alive
  // extension makes the last elected President nominatable again, so the
  // eligible pool is provably never empty.
  const game = makeGame({ count: 5 });
  game.players[3].isAlive = false;
  game.players[4].isAlive = false;
  game.lastElectedPresidentId = 'p1';
  game.lastElectedChancellorId = 'p2';
  assert.equal(logic.livingCount(game), 3);
  assertRejected(game, () => nominate(game, 0), actions.ERR.NOT_ELIGIBLE, 'sitting President still self-barred');
  assertRejected(game, () => nominate(game, 2), actions.ERR.NOT_ELIGIBLE, 'last elected Chancellor still limited');
  assert.equal(nominate(game, 1).ok, true, 'last elected President is eligible at <=5 alive (dead-end closed)');
  assertTileInvariant(game, 'after dead-end regression nominate');
});

// ============================================================================
// Voting
// ============================================================================

test('voting: majority thresholds and failed-election handling', () => {
  // 5 players: 3 ja passes, 2 ja fails.
  let game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  assert.equal(nominate(game, 1).ok, true);
  let res = voteAll(game, true);
  assert.equal(res.ok, true);
  assert.equal(res.electionPassed, true, '5p: 5-0 ja passes');
  assert.equal(res.needed, 3, '5p needs strictly more than half = 3');

  game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  assert.equal(nominate(game, 1).ok, true);
  // Mixed: p0,p1,p2 ja; p3,p4 nein -> 3-2 passes at 5 seats.
  for (const [i, v] of [[0, 'ja'], [1, 'ja'], [2, 'ja'], [3, 'nein'], [4, 'nein']]) {
    res = actions.castVote(game, `p${i}`, { vote: v });
  }
  assert.equal(res.electionPassed, true, '3-2 passes at 5 seats');

  // 2 ja / 3 nein FAILS: tracker +1, placard moves on, back to nominating.
  game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  assert.equal(nominate(game, 1).ok, true);
  for (const [i, v] of [[0, 'ja'], [1, 'ja'], [2, 'nein'], [3, 'nein'], [4, 'nein']]) {
    res = actions.castVote(game, `p${i}`, { vote: v });
  }
  assert.equal(res.electionPassed, false, '2-3 fails at 5 seats');
  assert.equal(game.electionTracker, 1);
  assert.equal(game.phase, 'nominating');
  assert.equal(game.presidentCandidateId, null, 'candidate cleared');
  assert.equal(game.chancellorId, null);
  assert.equal(logic.effectivePresidentId(game), 'p1', 'placard moved to next living player');
  assert.equal(game.lastElectedPresidentId, null, 'failed election sets no term limits');

  // 7 players: 4 needed (3 ja fails, 4 ja passes).
  game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  assert.equal(nominate(game, 2).ok, true);
  for (const i of [0, 1, 2]) actions.castVote(game, `p${i}`, { vote: 'ja' });
  for (const i of [3, 4, 5, 6]) res = actions.castVote(game, `p${i}`, { vote: 'nein' });
  assert.equal(res.electionPassed, false, '3-4 fails at 7 seats');

  game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  assert.equal(nominate(game, 2).ok, true);
  for (const i of [0, 1, 2, 3]) actions.castVote(game, `p${i}`, { vote: 'ja' });
  for (const i of [4, 5, 6]) res = actions.castVote(game, `p${i}`, { vote: 'nein' });
  assert.equal(res.electionPassed, true, '4-3 passes at 7 seats');

  // Executed players do NOT vote and do NOT count toward the threshold.
  game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  game.players[4].isAlive = false;
  game.players[5].isAlive = false;
  game.players[6].isAlive = false; // 4 alive -> 3 needed
  assert.equal(nominate(game, 1).ok, true);
  // Dead player cannot vote.
  assertRejected(game, () => actions.castVote(game, 'p5', { vote: 'ja' }), actions.ERR.NOT_ALIVE, 'dead voter');
  for (const i of [0, 1, 2]) actions.castVote(game, `p${i}`, { vote: 'ja' });
  // The tally only fires once EVERY living player has voted — p3's Nein is in.
  res = actions.castVote(game, 'p3', { vote: 'nein' });
  assert.equal(res.electionPassed, true, '3-1 passes among 4 alive (3 needed)');
});

test('rejected nomination: full explicit cycle — fail -> tracker +1 -> presidency skips to next LIVING player -> fresh nomination succeeds', () => {
  // The fragmentary fail-path assertions above (all players ALIVE, or only
  // electionPassed checked) never exercise the WHOLE rejected-nomination
  // chain in one place. This pins it end to end, including the dead-seat
  // skip in passPresidency/nextLivingIndex on the FAILURE path.
  // 7 seats; kill the two seats immediately right of the sitting President
  // so the failure-path rotation MUST skip past them.
  const game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  game.players[1].isAlive = false; // right of p0 (the President)
  game.players[2].isAlive = false;
  assert.equal(logic.livingCount(game), 5, '5 alive -> 3 ja needed');

  // Round 1: p0 (President) nominates p3; every living player votes NEIN.
  assert.equal(game.electionTracker, 0);
  assert.equal(nominate(game, 3).ok, true);
  const res = voteAll(game, false); // 0-5 among the 5 living -> fails
  assert.equal(res.ok, true);
  assert.equal(res.electionPassed, false, '0-5 fails (3 needed)');
  assert.equal(res.jaCount, 0);
  assert.equal(res.needed, 3);

  // Tracker +1 (below Chaos), round cleaned up, NO term limits from a failed
  // election (term limits track the last ELECTED pair — there was none).
  assert.equal(game.electionTracker, 1, 'failed election: tracker +1');
  assert.equal(game.phase, 'nominating', 'back to nominating');
  assert.equal(game.presidentCandidateId, null, 'candidate cleared');
  assert.equal(game.chancellorId, null, 'chancellor cleared');
  assert.equal(game.lastElectedPresidentId, null, 'failed election sets no term limits (President)');
  assert.equal(game.lastElectedChancellorId, null, 'failed election sets no term limits (Chancellor)');

  // The placard SKIPPED the two dead seats (p1, p2) and landed on p3 —
  // the next LIVING player in seating order after the failed President.
  assert.equal(game.presidentIndex, 3, 'dead seats skipped on the failure path');
  assert.equal(logic.effectivePresidentId(game), 'p3', 'placard moved to the next living player');

  // The new President can nominate straight away and the rejected-nomination
  // cycle recovers cleanly. NOTE: the failed round's ballot flags SURVIVE the
  // round transition (pinned by the 'fresh ballot per election' test below —
  // they are only reset by a NEW nomination), so the fresh-ballot check
  // belongs AFTER the new nomination, not before it.
  const newPresidentId = logic.effectivePresidentId(game);
  assert.equal(nominate(game, 4, newPresidentId).ok, true, 'fresh nomination by the new President accepted');
  assert.equal(game.phase, 'voting');
  assert.equal(
    game.players.every((p) => p.hasVoted === false && p.currentVote === null),
    true,
    'fresh secret ballot for the new election (stale flags reset by the nomination)',
  );
  assertTileInvariant(game, 'after rejected-nomination cycle');
});

test('voting: fresh ballot per election; vote error suite', () => {
  const game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  assert.equal(nominate(game, 1).ok, true);
  // One vote in.
  let res = actions.castVote(game, 'p0', { vote: 'ja' });
  assert.equal(res.ok, true);
  assert.equal(game.players[0].hasVoted, true);
  // Double vote rejected, state unchanged.
  assertRejected(game, () => actions.castVote(game, 'p0', { vote: 'nein' }), actions.ERR.ALREADY_VOTED, 'double vote');
  // Bad vote value.
  assertRejected(game, () => actions.castVote(game, 'p1', { vote: 'maybe' }), actions.ERR.INVALID_PAYLOAD, 'bad vote value');
  assertRejected(game, () => actions.castVote(game, 'p1', {}), actions.ERR.INVALID_PAYLOAD, 'missing vote');
  // Stranger.
  assertRejected(game, () => actions.castVote(game, 'ghost', { vote: 'ja' }), actions.ERR.NOT_IN_GAME, 'stranger votes');
  // Nomination resets all ballot flags.
  for (const i of [1, 2, 3, 4]) actions.castVote(game, `p${i}`, { vote: 'nein' });
  // 1 ja vs 4 nein -> failed election, back to nominating.
  assert.equal(game.phase, 'nominating');
  assert.equal(game.players.every((p) => !p.hasVoted || p.currentVote !== null), true);
  // Voting outside the voting phase (checked HERE, while still nominating —
  // ballot flags survive the round transition and are only reset by a
  // new nomination).
  assertRejected(game, () => actions.castVote(game, 'p0', { vote: 'ja' }), actions.ERR.WRONG_PHASE, 'vote outside voting');
  const pres = logic.effectivePresidentId(game);
  assert.equal(nominate(game, 2, pres).ok, true);
  assert.equal(game.players.every((p) => p.hasVoted === false && p.currentVote === null), true, 'fresh secret ballot');
});

// ============================================================================
// Win conditions
// ============================================================================

test('win condition 2: Hitler elected Chancellor with 3+ Fascists enacted -> Fascists win immediately', () => {
  const game = makeGame({ count: 7, hitler: 3, fascists: [0, 1] });
  setEnacted(game, 0, 3); // 3 Fascists ALREADY enacted before this vote
  assert.equal(nominate(game, 3).ok, true);
  const res = voteAll(game, true);
  assert.equal(res.ok, true);
  assert.equal(res.gameOver, true);
  assert.equal(res.winner, 'fascist');
  assert.equal(res.winCondition, 'hitler_chancellor');
  assert.equal(game.phase, 'finished');
  assert.equal(game.state, 'finished');
  assert.equal(game.winner, 'fascist');
  assert.equal(game.winCondition, 'hitler_chancellor');
  // No legislative session happened — the remaining deck is untouched
  // (14 = 17 tiles - 3 pre-enacted).
  assert.equal(game.deck.length, 14);
  assert.equal(game.presidentCards.length, 0);
  assertTileInvariant(game, 'after hitler_chancellor win');

  // With only 2 Fascists enacted, NO win (the trigger needs 3+ BEFORE the vote).
  const game2 = makeGame({ count: 7, hitler: 3, fascists: [0, 1] });
  setEnacted(game2, 0, 2);
  assert.equal(nominate(game2, 3).ok, true);
  const res2 = voteAll(game2, true);
  assert.equal(res2.gameOver, undefined);
  assert.equal(game2.phase, 'legislative_president');
});

test('win condition 1: executing Hitler -> Liberals win immediately', () => {
  const game = makeGame({ count: 7, hitler: 3, fascists: [0, 1] });
  game.phase = 'executive_action';
  game.pendingPower = 'execution';
  const res = actions.useExecution(game, 'p0', { targetId: 'p3' }); // p3 = Hitler
  assert.equal(res.ok, true);
  assert.equal(res.gameOver, true);
  assert.equal(res.winner, 'liberal');
  assert.equal(res.winCondition, 'hitler_executed');
  assert.equal(game.phase, 'finished');
  assert.equal(game.state, 'finished');
  assert.equal(game.pendingPower, null);
  // QA gap (verification-001): the win condition fired but the Hitler branch
  // never cleared isAlive, so the game-over role reveal showed the executed
  // Hitler as "alive". Pin the flag in the FINAL state, both scenarios.
  assert.equal(logic.findPlayer(game, 'p3').isAlive, false, 'executed Hitler must be dead in the final state');
  assert.equal(
    game.players.filter((p) => p.isAlive).length,
    6,
    'exactly one player (Hitler) is dead after the execution',
  );
  assertTileInvariant(game, 'after hitler_executed win');

  // Self-executing Hitler also wins for the Liberals — Hitler must be the
  // sitting President (index 0) to execute themself.
  const game2 = makeGame({ count: 7, hitler: 0, fascists: [3, 4] });
  game2.phase = 'executive_action';
  game2.pendingPower = 'execution';
  const res2 = actions.useExecution(game2, 'p0', { targetId: 'p0' });
  assert.equal(res2.ok, true);
  assert.equal(res2.winCondition, 'hitler_executed');
  assert.equal(game2.phase, 'finished');
  assert.equal(logic.findPlayer(game2, 'p0').isAlive, false, 'self-executed Hitler must be dead in the final state');
});

test('win conditions 3/4: 5 Liberal / 6 Fascist policies enacted', () => {
  // 5 Liberal: 4 enacted, enact a 5th -> Liberal victory.
  let game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  setEnacted(game, 4, 0);
  game.deck = ['liberal', 'liberal', 'liberal'].concat(game.deck.slice(3));
  assert.equal(nominate(game, 1).ok, true);
  assert.equal(voteAll(game, true).ok, true);
  assert.equal(presidentDiscard(game, 0).ok, true);
  let res = chancellorDiscard(game, 0);
  assert.equal(res.ok, true);
  assert.equal(res.gameOver, true);
  assert.equal(res.winCondition, 'liberal_policies');
  assert.equal(game.winner, 'liberal');
  assert.equal(game.phase, 'finished');
  assert.equal(game.liberalPolicies, 5);
  assertTileInvariant(game, 'after 5L win');

  // 6 Fascist: 5 enacted, enact a 6th -> Fascist victory. (No execution power
  // fires because the policy victory is checked FIRST.)
  game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  setEnacted(game, 0, 5);
  game.deck = ['fascist', 'fascist', 'fascist'].concat(game.deck.slice(3));
  assert.equal(nominate(game, 2).ok, true);
  assert.equal(voteAll(game, true).ok, true);
  assert.equal(presidentDiscard(game, 0).ok, true);
  res = chancellorDiscard(game, 0);
  assert.equal(res.ok, true);
  assert.equal(res.gameOver, true);
  assert.equal(res.winCondition, 'fascist_policies');
  assert.equal(game.winner, 'fascist');
  assert.equal(game.phase, 'finished');
  assert.equal(game.pendingPower, null, 'game ends before any power is pending');
  assertTileInvariant(game, 'after 6F win');

  // No premature victory at 4L / 5F.
  game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  setEnacted(game, 4, 5);
  assert.equal(logic.checkPolicyVictory(game), null);
});

// ============================================================================
// Chaos (Election Tracker 3)
// ============================================================================

test('chaos: enacts top tile, resets tracker AND term limits, ignores powers, passes presidency', () => {
  // 9p game: the 2nd Fascist policy WOULD grant Investigate — Chaos must
  // ignore that power.
  const game = makeGame({ count: 9, hitler: 8, fascists: [0, 1] });
  setEnacted(game, 0, 1); // next Fascist enactment = 2nd -> would grant investigate
  game.electionTracker = 2; // one more failed election triggers Chaos
  game.lastElectedPresidentId = 'p3';
  game.lastElectedChancellorId = 'p4';
  game.deck = ['fascist'].concat(game.deck.slice(1)); // top tile is Fascist

  const presidentBefore = logic.effectivePresidentId(game);
  assert.equal(nominate(game, 5).ok, true);
  const res = voteAll(game, false); // unanimous nein -> tracker 3 -> Chaos
  assert.equal(res.ok, true);
  assert.equal(res.chaos, true);
  assert.equal(res.enacted, 'fascist', 'top tile enacted automatically');
  assert.equal(game.fascistPolicies, 2, 'chaos enactment counts toward the track');
  assert.equal(game.electionTracker, 0, 'tracker reset');
  assert.equal(game.pendingPower, null, 'powers from a Chaos enactment are IGNORED');
  assert.equal(game.lastElectedPresidentId, null, 'chaos forgets term limits (President)');
  assert.equal(game.lastElectedChancellorId, null, 'chaos forgets term limits (Chancellor)');
  assert.equal(game.phase, 'nominating');
  assert.notEqual(logic.effectivePresidentId(game), presidentBefore, 'placard moved on');
  // Term limits really are gone: the formerly-limited pair can be nominated.
  assert.equal(nominate(game, 3).ok, true, 'formerly term-limited player is eligible again');
  assertTileInvariant(game, 'after chaos');
});

test('chaos can itself trigger a policy victory', () => {
  // 5L via Chaos.
  let game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  setEnacted(game, 4, 0);
  game.electionTracker = 2;
  game.deck = ['liberal'].concat(game.deck.slice(1));
  assert.equal(nominate(game, 1).ok, true);
  let res = voteAll(game, false);
  assert.equal(res.chaos, true);
  assert.equal(res.gameOver, true);
  assert.equal(res.winCondition, 'liberal_policies');
  assert.equal(game.phase, 'finished');

  // 6F via Chaos.
  game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  setEnacted(game, 0, 5);
  game.electionTracker = 2;
  game.deck = ['fascist'].concat(game.deck.slice(1));
  assert.equal(nominate(game, 2).ok, true);
  res = voteAll(game, false);
  assert.equal(res.chaos, true);
  assert.equal(res.gameOver, true);
  assert.equal(res.winCondition, 'fascist_policies');
});

test('chaos unlocks the veto when it enacts the 5th Fascist policy', () => {
  const game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  setEnacted(game, 0, 4); // 5th Fascist via Chaos -> veto unlocks "for ANY reason"
  game.electionTracker = 2;
  game.deck = ['fascist'].concat(game.deck.slice(1));
  assert.equal(nominate(game, 2).ok, true);
  const res = voteAll(game, false);
  assert.equal(res.chaos, true);
  assert.equal(game.vetoUnlocked, true, '5th Fascist enacted via Chaos unlocks veto');
});

// ============================================================================
// Veto
// ============================================================================

function setupVetoSession(game) {
  // Elect a government (p0 President, p1 Chancellor) and reach the
  // Chancellor's step with the deck stacked all-liberal for predictability.
  game.vetoUnlocked = true;
  game.deck = ['liberal', 'liberal', 'liberal'].concat(game.deck.slice(3));
  assert.equal(nominate(game, 1).ok, true);
  assert.equal(voteAll(game, true).ok, true);
  assert.equal(presidentDiscard(game, 0).ok, true);
  assert.equal(game.phase, 'legislative_chancellor');
}

test('veto: locked before the 5th Fascist policy; both-accept vetoes the government', () => {
  // Locked: VETO_LOCKED + state unchanged.
  let game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  setupVetoSession(game);
  game.vetoUnlocked = false;
  assertRejected(game, () => actions.castVetoVote(game, 'p0', { accept: true }), actions.ERR.VETO_LOCKED, 'veto locked');

  // Unlocked: President accepts -> pending; Chancellor accepts -> veto passes.
  game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  setupVetoSession(game);
  const policiesBefore = game.liberalPolicies + game.fascistPolicies;
  const discardBefore = game.discard.length;

  let res = actions.castVetoVote(game, 'p0', { accept: true });
  assert.equal(res.ok, true);
  assert.equal(res.vetoPending, true, 'one decision in -> waiting');
  // A veto STRICTLY requires two distinct actors (self-nomination is banned,
  // so President p0 and Chancellor p1 are necessarily different players):
  // the President's vote alone only pends the window, and the same actor
  // cannot fill the other seat. A stranger cannot vote at all.
  assertRejected(game, () => actions.castVetoVote(game, 'p0', { accept: false }), actions.ERR.VETO_ALREADY_VOTED, 'president double veto vote');
  assertRejected(game, () => actions.castVetoVote(game, 'p5', { accept: true }), actions.ERR.NOT_YOUR_TURN, 'stranger veto vote');

  res = actions.castVetoVote(game, 'p1', { accept: true });
  assert.equal(res.ok, true);
  assert.equal(res.vetoPassed, true);

  // A1 ruling: veto = inactive government -> tracker +1, NO policy enacted,
  // all 3 tiles discarded, presidency passes.
  assert.equal(game.electionTracker, 1, 'veto counts as an inactive government');
  assert.equal(game.liberalPolicies + game.fascistPolicies, policiesBefore, 'no policy enacted on veto');
  assert.equal(game.discard.length, discardBefore + 2, 'chancellor\'s 2 tiles discarded (president\'s already were)');
  assert.equal(game.chancellorCards.length, 0);
  assert.equal(game.presidentCards.length, 0);
  assert.equal(game.phase, 'nominating');
  assert.equal(logic.effectivePresidentId(game), 'p1', 'placard passed on');
  assert.equal(game.presidentVetoVote, null, 'veto votes cleared after resolution');
  assert.equal(game.chancellorVetoVote, null);
  assertTileInvariant(game, 'after veto pass');
});

test('veto: either reject -> normal enactment proceeds; re-voting is blocked', () => {
  // Chancellor rejects.
  let game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  setupVetoSession(game);
  let res = actions.castVetoVote(game, 'p0', { accept: true });
  assert.equal(res.vetoPending, true);
  res = actions.castVetoVote(game, 'p1', { accept: false });
  assert.equal(res.ok, true);
  assert.equal(res.vetoFailed, true);
  assert.equal(game.phase, 'legislative_chancellor', 'still in the Chancellor step');
  assert.equal(game.chancellorCards.length, 2, 'chancellor still holds the 2 tiles');

  // The failed veto is tombstoned: no re-voting their way into a veto.
  assertRejected(game, () => actions.castVetoVote(game, 'p0', { accept: true }), actions.ERR.VETO_FAILED, 're-vote after rejection (president)');
  assertRejected(game, () => actions.castVetoVote(game, 'p1', { accept: true }), actions.ERR.VETO_FAILED, 're-vote after rejection (chancellor)');

  // Normal enactment proceeds.
  res = chancellorDiscard(game, 0);
  assert.equal(res.ok, true);
  assert.equal(res.enacted, 'liberal');
  assert.equal(game.liberalPolicies, 1);
  assert.equal(game.phase, 'nominating');
  assertTileInvariant(game, 'after rejected veto + enactment');

  // President rejects first -> same behaviour.
  game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  setupVetoSession(game);
  res = actions.castVetoVote(game, 'p0', { accept: false });
  assert.equal(res.vetoFailed, true);
  assertRejected(game, () => actions.castVetoVote(game, 'p1', { accept: true }), actions.ERR.VETO_FAILED, 'chancellor votes after president rejected');
  assert.equal(chancellorDiscard(game, 0).ok, true);

  // Veto window errors outside the Chancellor step / bad payloads.
  game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  game.vetoUnlocked = true;
  assertRejected(game, () => actions.castVetoVote(game, 'p0', { accept: true }), actions.ERR.WRONG_PHASE, 'veto outside chancellor step');
  setupVetoSession(game);
  assertRejected(game, () => actions.castVetoVote(game, 'p0', { accept: 'yes' }), actions.ERR.INVALID_PAYLOAD, 'non-boolean accept');
});

// ============================================================================
// Executive powers — every cell of the power table, exercised through actions
// ============================================================================

// Drive the game to an executive_action state with `power` pending by enacting
// a Fascist policy that is the `nthFascist` one for this seat count.
function reachPower(game, power) {
  // Stack the deck so the enacted tile is Fascist, and set the enacted-Fascist
  // counter one below whatever grants `power` at this seat count.
  const group = logic.powerGroupForPlayerCount(game.players.length);
  let nth = null;
  for (let n = 1; n <= 5; n++) {
    if (logic.powerForEnactment(game.players.length, n) === power) { nth = n; break; }
  }
  assert.ok(nth, `power ${power} never unlocks at ${game.players.length}p`);
  setEnacted(game, 0, nth - 1); // the nth-1 earlier Fascists are off the piles
  game.deck = ['fascist', 'liberal', 'liberal'].concat(game.deck.slice(3));
  assert.equal(nominate(game, (game.presidentIndex + 1) % game.players.length).ok, true);
  assert.equal(voteAll(game, true).ok, true);
  assert.equal(presidentDiscard(game, 1).ok, true); // discard a liberal
  // chancellorDiscard(idx) DISCARDS the tile at idx and ENACTS the other one:
  // hold [fascist, liberal] -> discard index 1 enacts the Fascist.
  const res = chancellorDiscard(game, 1);
  assert.equal(res.ok, true);
  assert.equal(game.phase, 'executive_action');
  assert.equal(game.pendingPower, power, group);
  assertTileInvariant(game, `after reaching ${power}`);
  return res;
}

test('power table via actions: every unlockable cell grants the right power', () => {
  for (const count of [5, 6, 7, 8, 9, 10]) {
    for (let n = 1; n <= 5; n++) {
      const power = logic.powerForEnactment(count, n);
      if (!power) continue; // cell grants nothing — covered by gameLogic tests
      // Valid role layout: Hitler + the correct number of Fascists.
      const game = makeGame({ count });
      const nFascists = count <= 6 ? 1 : count <= 8 ? 2 : 3;
      game.players.forEach((pl) => { pl.role = 'liberal'; });
      game.players[count - 1].role = 'hitler';
      for (let f = 0; f < nFascists; f++) game.players[f].role = 'fascist';

      const res = reachPower(game, power);
      assert.ok(res.ok, `${count}p with ${n} Fascists enacted must grant ${power}`);
      // The power stays PENDING (phase 'executive_action') until the President
      // resolves it — reachPower already asserted pendingPower === power; here
      // we just confirm the enact result carried it without auto-resolving.
      assert.equal(game.pendingPower, power, 'power pending until the President acts');
      if (power === 'policy_peek') {
        // Peek delivers the top 3 tiles privately in the action result.
        assert.ok(res.powerResult, 'peek result present');
        assert.equal(res.powerResult.recipient, 'president');
        assert.deepEqual(res.powerResult.cards, game.deck.slice(0, 3));
        // Acknowledging leaves the deck UNTOUCHED (no reorder, no removal).
        const deckBefore = game.deck.slice();
        const ack = actions.acknowledgePolicyPeek(game, logic.effectivePresidentId(game));
        assert.equal(ack.ok, true);
        assert.deepEqual(game.deck, deckBefore, 'peek must not alter the deck');
        assert.equal(game.phase, 'nominating');
      }
    }
  }
});

test('investigate: party membership only, Hitler reported as Fascist, single-use per player', () => {
  const game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  reachPower(game, 'investigate');
  const presidentId = logic.effectivePresidentId(game);

  // Investigate a Fascist.
  let res = actions.useInvestigate(game, presidentId, { targetId: 'p1' });
  assert.equal(res.ok, true);
  assert.equal(res.powerResult.power, 'investigate');
  assert.equal(res.powerResult.party, 'fascist');
  assert.equal(res.powerResult.recipient, 'actor', 'result goes to the investigating President');
  assert.equal(game.pendingPower, null);
  assert.equal(game.phase, 'nominating');
  assert.deepEqual(game.investigatedPlayerIds, ['p1']);

  // Powers are single-use and Investigate unlocks AT MOST ONCE per game (the
  // Fascist track is monotonic), so the scenarios below re-arm the
  // pending-power state by hand — exactly the state a re-unlock produces.
  // NB: each resolved investigation passes the presidency on, so arm() also
  // returns WHO the sitting President is now.
  const arm = () => { game.phase = 'executive_action'; game.pendingPower = 'investigate'; return logic.effectivePresidentId(game); };
  const disarm = () => { game.phase = 'nominating'; game.pendingPower = null; };

  // Re-investigate p1 -> rejected (state unchanged).
  let actor = arm();
  assertRejected(game, () => actions.useInvestigate(game, actor, { targetId: 'p1' }), actions.ERR.ALREADY_INVESTIGATED, 're-investigate');
  disarm();

  // Investigate Hitler -> reported as 'fascist' (party only, never Hitler).
  actor = arm();
  res = actions.useInvestigate(game, actor, { targetId: 'p6' });
  assert.equal(res.ok, true);
  assert.equal(res.powerResult.party, 'fascist', 'Hitler is reported as party Fascist');
  disarm();

  // Investigate a Liberal.
  actor = arm();
  res = actions.useInvestigate(game, actor, { targetId: 'p2' });
  assert.equal(res.ok, true);
  assert.equal(res.powerResult.party, 'liberal');
  disarm();

  // Self-investigation is ALLOWED (ruling A4 — SRS excludes self only for Special Election).
  const game2 = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  reachPower(game2, 'investigate');
  res = actions.useInvestigate(game2, presidentId, { targetId: presidentId });
  assert.equal(res.ok, true, 'self-investigation allowed');

  // Errors: dead target, unknown target, wrong power pending, non-president.
  const game3 = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  reachPower(game3, 'investigate');
  const pres3 = logic.effectivePresidentId(game3);
  game3.players[5].isAlive = false;
  assertRejected(game3, () => actions.useInvestigate(game3, pres3, { targetId: 'p5' }), actions.ERR.NOT_ALIVE, 'investigate the dead');
  assertRejected(game3, () => actions.useInvestigate(game3, pres3, { targetId: 'ghost' }), actions.ERR.NOT_IN_GAME, 'investigate a stranger');
  assertRejected(game3, () => actions.useInvestigate(game3, 'p2', { targetId: 'p2' }), actions.ERR.NOT_YOUR_TURN, 'non-president investigates');
  assertRejected(game3, () => actions.useInvestigate(game3, pres3, {}), actions.ERR.INVALID_PAYLOAD, 'missing targetId');
});

test('special election: target becomes President; rotation resumes right-of-CALLER (fail path)', () => {
  const game = makeGame({ count: 9, hitler: 8, fascists: [0, 1] });
  reachPower(game, 'special_election');
  const callerId = logic.effectivePresidentId(game); // p0 (presidentIndex 0)
  assert.equal(callerId, 'p0');

  // Errors first: self is FORBIDDEN (ruling A4), dead/unknown rejected.
  assertRejected(game, () => actions.useSpecialElection(game, 'p0', { targetId: 'p0' }), actions.ERR.INVALID_PAYLOAD, 'special election self');
  game.players[7].isAlive = false;
  assertRejected(game, () => actions.useSpecialElection(game, 'p0', { targetId: 'p7' }), actions.ERR.NOT_ALIVE, 'special election the dead');
  game.players[7].isAlive = true;

  // Call special election on p5.
  let res = actions.useSpecialElection(game, 'p0', { targetId: 'p5' });
  assert.equal(res.ok, true);
  assert.equal(game.presidentIndex, 5, 'target becomes the next President immediately');
  assert.equal(game.specialElectionActive, true);
  assert.equal(game.specialElectionCallerId, 'p0');
  assert.equal(game.pendingPower, null);
  assert.equal(game.phase, 'nominating');

  // Round FAILS -> rotation resumes from the right of the CALLER (p0 -> p1),
  // NOT from the right of the special President (p5 -> p6).
  assert.equal(nominate(game, 6).ok, true);
  res = voteAll(game, false);
  assert.equal(res.ok, true);
  assert.equal(game.specialElectionActive, false, 'special election consumed');
  assert.equal(game.specialElectionCallerId, null);
  assert.equal(logic.effectivePresidentId(game), 'p1', 'resumed right-of-CALLER');
  assertTileInvariant(game, 'after special-election fail');
});

test('special election: resume-from-caller also applies on SUCCESS and on CHAOS (ruling A3)', () => {
  // Success path.
  let game = makeGame({ count: 9, hitler: 8, fascists: [0, 1] });
  reachPower(game, 'special_election');
  assert.equal(actions.useSpecialElection(game, 'p0', { targetId: 'p5' }).ok, true);
  // Special President p5 nominates p6; government succeeds; session enacts a liberal.
  game.deck = ['liberal', 'liberal', 'liberal'].concat(game.deck.slice(3));
  assert.equal(nominate(game, 6).ok, true);
  assert.equal(voteAll(game, true).ok, true);
  assert.equal(presidentDiscard(game, 0).ok, true);
  assert.equal(chancellorDiscard(game, 0).ok, true);
  assert.equal(game.specialElectionActive, false);
  assert.equal(logic.effectivePresidentId(game), 'p1', 'success path resumes right-of-CALLER (p0 -> p1)');

  // Chaos path: special round fails (tracker 1), two more rounds fail
  // (tracker 2, 3 -> Chaos). Resume still went to p1 at the FIRST conclusion.
  game = makeGame({ count: 9, hitler: 8, fascists: [0, 1] });
  reachPower(game, 'special_election');
  assert.equal(actions.useSpecialElection(game, 'p0', { targetId: 'p5' }).ok, true);
  // Round 1 (special President p5) fails -> resume to p1.
  assert.equal(nominate(game, 6).ok, true);
  assert.equal(voteAll(game, false).ok, true);
  assert.equal(logic.effectivePresidentId(game), 'p1', 'chaos-path: resume at first conclusion');
  // Round 2 fails (tracker 1... note tracker was 0 after the enabling election).
  assert.equal(nominate(game, 7).ok, true);
  assert.equal(voteAll(game, false).ok, true);
  // Round 3 fails -> tracker 3 -> Chaos; presidency continues normal rotation.
  // NB: the sitting President here is p2, so the nominee must be SOMEONE ELSE
  // (self-nomination is forbidden — review ruling 2026-12-23).
  game.deck = ['liberal'].concat(game.deck.slice(1));
  assert.equal(nominate(game, 3).ok, true);
  const res = voteAll(game, false);
  assert.equal(res.chaos, true);
  assert.equal(game.phase, 'nominating');
  assert.equal(logic.effectivePresidentId(game), 'p3', 'post-chaos rotation continues from p2 -> p3');
  assertTileInvariant(game, 'after special-election chaos path');
});

test('execution: non-Hitler target dies; presidency skips the dead; self-execution works', () => {
  const game = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  reachPower(game, 'execution');
  let res = actions.useExecution(game, 'p0', { targetId: 'p2' });
  assert.equal(res.ok, true);
  assert.equal(res.executedId, 'p2');
  assert.equal(game.players[2].isAlive, false);
  assert.equal(game.phase, 'nominating');
  assert.equal(game.pendingPower, null);
  assert.equal(logic.effectivePresidentId(game), 'p1', 'placard moves on normally');
  // The executed player's role is NOT revealed by the action result.
  assert.equal(res.role, undefined);
  assertTileInvariant(game, 'after execution');

  // Self-execution: allowed; presidency skips the now-dead President.
  const game2 = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  reachPower(game2, 'execution');
  res = actions.useExecution(game2, 'p0', { targetId: 'p0' });
  assert.equal(res.ok, true);
  assert.equal(game2.players[0].isAlive, false);
  assert.equal(logic.effectivePresidentId(game2), 'p1', 'placard skips the self-executed President');
  assert.equal(game2.phase, 'nominating');

  // Errors.
  const game4 = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  reachPower(game4, 'execution');
  game4.players[5].isAlive = false;
  assertRejected(game4, () => actions.useExecution(game4, 'p0', { targetId: 'p5' }), actions.ERR.NOT_ALIVE, 'execute the dead');
  assertRejected(game4, () => actions.useExecution(game4, 'p0', { targetId: 'ghost' }), actions.ERR.NOT_IN_GAME, 'execute a stranger');
  assertRejected(game4, () => actions.useExecution(game4, 'p2', { targetId: 'p2' }), actions.ERR.NOT_YOUR_TURN, 'non-president executes');
  // Wrong power type.
  const game5 = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  reachPower(game5, 'investigate');
  assertRejected(game5, () => actions.useExecution(game5, 'p0', { targetId: 'p2' }), actions.ERR.NO_PENDING_POWER, 'execution while investigate pending');
  // No power pending at all.
  const game6 = makeGame({ count: 7, hitler: 6, fascists: [0, 1] });
  assertRejected(game6, () => actions.useExecution(game6, 'p0', { targetId: 'p2' }), actions.ERR.WRONG_PHASE, 'power action with nothing pending');
});

test('policy peek: private top-3 delivery, deck untouched, blocks next election until acknowledged', () => {
  const game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  const res = reachPower(game, 'policy_peek');
  assert.ok(res.powerResult);
  assert.equal(res.powerResult.recipient, 'president');
  assert.deepEqual(res.powerResult.cards, game.deck.slice(0, 3), 'peek shows the top 3 tiles');
  assert.equal(game.pendingPower, 'policy_peek');
  // The next election is BLOCKED until the peek is acknowledged.
  assertRejected(game, () => actions.nominateChancellor(game, 'p0', { chancellorId: 'p1' }), actions.ERR.WRONG_PHASE, 'nominate while peek pending');
  // Wrong actor cannot acknowledge.
  assertRejected(game, () => actions.acknowledgePolicyPeek(game, 'p1'), actions.ERR.NOT_YOUR_TURN, 'non-president acknowledges peek');
  // Acknowledge -> round continues, deck byte-identical.
  const deckBefore = game.deck.slice();
  const ack = actions.acknowledgePolicyPeek(game, 'p0');
  assert.equal(ack.ok, true);
  assert.deepEqual(game.deck, deckBefore);
  assert.equal(game.phase, 'nominating');
  assert.equal(game.pendingPower, null);
});

// ============================================================================
// Legislative session mechanics + reshuffle timing
// ============================================================================

test('legislative session: discard/enact plumbing, private hands, face-down discards', () => {
  const game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  game.deck = ['liberal', 'fascist', 'liberal', 'fascist', 'fascist', 'liberal', 'fascist', 'fascist', 'fascist', 'liberal', 'fascist', 'fascist', 'liberal', 'fascist', 'fascist', 'liberal', 'fascist'];
  assert.equal(nominate(game, 1).ok, true);
  assert.equal(voteAll(game, true).ok, true);
  assert.equal(game.phase, 'legislative_president');
  assert.deepEqual(game.presidentCards, ['liberal', 'fascist', 'liberal'], 'President drew the top 3');
  assert.equal(game.deck.length, 14);

  // President discards the middle (fascist) tile face-down.
  assert.equal(presidentDiscard(game, 1).ok, true);
  assert.equal(game.discard[game.discard.length - 1], 'fascist');
  assert.deepEqual(game.chancellorCards, ['liberal', 'liberal']);
  assert.deepEqual(game.presidentCards, []);

  // Chancellor enacts one liberal, discards the other.
  const res = chancellorDiscard(game, 0);
  assert.equal(res.ok, true);
  assert.equal(res.enacted, 'liberal');
  assert.equal(game.liberalPolicies, 1);
  assert.equal(game.discard.length, 2, 'both discarded tiles are face-down in the pile');
  assert.equal(game.phase, 'nominating');
  assertTileInvariant(game, 'after legislative session');
});

test('reshuffle timing: at END of a legislative session and after Chaos, not before', () => {
  // Deck holds exactly 3 tiles (no pre-draw reshuffle); the discard pile is
  // large. After the session's 3-tile draw the deck is empty, so the
  // END-of-session reshuffle must merge everything back.
  const game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  game.liberalPolicies = 2;
  game.fascistPolicies = 5; // 7 enacted -> 10 tiles must live in deck+discard
  game.deck = ['liberal', 'fascist', 'liberal'];
  game.discard = ['fascist', 'fascist', 'liberal', 'fascist', 'fascist', 'liberal', 'fascist'];
  assert.equal(game.deck.length + game.discard.length + 7, 17);

  assert.equal(nominate(game, 1).ok, true);
  assert.equal(voteAll(game, true).ok, true);
  // Draw took the last 3 deck tiles; deck now empty, discard still 7.
  assert.deepEqual(game.presidentCards, ['liberal', 'fascist', 'liberal']);
  assert.equal(game.deck.length, 0);
  assert.equal(presidentDiscard(game, 0).ok, true);
  const res = chancellorDiscard(game, 0); // enacts a liberal -> 3L... no, liberalPolicies 2->3
  assert.equal(res.ok, true);
  assert.equal(game.liberalPolicies, 3);
  // END-of-session reshuffle: deck was 0 < 3, discard had 9 -> all merged.
  assert.equal(game.deck.length, 9);
  assert.equal(game.discard.length, 0);
  assertTileInvariant(game, 'after session-end reshuffle');

  // After Chaos: deck emptied by the Chaos enactment -> reshuffle follows.
  // (deck 1 + discard 16 + 0 enacted = 17 tiles.)
  const game2 = makeGame({ count: 5, hitler: 4, fascists: [0] });
  game2.electionTracker = 2;
  game2.deck = ['fascist'];
  game2.discard = ['liberal', 'liberal', 'liberal', 'liberal', 'liberal', 'liberal', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist'];
  assert.equal(game2.deck.length + game2.discard.length, 17);
  assert.equal(nominate(game2, 1).ok, true);
  const res2 = voteAll(game2, false); // chaos enacts the last deck tile
  assert.equal(res2.chaos, true);
  assert.equal(game2.deck.length, 16, 'post-chaos reshuffle merged the discard pile');
  assert.equal(game2.discard.length, 0);
  assertTileInvariant(game2, 'after chaos reshuffle');
});

test('reshuffle preserves tile composition exactly', () => {
  const game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  game.deck = ['liberal', 'fascist'];
  game.discard = ['liberal', 'liberal', 'liberal', 'liberal', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist'];
  logic.reshuffleIfNeeded(game);
  assert.equal(game.deck.length, 13);
  assert.equal(game.deck.filter((t) => t === 'liberal').length, 5);
  assert.equal(game.deck.filter((t) => t === 'fascist').length, 8);
});

// ============================================================================
// Legacy compatibility (ruling A6)
// ============================================================================

test('draw_policies: idempotent no-op after the automatic draw; guards otherwise', () => {
  const game = makeGame({ count: 5, hitler: 4, fascists: [0] });
  // Wrong phase.
  assertRejected(game, () => actions.drawPolicies(game, 'p0'), actions.ERR.WRONG_PHASE, 'draw outside legislative_president');
  // Automatic draw happened on election success.
  assert.equal(nominate(game, 1).ok, true);
  assert.equal(voteAll(game, true).ok, true);
  assert.equal(game.presidentCards.length, 3);
  // Compat event: no-op, state unchanged.
  const before = snapshot(game);
  const res = actions.drawPolicies(game, 'p0');
  assert.equal(res.ok, true);
  assert.equal(res.noOp, true);
  assert.deepEqual(snapshot(game), before);
  // Non-president cannot draw (only reachable if cards were somehow missing).
  game.presidentCards = [];
  assertRejected(game, () => actions.drawPolicies(game, 'p2'), actions.ERR.NOT_YOUR_TURN, 'stranger draws');
  // President recovers the missing draw defensively.
  const deckBefore = game.deck.length;
  const res2 = actions.drawPolicies(game, 'p0');
  assert.equal(res2.ok, true);
  assert.equal(res2.drawn, true);
  assert.equal(game.presidentCards.length, 3);
  assert.equal(game.deck.length, deckBefore - 3);
});

// ============================================================================
// Invalid-action suite (every rejection path leaves state byte-identical)
// ============================================================================

test('invalid actions: comprehensive rejection suite with unchanged state', () => {
  const playing = () => makeGame({ count: 5, hitler: 4, fascists: [0] });

  // --- nominate_chancellor ---
  let g = playing();
  assertRejected(g, () => actions.nominateChancellor(g, 'p1', { chancellorId: 'p2' }), actions.ERR.NOT_YOUR_TURN, 'nominate: not president');
  g = playing();
  assert.equal(nominate(g, 1).ok, true); // now in voting
  assertRejected(g, () => actions.nominateChancellor(g, 'p0', { chancellorId: 'p2' }), actions.ERR.WRONG_PHASE, 'nominate: wrong phase');

  // --- cast_vote ---
  g = playing();
  assertRejected(g, () => actions.castVote(g, 'p0', { vote: 'ja' }), actions.ERR.WRONG_PHASE, 'vote: wrong phase');

  // --- president_discard ---
  g = playing();
  assertRejected(g, () => actions.presidentDiscard(g, 'p0', { cardIndex: 0 }), actions.ERR.WRONG_PHASE, 'pDiscard: wrong phase');
  assert.equal(nominate(g, 1).ok, true);
  assert.equal(voteAll(g, true).ok, true);
  assertRejected(g, () => actions.presidentDiscard(g, 'p1', { cardIndex: 0 }), actions.ERR.NOT_YOUR_TURN, 'pDiscard: not president');
  for (const badIdx of [-1, 3, 99, '0', 1.5, null, undefined, NaN]) {
    assertRejected(g, () => actions.presidentDiscard(g, 'p0', { cardIndex: badIdx }), actions.ERR.INVALID_PAYLOAD, `pDiscard: bad index ${String(badIdx)}`);
  }
  assertRejected(g, () => actions.presidentDiscard(g, 'p0', {}), actions.ERR.INVALID_PAYLOAD, 'pDiscard: missing index');

  // --- chancellor_discard ---
  assert.equal(presidentDiscard(g, 0).ok, true);
  assertRejected(g, () => actions.chancellorDiscard(g, 'p0', { cardIndex: 0 }), actions.ERR.NOT_YOUR_TURN, 'cDiscard: not chancellor');
  assertRejected(g, () => actions.chancellorDiscard(g, 'p1', { cardIndex: 5 }), actions.ERR.INVALID_PAYLOAD, 'cDiscard: bad index');
  assertRejected(g, () => actions.chancellorDiscard(g, 'p1', { cardIndex: -1 }), actions.ERR.INVALID_PAYLOAD, 'cDiscard: negative index');

  // --- cast_veto_vote ---
  g = playing();
  g.vetoUnlocked = true;
  assertRejected(g, () => actions.castVetoVote(g, 'p0', { accept: true }), actions.ERR.WRONG_PHASE, 'veto: wrong phase');

  // --- power actions with nothing pending ---
  g = playing();
  assertRejected(g, () => actions.useInvestigate(g, 'p0', { targetId: 'p1' }), actions.ERR.WRONG_PHASE, 'investigate: nothing pending');
  assertRejected(g, () => actions.useSpecialElection(g, 'p0', { targetId: 'p1' }), actions.ERR.WRONG_PHASE, 'special: nothing pending');
  assertRejected(g, () => actions.useExecution(g, 'p0', { targetId: 'p1' }), actions.ERR.WRONG_PHASE, 'execution: nothing pending');
  assertRejected(g, () => actions.acknowledgePolicyPeek(g, 'p0'), actions.ERR.WRONG_PHASE, 'peek ack: nothing pending');

  // --- finished game rejects everything ---
  g = playing();
  g.phase = 'finished';
  g.state = 'finished';
  g.winner = 'liberal';
  g.winCondition = 'liberal_policies';
  assertRejected(g, () => actions.startGame(g, 'p0'), actions.ERR.GAME_FINISHED, 'finished: start');
  assertRejected(g, () => actions.nominateChancellor(g, 'p0', { chancellorId: 'p1' }), actions.ERR.GAME_FINISHED, 'finished: nominate');
  assertRejected(g, () => actions.castVote(g, 'p0', { vote: 'ja' }), actions.ERR.GAME_FINISHED, 'finished: vote');
  assertRejected(g, () => actions.presidentDiscard(g, 'p0', { cardIndex: 0 }), actions.ERR.GAME_FINISHED, 'finished: pDiscard');
  assertRejected(g, () => actions.chancellorDiscard(g, 'p0', { cardIndex: 0 }), actions.ERR.GAME_FINISHED, 'finished: cDiscard');
  assertRejected(g, () => actions.castVetoVote(g, 'p0', { accept: true }), actions.ERR.GAME_FINISHED, 'finished: veto');
  assertRejected(g, () => actions.useExecution(g, 'p0', { targetId: 'p1' }), actions.ERR.GAME_FINISHED, 'finished: execution');
  assertRejected(g, () => actions.drawPolicies(g, 'p0'), actions.ERR.GAME_FINISHED, 'finished: draw');
});

// ============================================================================
// Full random games (seeded) at 5 / 7 / 9 players — invariant + termination
// ============================================================================

function randomPick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

test('full games: seeded random play at 5/7/9 players always terminates with a valid winner, invariant holds throughout', () => {
  for (const count of [5, 7, 9]) {
    for (let seed = 1; seed <= 3; seed++) {
      withSeededRandom(seed * 7919 + count, () => {
        const game = logic.newGameFields(`rand-${count}-${seed}`);
        game.players = Array.from({ length: count }, (_, i) => ({
          id: `p${i}`, username: `P${i}`, role: null, isAlive: true, hasVoted: false, currentVote: null, isBot: false,
        }));
        game.deck = logic.createDeck();
        assert.equal(actions.startGame(game, 'p0').ok, true, 'start');
        assertTileInvariant(game, 'game start');

        let steps = 0;
        const MAX_STEPS = 2000;
        while (game.phase !== 'finished') {
          assert.ok(++steps < MAX_STEPS, `seed ${seed} count ${count}: game did not terminate`);
          const living = game.players.filter((p) => p.isAlive);
          const presidentId = logic.effectivePresidentId(game);

          if (game.phase === 'nominating') {
            // Structural since the 2026-12-23 term-limit clarification
            // (<=5 alive lifts only the President limit): at most 2 exclusions
            // (self-nomination + last elected Chancellor) out of >=3 living.
            const eligible = living.filter((p) => logic.isChancellorEligible(game, p.id));
            assert.ok(eligible.length > 0, 'someone is always eligible to be Chancellor');
            const target = randomPick(eligible);
            const res = actions.nominateChancellor(game, presidentId, { chancellorId: target.id });
            assert.equal(res.ok, true, `nominate ${target.id}`);
          } else if (game.phase === 'voting') {
            let guard = 0;
            while (game.phase === 'voting' && ++guard <= count + 2) {
              const voter = randomPick(game.players.filter((p) => p.isAlive && !p.hasVoted));
              const res = actions.castVote(game, voter.id, { vote: Math.random() < 0.5 ? 'ja' : 'nein' });
              assert.ok(res.ok || res.gameOver, `vote ${voter.id}`);
            }
            assert.notEqual(game.phase, 'voting', 'all votes eventually cast');
          } else if (game.phase === 'legislative_president') {
            const res = actions.presidentDiscard(game, presidentId, { cardIndex: Math.floor(Math.random() * 3) });
            assert.equal(res.ok, true, 'president discard');
          } else if (game.phase === 'legislative_chancellor') {
            // Sometimes exercise the veto window when unlocked.
            if (game.vetoUnlocked && Math.random() < 0.4) {
              const presAccept = Math.random() < 0.5;
              let res = actions.castVetoVote(game, presidentId, { accept: presAccept });
              assert.ok(res.ok, `president veto vote: ${res.code} ${res.message} (accept=${presAccept} tracker=${game.electionTracker} phase=${game.phase})`);
              if (res.vetoPending) {
                res = actions.castVetoVote(game, game.chancellorId, { accept: Math.random() < 0.5 });
                assert.ok(res.ok, `chancellor veto vote: ${res.code} ${res.message} (presidentVote=${game.presidentVetoVote} chancellorVote=${game.chancellorVetoVote} phase=${game.phase})`);
              }
            }
            if (game.phase === 'legislative_chancellor') {
              const res = actions.chancellorDiscard(game, game.chancellorId, { cardIndex: Math.random() < 2 ? 0 : 1 });
              assert.ok(res.ok || res.gameOver, 'chancellor discard');
            }
          } else if (game.phase === 'executive_action') {
            const power = game.pendingPower;
            let res;
            if (power === 'policy_peek') {
              res = actions.acknowledgePolicyPeek(game, presidentId);
            } else {
              const candidates = game.players.filter((p) => p.isAlive);
              if (power === 'investigate') {
                const fresh = candidates.filter((p) => !game.investigatedPlayerIds.includes(p.id));
                assert.ok(fresh.length > 0, 'investigate always has a fresh target (<=2 investigations per game)');
                res = actions.useInvestigate(game, presidentId, { targetId: randomPick(fresh).id });
              } else if (power === 'special_election') {
                const others = candidates.filter((p) => p.id !== presidentId);
                res = actions.useSpecialElection(game, presidentId, { targetId: randomPick(others).id });
              } else if (power === 'execution') {
                res = actions.useExecution(game, presidentId, { targetId: randomPick(candidates).id });
              } else {
                assert.fail(`unknown pending power ${power}`);
              }
            }
            assert.ok(res.ok || res.gameOver, `power ${power}`);
          } else {
            assert.fail(`unexpected phase ${game.phase}`);
          }
          assertTileInvariant(game, `seed ${seed} count ${count} step ${steps} phase ${game.phase}`);
        }

        // Terminal state is valid.
        assert.ok(['liberal', 'fascist'].includes(game.winner), `winner set (${game.winner})`);
        assert.ok(['hitler_executed', 'hitler_chancellor', 'liberal_policies', 'fascist_policies'].includes(game.winCondition), 'winCondition set');
        if (game.winCondition === 'liberal_policies') assert.equal(game.winner, 'liberal');
        if (game.winCondition === 'hitler_executed') assert.equal(game.winner, 'liberal');
        if (game.winCondition === 'hitler_chancellor') assert.equal(game.winner, 'fascist');
        if (game.winCondition === 'fascist_policies') assert.equal(game.winner, 'fascist');
        assert.equal(game.state, 'finished');
      });
    }
  }
});
// ============================================================================
// request_rematch (2026-12-24 user-requested): reset a FINISHED game back to
// a fresh 'waiting' state with the SAME players — validate-before-mutate.
// ============================================================================

// A finished game with every tracked field made DIRTY (non-initial values),
// so the rematch reset is proven to sweep all of them.
function makeFinishedGame(count) {
  const game = makeGame({ count, hitler: 1, fascists: count >= 7 ? [2, 3] : [2] });
  game.players[0].isAlive = false; // an executed player: must be revived
  game.players[1].hasVoted = true;
  game.players[1].currentVote = 'ja';
  return Object.assign(game, {
    phase: 'finished',
    state: 'finished',
    winner: 'liberal',
    winCondition: 'liberal_policies',
    liberalPolicies: 5,
    fascistPolicies: 3,
    electionTracker: 2,
    vetoUnlocked: true,
    pendingPower: null,
    investigatedPlayerIds: ['p4'],
    specialElectionActive: true,
    specialElectionCallerId: 'p3',
    presidentVetoVote: true,
    chancellorVetoVote: false,
    lastElectedPresidentId: 'p2',
    lastElectedChancellorId: 'p3',
    presidentCandidateId: 'p3',
    chancellorId: 'p2',
    presidentIndex: 4,
    discard: ['fascist', 'liberal'],
    presidentCards: ['liberal'],
    chancellorCards: ['fascist', 'liberal'],
  });
}

test('requestRematch: finished game resets to fresh waiting state, SAME players kept, then start_game works', () => {
  const game = makeFinishedGame(6);
  const rosterBefore = game.players.map((p) => ({ id: p.id, username: p.username, isBot: p.isBot }));
  const roomIdBefore = game.roomId;

  const res = actions.requestRematch(game, 'p0');
  assert.equal(res.ok, true, `rematch rejected: ${JSON.stringify(res)}`);

  // Back to a fresh 'waiting' state (newGameFields is the source of truth).
  assert.equal(game.phase, 'waiting');
  assert.equal(game.state, 'waiting');
  assert.equal(game.roomId, roomIdBefore, 'roomId unchanged');
  assert.equal(game.deck.length, 17, 'fresh full deck');
  assert.equal(game.deck.filter((t) => t === 'liberal').length, 6, 'deck composition: 6 liberal');
  assert.equal(game.deck.filter((t) => t === 'fascist').length, 11, 'deck composition: 11 fascist');
  assert.deepEqual(game.discard, [], 'discard cleared');
  assert.deepEqual(game.presidentCards, [], 'presidentCards cleared');
  assert.deepEqual(game.chancellorCards, [], 'chancellorCards cleared');
  for (const field of ['chancellorId', 'presidentCandidateId', 'lastElectedPresidentId', 'lastElectedChancellorId', 'pendingPower', 'specialElectionCallerId', 'presidentVetoVote', 'chancellorVetoVote', 'winner', 'winCondition']) {
    assert.equal(game[field], null, `${field} reset to null`);
  }
  for (const field of ['fascistPolicies', 'liberalPolicies', 'electionTracker', 'presidentIndex']) {
    assert.equal(game[field], 0, `${field} reset to 0`);
  }
  assert.equal(game.vetoUnlocked, false, 'vetoUnlocked reset');
  assert.equal(game.specialElectionActive, false, 'specialElectionActive reset');
  assert.deepEqual(game.investigatedPlayerIds, [], 'investigatedPlayerIds cleared');

  // The roster is KEPT (same stable ids/usernames/isBot) and per-player
  // state is cleared (roles off, everyone alive, votes reset).
  assert.deepEqual(game.players.map((p) => ({ id: p.id, username: p.username, isBot: p.isBot })), rosterBefore, 'roster preserved');
  for (const p of game.players) {
    assert.equal(p.role, null, `${p.id} role cleared`);
    assert.equal(p.isAlive, true, `${p.id} revived`);
    assert.equal(p.hasVoted, false, `${p.id} hasVoted cleared`);
    assert.equal(p.currentVote, null, `${p.id} currentVote cleared`);
  }

  // The EXISTING start_game flow takes over from 'waiting' unchanged.
  const start = withSeededRandom(42, () => actions.startGame(game, 'p0'));
  assert.equal(start.ok, true, `start_game after rematch: ${JSON.stringify(start)}`);
  assert.equal(game.phase, 'nominating');
  assert.ok(game.players.every((p) => p.role), 'roles reassigned');
  assert.ok(Number.isInteger(game.presidentIndex) && game.presidentIndex >= 0 && game.presidentIndex < game.players.length, 'presidentIndex valid');
});

test('requestRematch: rejected WRONG_PHASE (game byte-identical) when the game has not finished', () => {
  for (const phase of ['waiting', 'nominating', 'voting', 'legislative_president', 'legislative_chancellor', 'executive_action']) {
    const game = makeGame({ count: 6, phase });
    const before = structuredClone(game);
    const res = actions.requestRematch(game, 'p0');
    assert.equal(res.ok, false, `phase ${phase}: rematch must be rejected`);
    assert.equal(res.code, actions.ERR.WRONG_PHASE);
    assert.match(res.message, /rematch/i);
    assert.deepEqual(game, before, `phase ${phase}: game left byte-identical on rejection`);
  }
});

test('requestRematch: rejected WRONG_PHASE (game byte-identical) when the roster dropped below 5', () => {
  const game = makeFinishedGame(4); // players may have left since the game ended
  const before = structuredClone(game);
  const res = actions.requestRematch(game, 'p0');
  assert.equal(res.ok, false, 'below-5 rematch must be rejected');
  assert.equal(res.code, actions.ERR.WRONG_PHASE);
  assert.match(res.message, /5-10/);
  assert.deepEqual(game, before, 'game left byte-identical on rejection');
});

test('requestRematch: an actor outside the game is rejected NOT_IN_GAME (game byte-identical)', () => {
  const game = makeFinishedGame(6);
  const before = structuredClone(game);
  const res = actions.requestRematch(game, 'stranger');
  assert.equal(res.ok, false);
  assert.equal(res.code, actions.ERR.NOT_IN_GAME);
  assert.deepEqual(game, before, 'game left byte-identical on rejection');
});
