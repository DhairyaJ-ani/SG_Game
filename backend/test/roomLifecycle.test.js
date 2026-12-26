'use strict';

// ============================================================================
// roomLifecycle.test.js — room lifecycle management through the REAL socket
// dispatch layer (fake io + in-memory store), two features from the
// 2026-12-24 ops/security dispatch:
//   1. empty-room GC: when the last REAL (non-bot) player's socket disconnects,
//      the room is deleted from the store after a grace period; a reconnect
//      within the window cancels the deletion (rebind-by-username intact).
//   2. request_rematch: a finished game resets to a fresh 'waiting' state with
//      the SAME players, validated reject-before-mutate.
//   3. room-code case normalization (2026-12-26 live bug): mixed-cased room
//      codes must join the SAME room — one normalized key everywhere.
// Timer determinism follows the established suite pattern (botController.test/
// socketDispatch.test): near-zero injectable grace via attachSocketHandlers
// options + real-time sleeps with generous margins — no fake-timer infra.
// Run: node --test backend/test/
// ============================================================================

const test = require('node:test');
const assert = require('node:assert');
const { attachSocketHandlers } = require('../index');
const { createMemoryStore } = require('../store');

const GRACE_MS = 30; // injected grace for tests (production default: 45000)
const MARGIN_MS = 150; // real-time sleep margin: 5x the grace — CI-slow-safe

// --- fake socket.io (mirrors socketDispatch.test.js) ---------------------------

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

// Simulate a real socket.io disconnect: the socket LEAVES its rooms first,
// then the 'disconnect' handler fires (real socket.io fires 'disconnect' only
// after the socket has left all rooms — production code relies on this: the
// departing socket must be absent from fetchSockets() during the check).
function disconnectSocket(io, socket) {
  for (const set of io._rooms.values()) set.delete(socket);
  assert.equal(typeof socket.handlers.disconnect, 'function', 'disconnect handler registered');
  socket.handlers.disconnect();
}

function silentLog(errors, warns) {
  return {
    log() {},
    warn: (...args) => (warns || []).push(args),
    error: (...args) => errors.push(args),
  };
}

// Let every queued promise continuation (room-lock chains, broadcasts) settle.
function flush(times = 60) {
  let p = Promise.resolve();
  for (let i = 0; i < times; i++) {
    p = p.then(() => new Promise((resolve) => setImmediate(resolve)));
  }
  return p;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Dispatch one event and wait for its ack (with a hang guard).
async function send(socket, event, payload) {
  assert.ok(socket.handlers[event], `handler registered for ${event}`);
  const result = { response: undefined, ackCount: 0 };
  const acked = new Promise((resolve) => {
    socket.handlers[event](payload, (res) => {
      result.ackCount += 1;
      result.response = res;
      resolve();
    });
  });
  const timeout = new Promise((_, reject) => {
    setTimeout(() => reject(new Error(`ack timeout for ${event}`)), 3000);
  });
  await Promise.race([acked, timeout]);
  await flush();
  return result;
}

function attach(io, store, errors, warns, graceMs = GRACE_MS, botDelay = { min: 0, max: 1 }) {
  attachSocketHandlers(io, store, {
    log: silentLog(errors, warns),
    botDelay, // default near-zero (same as botController tests); callers that
    // drive bot seats' actions EXPLICITLY pass a huge delay instead — see the
    // QA-repro test's comment for the race this avoids.
    emptyRoomGraceMs: graceMs, // near-zero grace: deletion tests stay fast
  });
}

// Join one seat (human or bot) and return its socket. Bot seats get a socket
// in the test harness purely so votes/actions can be emitted deterministically
// (production bots act through the controller with no socket).
async function joinSeat(io, room, username, isBot) {
  const s = createFakeSocket(io);
  io._connect(s);
  const res = await send(s, 'join_room', isBot ? { roomId: room, username, isBot: true } : { roomId: room, username });
  assert.equal(res.response.ok, true, `join ${username}@${room}: ${JSON.stringify(res.response)}`);
  assert.equal(res.ackCount, 1);
  return s;
}

// Join one human socket into a room; returns the socket + ack response.
async function joinHuman(io, room, username) {
  const s = createFakeSocket(io);
  io._connect(s);
  const res = await send(s, 'join_room', { roomId: room, username });
  assert.equal(res.response.ok, true, `join ${username}@${room}: ${JSON.stringify(res.response)}`);
  assert.equal(res.ackCount, 1);
  return s;
}

// ============================================================================
// Item 1: empty-room GC
// ============================================================================

test('empty-room GC: last real player disconnects -> room deleted after the grace period', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attach(io, store, errors);

  const s1 = await joinHuman(io, 'gc-del', 'alice');
  assert.ok(store._games.has('gc-del'), 'game exists while a player is connected');

  disconnectSocket(io, s1);
  await flush();
  // Grace has NOT elapsed yet at the moment of disconnect — the room must
  // survive the check itself (deletion is scheduled, not instant).
  assert.ok(store._games.has('gc-del'), 'room survives the disconnect instant (grace window open)');

  await sleep(GRACE_MS + MARGIN_MS);
  await flush();
  assert.equal(store._games.has('gc-del'), false, 'room deleted after the grace period elapsed');
  assert.deepEqual(errors, [], 'no internal errors');
});

test('empty-room GC: reconnect within the grace window cancels deletion and rebinds the same player id', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attach(io, store, errors);

  const s1 = await joinHuman(io, 'gc-cancel', 'alice');
  const playerIdBefore = s1.data.playerId;
  disconnectSocket(io, s1);

  // Reconnect WELL inside the grace window: rebind-by-username (ruling A5).
  const s2 = await joinHuman(io, 'gc-cancel', 'alice');
  assert.equal(s2.data.playerId, playerIdBefore, 'reconnect rebinds the SAME stable player id');
  assert.equal(s2.data.roomId, 'gc-cancel');

  await sleep(GRACE_MS * 4 + MARGIN_MS); // far past any possible grace period
  await flush();
  assert.ok(store._games.has('gc-cancel'), 'room NOT deleted: the reconnect cancelled the pending deletion');
  assert.deepEqual(errors, [], 'no internal errors');
});

test('empty-room GC: no deletion while another real player is still connected; deletes when the last one leaves', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attach(io, store, errors);

  const s1 = await joinHuman(io, 'gc-two', 'alice');
  const s2 = await joinHuman(io, 'gc-two', 'bob');

  disconnectSocket(io, s1); // one of two real players gone
  await sleep(GRACE_MS * 3 + MARGIN_MS);
  await flush();
  assert.ok(store._games.has('gc-two'), 'room survives while bob is still connected');

  disconnectSocket(io, s2); // the LAST real player
  await sleep(GRACE_MS + MARGIN_MS);
  await flush();
  assert.equal(store._games.has('gc-two'), false, 'room deleted once the last real player is gone');
  assert.deepEqual(errors, [], 'no internal errors');
});

test('empty-room GC: bots do not keep a room alive (bots have no real sockets)', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attach(io, store, errors);

  const human = await joinHuman(io, 'gc-bots', 'alice');
  // Two BOT seats joined through the real isBot wiring — each with its own
  // socket present in the room (the QA-fill pattern from botController tests).
  for (let i = 0; i < 2; i++) {
    const b = createFakeSocket(io);
    io._connect(b);
    const res = await send(b, 'join_room', { roomId: 'gc-bots', username: `bot${i}`, isBot: true });
    assert.equal(res.response.ok, true);
  }
  assert.equal(io._rooms.get('gc-bots').size, 3, 'all three sockets are in the room');

  disconnectSocket(io, human); // the ONLY real player leaves; bot sockets remain
  await sleep(GRACE_MS + MARGIN_MS);
  await flush();
  assert.equal(store._games.has('gc-bots'), false, 'room deleted: zero REAL players connected (bots do not count)');
  assert.deepEqual(errors, [], 'no internal errors');
});

test('empty-room GC: a socket that never joined a room is a no-op on disconnect', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attach(io, store, errors);

  const s = createFakeSocket(io);
  io._connect(s); // no join_room: socket.data.roomId stays unset
  disconnectSocket(io, s);
  await sleep(GRACE_MS + MARGIN_MS);
  await flush();
  assert.equal(store._games.size, 0, 'no rooms exist or were touched');
  assert.deepEqual(errors, [], 'no internal errors');
});

test('empty-room GC: an all-bot game mid-play is deleted cleanly once every socket is gone (bot-timer race covered)', async () => {
  const io = createFakeIo();
  const errors = [];
  const warns = [];
  const store = createMemoryStore();
  attach(io, store, errors, warns);

  // No-panic collectors: nothing may escape to the process level (pattern
  // from the botController all-bot game test).
  const uncaught = [];
  const onUncaught = (e) => uncaught.push(e);
  const onRejection = (r) => uncaught.push(r);
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);

  try {
    const sockets = [];
    for (let i = 0; i < 5; i++) {
      const s = createFakeSocket(io);
      io._connect(s);
      const res = await send(s, 'join_room', { roomId: 'gc-botgame', username: `bot${i}`, isBot: true });
      assert.equal(res.response.ok, true);
      sockets.push(s);
    }
    const startRes = await send(sockets[0], 'start_game', {});
    assert.equal(startRes.response.ok, true, `start_game: ${JSON.stringify(startRes.response)}`);

    // Let the bot chain run a few actions (near-zero delays), then pull every
    // socket — the room is now doomed (zero REAL players ever... here zero
    // REAL players at all) and deletion must fire cleanly even with bot
    // timers in flight / pending.
    await sleep(10);
    for (const s of sockets) disconnectSocket(io, s);
    await sleep(GRACE_MS + MARGIN_MS);
    await flush();

    assert.equal(store._games.has('gc-botgame'), false, 'doomed bot-only room was deleted');
    assert.deepEqual(errors, [], 'no internal errors through the whole deletion race');
    assert.deepEqual(uncaught, [], 'nothing escaped to the process level');
    // Warns are ALLOWED here: a bot dispatch landing after the delete takes
    // the documented private-game_error no-socket path (log.warn) — benign.
  } finally {
    process.removeListener('uncaughtException', onUncaught);
    process.removeListener('unhandledRejection', onRejection);
  }
});
// ============================================================================
// Item 2: request_rematch through the REAL dispatch layer (index.js wiring)
// ============================================================================

// Put the room's game into a dirty FINISHED state directly in the store (the
// dispatch layer reads whatever the store returns — same as a real game that
// just ended).
function forceFinished(store, roomId, count) {
  const game = store._games.get(roomId);
  assert.ok(game, 'game must exist before forcing finished');
  game.phase = 'finished';
  game.state = 'finished';
  game.winner = 'liberal';
  game.winCondition = 'liberal_policies';
  game.liberalPolicies = 5;
  game.fascistPolicies = 3;
  game.vetoUnlocked = true;
  game.players.forEach((p) => { p.role = 'fascist'; p.isAlive = false; p.hasVoted = true; p.currentVote = 'nein'; });
  game.players[0].isAlive = true; // keep at least one "alive" for realism
}

test('request_rematch: full round-trip through the socket layer — finished -> rematch -> waiting -> start_game, and rejection while in progress', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attach(io, store, errors);

  const sockets = [];
  for (let i = 0; i < 5; i++) {
    sockets.push(await joinHuman(io, 'rematch', `p${i}`));
  }
  assert.ok(store._games.has('rematch'), 'game created on first join');

  // --- happy path: finished game rematches to a fresh waiting state ---
  forceFinished(store, 'rematch', 5);
  const res = await send(sockets[0], 'request_rematch', {});
  assert.equal(res.response.ok, true, `rematch ack: ${JSON.stringify(res.response)}`);
  const after = store._games.get('rematch');
  assert.equal(after.phase, 'waiting', 'phase reset to waiting');
  assert.equal(after.deck.length, 17, 'fresh deck');
  assert.deepEqual(after.discard, [], 'discard cleared');
  assert.equal(after.winner, null, 'winner cleared');
  assert.equal(after.players.length, 5, 'roster kept');
  assert.ok(after.players.every((p) => p.role === null && p.isAlive === true), 'per-player state cleared');

  // --- the EXISTING start_game flow then works unchanged ---
  const start = await send(sockets[0], 'start_game', {});
  assert.equal(start.response.ok, true, `start_game after rematch: ${JSON.stringify(start.response)}`);
  assert.equal(store._games.get('rematch').phase, 'nominating');

  // --- rejection path: rematch mid-game is refused, game untouched ---
  const before = structuredClone(store._games.get('rematch'));
  const rej = await send(sockets[0], 'request_rematch', {});
  assert.equal(rej.response.ok, false, 'rematch must be rejected mid-game');
  assert.equal(rej.response.code, 'WRONG_PHASE');
  assert.deepEqual(store._games.get('rematch'), before, 'game byte-identical on rejection');
  assert.deepEqual(errors, [], 'no internal errors');
});

test('request_rematch: a finished game below 5 players is rejected at the socket layer with a clear message', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attach(io, store, errors);

  const sockets = [];
  for (let i = 0; i < 5; i++) {
    sockets.push(await joinHuman(io, 'rematch-small', `p${i}`));
  }
  forceFinished(store, 'rematch-small', 5);
  store._games.get('rematch-small').players.pop(); // roster dropped below 5 since the game ended

  const rej = await send(sockets[0], 'request_rematch', {});
  assert.equal(rej.response.ok, false, 'below-5 rematch must be rejected');
  assert.equal(rej.response.code, 'WRONG_PHASE');
  assert.match(rej.response.message, /5-10/);
  assert.equal(store._games.get('rematch-small').phase, 'finished', 'game stays finished on rejection');
  assert.deepEqual(errors, [], 'no internal errors');
});

// ============================================================================
// QA-incident repro (2026-12-24 live browser QA): the exact reported session —
// 5 players (QATester + Bot1..4), Bot4 EXECUTED mid-game, game ends via 5
// Liberal policies, player hits "Rematch", reloads, rejoins. Asserts through
// the REAL dispatch layer:
//   (a) the execution -> liberal-victory flow keeps the document intact
//       (5 players throughout; the executed seat stays, isAlive=false);
//   (b) a player who RELOADS and rejoins a FINISHED room is re-sent the
//       game_over reveal — without it, GameOver.jsx's placeholder branch
//       ("waiting for the final role reveal…") is a dead end: no table, no
//       Rematch button (the exact QA-reported stuck state);
//   (c) the rematch from the reconnected socket yields a clean 'waiting'
//       room with ALL FIVE original players (incl. revived Bot4), and the
//       existing start_game flow then works.
// The reveal re-send assertion (b) is the red-before-fix pin: join_room must
// re-emit game_over for finished rooms (backend fix, 2026-12-24).
// ============================================================================

test('QA repro: execution -> liberal-policy victory -> rejoin finished room -> rematch keeps all 5 players', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  // graceMs 5000: generous — the rejoin step disconnects every socket and the
  // test finishes in milliseconds. botDelay HUGE (10s): this test drives the
  // bot seats' actions EXPLICITLY, but the production bot scheduler also
  // fires after every successful action (index.js scheduleBotIfAny) — with
  // the default 0-1ms test delay it would nominate/vote on its own DURING
  // send()'s flush window and race the explicit actions (observed ~1-in-8:
  // phase already 'voting' at the post-execution assertion, 2026-12-24).
  // Timers are unref'd, so a 10s delay simply never fires inside the test
  // and never holds the process open.
  attach(io, store, errors, [], 5000, { min: 10000, max: 11000 });

  // Seats: QATester (human) + Bot1..Bot4 — join order = seating order.
  const human = await joinHuman(io, 'qa-repro', 'QATester');
  const botSockets = [];
  for (let i = 1; i <= 4; i++) botSockets.push(await joinSeat(io, 'qa-repro', `Bot${i}`, true));

  // Craft the QA mid-game state, tile-invariant-consistent (deck+discard+
  // enacted == 17 at every step): 4L+4F enacted (8), deck 9 = [L,L,F | F x6]
  // (the president draws the top 3), pendingPower=execution with QATester as
  // sitting president, presidentIndex=0. Roles follow the exact 5p
  // composition (3L+1F+1H): QATester=L, Bot1=F, Bot2=L, Bot3=hitler,
  // Bot4=L — so executing Bot4 does NOT end the game (he is not Hitler) and
  // the Hitler-as-Chancellor instant win cannot fire (Bot2 is the Chancellor).
  const doc = store._games.get('qa-repro');
  const ids = doc.players.map((p) => p.id);
  const roles = ['liberal', 'fascist', 'liberal', 'hitler', 'liberal'];
  doc.players.forEach((p, i) => {
    p.role = roles[i];
    p.isAlive = true;
    p.hasVoted = false;
    p.currentVote = null;
  });
  Object.assign(doc, {
    state: 'playing',
    phase: 'executive_action',
    pendingPower: 'execution',
    presidentIndex: 0,
    liberalPolicies: 4,
    fascistPolicies: 4,
    electionTracker: 0,
    vetoUnlocked: false,
    deck: ['liberal', 'liberal', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist', 'fascist'],
    discard: [],
    presidentCards: [],
    chancellorCards: [],
    lastElectedPresidentId: null,
    lastElectedChancellorId: null,
    winner: null,
    winCondition: null,
  });

  // 1) QATester (sitting president holding the execution power) executes
  //    Bot4 mid-game. The seat STAYS in the roster with isAlive=false.
  const exec = await send(human, 'use_execution', { targetId: ids[4] });
  assert.equal(exec.response.ok, true, `use_execution: ${JSON.stringify(exec.response)}`);
  let g = store._games.get('qa-repro');
  assert.equal(g.players.length, 5, 'roster still 5 after an execution');
  assert.equal(g.players.find((p) => p.id === ids[4]).isAlive, false, 'Bot4 is dead but still seated');
  assert.equal(g.phase, 'nominating', 'a fresh election begins after the execution');

  // 2) Bot1 (the rotated-in president) nominates Bot2; all 4 LIVING players
  //    vote ja (3 needed) -> elected; the president draws the stacked top 3.
  const nom = await send(botSockets[0], 'nominate_chancellor', { chancellorId: ids[2] });
  assert.equal(nom.response.ok, true, `nominate_chancellor: ${JSON.stringify(nom.response)}`);
  for (const s of [human, botSockets[0], botSockets[1], botSockets[2]]) {
    const v = await send(s, 'cast_vote', { vote: 'ja' });
    assert.equal(v.response.ok, true, `cast_vote: ${JSON.stringify(v.response)}`);
  }
  g = store._games.get('qa-repro');
  assert.equal(g.phase, 'legislative_president');
  assert.deepEqual(g.presidentCards, ['liberal', 'liberal', 'fascist'], 'stacked top-3 draw');
  assert.equal(g.deck.length + g.discard.length + g.liberalPolicies + g.fascistPolicies
    + g.presidentCards.length + g.chancellorCards.length, 17, 'tile invariant mid-legislative');

  // 3) Bot1 discards the Fascist; Bot2 enacts a Liberal -> 5th Liberal ->
  //    LIBERAL VICTORY (QA's exact ending), game_over reveal fires.
  const pd = await send(botSockets[0], 'president_discard', { cardIndex: 2 });
  assert.equal(pd.response.ok, true, `president_discard: ${JSON.stringify(pd.response)}`);
  g = store._games.get('qa-repro');
  assert.equal(g.phase, 'legislative_chancellor');
  const cd = await send(botSockets[1], 'chancellor_discard', { cardIndex: 0 });
  assert.equal(cd.response.ok, true, `chancellor_discard: ${JSON.stringify(cd.response)}`);
  g = store._games.get('qa-repro');
  assert.equal(g.phase, 'finished');
  assert.equal(g.winner, 'liberal');
  assert.equal(g.winCondition, 'liberal_policies');
  assert.equal(g.liberalPolicies, 5);
  assert.equal(g.deck.length + g.discard.length + g.liberalPolicies + g.fascistPolicies, 17, 'tile invariant at game end');
  assert.equal(g.players.length, 5, 'roster still 5 at game end');

  const reveal = human.emitted.filter((e) => e.event === 'game_over').pop();
  assert.ok(reveal, 'game_over reveal emitted at game end');
  assert.equal(reveal.payload.players.length, 5, 'reveal covers all 5 players (QA saw the executed Bot4 row)');
  assert.equal(reveal.payload.players.find((p) => p.id === ids[4]).isAlive, false);

  // 4) QA's reload+rejoin: EVERY socket disconnects (full page reload), a
  //    new socket rejoins as QATester. It must rebind the SAME stable player
  //    id AND be re-sent the game_over reveal — without the re-send the
  //    GameOver placeholder is a dead end (no table, no Rematch button).
  for (const s of [human, ...botSockets]) disconnectSocket(io, s);
  await flush();
  const rejoined = createFakeSocket(io);
  io._connect(rejoined);
  const joinRes = await send(rejoined, 'join_room', { roomId: 'qa-repro', username: 'QATester' });
  assert.equal(joinRes.response.ok, true, `rejoin: ${JSON.stringify(joinRes.response)}`);
  assert.equal(joinRes.response.playerId, ids[0], 'rebind to the SAME stable player id');
  const reveal2 = rejoined.emitted.filter((e) => e.event === 'game_over').pop();
  assert.ok(reveal2, 'reconnected socket receives the game_over reveal (rejoin must not dead-end)');
  assert.equal(reveal2.payload.players.length, 5, 'the re-sent reveal covers all 5 players');

  g = store._games.get('qa-repro');
  assert.equal(g.phase, 'finished', 'the rejoin left the document untouched');
  assert.equal(g.players.length, 5, 'the rejoin did not touch the roster');

  // 5) Rematch from the RECONNECTED socket: a clean 'waiting' room with ALL
  //    FIVE original players (incl. the previously-executed Bot4, revived).
  const rm = await send(rejoined, 'request_rematch', {});
  assert.equal(rm.response.ok, true, `request_rematch: ${JSON.stringify(rm.response)}`);
  g = store._games.get('qa-repro');
  assert.equal(g.phase, 'waiting');
  assert.equal(g.state, 'waiting');
  assert.equal(g.roomId, 'qa-repro');
  assert.equal(g.players.length, 5, 'ALL 5 players kept (incl. executed Bot4)');
  assert.deepEqual(g.players.map((p) => p.id), ids, 'same stable ids in the same seats');
  const revived = g.players.find((p) => p.id === ids[4]);
  assert.ok(revived, 'Bot4 present after the rematch');
  assert.equal(revived.isAlive, true, 'Bot4 revived');
  assert.equal(revived.role, null, 'Bot4 role cleared');
  assert.equal(revived.hasVoted, false);
  assert.equal(revived.currentVote, null);
  assert.equal(g.deck.length, 17, 'fresh deck');
  assert.equal(g.deck.filter((t) => t === 'liberal').length, 6, 'deck composition: 6 liberal');
  assert.equal(g.deck.filter((t) => t === 'fascist').length, 11, 'deck composition: 11 fascist');
  assert.deepEqual(g.discard, [], 'discard cleared');
  assert.equal(g.winner, null);
  assert.equal(g.winCondition, null);
  assert.equal(g.liberalPolicies, 0);
  assert.equal(g.fascistPolicies, 0);
  assert.equal(g.electionTracker, 0);
  assert.equal(g.vetoUnlocked, false);
  assert.deepEqual(g.investigatedPlayerIds, []);
  assert.equal(g.pendingPower, null);
  assert.deepEqual(g.presidentCards, []);
  assert.deepEqual(g.chancellorCards, []);
  assert.equal(g.lastElectedPresidentId, null);
  assert.equal(g.lastElectedChancellorId, null);

  // 6) The EXISTING start_game flow then works with the revived roster.
  const start = await send(rejoined, 'start_game', {});
  assert.equal(start.response.ok, true, `start_game after rematch: ${JSON.stringify(start.response)}`);
  g = store._games.get('qa-repro');
  assert.equal(g.phase, 'nominating');
  assert.ok(g.players.every((p) => p.role), 'roles reassigned for the new game');
  assert.equal(g.players.find((p) => p.id === ids[4]).isAlive, true, 'Bot4 alive for the new game');

  assert.deepEqual(errors, [], 'no internal errors through the whole QA-repro flow');
});

// ============================================================================
// Room-code case normalization (2026-12-26 LIVE bug): iOS Safari auto-
// capitalizes the first letter of the room-code input (no autoCapitalize
// attribute), so a mobile user typing "party1" produced "Party1" — and the
// backend trimmed but never case-normalized, so findGame('Party1') missed
// and createGame made a SECOND room: two users "in the same room" landed in
// two different rooms. Fix: ONE funnel — join_room normalizes (trim +
// lowercase) BEFORE the key feeds the room-lock map, store find/create,
// socket.data, socket.join, and the GC schedule/cancel maps; every consumer
// derives from that normalized value. This test pins the invariant.
// ============================================================================

test('room-code case normalization: mixed-cased codes join the SAME room, GC keys stay consistent, length cap still enforced', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attach(io, store, errors, []);

  // Three spellings of ONE code: capitalized-first, all-lower, padded+upper.
  const s1 = await joinHuman(io, 'PartyRoom', 'alice');
  const s2 = await joinHuman(io, 'partyroom', 'bob');
  const s3 = await joinHuman(io, '  PARTYROOM  ', 'carol');

  // CRITICAL pin: exactly ONE document, under the normalized lowercase key,
  // with all three players co-located. Pre-fix: three separate rooms
  // (findGame miss -> createGame per distinct casing).
  assert.equal(store._games.size, 1, `one room for every casing, got keys: ${JSON.stringify([...store._games.keys()])}`);
  const doc = store._games.get('partyroom');
  assert.ok(doc, 'room stored under the normalized lowercase key');
  assert.equal(doc.roomId, 'partyroom', 'stored document carries the normalized roomId');
  assert.equal(doc.players.length, 3, 'all three players in the SAME game document');
  assert.deepEqual(doc.players.map((p) => p.username), ['alice', 'bob', 'carol']);

  // GC key consistency: disconnect-time deletion scheduling/cancelling and
  // the store delete must all use the SAME normalized key (a casing mismatch
  // between schedule and cancel would leak or miss deletions).
  for (const s of [s1, s2, s3]) disconnectSocket(io, s);
  await flush();
  await sleep(GRACE_MS + MARGIN_MS);
  assert.equal(store._games.size, 0, 'room deleted through the normalized key after the grace window');
  assert.deepEqual(errors, [], 'no internal errors');

  // Length cap still enforced AFTER normalization: the cap measures the
  // STORED key (post trim+lowercase). 41 chars rejected; exactly-40 mixed-
  // case accepted and stored under its lowercase key.
  const io2 = createFakeIo();
  const store2 = createMemoryStore();
  attach(io2, store2, [], []);
  const over = createFakeSocket(io2);
  io2._connect(over);
  const resOver = await send(over, 'join_room', { roomId: 'C'.repeat(41), username: 'x' });
  assert.equal(resOver.response.ok, false, '41-char roomId rejected');
  assert.equal(resOver.response.code, 'INVALID_PAYLOAD');
  assert.equal(resOver.response.message, 'roomId too long (max 40 characters)');
  const exact = createFakeSocket(io2);
  io2._connect(exact);
  const resExact = await send(exact, 'join_room', { roomId: 'C'.repeat(39) + 'c', username: 'y' });
  assert.equal(resExact.response.ok, true, 'exactly-40 mixed-case roomId accepted');
  assert.ok(store2._games.has('c'.repeat(40)), '40-char mixed-case code stored under its lowercase key');
  assert.equal(store2._games.size, 1);
});
