'use strict';

// ============================================================================
// botController.test.js — bot-ai-001.
//
// Part 1: deterministic unit tests for the pure bot decision functions
// (injected/seeded RNG — same mulberry32 convention as the existing suites).
// Part 2: integration tests that run FULL games to completion with ALL
// players as bots through the REAL index.js socket layer (attachSocketHandlers
// + in-memory store + fake io/sockets, per socketDispatch.test.js's pattern),
// asserting: valid winner, tile-accounting invariant holds throughout, no
// internal errors, no uncaught exceptions / unhandled rejections.
// Run: node --test backend/test/*.test.js
// ============================================================================

const test = require('node:test');
const assert = require('node:assert');
const bot = require('../botController');
const logic = require('../gameLogic');
const actions = require('../gameActions');
const { attachSocketHandlers } = require('../index');
const { createMemoryStore } = require('../store');

// --- determinism helpers (same convention as gameActions.test.js) ------------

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

const rngAlways = (v) => () => v;

// --- state builders -----------------------------------------------------------

const FULL_DECK = () => {
  const deck = [];
  for (let i = 0; i < 6; i++) deck.push('liberal');
  for (let i = 0; i < 11; i++) deck.push('fascist');
  return deck;
};

function makePlayers(count, opts = {}) {
  const { roles = {}, bots = true } = opts;
  return Array.from({ length: count }, (_, i) => ({
    id: `p${i}`,
    username: `P${i}`,
    role: roles[i] || 'liberal',
    isAlive: true,
    hasVoted: false,
    currentVote: null,
    isBot: !!bots,
  }));
}

function makeGame(opts) {
  const { count, roles = {}, bots = true, overrides = {}, phase = 'nominating' } = opts;
  const game = logic.newGameFields('bot-room');
  game.players = makePlayers(count, { roles, bots });
  game.deck = FULL_DECK();
  game.presidentIndex = 0;
  game.phase = phase;
  game.state = 'playing';
  return Object.assign(game, overrides);
}

// ============================================================================
// Part 1: unit tests — vote heuristics
// ============================================================================

test('decideVote: Fascist-aligned bots vote Ja predominantly (P=0.8)', () => {
  const game = makeGame({ count: 5, roles: { 0: 'hitler' } });
  const hitler = game.players[0];
  const fascist = makeGame({ count: 5, roles: { 1: 'fascist' } }).players[1];
  for (const p of [hitler, fascist]) {
    assert.equal(bot.decideVote(game, p, rngAlways(0.0)), 'ja');
    assert.equal(bot.decideVote(game, p, rngAlways(0.79)), 'ja', `${p.id} below 0.8`);
    assert.equal(bot.decideVote(game, p, rngAlways(0.81)), 'nein', `${p.id} at/above 0.8`);
  }
});

test('decideVote: Liberal-aligned bots vote Ja more often EARLY (P=0.6 <3 enacted, P=0.5 after)', () => {
  const liberal = makeGame({ count: 5 }).players[2];
  const early = makeGame({ count: 5, overrides: { liberalPolicies: 1, fascistPolicies: 1 } });
  const late = makeGame({ count: 5, overrides: { liberalPolicies: 2, fascistPolicies: 2 } });
  assert.equal(bot.decideVote(early, liberal, rngAlways(0.59)), 'ja', 'early: below 0.6');
  assert.equal(bot.decideVote(early, liberal, rngAlways(0.61)), 'nein', 'early: at/above 0.6');
  assert.equal(bot.decideVote(late, liberal, rngAlways(0.49)), 'ja', 'late: below 0.5');
  assert.equal(bot.decideVote(late, liberal, rngAlways(0.51)), 'nein', 'late: at/above 0.5');
});

test('decideVote: suspicious nominee (last elected Chancellor + 3+ Fascist enacted) flips bots skeptical', () => {
  const suspicious = makeGame({
    count: 5,
    overrides: {
      presidentCandidateId: 'p3',
      lastElectedChancellorId: 'p3',
      fascistPolicies: 3,
    },
  });
  assert.ok(bot.nomineeIsSuspicious(suspicious));
  const liberal = suspicious.players[2];
  const hitler = makeGame({ count: 5, roles: { 0: 'hitler' } });
  hitler.presidentCandidateId = 'p3';
  hitler.lastElectedChancellorId = 'p3';
  hitler.fascistPolicies = 3;
  assert.ok(bot.nomineeIsSuspicious(hitler));
  // Liberal: P(ja)=0.25 against a suspicious nominee.
  assert.equal(bot.decideVote(suspicious, liberal, rngAlways(0.24)), 'ja');
  assert.equal(bot.decideVote(suspicious, liberal, rngAlways(0.26)), 'nein');
  // Fascist-aligned: P(ja)=0.5.
  hitler.players[1].role = 'fascist';
  const fascBot = hitler.players[1];
  assert.equal(bot.decideVote(hitler, fascBot, rngAlways(0.49)), 'ja');
  assert.equal(bot.decideVote(hitler, fascBot, rngAlways(0.51)), 'nein');
  // Not suspicious without BOTH conditions.
  const notSusp = makeGame({ count: 5, overrides: { presidentCandidateId: 'p3', lastElectedChancellorId: 'p3', fascistPolicies: 2 } });
  assert.equal(bot.nomineeIsSuspicious(notSusp), false);
  const notSusp2 = makeGame({ count: 5, overrides: { presidentCandidateId: 'p3', lastElectedChancellorId: 'p4', fascistPolicies: 5 } });
  assert.equal(bot.nomineeIsSuspicious(notSusp2), false);
});

test('decideVote: always returns a valid vote across many seeds and both alignments', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const rng = mulberry32(seed);
    const game = makeGame({ count: 7, roles: { 0: 'hitler', 1: 'fascist' } });
    for (const p of game.players) {
      const vote = bot.decideVote(game, p, rng);
      assert.ok(vote === 'ja' || vote === 'nein', `seed ${seed} ${p.id}: ${vote}`);
    }
  }
});

// ============================================================================
// Part 1: unit tests — nomination
// ============================================================================

test('decideNominationTarget: always eligible, never self, avoids Hitler while Fascist-aligned bots know him (<3 Fascist)', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const rng = mulberry32(seed);
    // 7p distribution: Hitler p0, Fascists p1+p2; the DECIDING president is
    // the SITTING president (p2) — as in a real game, where planBotAction
    // only asks the sitting president.
    const game = makeGame({ count: 7, roles: { 0: 'hitler', 1: 'fascist', 2: 'fascist' } });
    game.presidentIndex = 2;
    const president = game.players[2];
    assert.equal(game.fascistPolicies, 0, 'early game: <3 Fascist enacted');
    for (let i = 0; i < 5; i++) {
      const targetId = bot.decideNominationTarget(game, president, rng);
      assert.ok(targetId, 'a target exists');
      assert.notEqual(targetId, president.id, 'never self (self-nomination ban)');
      assert.ok(logic.isChancellorEligible(game, targetId), 'target must be eligible');
      const target = logic.findPlayer(game, targetId);
      assert.notEqual(target.role, 'hitler', 'Hitler-knowing bots avoid Hitler while <3 Fascist');
    }
  }
});

test('decideNominationTarget: with 3+ Fascist enacted, Hitler is a permitted (not avoided) pick', () => {
  const game = makeGame({ count: 7, roles: { 0: 'hitler', 1: 'fascist', 2: 'fascist' } });
  game.presidentIndex = 1; // sitting president p1 (Fascist, knows Hitler)
  game.fascistPolicies = 3;
  const president = game.players[1];
  const rng = mulberry32(1234);
  for (let i = 0; i < 30; i++) {
    const targetId = bot.decideNominationTarget(game, president, rng);
    assert.ok(logic.isChancellorEligible(game, targetId));
    assert.notEqual(targetId, president.id);
  }
  // The avoidance filter is the ONLY difference: with a non-Hitler eligible
  // pool and the filter off, Hitler must appear sometimes across seeds.
  let sawHitler = false;
  for (let seed = 1; seed <= 50 && !sawHitler; seed++) {
    const r = mulberry32(seed * 977);
    const t = bot.decideNominationTarget(game, president, r);
    if (t === 'p0') sawHitler = true;
  }
  assert.ok(sawHitler, 'with >=3 Fascist, bots do NOT avoid Hitler');
});

test('decideNominationTarget: null when nobody is eligible (defensive)', () => {
  // p0 = sitting President, p1 = last elected Chancellor, p2 = executed.
  const game = makeGame({
    count: 3,
    overrides: { lastElectedChancellorId: 'p1', lastElectedPresidentId: 'p0' },
  });
  game.players[0].role = 'liberal';
  game.players[2].isAlive = false;
  assert.equal(bot.decideNominationTarget(game, game.players[0], rngAlways(0.5)), null);
});

// ============================================================================
// Part 1: unit tests — legislative session tile choices
// ============================================================================

test('decidePresidentDiscard: Liberal bots dump Fascist tiles, Fascist bots dump Liberal tiles', () => {
  const lib = makeGame({ count: 5 }).players[0];
  const fasc = makeGame({ count: 5, roles: { 0: 'fascist' } }).players[0];
  const libGame = makeGame({ count: 5 });
  const fascGame = makeGame({ count: 5, roles: { 0: 'fascist' } });

  libGame.presidentCards = ['fascist', 'liberal', 'liberal'];
  assert.equal(bot.decidePresidentDiscard(libGame, lib, rngAlways(0.5)), 0, 'liberal president dumps the Fascist');
  libGame.presidentCards = ['liberal', 'liberal', 'fascist'];
  assert.equal(bot.decidePresidentDiscard(libGame, lib, rngAlways(0.5)), 2, 'index of the Fascist');

  fascGame.presidentCards = ['liberal', 'fascist', 'fascist'];
  assert.equal(bot.decidePresidentDiscard(fascGame, fasc, rngAlways(0.5)), 0, 'fascist president dumps the Liberal');

  // No preference (all tiles identical): any valid index, rng-driven.
  const allLib = makeGame({ count: 5 });
  allLib.presidentCards = ['liberal', 'liberal', 'liberal'];
  const idx = bot.decidePresidentDiscard(allLib, lib, mulberry32(7));
  assert.ok(Number.isInteger(idx) && idx >= 0 && idx <= 2, `random-but-valid index (${idx})`);
});

test('decideChancellorDiscard: Liberal bots enact the Liberal; Fascist bots enact Fascist only ~60% (with a choice)', () => {
  // Returns the DISCARD index; the other tile is enacted.
  const libGame = makeGame({ count: 5 });
  const fascGame = makeGame({ count: 5, roles: { 0: 'fascist' } });
  const lib = libGame.players[0];
  const fasc = fascGame.players[0];

  libGame.chancellorCards = ['liberal', 'fascist'];
  assert.equal(bot.decideChancellorDiscard(libGame, lib, rngAlways(0.5)), 1, 'liberal chancellor enacts index 0 (Liberal)');
  libGame.chancellorCards = ['fascist', 'liberal'];
  assert.equal(bot.decideChancellorDiscard(libGame, lib, rngAlways(0.5)), 0, 'liberal chancellor enacts the Liberal');

  // Fascist chancellor WITH a choice: P(enact Fascist)=0.6.
  fascGame.chancellorCards = ['liberal', 'fascist'];
  assert.equal(bot.decideChancellorDiscard(fascGame, fasc, rngAlways(0.3)), 0, 'rng<0.6 -> enact the Fascist (discard the Liberal)');
  assert.equal(bot.decideChancellorDiscard(fascGame, fasc, rngAlways(0.9)), 1, 'rng>=0.6 -> enact the Liberal (discard the Fascist)');
  // Verify the enacted tile really is what the discard implies.
  const tiles = ['liberal', 'fascist'];
  const discardIdx = bot.decideChancellorDiscard(fascGame, fasc, rngAlways(0.1));
  const enacted = tiles[discardIdx === 0 ? 1 : 0];
  assert.equal(enacted, 'fascist');

  // No choice (identical tiles): either discard enacts the same tile.
  libGame.chancellorCards = ['fascist', 'fascist'];
  assert.equal(bot.decideChancellorDiscard(libGame, lib, rngAlways(0.5)), 0);
});

test('decideChancellorDiscard: Fascist bots enact Fascist more often than not across seeds', () => {
  const fascGame = makeGame({ count: 5, roles: { 0: 'fascist' } });
  const fasc = fascGame.players[0];
  fascGame.chancellorCards = ['liberal', 'fascist'];
  let enactedFascist = 0;
  const N = 500;
  for (let seed = 1; seed <= N; seed++) {
    const discardIdx = bot.decideChancellorDiscard(fascGame, fasc, mulberry32(seed));
    const enacted = ['liberal', 'fascist'][discardIdx === 0 ? 1 : 0];
    if (enacted === 'fascist') enactedFascist += 1;
  }
  const rate = enactedFascist / N;
  assert.ok(rate > 0.5 && rate < 0.75, `enact-Fascist rate ${rate} should hover near 0.6 (occasionally-but-not-always)`);
});

// ============================================================================
// Part 1: unit tests — executive powers + planBotAction routing
// ============================================================================

test('decidePowerAction: valid target per power, exclusion rules respected', () => {
  const president = { id: 'p0', role: 'liberal', isAlive: true, isBot: true };
  for (let seed = 1; seed <= 10; seed++) {
    const rng = mulberry32(seed);
    const game = makeGame({ count: 7 });
    game.players[3].isAlive = false; // one executed player

    game.pendingPower = 'investigate';
    game.investigatedPlayerIds = ['p1', 'p2'];
    let a = bot.decidePowerAction(game, president, rng);
    assert.equal(a.eventName, 'use_investigate');
    assert.ok(!game.investigatedPlayerIds.includes(a.payload.targetId), 'never re-investigate');
    assert.ok(logic.findPlayer(game, a.payload.targetId).isAlive, 'investigate target alive');

    game.pendingPower = 'special_election';
    a = bot.decidePowerAction(game, president, rng);
    assert.equal(a.eventName, 'use_special_election');
    assert.notEqual(a.payload.targetId, president.id, 'Special Election requires ANY OTHER player');
    assert.ok(logic.findPlayer(game, a.payload.targetId).isAlive);

    game.pendingPower = 'execution';
    a = bot.decidePowerAction(game, president, rng);
    assert.equal(a.eventName, 'use_execution');
    assert.ok(logic.findPlayer(game, a.payload.targetId).isAlive, 'execution target alive (self allowed)');

    game.pendingPower = 'policy_peek';
    a = bot.decidePowerAction(game, president, rng);
    assert.equal(a.eventName, 'acknowledge_policy_peek');
    assert.deepEqual(a.payload, {});
  }
  // No pending power -> no action.
  const idle = makeGame({ count: 5 });
  assert.equal(bot.decidePowerAction(idle, president, rngAlways(0.5)), null);
});

test('decidePowerAction picks always satisfy the real gameActions guards', () => {
  // Feed each planned power action into the REAL action functions on a
  // matching armed game: every pick must be accepted.
  for (const power of ['investigate', 'special_election', 'execution']) {
    for (let seed = 1; seed <= 10; seed++) {
      const rng = mulberry32(seed * 31 + power.length);
      const game = makeGame({ count: 7 });
      const presidentId = logic.effectivePresidentId(game);
      game.phase = 'executive_action';
      game.pendingPower = power;
      const plan = bot.planBotAction(game, rng);
      assert.ok(plan, `${power}: a bot president is planned`);
      const fn = {
        investigate: actions.useInvestigate,
        special_election: actions.useSpecialElection,
        execution: actions.useExecution,
      }[power];
      const res = fn(game, plan.playerId, plan.payload);
      assert.ok(res.ok === true, `${power} seed ${seed}: rejected with ${res.code} ${res.message}`);
    }
  }
});

test('planBotAction: routes null for waiting/finished and human-only states', () => {
  const waiting = makeGame({ count: 5, phase: 'waiting' });
  assert.equal(bot.planBotAction(waiting), null);
  const finished = makeGame({ count: 5, phase: 'finished', overrides: { winner: 'liberal' } });
  assert.equal(bot.planBotAction(finished), null);

  const humanOnly = makeGame({ count: 5, bots: false });
  assert.equal(bot.planBotAction(humanOnly), null, 'nominating with a human president');
  humanOnly.phase = 'voting';
  assert.equal(bot.planBotAction(humanOnly), null, 'voting with only human voters');
  humanOnly.phase = 'legislative_president';
  humanOnly.presidentCards = ['liberal', 'liberal', 'liberal'];
  assert.equal(bot.planBotAction(humanOnly), null);
  humanOnly.phase = 'legislative_chancellor';
  humanOnly.chancellorId = 'p1';
  humanOnly.chancellorCards = ['liberal', 'fascist'];
  assert.equal(bot.planBotAction(humanOnly), null);
  humanOnly.phase = 'executive_action';
  humanOnly.pendingPower = 'execution';
  assert.equal(bot.planBotAction(humanOnly), null);
});

test('planBotAction: correct actor + event + legal payload per phase', () => {
  const rng = mulberry32(42);

  // nominating: bot president nominates an eligible other player.
  const nom = makeGame({ count: 5 });
  let plan = bot.planBotAction(nom, rng);
  assert.deepEqual(
    { playerId: plan.playerId, eventName: plan.eventName },
    { playerId: 'p0', eventName: 'nominate_chancellor' }
  );
  assert.ok(logic.isChancellorEligible(nom, plan.payload.chancellorId));
  assert.notEqual(plan.payload.chancellorId, 'p0');

  // voting: FIRST living, unvoted bot in seating order acts.
  const vote = makeGame({ count: 5 });
  vote.phase = 'voting';
  vote.presidentCandidateId = 'p1';
  vote.players[0].hasVoted = true; // human-equivalent first seat already voted
  vote.players[1].isBot = false;
  plan = bot.planBotAction(vote, rng);
  assert.equal(plan.playerId, 'p2', 'first unvoted BOT (p1 is human, p0 voted)');
  assert.equal(plan.eventName, 'cast_vote');
  assert.ok(['ja', 'nein'].includes(plan.payload.vote));
  vote.players[2].hasVoted = true;
  vote.players[3].hasVoted = true;
  vote.players[4].hasVoted = true;
  assert.equal(bot.planBotAction(vote, rng), null, 'no unvoted bot left');

  // legislative_president: bot president discards one of his 3 tiles.
  const lp = makeGame({ count: 5 });
  lp.phase = 'legislative_president';
  lp.presidentCards = ['liberal', 'fascist', 'fascist'];
  plan = bot.planBotAction(lp, rng);
  assert.equal(plan.playerId, 'p0');
  assert.equal(plan.eventName, 'president_discard');
  assert.ok(plan.payload.cardIndex >= 0 && plan.payload.cardIndex <= 2);
  // Liberal-aligned president with a Fascist in hand dumps it (deterministic check).
  plan = bot.planBotAction(lp, rngAlways(0.5));
  assert.equal(plan.payload.cardIndex, 1);

  // legislative_chancellor: the elected bot chancellor chooses.
  const lc = makeGame({ count: 5 });
  lc.phase = 'legislative_chancellor';
  lc.chancellorId = 'p2';
  lc.chancellorCards = ['liberal', 'fascist'];
  plan = bot.planBotAction(lc, rngAlways(0.5));
  assert.equal(plan.playerId, 'p2');
  assert.equal(plan.eventName, 'chancellor_discard');
  assert.equal(plan.payload.cardIndex, 1, 'liberal chancellor enacts the Liberal');
  // Human chancellor -> nobody acts.
  lc.players[2].isBot = false;
  assert.equal(bot.planBotAction(lc, rng), null);

  // executive_action: the bot president resolves the pending power.
  const ea = makeGame({ count: 7 });
  ea.phase = 'executive_action';
  for (const [power, event] of [
    ['investigate', 'use_investigate'],
    ['special_election', 'use_special_election'],
    ['execution', 'use_execution'],
    ['policy_peek', 'acknowledge_policy_peek'],
  ]) {
    ea.pendingPower = power;
    plan = bot.planBotAction(ea, rng);
    assert.equal(plan.playerId, 'p0');
    assert.equal(plan.eventName, event, `power ${power}`);
  }
});

test('planBotAction: every planned move is accepted by the real gameActions layer', () => {
  // Across many seeded games: plan -> apply -> never rejected, state advances.
  for (let seed = 1; seed <= 15; seed++) {
    const rng = mulberry32(seed * 101);
    const game = makeGame({ count: 7, roles: { 0: 'hitler', 1: 'fascist' } });
    let steps = 0;
    while (game.phase !== 'finished' && ++steps < 500) {
      const plan = bot.planBotAction(game, rng);
      assert.ok(plan, `seed ${seed}: a bot must be able to act in phase ${game.phase}`);
      const fn = {
        nominate_chancellor: actions.nominateChancellor,
        cast_vote: actions.castVote,
        president_discard: actions.presidentDiscard,
        chancellor_discard: actions.chancellorDiscard,
        use_investigate: actions.useInvestigate,
        use_special_election: actions.useSpecialElection,
        use_execution: actions.useExecution,
        acknowledge_policy_peek: actions.acknowledgePolicyPeek,
      }[plan.eventName];
      assert.ok(fn, `unknown planned event ${plan.eventName}`);
      const res = fn(game, plan.playerId, plan.payload);
      assert.ok(res.ok === true, `seed ${seed} step ${steps}: ${plan.eventName} rejected (${res.code}: ${res.message}) phase=${game.phase}`);
    }
    assert.equal(game.phase, 'finished', `seed ${seed}: game terminated`);
  }
});

// ============================================================================
// Part 2: integration — FULL all-bot games through the REAL socket layer
// ============================================================================

let sockSeq = 0;

function createFakeIo() {
  const rooms = new Map(); // roomId -> Set<socket>
  const connectionHandlers = [];
  const io = {
    _rooms: rooms,
    on(event, fn) {
      assert.equal(event, 'connection');
      connectionHandlers.push(fn);
    },
    in(roomId) {
      return {
        async fetchSockets() {
          return Array.from(rooms.get(roomId) || []);
        },
        emit(event, payload) {
          for (const s of rooms.get(roomId) || []) s.emit(event, payload);
        },
      };
    },
    to(roomId) {
      return io.in(roomId);
    },
    _connect(socket) {
      for (const fn of connectionHandlers) fn(socket);
    },
  };
  return io;
}

function createFakeSocket(io) {
  const socket = {
    id: `sock${++sockSeq}`,
    data: {},
    handlers: Object.create(null),
    emitted: [],
    join(room) {
      if (!io._rooms.has(room)) io._rooms.set(room, new Set());
      io._rooms.get(room).add(socket);
      return Promise.resolve();
    },
    emit(event, payload) {
      socket.emitted.push({ event, payload });
    },
    on(event, fn) {
      socket.handlers[event] = fn;
    },
  };
  return socket;
}

function silentLog(errors, warns) {
  return {
    log() {},
    warn: (...args) => warns.push(args),
    error: (...args) => errors.push(args),
  };
}

function sendEvent(socket, event, payload) {
  assert.ok(socket.handlers[event], `handler registered for ${event}`);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`ack timeout for ${event}`)), 10000);
    socket.handlers[event](payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tileTotal(game) {
  return (
    game.deck.length +
    game.discard.length +
    game.presidentCards.length +
    game.chancellorCards.length +
    game.liberalPolicies +
    game.fascistPolicies
  );
}

// Run ONE complete all-bot game through the real dispatch layer and verify
// termination, a valid winner, the tile invariant throughout, and no-panic.
async function runAllBotGame(count, room) {
  const io = createFakeIo();
  const errors = [];
  const warns = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, {
    log: silentLog(errors, warns),
    botDelay: { min: 0, max: 1 }, // near-zero human-like delay: tests stay fast
  });

  // No-panic collectors: nothing may escape to the process level.
  const uncaught = [];
  const onUncaught = (e) => uncaught.push(e);
  const onRejection = (r) => uncaught.push(r);
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);

  try {
    // All seats join as BOTS through the real join_room (isBot wiring).
    const sockets = [];
    for (let i = 0; i < count; i++) {
      const s = createFakeSocket(io);
      io._connect(s);
      const res = await sendEvent(s, 'join_room', { roomId: room, username: `bot${i}`, isBot: true });
      assert.equal(res.ok, true, `join bot${i}: ${JSON.stringify(res)}`);
      sockets.push(s);
    }
    const joined = store._games.get(room);
    assert.ok(joined.players.every((p) => p.isBot === true), 'every seat is a wired bot');

    // Start through the real socket layer; from here the game plays itself.
    const startRes = await sendEvent(sockets[0], 'start_game', {});
    assert.equal(startRes.ok, true, `start_game: ${JSON.stringify(startRes)}`);

    // Watch the tile-accounting invariant while the bots play, then finish.
    let samples = 0;
    let final = null;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      await sleep(2);
      const g = store._games.get(room);
      samples += 1;
      assert.equal(tileTotal(g), 17, `tile accounting broken at sample ${samples} (phase ${g.phase}, total ${tileTotal(g)})`);
      if (g.phase === 'finished') {
        final = g;
        break;
      }
    }
    assert.ok(final, `${count}p all-bot game did not reach 'finished' within the deadline`);

    // Terminal state is valid (same consistency mapping as the engine fuzz).
    assert.ok(['liberal', 'fascist'].includes(final.winner), `winner set (${final.winner})`);
    assert.ok(
      ['hitler_executed', 'hitler_chancellor', 'liberal_policies', 'fascist_policies'].includes(final.winCondition),
      `winCondition set (${final.winCondition})`
    );
    if (final.winCondition === 'liberal_policies') {
      assert.equal(final.winner, 'liberal');
      assert.equal(final.liberalPolicies, 5);
    }
    if (final.winCondition === 'fascist_policies') {
      assert.equal(final.winner, 'fascist');
      assert.equal(final.fascistPolicies, 6);
    }
    if (final.winCondition === 'hitler_executed') assert.equal(final.winner, 'liberal');
    if (final.winCondition === 'hitler_chancellor') assert.equal(final.winner, 'fascist');
    assert.equal(final.state, 'finished');
    assert.equal(tileTotal(final), 17, 'final tile accounting');
    assert.equal(final.presidentCards.length + final.chancellorCards.length, 0, 'no tiles in limbo at game end');
    assert.ok(final.electionTracker >= 0 && final.electionTracker <= 3);

    // Every seat saw the full filtered stream and the game-over reveal.
    for (let i = 0; i < sockets.length; i++) {
      const s = sockets[i];
      const updates = s.emitted.filter((e) => e.event === 'game_update');
      assert.ok(updates.length > 0, `bot${i} received game_update broadcasts`);
      const last = updates[updates.length - 1].payload;
      assert.equal(last.phase, 'finished');
      assert.equal(last.winner, final.winner);
      // The serializer already filters roles per recipient — a leaked raw
      // deck/discard array would break the STS hard requirement.
      assert.equal(last.deck, undefined, 'no raw deck leak');
      assert.equal(last.discard, undefined, 'no raw discard leak');
      const overs = s.emitted.filter((e) => e.event === 'game_over');
      assert.equal(overs.length, 1, `bot${i}: exactly one game_over`);
      assert.equal(overs[0].payload.winner, final.winner);
      assert.equal(overs[0].payload.winCondition, final.winCondition);
      assert.equal(Object.keys(overs[0].payload.roles).length, count, 'full role reveal');
    }

    // No-panic: nothing internal errored, nothing escaped to the process.
    assert.deepEqual(errors, [], `${count}p: no internal errors (first: ${JSON.stringify(errors[0] || null)})`);
    assert.deepEqual(uncaught, [], `${count}p: no uncaught exceptions / unhandled rejections`);
    return { winner: final.winner, condition: final.winCondition, samples };
  } finally {
    process.off('uncaughtException', onUncaught);
    process.off('unhandledRejection', onRejection);
  }
}

for (const count of [5, 7, 9]) {
  test(`integration: full ALL-BOT game at ${count} players runs to a valid winner through the real socket layer`, async () => {
    const out = await runAllBotGame(count, `bots-${count}`);
    assert.ok(out.winner, 'winner recorded');
  });
}