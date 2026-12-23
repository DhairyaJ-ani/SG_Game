'use strict';

// ============================================================================
// gameLogic.test.js — pure rule helpers + per-socket serialization matrix.
// Deterministic: Math.random is monkey-patched with a seeded PRNG wherever
// shuffle-dependent code (createDeck/assignRoles/reshuffle) runs.
// Run: node --test backend/test/
// ============================================================================

const test = require('node:test');
const assert = require('node:assert');
const logic = require('../gameLogic');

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

function mkPlayer(id, role) {
  return { id, username: id.toUpperCase(), role: role || null, isAlive: true, hasVoted: false, currentVote: null, isBot: false };
}

function mkGame(playerCount, roles, overrides) {
  const game = logic.newGameFields('t-room');
  game.players = Array.from({ length: playerCount }, (_, i) => mkPlayer(`p${i}`, roles ? roles[i] : null));
  return Object.assign(game, overrides || {});
}

// ============================================================================
// Deck + roles (the pre-existing, verified-correct pieces)
// ============================================================================

test('createDeck: always 6 liberal + 11 fascist = 17 tiles', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const deck = withSeededRandom(seed, () => logic.createDeck());
    assert.equal(deck.length, 17);
    assert.equal(deck.filter((t) => t === 'liberal').length, 6, `seed ${seed}`);
    assert.equal(deck.filter((t) => t === 'fascist').length, 11, `seed ${seed}`);
  }
});

test('assignRoles: exact role distribution per SRS table (5-10 players)', () => {
  const expectedFascists = { 5: 1, 6: 1, 7: 2, 8: 2, 9: 3, 10: 3 };
  for (let count = 5; count <= 10; count++) {
    for (let seed = 1; seed <= 10; seed++) {
      const game = withSeededRandom(seed * 100 + count, () => {
        const g = mkGame(count, null);
        logic.assignRoles(g.players);
        return g;
      });
      assert.equal(game.players.filter((p) => p.role === 'hitler').length, 1, `count=${count} seed=${seed}`);
      assert.equal(game.players.filter((p) => p.role === 'fascist').length, expectedFascists[count], `count=${count} seed=${seed}`);
      assert.equal(game.players.filter((p) => p.role === 'liberal').length, count - 1 - expectedFascists[count], `count=${count} seed=${seed}`);
      assert.ok(game.players.every((p) => ['liberal', 'fascist', 'hitler'].includes(p.role)));
    }
  }
});

// ============================================================================
// Voting thresholds
// ============================================================================

test('jaVotesNeeded: strictly more than half of LIVING players (3/4/4/5/5/6)', () => {
  const expected = { 5: 3, 6: 4, 7: 4, 8: 5, 9: 5, 10: 6 };
  for (const [count, need] of Object.entries(expected)) {
    const game = mkGame(Number(count), null, { phase: 'voting' });
    assert.equal(logic.jaVotesNeeded(game), need, `living=${count}`);
  }
  // Threshold follows ALIVE count, not seat count (executions shrink it).
  const game = mkGame(7, null);
  game.players[5].isAlive = false;
  game.players[6].isAlive = false;
  assert.equal(logic.livingCount(game), 5);
  assert.equal(logic.jaVotesNeeded(game), 3);
});

// ============================================================================
// Power unlock table — all 15 cells vs the SRS table
// ============================================================================

test('powerForEnactment: matches the SRS unlock table for every count 5-10 x enacted 1-5', () => {
  const table = {
    '5': { 1: null, 2: null, 3: 'policy_peek', 4: 'execution', 5: 'execution' },
    '6': { 1: null, 2: null, 3: 'policy_peek', 4: 'execution', 5: 'execution' },
    '7': { 1: null, 2: 'investigate', 3: 'special_election', 4: 'execution', 5: 'execution' },
    '8': { 1: null, 2: 'investigate', 3: 'special_election', 4: 'execution', 5: 'execution' },
    '9': { 1: 'investigate', 2: 'investigate', 3: 'special_election', 4: 'execution', 5: 'execution' },
    '10': { 1: 'investigate', 2: 'investigate', 3: 'special_election', 4: 'execution', 5: 'execution' },
  };
  for (const [count, row] of Object.entries(table)) {
    for (const [n, power] of Object.entries(row)) {
      assert.equal(logic.powerForEnactment(Number(count), Number(n)), power, `count=${count} nth=${n}`);
    }
    assert.equal(logic.powerForEnactment(Number(count), 6), null, `count=${count} nth=6 (game would be over)`);
  }
  assert.equal(logic.powerGroupForPlayerCount(5), '5-6');
  assert.equal(logic.powerGroupForPlayerCount(6), '5-6');
  assert.equal(logic.powerGroupForPlayerCount(7), '7-8');
  assert.equal(logic.powerGroupForPlayerCount(8), '7-8');
  assert.equal(logic.powerGroupForPlayerCount(9), '9-10');
  assert.equal(logic.powerGroupForPlayerCount(10), '9-10');
});

// ============================================================================
// Rotation helpers
// ============================================================================

test('nextLivingIndex: skips dead players, wraps around, -1 when nobody lives', () => {
  const game = mkGame(4, null);
  game.players[1].isAlive = false;
  game.players[3].isAlive = false;
  assert.equal(logic.nextLivingIndex(game, 0), 2); // 1 is dead
  assert.equal(logic.nextLivingIndex(game, 2), 0); // 3 is dead -> wraps
  assert.equal(logic.nextLivingIndex(game, 3), 0);
  game.players[0].isAlive = false;
  game.players[2].isAlive = false;
  assert.equal(logic.nextLivingIndex(game, 0), -1); // nobody alive
});

test('effectivePresidentId: returns the player at the pointer, defensively skips dead', () => {
  const game = mkGame(3, null);
  game.presidentIndex = 1;
  assert.equal(logic.effectivePresidentId(game), 'p1');
  game.players[1].isAlive = false; // transient corrupted state
  assert.equal(logic.effectivePresidentId(game), 'p2');
});

// ============================================================================
// Term limits (incl. the 5-living special case and chaos reset)
// ============================================================================

test('isChancellorEligible: term limits + 5-living special case + dead players', () => {
  // No term limits yet: everyone except the SITTING PRESIDENT is eligible.
  let game = mkGame(7, null);
  assert.equal(game.presidentIndex, 0);
  assert.equal(logic.isChancellorEligible(game, 'p0'), false, 'self-nomination forbidden');
  assert.ok(game.players.slice(1).every((p) => logic.isChancellorEligible(game, p.id)));

  // 7 players: last elected President AND Chancellor both ineligible.
  game = mkGame(7, null, { lastElectedPresidentId: 'p1', lastElectedChancellorId: 'p2' });
  assert.equal(logic.isChancellorEligible(game, 'p0'), false, 'sitting President still barred');
  assert.equal(logic.isChancellorEligible(game, 'p1'), false);
  assert.equal(logic.isChancellorEligible(game, 'p2'), false);
  assert.equal(logic.isChancellorEligible(game, 'p3'), true);

  // 6 alive (7 seats, 1 executed): special case does NOT apply — both limited.
  game.players[6].isAlive = false;
  assert.equal(logic.isChancellorEligible(game, 'p1'), false, 'special case requires <=5 alive');

  // 5 alive (7 seats, 2 executed): ONLY the last elected Chancellor is limited.
  game.players[5].isAlive = false;
  assert.equal(logic.livingCount(game), 5);
  assert.equal(logic.isChancellorEligible(game, 'p1'), true, '5-alive: last elected President MAY be renominated');
  assert.equal(logic.isChancellorEligible(game, 'p2'), false, '5-alive: last elected Chancellor still limited');

  // Dead players are never eligible, limits or no limits.
  game = mkGame(5, null);
  game.players[4].isAlive = false;
  assert.equal(logic.isChancellorEligible(game, 'p4'), false);

  // Chaos reset (both fields nulled) -> everyone EXCEPT the sitting President
  // is eligible again.
  game = mkGame(7, null, { lastElectedPresidentId: 'p1', lastElectedChancellorId: 'p2' });
  game.lastElectedPresidentId = null;
  game.lastElectedChancellorId = null;
  assert.equal(logic.isChancellorEligible(game, 'p0'), false, 'chaos reset never lifts the self-nomination ban');
  assert.ok(game.players.slice(1).every((p) => logic.isChancellorEligible(game, p.id)));
});

test('isChancellorEligible: the sitting President is NEVER an eligible nominee (review ruling 2026-12-23)', () => {
  // Every legal player count, with the presidency rotated to a different
  // seat each time: the effective President must be excluded even when no
  // term limits apply at all.
  for (let count = 5; count <= 10; count++) {
    const game = mkGame(count, null, { presidentIndex: count - 1 }); // last seat is President
    const presidentId = logic.effectivePresidentId(game);
    assert.equal(presidentId, `p${count - 1}`);
    assert.equal(logic.isChancellorEligible(game, presidentId), false, `self-nomination at ${count} seats`);
    assert.ok(
      game.players.filter((p) => p.id !== presidentId).every((p) => logic.isChancellorEligible(game, p.id)),
      `everyone but the President eligible at ${count} seats`
    );
  }

  // EXACTLY 5 alive: the 5-alive special case lifts only the TERM LIMITS —
  // the self-nomination ban still applies, and it applies even when the
  // President also happens to be the last elected President.
  const g5 = mkGame(7, null, {
    presidentIndex: 2,
    lastElectedPresidentId: 'p2',
    lastElectedChancellorId: 'p3',
  });
  g5.players[5].isAlive = false;
  g5.players[6].isAlive = false;
  assert.equal(logic.livingCount(g5), 5);
  assert.equal(logic.effectivePresidentId(g5), 'p2');
  assert.equal(logic.isChancellorEligible(g5, 'p2'), false, '5-alive: President still cannot nominate themself');
  assert.equal(logic.isChancellorEligible(g5, 'p3'), false, '5-alive: last elected Chancellor still limited');
  assert.equal(logic.isChancellorEligible(g5, 'p0'), true);
  assert.equal(logic.isChancellorEligible(g5, 'p1'), true);
  assert.equal(logic.isChancellorEligible(g5, 'p4'), true);

  // Corrupted-state guard: pointer sits on a DEAD player, so the ACTING
  // President (next living) is the one barred — consistent with the actor
  // gate in nominateChancellor.
  const gDead = mkGame(6, null, { presidentIndex: 1 });
  gDead.players[1].isAlive = false;
  assert.equal(logic.effectivePresidentId(gDead), 'p2');
  assert.equal(logic.isChancellorEligible(gDead, 'p2'), false, 'acting President is barred');
  assert.equal(logic.isChancellorEligible(gDead, 'p0'), true);
});

test('isChancellorEligible: <=5-alive extension closes the empty-pool dead-end (ruling 2026-12-23)', () => {
  // The exact state that dead-ended ~8% of 5p games under the old "exactly 5
  // alive" wording: 3 alive where the sitting President, the last ELECTED
  // President and the last ELECTED Chancellor are three DIFFERENT living
  // players — every living player was excluded and no legal action could
  // change eligibility. The special case now lifts the President limit at
  // <=5 alive, capping exclusions at 2 (self-nomination + last elected
  // Chancellor) out of the engine's floor of 3 living players.
  const game = mkGame(5, null, { lastElectedPresidentId: 'p1', lastElectedChancellorId: 'p2' });
  game.players[3].isAlive = false;
  game.players[4].isAlive = false;
  assert.equal(logic.livingCount(game), 3);
  assert.equal(logic.isChancellorEligible(game, 'p0'), false, 'sitting President barred at ANY count (self-nomination)');
  assert.equal(logic.isChancellorEligible(game, 'p2'), false, 'last elected Chancellor still limited at <=5 alive');
  assert.equal(logic.isChancellorEligible(game, 'p1'), true, 'last elected President MAY be renominated at 3 alive (was the dead-end)');
  assert.ok(game.players.some((p) => p.isAlive && logic.isChancellorEligible(game, p.id)), 'eligible pool never empty');

  // 4 alive: same lift.
  const g4 = mkGame(6, null, { lastElectedPresidentId: 'p1', lastElectedChancellorId: 'p2' });
  g4.players[4].isAlive = false;
  g4.players[5].isAlive = false;
  assert.equal(logic.livingCount(g4), 4);
  assert.equal(logic.isChancellorEligible(g4, 'p1'), true, '4-alive: last elected President eligible');
  assert.equal(logic.isChancellorEligible(g4, 'p2'), false, '4-alive: last elected Chancellor still limited');

  // 6 alive: unchanged — BOTH limits still apply (the boundary is now <=5).
  const g6 = mkGame(7, null, { lastElectedPresidentId: 'p1', lastElectedChancellorId: 'p2' });
  g6.players[6].isAlive = false;
  assert.equal(logic.livingCount(g6), 6);
  assert.equal(logic.isChancellorEligible(g6, 'p1'), false, '6 alive: President limit still applies');
  assert.equal(logic.isChancellorEligible(g6, 'p2'), false, '6 alive: Chancellor limit still applies');
});

// ============================================================================
// Deck reshuffle
// ============================================================================

test('reshuffleIfNeeded: merges discard when deck < 3, composition preserved; no-op otherwise', () => {
  // deck < 3 with discard -> merge + empty discard, tile composition preserved.
  const game = mkGame(5, null, {
    deck: ['liberal', 'fascist'],
    discard: ['fascist', 'fascist', 'liberal', 'fascist'],
  });
  assert.equal(logic.reshuffleIfNeeded(game), true);
  assert.equal(game.deck.length, 6);
  assert.equal(game.discard.length, 0);
  assert.equal(game.deck.filter((t) => t === 'liberal').length, 2);
  assert.equal(game.deck.filter((t) => t === 'fascist').length, 4);

  // deck >= 3 -> untouched.
  const game2 = mkGame(5, null, { deck: ['liberal', 'fascist', 'liberal'], discard: ['fascist'] });
  assert.equal(logic.reshuffleIfNeeded(game2), false);
  assert.deepEqual(game2.deck, ['liberal', 'fascist', 'liberal']);
  assert.deepEqual(game2.discard, ['fascist']);

  // deck < 3 with EMPTY discard -> nothing to merge, no-op (defensive path).
  const game3 = mkGame(5, null, { deck: ['liberal'], discard: [] });
  assert.equal(logic.reshuffleIfNeeded(game3), false);
  assert.deepEqual(game3.deck, ['liberal']);
});

// ============================================================================
// Policy victory checks (SRS priority order)
// ============================================================================

test('checkPolicyVictory: 5L/6F, Liberal checked before Fascist, none otherwise', () => {
  assert.deepEqual(logic.checkPolicyVictory(mkGame(5, null, { liberalPolicies: 5 })), { winner: 'liberal', winCondition: 'liberal_policies' });
  assert.deepEqual(logic.checkPolicyVictory(mkGame(5, null, { fascistPolicies: 6 })), { winner: 'fascist', winCondition: 'fascist_policies' });
  // Both simultaneously (crafted) -> priority 3 (Liberal) wins over priority 4.
  assert.deepEqual(logic.checkPolicyVictory(mkGame(5, null, { liberalPolicies: 5, fascistPolicies: 6 })), { winner: 'liberal', winCondition: 'liberal_policies' });
  assert.equal(logic.checkPolicyVictory(mkGame(5, null, { liberalPolicies: 4, fascistPolicies: 5 })), null);
});

// ============================================================================
// serializeGameStateFor — the role-visibility matrix (STS hard requirement)
// ============================================================================

function rolesOf(payload) {
  const map = {};
  for (const p of payload.players) if (p.role !== undefined) map[p.id] = p.role;
  return map;
}

test('serializer: 5-6p games — Fascists see Hitler+co-Fascist; Hitler sees the Fascist (mutual)', () => {
  const roles = ['hitler', 'fascist', 'liberal', 'liberal', 'liberal'];
  const game = mkGame(5, roles);

  // Hitler (p0) in a 5-seat game sees the one Fascist (p1), nobody else.
  const hitlerView = logic.serializeGameStateFor(game, 'p0');
  assert.equal(hitlerView.yourRole, 'hitler');
  assert.deepEqual(rolesOf(hitlerView), { p0: 'hitler', p1: 'fascist' });

  // The Fascist (p1) sees Hitler (p0). There is only one Fascist here.
  const fascView = logic.serializeGameStateFor(game, 'p1');
  assert.equal(fascView.yourRole, 'fascist');
  assert.deepEqual(rolesOf(fascView), { p1: 'fascist', p0: 'hitler' });

  // Liberals see ONLY their own role.
  for (const id of ['p2', 'p3', 'p4']) {
    const libView = logic.serializeGameStateFor(game, id);
    assert.equal(libView.yourRole, 'liberal');
    assert.deepEqual(rolesOf(libView), { [id]: 'liberal' }, `liberal ${id}`);
  }

  // Same mutual-knowledge rule in a 6-seat game.
  const game6 = mkGame(6, ['hitler', 'fascist', 'liberal', 'liberal', 'liberal', 'liberal']);
  const h6 = logic.serializeGameStateFor(game6, 'p0');
  assert.deepEqual(rolesOf(h6), { p0: 'hitler', p1: 'fascist' });
});

test('serializer: 7-10p games — Hitler sees NO Fascists; Fascists still see Hitler+each other', () => {
  const roles7 = ['hitler', 'fascist', 'fascist', 'liberal', 'liberal', 'liberal', 'liberal'];
  const game7 = mkGame(7, roles7);

  // Hitler in a 7-seat game sees only his own role.
  const hitlerView = logic.serializeGameStateFor(game7, 'p0');
  assert.deepEqual(rolesOf(hitlerView), { p0: 'hitler' });

  // Each Fascist sees Hitler AND the other Fascist.
  assert.deepEqual(rolesOf(logic.serializeGameStateFor(game7, 'p1')), { p1: 'fascist', p0: 'hitler', p2: 'fascist' });
  assert.deepEqual(rolesOf(logic.serializeGameStateFor(game7, 'p2')), { p2: 'fascist', p0: 'hitler', p1: 'fascist' });

  // Liberals see only themselves.
  assert.deepEqual(rolesOf(logic.serializeGameStateFor(game7, 'p3')), { p3: 'liberal' });

  // 9p: three Fascists + Hitler — same rules, larger knowledge set.
  const roles9 = ['hitler', 'fascist', 'fascist', 'fascist', 'liberal', 'liberal', 'liberal', 'liberal', 'liberal'];
  const game9 = mkGame(9, roles9);
  assert.deepEqual(rolesOf(logic.serializeGameStateFor(game9, 'p0')), { p0: 'hitler' }, 'Hitler@9p sees nobody');
  assert.deepEqual(rolesOf(logic.serializeGameStateFor(game9, 'p1')), {
    p1: 'fascist', p0: 'hitler', p2: 'fascist', p3: 'fascist',
  });
  assert.deepEqual(rolesOf(logic.serializeGameStateFor(game9, 'p4')), { p4: 'liberal' });
});

test('serializer: alive count does NOT grant Hitler knowledge mid-game (seat-count rule)', () => {
  // 7-seat game executed down to 6 alive: Hitler STILL sees no Fascists.
  const game = mkGame(7, ['hitler', 'fascist', 'fascist', 'liberal', 'liberal', 'liberal', 'liberal']);
  game.players[6].isAlive = false;
  game.players[5].isAlive = false; // now 5 alive
  assert.equal(logic.livingCount(game), 5);
  const hitlerView = logic.serializeGameStateFor(game, 'p0');
  assert.deepEqual(rolesOf(hitlerView), { p0: 'hitler' }, 'visibility is decided by SEAT count, not alive count');
  // Executed Fascists' roles remain visible to their co-Fascists (they knew
  // those roles while the players were alive — no new information).
  const fascView = logic.serializeGameStateFor(game, 'p1');
  assert.deepEqual(rolesOf(fascView), { p1: 'fascist', p0: 'hitler', p2: 'fascist' });
});

test('serializer: unbound recipient (null playerId) sees no roles at all', () => {
  const game = mkGame(5, ['hitler', 'fascist', 'liberal', 'liberal', 'liberal']);
  const view = logic.serializeGameStateFor(game, null);
  assert.equal(view.yourRole, null);
  assert.deepEqual(rolesOf(view), {});
});

test('serializer: private cards — presidentCards only to the sitting President, chancellorCards only to the Chancellor', () => {
  const game = mkGame(5, ['liberal', 'liberal', 'liberal', 'liberal', 'liberal'], {
    phase: 'legislative_president',
    presidentIndex: 0,
    presidentCards: ['liberal', 'fascist', 'liberal'],
    deck: ['fascist', 'fascist', 'liberal', 'fascist'],
  });
  const presView = logic.serializeGameStateFor(game, 'p0');
  const otherView = logic.serializeGameStateFor(game, 'p1');
  assert.deepEqual(presView.presidentCards, ['liberal', 'fascist', 'liberal']);
  assert.equal(otherView.presidentCards, undefined);
  assert.equal(otherView.chancellorCards, undefined);
  assert.equal(otherView.chancellorCardCount, 0);

  // Chancellor step: the 2 tiles go ONLY to the elected Chancellor.
  game.phase = 'legislative_chancellor';
  game.chancellorId = 'p1';
  game.chancellorCards = ['liberal', 'fascist'];
  game.presidentCards = [];
  const presView2 = logic.serializeGameStateFor(game, 'p0');
  const chancView = logic.serializeGameStateFor(game, 'p1');
  const bystanderView = logic.serializeGameStateFor(game, 'p2');
  assert.equal(presView2.chancellorCards, undefined, 'President never sees the Chancellor tiles');
  assert.deepEqual(chancView.chancellorCards, ['liberal', 'fascist']);
  assert.equal(bystanderView.chancellorCards, undefined);
  assert.equal(presView2.chancellorCardCount, 2, 'tile COUNT is public during the Chancellor step');
  assert.equal(chancView.chancellorCardCount, 2);
  assert.equal(bystanderView.chancellorCardCount, 2);
});

test('serializer: deck/discard contents stay secret (counts only); server-only fields never serialized', () => {
  const game = mkGame(5, ['hitler', 'fascist', 'liberal', 'liberal', 'liberal'], {
    deck: ['fascist', 'liberal', 'fascist'],
    discard: ['liberal', 'fascist'],
    investigatedPlayerIds: ['p2', 'p3'],
    phase: 'legislative_chancellor',
    presidentIndex: 0,
    chancellorId: 'p1',
    chancellorCards: ['liberal', 'fascist'],
    presidentVetoVote: true,
    chancellorVetoVote: false,
    vetoUnlocked: true,
  });
  for (const pid of ['p0', 'p1', 'p2', null]) {
    const view = logic.serializeGameStateFor(game, pid);
    assert.equal(view.deck, undefined, `deck array leaked to ${pid}`);
    assert.equal(view.discard, undefined, `discard array leaked to ${pid}`);
    assert.equal(view.deckCount, 3);
    assert.equal(view.discardCount, 2);
    assert.equal(view.investigatedPlayerIds, undefined, `investigatedPlayerIds leaked to ${pid}`);
    assert.equal(view.presidentVetoVote, undefined, `president veto vote leaked to ${pid}`);
    assert.equal(view.chancellorVetoVote, undefined, `chancellor veto vote leaked to ${pid}`);
    // Deep scan: no raw role data anywhere outside the player entries' role keys.
    const json = JSON.stringify(view);
    assert.ok(!json.includes('"deck"'));
    assert.ok(!json.includes('"investigatedPlayerIds"'));
  }
});

test('serializer: secret ballot — currentVote hidden until ALL living players have voted, then revealed together', () => {
  const game = mkGame(5, null, { phase: 'voting' });
  game.players[0].hasVoted = true; game.players[0].currentVote = 'ja';
  game.players[1].hasVoted = true; game.players[1].currentVote = 'nein';

  // Partial votes: hasVoted is public, currentVote is NOT.
  let view = logic.serializeGameStateFor(game, 'p2');
  assert.equal(view.players[0].hasVoted, true);
  assert.equal(view.players[0].currentVote, undefined, 'vote hidden until all in');
  assert.equal(view.players[2].currentVote, undefined);

  // Last vote in (tally fires in the same action, so this state is observed
  // right after the phase leaves 'voting' — flags persist until the next
  // election's voting begins): votes are revealed together.
  game.players[2].hasVoted = true; game.players[2].currentVote = 'ja';
  game.players[3].hasVoted = true; game.players[3].currentVote = 'ja';
  game.players[4].hasVoted = true; game.players[4].currentVote = 'nein';
  game.phase = 'nominating'; // post-tally state
  for (const pid of ['p0', 'p1', 'p2', 'p3', 'p4']) {
    view = logic.serializeGameStateFor(game, pid);
    assert.equal(view.players[0].currentVote, 'ja', `reveal consistent for ${pid}`);
    assert.equal(view.players[1].currentVote, 'nein');
  }
});

test('serializer: public fields present (tracker, tracks, term limits, veto unlock, pending power, special election, winner)', () => {
  const game = mkGame(5, null, {
    electionTracker: 2,
    liberalPolicies: 1,
    fascistPolicies: 4,
    vetoUnlocked: true,
    pendingPower: 'execution',
    specialElectionActive: true,
    specialElectionCallerId: 'p0',
    lastElectedPresidentId: 'p1',
    lastElectedChancellorId: 'p2',
    presidentCandidateId: 'p3',
    chancellorId: 'p3',
  });
  const view = logic.serializeGameStateFor(game, 'p4');
  assert.equal(view.electionTracker, 2);
  assert.equal(view.liberalPolicies, 1);
  assert.equal(view.fascistPolicies, 4);
  assert.equal(view.vetoUnlocked, true);
  assert.equal(view.pendingPower, 'execution');
  assert.equal(view.specialElectionActive, true);
  assert.equal(view.specialElectionCallerId, 'p0');
  assert.equal(view.lastElectedPresidentId, 'p1');
  assert.equal(view.lastElectedChancellorId, 'p2');
  assert.equal(view.presidentCandidateId, 'p3');
  assert.equal(view.currentPresidentId, 'p0');
  assert.equal(view.winner, null);
});

test('serializer: finished games stay filtered (full reveal is the game_over event\'s job)', () => {
  const game = mkGame(7, ['hitler', 'fascist', 'fascist', 'liberal', 'liberal', 'liberal', 'liberal'], {
    phase: 'finished',
    state: 'finished',
    winner: 'liberal',
    winCondition: 'liberal_policies',
  });
  const libView = logic.serializeGameStateFor(game, 'p3');
  assert.equal(libView.winner, 'liberal');
  assert.equal(libView.winCondition, 'liberal_policies');
  assert.deepEqual(rolesOf(libView), { p3: 'liberal' }, 'no roles beyond own even after game end');
});