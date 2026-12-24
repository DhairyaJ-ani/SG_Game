'use strict';

// ============================================================================
// socketDispatch.test.js — exercises the REAL socket dispatch layer
// (backend/index.js attachSocketHandlers) against fake io/sockets and the
// in-memory store. Verifies: join/rebind semantics, ack discipline, private
// error delivery, per-socket filtered broadcasts (no raw-state leaks),
// private power_result delivery, game_over, room-lock serialization under
// concurrency, and garbage-payload fuzzing (no crashes, no unhandled
// rejections, exactly one ack per client event).
// Run: node --test backend/test/
// ============================================================================

const test = require('node:test');
const assert = require('node:assert');
const { attachSocketHandlers, withRoomLock, onceAck } = require('../index');
const { createMemoryStore } = require('../store');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// --- fake socket.io -------------------------------------------------------------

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

function silentLog(errors) {
  return {
    log() {},
    warn() {},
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

// Fire an event WITHOUT waiting (for concurrency races); resolve with the ack.
function fire(socket, event, payload) {
  assert.ok(socket.handlers[event], `handler registered for ${event}`);
  const result = { response: undefined, ackCount: 0 };
  result.promise = new Promise((resolve) => {
    socket.handlers[event](payload, (res) => {
      result.ackCount += 1;
      result.response = res;
      resolve(result);
    });
  });
  return result;
}

// --- room helpers ------------------------------------------------------------------

async function setupRoom(io, store, count, room) {
  const sockets = [];
  const playerIds = [];
  for (let i = 0; i < count; i++) {
    const s = createFakeSocket(io);
    io._connect(s);
    const res = await send(s, 'join_room', { roomId: room, username: `alice${i}` });
    assert.equal(res.response.ok, true, `join alice${i}: ${JSON.stringify(res.response)}`);
    assert.match(res.response.playerId, UUID_RE, 'stable server-generated UUID player id');
    playerIds.push(res.response.playerId);
    sockets.push(s);
  }
  await flush();
  return {
    sockets,
    playerIds,
    byPlayerId: new Map(playerIds.map((id, i) => [id, sockets[i]])),
  };
}

function lastUpdate(socket) {
  const updates = socket.emitted.filter((e) => e.event === 'game_update');
  assert.ok(updates.length > 0, 'socket received at least one game_update');
  return updates[updates.length - 1].payload;
}

function allUpdates(socket, event) {
  return socket.emitted.filter((e) => e.event === event).map((e) => e.payload);
}

function gameState(store, room) {
  return store._games.get(room);
}

// ============================================================================
// Infrastructure units: room lock + ack guard
// ============================================================================

test('withRoomLock: serializes concurrent tasks in FIFO order, never overlaps', async () => {
  let active = 0;
  let maxActive = 0;
  const order = [];
  const task = (id, ms) =>
    withRoomLock('lock-test-room', async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, ms));
      order.push(id);
      active -= 1;
    });
  // Longer task queued FIRST: order must follow queue order, not duration.
  await Promise.all([task('a', 25), task('b', 10), task('c', 1)]);
  assert.equal(maxActive, 1, 'tasks for one room never run concurrently');
  assert.deepEqual(order, ['a', 'b', 'c'], 'FIFO ordering preserved');
  // A later task on the same room still runs cleanly (lock self-heals).
  const orderBefore = order.length;
  await task('d', 1);
  assert.equal(order.length, orderBefore + 1);
});

test('onceAck: real ack invoked exactly once; missing ack tolerated', () => {
  let calls = 0;
  const done = onceAck(() => {
    calls += 1;
  });
  done({ a: 1 });
  done({ a: 2 });
  done({ a: 3 });
  assert.equal(calls, 1, 'ack fires exactly once');

  const none = onceAck(undefined);
  assert.doesNotThrow(() => none({ x: 1 }));
  assert.doesNotThrow(() => none());
  assert.doesNotThrow(() => onceAck(null)({}));
  assert.doesNotThrow(() => onceAck('not-a-function')({}));
});

// ============================================================================
// join_room: validation, creation, rebind, gating
// ============================================================================

test('join_room: payload validation rejects malformed joins cleanly', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const s = createFakeSocket(io);
  io._connect(s);

  for (const payload of [
    {},
    { roomId: 'r1' },
    { username: 'x' },
    { roomId: '   ', username: 'x' },
    { roomId: 'r1', username: '' },
    { roomId: 42, username: 'x' },
    { roomId: 'r1', username: 42 },
    'not-an-object',
    ['array', 'payload'],
    null,
    undefined,
  ]) {
    const res = await send(s, 'join_room', payload);
    assert.equal(res.response.ok, false, `rejects ${JSON.stringify(payload)}`);
    assert.equal(res.response.code, 'INVALID_PAYLOAD');
    assert.equal(res.ackCount, 1);
  }
  assert.equal(gameState(store, 'r1'), undefined, 'no game created by rejected joins');
  assert.deepEqual(errors, [], 'no internal errors');
});

test('join_room: over-long roomId/username rejected (40-char cap, pre-deploy security review)', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const s = createFakeSocket(io);
  io._connect(s);

  // 41 chars: over the cap -> INVALID_PAYLOAD, exactly one ack, nothing stored.
  // (The cap applies to the TRIMMED value — padding whitespace must not
  // rescue an over-long identifier.)
  for (const payload of [
    { roomId: 'r'.repeat(41), username: 'ok' },
    { roomId: 'ok', username: 'u'.repeat(41) },
    { roomId: ` ${'r'.repeat(41)} `, username: 'ok' },
    { roomId: 'ok', username: ` ${'u'.repeat(45)}\t` },
  ]) {
    const res = await send(s, 'join_room', payload);
    assert.equal(res.response.ok, false, `rejects over-long payload ${JSON.stringify(payload).slice(0, 48)}...`);
    assert.equal(res.response.code, 'INVALID_PAYLOAD');
    assert.equal(res.ackCount, 1);
  }
  assert.equal(gameState(store, 'ok'), undefined, 'no game created by rejected joins');

  // Boundary: EXACTLY 40 chars is accepted (cap is > 40, not >= 40) and the
  // 40-char identifiers are what get stored (room key + username rebind).
  const room40 = 'c'.repeat(40);
  const name40 = 'd'.repeat(40);
  const res40 = await send(s, 'join_room', { roomId: room40, username: name40 });
  assert.equal(res40.response.ok, true, `40-char identifiers join cleanly: ${JSON.stringify(res40.response)}`);
  assert.match(res40.response.playerId, UUID_RE);
  assert.ok(gameState(store, room40), 'game created under the 40-char room key');
  const s2 = createFakeSocket(io);
  io._connect(s2);
  const rejoin = await send(s2, 'join_room', { roomId: room40, username: name40 });
  assert.equal(rejoin.response.ok, true, 'rejoin by the 40-char username rebinds');
  assert.equal(rejoin.response.playerId, res40.response.playerId, 'same stable player id');
  assert.deepEqual(errors, [], 'no internal errors');
});

test('join_room: creates the game, binds a stable UUID, broadcasts filtered state', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds } = await setupRoom(io, store, 5, 'join-1');

  const g = gameState(store, 'join-1');
  assert.ok(g, 'game row created');
  assert.equal(g.players.length, 5);
  assert.equal(g.phase, 'waiting');
  assert.equal(g.deck.length, 17, 'deck pre-stacked at creation');
  assert.equal(io._rooms.get('join-1').size, 5, 'all sockets joined the room');

  for (const s of sockets) {
    const view = lastUpdate(s);
    assert.equal(view.roomId, 'join-1');
    assert.equal(view.phase, 'waiting');
    assert.equal(view.players.length, 5);
    // HARD REQUIREMENT: never the raw document — no deck/discard arrays,
    // no server-only fields, no roles before the game starts.
    assert.equal(view.deck, undefined);
    assert.equal(view.discard, undefined);
    assert.equal(view.investigatedPlayerIds, undefined);
    assert.ok(view.players.every((p) => p.role === undefined), 'no roles pre-assignment');
    assert.ok(view.players.every((p) => p.hasVoted === false));
  }
  assert.deepEqual(errors, [], 'no internal errors');
});

test('join_room: rejoin by username rebinds the SAME stable player id (reconnect)', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds } = await setupRoom(io, store, 5, 'rebind');

  // A NEW socket rejoins as an EXISTING username (client reconnect scenario).
  const s2 = createFakeSocket(io);
  io._connect(s2);
  const res = await send(s2, 'join_room', { roomId: 'rebind', username: 'alice0' });
  assert.equal(res.response.ok, true);
  assert.equal(res.response.playerId, playerIds[0], 'same username -> same stable UUID (never socket.id)');
  assert.notEqual(s2.id, sockets[0].id, 'genuinely a different socket');

  // The rebind does not duplicate the player row.
  assert.equal(gameState(store, 'rebind').players.length, 5);
  assert.deepEqual(errors, []);
});

test('join_room: ROOM_FULL at >10 players (waiting phase only)', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  await setupRoom(io, store, 10, 'full');

  const s11 = createFakeSocket(io);
  io._connect(s11);
  const res = await send(s11, 'join_room', { roomId: 'full', username: 'steve' });
  assert.equal(res.response.ok, false);
  assert.equal(res.response.code, 'ROOM_FULL');
  assert.equal(res.ackCount, 1);
  assert.ok(s11.emitted.some((e) => e.event === 'game_error'), 'private error emitted');
  assert.equal(gameState(store, 'full').players.length, 10, 'room unchanged');
  assert.deepEqual(errors, []);
});

test('join_room: mid-game joins rejected for strangers, allowed for existing usernames', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds } = await setupRoom(io, store, 5, 'midgame');

  const startRes = await send(sockets[0], 'start_game', {});
  assert.equal(startRes.response.ok, true, 'game starts');
  assert.equal(gameState(store, 'midgame').phase, 'nominating');

  // Stranger: rejected (a mid-game joiner would have no role).
  const stranger = createFakeSocket(io);
  io._connect(stranger);
  const res = await send(stranger, 'join_room', { roomId: 'midgame', username: 'zed' });
  assert.equal(res.response.ok, false);
  assert.equal(res.response.code, 'GAME_IN_PROGRESS');
  assert.ok(stranger.emitted.some((e) => e.event === 'game_error'));

  // Existing player: allowed to rebind mid-game (essential for reconnects).
  const reconnected = createFakeSocket(io);
  io._connect(reconnected);
  const res2 = await send(reconnected, 'join_room', { roomId: 'midgame', username: 'alice2' });
  assert.equal(res2.response.ok, true);
  assert.equal(res2.response.playerId, playerIds[2]);
  assert.equal(gameState(store, 'midgame').players.length, 5, 'no duplicate rows');
  assert.deepEqual(errors, []);
});

test('actions before join_room are rejected with a private NOT_IN_ROOM error', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const stranger = createFakeSocket(io);
  io._connect(stranger);

  for (const ev of ['start_game', 'nominate_chancellor', 'cast_vote', 'draw_policies']) {
    const res = await send(stranger, ev, {});
    assert.equal(res.response.ok, false, ev);
    assert.equal(res.response.code, 'NOT_IN_ROOM', ev);
    assert.equal(res.response.event, ev, 'error names the event');
    assert.equal(res.ackCount, 1, ev);
  }
  const errs = stranger.emitted.filter((e) => e.event === 'game_error');
  assert.equal(errs.length, 4, 'one private error per rejected action');
  assert.deepEqual(errors, []);
});

// ============================================================================
// start_game gating through the socket layer
// ============================================================================

test('start_game: rejects <5 players with WRONG_PHASE, state unchanged', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  await setupRoom(io, store, 4, 'small');

  const before = JSON.stringify(gameState(store, 'small'));
  const sockets = Array.from(io._rooms.get('small'));
  const res2 = await send(sockets[0], 'start_game', {});
  assert.equal(res2.response.ok, false);
  assert.equal(res2.response.code, 'WRONG_PHASE');
  assert.equal(JSON.stringify(gameState(store, 'small')), before, 'state untouched');
  assert.deepEqual(errors, []);
});

// ============================================================================
// Full round through real dispatch: filtering, private cards, privacy
// ============================================================================

test('full round via sockets: per-socket role filtering, private hands, no leaks', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds, byPlayerId } = await setupRoom(io, store, 5, 'round');

  // Start the game (roles + first president are RNG-decided; read them back).
  const startRes = await send(sockets[0], 'start_game', {});
  assert.equal(startRes.response.ok, true);
  const g = gameState(store, 'round');
  assert.equal(g.players.filter((p) => p.role === 'hitler').length, 1);
  assert.equal(g.players.filter((p) => p.role === 'fascist').length, 1);

  const presidentId = lastUpdate(sockets[0]).currentPresidentId;
  assert.ok(playerIds.includes(presidentId));
  const presidentSocket = byPlayerId.get(presidentId);

  // --- role visibility matrix (5-seat game: Hitler<->Fascist mutual) ---
  const hitlerId = g.players.find((p) => p.role === 'hitler').id;
  const fascistId = g.players.find((p) => p.role === 'fascist').id;
  for (const pid of playerIds) {
    const view = lastUpdate(byPlayerId.get(pid));
    const role = g.players.find((p) => p.id === pid).role;
    const known = {};
    for (const p of view.players) if (p.role !== undefined) known[p.id] = p.role;
    if (role === 'hitler') {
      assert.deepEqual(known, { [pid]: 'hitler', [fascistId]: 'fascist' }, 'Hitler@5p sees the Fascist');
    } else if (role === 'fascist') {
      assert.deepEqual(known, { [pid]: 'fascist', [hitlerId]: 'hitler' }, 'Fascist sees Hitler');
    } else {
      assert.deepEqual(known, { [pid]: 'liberal' }, 'Liberal sees only self');
    }
    assert.equal(view.yourRole, role);
    // Never the raw doc:
    assert.equal(view.deck, undefined);
    assert.equal(view.discard, undefined);
  }

  // Stack the deck so the enacted tile is a Liberal (deterministic no-power round).
  g.deck = ['liberal', 'liberal', 'liberal'].concat(g.deck.slice(3));

  // --- nominate -> vote -> legislative session ---
  const targetId = playerIds.find((id) => id !== presidentId);
  let res = await send(presidentSocket, 'nominate_chancellor', { chancellorId: targetId });
  assert.equal(res.response.ok, true);
  assert.equal(gameState(store, 'round').phase, 'voting');

  for (const pid of playerIds) {
    res = await send(byPlayerId.get(pid), 'cast_vote', { vote: 'ja' });
    assert.equal(res.response.ok, true, `vote ${pid}`);
  }
  const g1 = gameState(store, 'round');
  assert.equal(g1.phase, 'legislative_president', 'government elected');
  assert.equal(g1.chancellorId, targetId);
  assert.equal(g1.presidentCards.length, 3, 'President drew the top 3 automatically');

  // President's 3 tiles go ONLY to the President's socket.
  const pView = lastUpdate(presidentSocket);
  assert.equal(pView.presidentCards.length, 3);
  const bystanderId = playerIds.find((id) => id !== presidentId && id !== targetId);
  const bView = lastUpdate(byPlayerId.get(bystanderId));
  assert.equal(bView.presidentCards, undefined, 'nobody else sees the President tiles');
  assert.equal(bView.chancellorCards, undefined);
  // Deck contents still secret even from the President.
  assert.equal(pView.deck, undefined);
  assert.equal(pView.deckCount, g1.deck.length);

  // President discards one tile.
  res = await send(presidentSocket, 'president_discard', { cardIndex: 0 });
  assert.equal(res.response.ok, true);
  const g2 = gameState(store, 'round');
  assert.equal(g2.phase, 'legislative_chancellor');

  // Chancellor's 2 tiles go ONLY to the Chancellor's socket.
  const chView = lastUpdate(byPlayerId.get(targetId));
  assert.equal(chView.chancellorCards.length, 2);
  assert.equal(lastUpdate(presidentSocket).chancellorCards, undefined, 'President never sees Chancellor tiles');
  assert.equal(lastUpdate(byPlayerId.get(bystanderId)).chancellorCards, undefined);
  assert.equal(chView.chancellorCardCount, 2, 'tile COUNT is public');

  // Chancellor enacts one tile.
  res = await send(byPlayerId.get(targetId), 'chancellor_discard', { cardIndex: 0 });
  assert.equal(res.response.ok, true);
  const g3 = gameState(store, 'round');
  assert.equal(g3.phase, 'nominating', 'round concluded');
  assert.equal(g3.liberalPolicies, 1);

  // --- leak scan across EVERY game_update every socket ever received ---
  for (const s of sockets) {
    const pid = playerIds[sockets.indexOf(s)];
    const role = g3.players.find((p) => p.id === pid).role;
    for (const payload of allUpdates(s, 'game_update')) {
      assert.equal(payload.deck, undefined);
      assert.equal(payload.discard, undefined);
      assert.equal(payload.investigatedPlayerIds, undefined);
      assert.equal(payload.presidentVetoVote, undefined);
      assert.equal(payload.chancellorVetoVote, undefined);
      if (role === 'liberal') {
        const json = JSON.stringify(payload);
        assert.ok(!json.includes('"role":"hitler"'), `liberal socket saw Hitler (${pid})`);
        assert.ok(!json.includes('"role":"fascist"'), `liberal socket saw a Fascist (${pid})`);
      }
    }
  }
  assert.deepEqual(errors, [], 'no internal errors during the full round');
});

test('rejected actions: private game_error to exactly one socket, state byte-identical', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds, byPlayerId } = await setupRoom(io, store, 5, 'reject');

  await send(sockets[0], 'start_game', {});
  const presidentId = lastUpdate(sockets[0]).currentPresidentId;

  // A bystander (not the President) tries to nominate -> NOT_YOUR_TURN.
  const bystanderId = playerIds.find((id) => id !== presidentId);
  const before = JSON.stringify(gameState(store, 'reject'));
  const res = await send(byPlayerId.get(bystanderId), 'nominate_chancellor', { chancellorId: presidentId });
  assert.equal(res.response.ok, false);
  assert.equal(res.response.code, 'NOT_YOUR_TURN');
  assert.equal(res.response.event, 'nominate_chancellor');
  assert.equal(JSON.stringify(gameState(store, 'reject')), before, 'state unchanged on rejection');

  // The error went to the acting socket ONLY (nobody else's log grew).
  const errorCounts = sockets.map((s) => s.emitted.filter((e) => e.event === 'game_error').length);
  assert.equal(errorCounts.reduce((a, b) => a + b, 0), 1, 'exactly one private error total');
  assert.equal(errorCounts[sockets.indexOf(byPlayerId.get(bystanderId))], 1);

  // Double-vote race rejection also arrives privately (see concurrency test);
  // here: voting outside the voting phase.
  const res2 = await send(byPlayerId.get(bystanderId), 'cast_vote', { vote: 'ja' });
  assert.equal(res2.response.code, 'WRONG_PHASE');
  assert.equal(JSON.stringify(gameState(store, 'reject')), before, 'still unchanged');
  assert.deepEqual(errors, []);
});

// ============================================================================
// Private power_result delivery
// ============================================================================

test('power_result (investigate): delivered ONLY to the acting President socket', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds, byPlayerId } = await setupRoom(io, store, 7, 'power-inv');

  await send(sockets[0], 'start_game', {});
  const g = gameState(store, 'power-inv');
  const presidentId = lastUpdate(sockets[0]).currentPresidentId;

  // Drive straight into an executive_action state (test-only store poke).
  g.phase = 'executive_action';
  g.pendingPower = 'investigate';

  const targetId = playerIds.find((id) => id !== presidentId);
  const res = await send(byPlayerId.get(presidentId), 'use_investigate', { targetId });
  assert.equal(res.response.ok, true);

  const results = [];
  for (const s of sockets) {
    for (const payload of allUpdates(s, 'power_result')) results.push({ s, payload });
  }
  assert.equal(results.length, 1, 'exactly ONE power_result across the whole room');
  assert.equal(results[0].s, byPlayerId.get(presidentId), 'delivered to the actor only');
  assert.equal(results[0].payload.power, 'investigate');
  assert.equal(results[0].payload.recipient, 'actor');
  const targetRole = gameState(store, 'power-inv').players.find((p) => p.id === targetId).role;
  assert.equal(results[0].payload.party, targetRole === 'liberal' ? 'liberal' : 'fascist');

  // Re-investigating the same player is refused (single use per player).
  // NB: the first investigation already passed the presidency on, so re-read
  // WHO the sitting President is now before poking the state again.
  const newPresidentId = lastUpdate(sockets[0]).currentPresidentId;
  const g2 = gameState(store, 'power-inv');
  g2.phase = 'executive_action';
  g2.pendingPower = 'investigate';
  const res2 = await send(byPlayerId.get(newPresidentId), 'use_investigate', { targetId });
  assert.equal(res2.response.ok, false);
  assert.equal(res2.response.code, 'ALREADY_INVESTIGATED');
  assert.deepEqual(errors, []);
});

test('power_result (policy peek): delivered ONLY to the President socket; deck untouched', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds, byPlayerId } = await setupRoom(io, store, 5, 'power-peek');

  await send(sockets[0], 'start_game', {});
  const g = gameState(store, 'power-peek');
  const presidentId = lastUpdate(sockets[0]).currentPresidentId;
  const presidentSocket = byPlayerId.get(presidentId);

  // Stack for the 5-6p rule: 2 Fascists already in, enact a 3rd -> policy peek.
  g.fascistPolicies = 2;
  g.deck = ['fascist', 'liberal', 'liberal'].concat(g.deck.slice(3));
  const targetId = playerIds.find((id) => id !== presidentId);
  assert.equal((await send(presidentSocket, 'nominate_chancellor', { chancellorId: targetId })).response.ok, true);
  for (const pid of playerIds) {
    assert.equal((await send(byPlayerId.get(pid), 'cast_vote', { vote: 'ja' })).response.ok, true);
  }
  assert.equal((await send(presidentSocket, 'president_discard', { cardIndex: 1 })).response.ok, true);
  // chancellor_discard DISCARDS the tile at cardIndex and ENACTS the other:
  // holding [fascist, liberal], discarding index 1 enacts the Fascist (3rd).
  assert.equal((await send(byPlayerId.get(targetId), 'chancellor_discard', { cardIndex: 1 })).response.ok, true);

  const gNow = gameState(store, 'power-peek');
  assert.equal(gNow.phase, 'executive_action');
  assert.equal(gNow.pendingPower, 'policy_peek');

  const results = [];
  for (const s of sockets) {
    for (const payload of allUpdates(s, 'power_result')) results.push({ s, payload });
  }
  assert.equal(results.length, 1, 'exactly ONE private peek result');
  assert.equal(results[0].s, presidentSocket, 'peek goes to the President only');
  assert.equal(results[0].payload.power, 'policy_peek');
  assert.equal(results[0].payload.recipient, 'president');
  assert.deepEqual(results[0].payload.cards, gNow.deck.slice(0, 3), 'shows the top 3 tiles');

  // Acknowledging resumes play and leaves the deck byte-identical.
  const deckBefore = JSON.stringify(gNow.deck);
  const ack = await send(presidentSocket, 'acknowledge_policy_peek', {});
  assert.equal(ack.response.ok, true);
  assert.equal(JSON.stringify(gameState(store, 'power-peek').deck), deckBefore, 'peek never reorders/removes tiles');
  assert.equal(gameState(store, 'power-peek').phase, 'nominating');
  assert.deepEqual(errors, []);
});

// ============================================================================
// game_over (full role reveal) on finish
// ============================================================================

test('game_over: emitted to the whole room with winner, condition and ALL roles', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds, byPlayerId } = await setupRoom(io, store, 5, 'over');

  await send(sockets[0], 'start_game', {});
  const g = gameState(store, 'over');
  const presidentId = lastUpdate(sockets[0]).currentPresidentId;
  const hitlerId = g.players.find((p) => p.role === 'hitler').id;

  // Drive into an execution of Hitler (whoever the President is: self or not,
  // executing Hitler ends the game for the Liberals).
  g.phase = 'executive_action';
  g.pendingPower = 'execution';
  const targetId = hitlerId === presidentId ? presidentId : hitlerId;
  const res = await send(byPlayerId.get(presidentId), 'use_execution', { targetId });
  assert.equal(res.response.ok, true);

  for (const s of sockets) {
    const overs = allUpdates(s, 'game_over');
    assert.equal(overs.length, 1, 'every socket gets exactly one game_over');
    const payload = overs[0];
    assert.equal(payload.winner, 'liberal');
    assert.equal(payload.winCondition, 'hitler_executed');
    // FULL reveal: every player id maps to its role.
    assert.equal(Object.keys(payload.roles).length, 5);
    for (const p of g.players) {
      assert.equal(payload.roles[p.id], p.role, `role of ${p.id} revealed`);
    }
    assert.equal(payload.roles[hitlerId], 'hitler');
    // The final game_update is also filtered (phase finished, winner set).
    const view = lastUpdate(s);
    assert.equal(view.phase, 'finished');
    assert.equal(view.winner, 'liberal');
    assert.equal(view.winCondition, 'hitler_executed');
  }
  assert.deepEqual(errors, []);
});

// ============================================================================
// Concurrency: the room lock prevents lost updates / double votes
// ============================================================================

test('concurrent duplicate votes from one socket: exactly one accepted, one ALREADY_VOTED', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds, byPlayerId } = await setupRoom(io, store, 5, 'race');

  await send(sockets[0], 'start_game', {});
  const presidentId = lastUpdate(sockets[0]).currentPresidentId;
  const targetId = playerIds.find((id) => id !== presidentId);
  assert.equal((await send(byPlayerId.get(presidentId), 'nominate_chancellor', { chancellorId: targetId })).response.ok, true);

  // Fire two votes from the SAME player at the same instant (no awaiting in
  // between): the room lock must serialize them — never two accepted votes.
  const voterId = playerIds.find((id) => id !== targetId); // anyone; votes serialize
  const a = fire(byPlayerId.get(voterId), 'cast_vote', { vote: 'ja' });
  const b = fire(byPlayerId.get(voterId), 'cast_vote', { vote: 'ja' });
  const [ra, rb] = await Promise.all([a.promise, b.promise]);
  await flush();

  const accepted = [ra, rb].filter((r) => r.response.ok === true);
  const rejected = [ra, rb].filter((r) => r.response.code === 'ALREADY_VOTED');
  assert.equal(accepted.length, 1, `exactly one vote accepted (got ${accepted.length})`);
  assert.equal(rejected.length, 1, 'the duplicate is rejected ALREADY_VOTED');
  assert.equal(ra.ackCount, 1);
  assert.equal(rb.ackCount, 1);

  const g = gameState(store, 'race');
  const voter = g.players.find((p) => p.id === voterId);
  assert.equal(voter.hasVoted, true);
  assert.equal(voter.currentVote, 'ja');
  // The vote was persisted exactly once (no lost-update corruption).
  assert.equal(g.players.filter((p) => p.hasVoted).length, 1);
  assert.deepEqual(errors, []);
});

// ============================================================================
// Legacy compat event + fuzz safety net
// ============================================================================

test('draw_policies compat event: idempotent no-op through the socket layer', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds, byPlayerId } = await setupRoom(io, store, 5, 'compat');

  await send(sockets[0], 'start_game', {});
  const presidentId = lastUpdate(sockets[0]).currentPresidentId;
  const targetId = playerIds.find((id) => id !== presidentId);
  assert.equal((await send(byPlayerId.get(presidentId), 'nominate_chancellor', { chancellorId: targetId })).response.ok, true);
  for (const pid of playerIds) {
    assert.equal((await send(byPlayerId.get(pid), 'cast_vote', { vote: 'ja' })).response.ok, true);
  }
  // The automatic draw already happened:
  assert.equal(gameState(store, 'compat').presidentCards.length, 3);
  const before = JSON.stringify(gameState(store, 'compat'));
  const res = await send(byPlayerId.get(presidentId), 'draw_policies', {});
  assert.equal(res.response.ok, true, 'compat event succeeds as a no-op');
  assert.equal(JSON.stringify(gameState(store, 'compat')), before, 'state unchanged');
  assert.deepEqual(errors, []);
});

test('fuzz: garbage payloads never crash, always ack exactly once, no internal errors', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets } = await setupRoom(io, store, 5, 'fuzz');
  const stranger = createFakeSocket(io);
  io._connect(stranger);

  const events = [
    'start_game',
    'nominate_chancellor',
    'cast_vote',
    'president_discard',
    'chancellor_discard',
    'cast_veto_vote',
    'use_investigate',
    'use_special_election',
    'use_execution',
    'acknowledge_policy_peek',
    'draw_policies',
  ];

  // 1) Stranger (never joined): every event -> NOT_IN_ROOM, one ack, private error.
  for (const ev of events) {
    const res = await send(stranger, ev, { anything: true });
    assert.equal(res.response.ok, false, ev);
    assert.equal(res.response.code, 'NOT_IN_ROOM', ev);
    assert.equal(res.ackCount, 1, ev);
  }

  // 2) Joined player: garbage payloads of every shape. The game may start
  //    midway (start_game with {} succeeds once) — either way: exactly one
  //    ack, a well-formed response, and no internal error ever.
  const garbage = [
    undefined,
    null,
    42,
    -1,
    0,
    NaN,
    Infinity,
    'string',
    '',
    true,
    false,
    [],
    [1, 2, 3],
    {},
    { chancellorId: 42 },
    { chancellorId: {} },
    { chancellorId: null },
    { vote: 'maybe' },
    { vote: null },
    { vote: [] },
    { cardIndex: '0' },
    { cardIndex: -1 },
    { cardIndex: 1.5 },
    { cardIndex: null },
    { cardIndex: NaN },
    { accept: 'yes' },
    { accept: 1 },
    { accept: {} },
    { targetId: 42 },
    { targetId: null },
    { targetId: 'ghost' },
    { targetId: [] },
    JSON.parse('{"__proto__": {"polluted": true}}'),
  ];

  for (const ev of events) {
    for (const payload of garbage) {
      const res = await send(sockets[0], ev, payload);
      const ctx = `${ev} ${JSON.stringify(payload)}`;
      assert.equal(res.ackCount, 1, ctx);
      assert.equal(typeof res.response, 'object', ctx);
      assert.equal(typeof res.response.ok, 'boolean', ctx);
      if (!res.response.ok) {
        assert.ok(typeof res.response.code === 'string' && res.response.code, ctx);
        assert.ok(typeof res.response.message === 'string' && res.response.message, ctx);
      }
    }
  }

  // Process-level no-panic discipline: nothing internal ever threw.
  assert.deepEqual(errors, [], 'no internal errors during the entire fuzz');
  assert.equal({}.polluted, undefined, 'no prototype pollution from fuzz payloads');

  // The fuzzed room is still servable: a clean join on another room works.
  const s2 = createFakeSocket(io);
  io._connect(s2);
  const ok = await send(s2, 'join_room', { roomId: 'fuzz-2', username: 'carol' });
  assert.equal(ok.response.ok, true);
  assert.deepEqual(errors, []);
});

test('fuzz: garbage payloads against a FINISHED game stay safe', async () => {
  const io = createFakeIo();
  const errors = [];
  const store = createMemoryStore();
  attachSocketHandlers(io, store, { log: silentLog(errors) });
  const { sockets, playerIds, byPlayerId } = await setupRoom(io, store, 5, 'fuzz-over');

  await send(sockets[0], 'start_game', {});
  const g = gameState(store, 'fuzz-over');
  const presidentId = lastUpdate(sockets[0]).currentPresidentId;
  const hitlerId = g.players.find((p) => p.role === 'hitler').id;
  g.phase = 'executive_action';
  g.pendingPower = 'execution';
  const res = await send(byPlayerId.get(presidentId), 'use_execution', {
    targetId: hitlerId === presidentId ? presidentId : hitlerId,
  });
  assert.equal(res.response.ok, true);
  assert.equal(gameState(store, 'fuzz-over').phase, 'finished');

  // Every action on the finished game rejects GAME_FINISHED (or NOT_YOUR_TURN
  // depending on guard order) — never an internal error, never a crash.
  for (const ev of ['start_game', 'nominate_chancellor', 'cast_vote', 'president_discard', 'chancellor_discard', 'cast_veto_vote', 'use_investigate', 'use_special_election', 'use_execution', 'acknowledge_policy_peek', 'draw_policies']) {
    const r = await send(sockets[0], ev, {});
    assert.equal(r.response.ok, false, ev);
    assert.ok(['GAME_FINISHED', 'WRONG_PHASE', 'NOT_YOUR_TURN', 'NO_PENDING_POWER'].includes(r.response.code), `${ev}: ${r.response.code}`);
    assert.equal(r.ackCount, 1, ev);
  }
  assert.deepEqual(errors, []);
});