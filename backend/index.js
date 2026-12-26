'use strict';

// ============================================================================
// index.js — Socket.io wiring for the Secret Hitler game state machine.
//
// This file is pure plumbing: validation, per-room serialization queueing,
// acks, private error events, and per-socket filtered broadcasts. ALL game
// rules live in gameActions.js / gameLogic.js (pure, deterministic, testable).
//
// Requiring this module has NO side effects (no Mongo connection, no listen):
// server startup happens only under the `require.main === module` guard at
// the bottom, so backend/test/socketDispatch.test.js can exercise the real
// dispatch code with fake sockets and an in-memory store.
// ============================================================================

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const mongoose = require('mongoose');
const crypto = require('crypto');

const gameLogic = require('./gameLogic');
const gameActions = require('./gameActions');
const botController = require('./botController');
const { createMongooseStore, createMemoryStore } = require('./store');

// ============================================================================
// Per-room async mutex
// ============================================================================

// Serializes ALL state mutations for a room, so concurrent socket events can
// never interleave load-modify-save (lost updates, double-vote races, e.g.
// two sockets voting for the same player at the same instant). Queued tasks
// run even if the previous task failed; the lock releases itself when the
// queue drains.
const roomLocks = new Map();

// Room-key normalization (2026-12-26 LIVE bug fix): a room code is ONE key,
// but users type it with inconsistent casing — mobile keyboards auto-
// capitalize the first letter, and "Party1"/"party1" used to become TWO
// different store keys (two different rooms). trim+lowercase happens in
// EXACTLY ONE place — normalizeRoomId, called at the top of join_room before
// the key feeds the room-lock map, store find/create/delete, socket.data,
// socket.io rooms, and the GC schedule/cancel maps — so every consumer
// derives from the same normalized value and casing can never drift between
// schedule/cancel/lookup calls. The 40-char cap is measured on the
// normalized value (the stored key); lowercasing is length-preserving for
// ASCII (the room-code alphabet), so cap semantics are unchanged.
function normalizeRoomId(raw) {
  return raw.trim().toLowerCase();
}

function withRoomLock(roomId, fn) {
  const prev = roomLocks.get(roomId) || Promise.resolve();
  const result = prev.then(fn, fn);
  const tail = result.then(() => undefined, () => undefined);
  roomLocks.set(roomId, tail);
  tail.then(() => {
    if (roomLocks.get(roomId) === tail) roomLocks.delete(roomId);
  });
  return result;
}

// ============================================================================
// Small helpers
// ============================================================================

function onceAck(ack) {
  if (typeof ack !== 'function') return () => {};
  let called = false;
  return (response) => {
    if (!called) {
      called = true;
      ack(response);
    }
  };
}

function normalizePayload(payload) {
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
}

function errorResponse(eventName, code, message) {
  return { event: eventName, ok: false, code, message };
}

// bot-ai-001: human-like delay range for bot actions. Defaults to 500-1500ms;
// attachSocketHandlers({ botDelay: { min, max } }) overrides it (tests use a
// near-zero range so full games play out in milliseconds).
function normalizeBotDelay(raw) {
  const fallback = { min: 500, max: 1500 };
  if (!raw || typeof raw !== 'object') return fallback;
  const min = Number(raw.min);
  const max = Number(raw.max);
  if (!Number.isFinite(min) || min < 0 || !Number.isFinite(max) || max < min) return fallback;
  return { min, max };
}

// Empty-room GC (2026-12-24 ops fix): once the last REAL (non-bot) player's
// socket disconnects, the room is deleted from the store after this grace
// period elapses without a reconnect. 45s is the mid-point of the security
// review's sanctioned 30-60s window: long enough to survive a network blip,
// a phone app-switch, or a page reload (the rebind-by-username reconnect
// cancels the pending deletion), short enough to bound memory on the live
// LOCAL_MODE deployment — without this, the in-memory Map grows without bound
// for the process lifetime. Injectable via options.emptyRoomGraceMs (tests
// use a near-zero value — same pattern as botDelay above).
const EMPTY_ROOM_GRACE_MS_DEFAULT = 45000;

function normalizeEmptyRoomGraceMs(raw) {
  if (raw === undefined || raw === null) return EMPTY_ROOM_GRACE_MS_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return EMPTY_ROOM_GRACE_MS_DEFAULT;
  return n;
}

// HARD REQUIREMENT (STS.md): every client goes through serializeGameStateFor —
// never emit the raw Mongoose document / full state to a room broadcast.
async function broadcastGameState(io, game) {
  const sockets = await io.in(game.roomId).fetchSockets();
  for (const s of sockets) {
    const playerId = (s.data && s.data.playerId) || null;
    s.emit('game_update', gameLogic.serializeGameStateFor(game, playerId));
  }
}

// Game over = full role reveal (SRS/STS): everyone sees every role now.
// The payload is built by ONE function used by BOTH the broadcast at game
// end AND the per-socket catch-up re-send in join_room: a player who
// reloads/rejoins a FINISHED room only gets game_update (phase='finished'),
// so without the re-send the client's game_over state is null and the
// GameOver screen dead-ends on "waiting for the final role reveal…" with
// no table and no Rematch button (live QA incident, 2026-12-24).
function gameOverPayload(game) {
  return {
    winner: game.winner,
    winCondition: game.winCondition,
    roles: game.players.reduce((acc, p) => {
      acc[p.id] = p.role;
      return acc;
    }, {}),
    players: game.players.map((p) => ({ id: p.id, username: p.username, isAlive: p.isAlive })),
  };
}

async function emitGameOver(io, game) {
  io.to(game.roomId).emit('game_over', gameOverPayload(game));
}

// ============================================================================
// Socket handler attachment (exported for tests: real dispatch code, fake io)
// ============================================================================

function attachSocketHandlers(io, store, options = {}) {
  const log = options.log || console;
  const botDelay = normalizeBotDelay(options.botDelay);

  // Event -> action-function map (hoisted to this scope so bot-ai-001 bot
  // turns dispatch through the SAME functions real socket events call).
  const actions = {
    start_game: gameActions.startGame,
    request_rematch: gameActions.requestRematch,
    nominate_chancellor: gameActions.nominateChancellor,
    cast_vote: gameActions.castVote,
    president_discard: gameActions.presidentDiscard,
    chancellor_discard: gameActions.chancellorDiscard,
    cast_veto_vote: gameActions.castVetoVote,
    use_investigate: gameActions.useInvestigate,
    use_special_election: gameActions.useSpecialElection,
    use_execution: gameActions.useExecution,
    acknowledge_policy_peek: gameActions.acknowledgePolicyPeek,
    draw_policies: gameActions.drawPolicies, // legacy compat (ruling A6): idempotent no-op
  };

  // bot-ai-001: at most ONE pending bot slot per room, covering both the
  // scheduled timer and the in-flight bot action. Chaining one bot action at
  // a time (the next is planned only after the previous room-lock task has
  // finished) is what keeps a scheduled action from being invalidated in
  // flight: every phase has a single actor seat (voting is append-only —
  // extra votes never change a pending bot's own vote), and real players
  // acting in a bot's phase are rule-rejected without mutating state.
  const pendingBotActions = new Map(); // roomId -> { timer, flight, rejects }
  const BOT_MAX_REJECTS = 3; // bounded-retry insurance; a plan picked from committed state should never be rejected

  // --- Empty-room GC (2026-12-24 ops fix) ------------------------------------
  // State: roomId -> { timer }. A deletion timer is scheduled when the last
  // REAL player's socket disconnects and CANCELLED by any successful
  // join_room into that room (reconnect within the grace window restores the
  // game intact — the rebind-by-username path, ruling A5). Bots never count:
  // they hold no acting socket of their own (Add Bot re-binds the human
  // socket back to the human player — see Lobby.jsx), so "no live socket for
  // any non-bot player" == "the room is empty".

  const pendingRoomDeletions = new Map();
  const emptyRoomGraceMs = normalizeEmptyRoomGraceMs(options.emptyRoomGraceMs);

  // How many REAL (non-bot) players of this room currently have a live
  // socket. Real socket.io leaves rooms BEFORE firing 'disconnect', so the
  // departing socket is already absent from fetchSockets() when the check
  // runs (the fake harness in tests mirrors that).
  async function realPlayersConnected(roomId) {
    const sockets = await io.in(roomId).fetchSockets();
    const liveIds = new Set();
    for (const s of sockets) {
      const pid = s.data && s.data.playerId;
      if (pid) liveIds.add(pid);
    }
    const game = await store.findGame(roomId);
    if (!game) return { game: null, realLive: 0 };
    return { game, realLive: game.players.filter((p) => !p.isBot && liveIds.has(p.id)).length };
  }

  function scheduleRoomDeletion(roomId) {
    if (pendingRoomDeletions.has(roomId)) return; // already scheduled (idempotent)
    const entry = { timer: null };
    pendingRoomDeletions.set(roomId, entry);
    entry.timer = setTimeout(() => {
      pendingRoomDeletions.delete(roomId);
      entry.timer = null;
      // Drop any pending bot timer FIRST so no bot action fires against a
      // room that is about to cease to exist. An already-IN-FLIGHT bot action
      // cannot resurrect the room either: the delete below runs under the
      // room lock, serializing after the in-flight dispatch's save; and any
      // dispatch that lands after the delete finds no game and no-ops via
      // the existing NOT_IN_GAME path in dispatchAction.
      const botEntry = pendingBotActions.get(roomId);
      if (botEntry && botEntry.timer) clearTimeout(botEntry.timer);
      pendingBotActions.delete(roomId);
      withRoomLock(roomId, async () => {
        // RE-VERIFY under the lock: a reconnect may have landed between the
        // timer firing and this task acquiring the lock (a join_room cancels
        // the TIMER, but a timer that already fired cannot be un-fired — this
        // check is what makes the grace window airtight at the expiry edge).
        const { game, realLive } = await realPlayersConnected(roomId);
        if (!game) return; // already gone: nothing to delete
        if (realLive > 0) return; // someone is back: keep the room
        await store.deleteGame(roomId);
        log.log(`[game-engine] room ${roomId} deleted (no real players connected for ${emptyRoomGraceMs}ms)`);
      }).catch((err) => {
        log.error(`[game-engine] room deletion failed for ${roomId}:`, err);
      });
    }, emptyRoomGraceMs);
    if (typeof entry.timer.unref === 'function') entry.timer.unref(); // never hold the process open
  }

  function cancelRoomDeletion(roomId) {
    const entry = pendingRoomDeletions.get(roomId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    pendingRoomDeletions.delete(roomId);
  }

  // Disconnect-time check: schedule deletion iff ZERO real players remain
  // connected. Runs under the room lock so it serializes against concurrent
  // join_room calls (which cancel pending deletions) — both interleavings are
  // safe: check-schedules-then-join -> the join cancels the timer;
  // join-then-check -> fetchSockets sees the live socket, no schedule.
  async function scheduleEmptyRoomDeletionIfAny(roomId) {
    await withRoomLock(roomId, async () => {
      const { game, realLive } = await realPlayersConnected(roomId);
      if (!game) {
        cancelRoomDeletion(roomId); // room already gone: nothing to schedule
        return;
      }
      if (realLive === 0) scheduleRoomDeletion(roomId);
    });
  }

  function scheduleBotIfAny(roomId, game, rejectsSoFar) {
    if (!game) return;
    if (pendingBotActions.has(roomId)) return; // a timer or flight already covers this room
    // Empty-room GC: a room in its deletion grace window is doomed — don't
    // start new bot turns against it (defensive; the delete's own timer
    // clearing + dispatchAction's NOT_IN_GAME no-op cover the races).
    if (pendingRoomDeletions.has(roomId)) return;
    let plan;
    try {
      plan = botController.planBotAction(game);
    } catch (err) {
      log.error(`[bot-ai] planning failed for room ${roomId}:`, err);
      return;
    }
    if (!plan) return;
    const actionFn = actions[plan.eventName];
    if (!actionFn) {
      log.error(`[bot-ai] no action fn registered for planned event ${plan.eventName} (room ${roomId})`);
      return;
    }
    const entry = { timer: null, flight: false, rejects: rejectsSoFar || 0 };
    pendingBotActions.set(roomId, entry);
    const delay = botDelay.min >= botDelay.max
      ? botDelay.min
      : botDelay.min + Math.random() * (botDelay.max - botDelay.min);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      entry.flight = true;
      dispatchAction(roomId, plan.playerId, plan.eventName, actionFn, plan.payload, null, null, (g, result) => {
        // The bot action settled: release the slot, then re-plan from the
        // COMMITTED state (success -> next bot turn; rejection -> bounded retry).
        pendingBotActions.delete(roomId);
        if (!result || result.ok !== true) {
          entry.rejects += 1;
          if (entry.rejects <= BOT_MAX_REJECTS) {
            scheduleBotIfAny(roomId, g, entry.rejects);
          } else {
            log.error(`[bot-ai] giving up on room ${roomId} after ${entry.rejects} consecutive bot-action rejections (last: ${(result && result.code) || 'unknown'})`);
          }
          return;
        }
        scheduleBotIfAny(roomId, g);
      });
    }, delay);
    if (typeof entry.timer.unref === 'function') entry.timer.unref(); // never hold the process open
  }

  // Central action pipeline — shared by real socket events AND bot-ai-001 bot
  // turns: validate -> room-lock -> load -> act -> save -> per-socket filtered
  // broadcast -> ack + private error events. `socket`, `done` and `onSettled`
  // are nullable: bot actions have no socket and no ack, so private deliveries
  // are skipped (and logged) instead. Nothing here can throw at process level:
  // every await sits inside try/catch, the room lock keeps its chain alive on
  // failure, and onceAck guarantees exactly one ack per client event.
  function dispatchAction(roomId, playerId, eventName, actionFn, payload, socket, done, onSettled) {
    const finish = typeof done === 'function' ? done : () => {};
    const emitPrivate = (event, res) => {
      if (socket) socket.emit(event, res);
      else log.warn(`[game-engine] ${eventName}: private ${event} (${res.code}) for bot player ${playerId} has no socket — skipped`);
    };
    const settle = (game, result) => {
      if (typeof onSettled !== 'function') return;
      try {
        onSettled(game, result);
      } catch (err) {
        log.error(`[game-engine] onSettled callback failed for ${eventName}:`, err);
      }
    };
    withRoomLock(roomId, async () => {
      let game;
      try {
        game = await store.findGame(roomId);
      } catch (err) {
        log.error(`[game-engine] store.findGame failed for ${roomId}:`, err);
        const res = errorResponse(eventName, gameActions.ERR.INTERNAL, 'internal error');
        emitPrivate('game_error', res);
        settle(null, undefined);
        return finish(res);
      }
      if (!game) {
        const res = errorResponse(eventName, gameActions.ERR.NOT_IN_GAME, 'no game exists for this room');
        emitPrivate('game_error', res);
        settle(null, undefined);
        return finish(res);
      }

      let result;
      try {
        result = await actionFn(game, playerId, payload);
      } catch (err) {
        log.error(`[game-engine] action ${eventName} threw:`, err);
        const res = errorResponse(eventName, gameActions.ERR.INTERNAL, 'internal error');
        emitPrivate('game_error', res);
        settle(game, undefined);
        return finish(res);
      }

      if (!result || result.ok !== true) {
        // Clean rule-level rejection: private game_error + failed ack. The
        // game was validated-before-mutation, so it is unchanged for everyone.
        const code = (result && result.code) || gameActions.ERR.INTERNAL;
        const message = (result && result.message) || 'action rejected';
        const res = errorResponse(eventName, code, message);
        emitPrivate('game_error', res);
        settle(game, result);
        return finish(res);
      }

      try {
        await store.saveGame(game);
        await broadcastGameState(io, game);
        // Private side-channel results (investigate / policy peek) — never
        // broadcast, delivered only to the one socket entitled to see them.
        if (result.powerResult) {
          const pr = result.powerResult;
          if (pr.recipient === 'president') {
            const presidentId = gameLogic.effectivePresidentId(game);
            const sockets = await io.in(roomId).fetchSockets();
            const target = sockets.find((s) => s.data && s.data.playerId === presidentId);
            if (target) target.emit('power_result', pr);
            else log.warn(`[game-engine] no socket found for president ${presidentId} to deliver power_result`);
          } else if (socket) {
            socket.emit('power_result', pr);
          } else {
            // Bot actor entitled to a private result (e.g. investigate): there
            // is no bot socket to deliver to — the game state already moved on.
            log.warn(`[game-engine] power_result for bot player ${playerId} has no socket — skipped`);
          }
        }
        if (game.phase === 'finished') {
          await emitGameOver(io, game);
        }
      } catch (err) {
        log.error(`[game-engine] post-action persistence/broadcast for ${eventName} failed:`, err);
      }
      settle(game, result);
      return finish({ ok: true });
    }).catch((err) => {
      // Belt-and-braces: dispatchAction's body catches everything, but a bug
      // must never become an unhandled rejection (STS no-panic discipline).
      log.error(`[game-engine] room-lock chain failed for ${eventName}:`, err);
      settle(null, undefined);
      const res = errorResponse(eventName, gameActions.ERR.INTERNAL, 'internal error');
      if (socket) socket.emit('game_error', res);
      finish(res);
    });
  }

  function runAction(socket, eventName, actionFn) {
    return function (rawPayload, rawAck) {
      const done = onceAck(rawAck);
      const data = socket.data || {};
      if (!data.roomId) {
        const res = errorResponse(eventName, gameActions.ERR.NOT_IN_ROOM, 'join_room before playing');
        socket.emit('game_error', res);
        return done(res);
      }
      const roomId = data.roomId;
      dispatchAction(
        roomId,
        data.playerId || null,
        eventName,
        actionFn,
        normalizePayload(rawPayload),
        socket,
        done,
        // bot-ai-001: after EVERY successful state mutation by anyone, hand
        // the turn to a bot if it is one's turn (no-op while a bot slot is busy).
        (game, result) => {
          if (result && result.ok === true) scheduleBotIfAny(roomId, game);
        }
      );
    };
  }

  io.on('connection', (socket) => {
    log.log('User connected:', socket.id);

    // --- Lobby: join / rebind -------------------------------------------------
    socket.on('join_room', (rawPayload, rawAck) => {
      const done = onceAck(rawAck);
      const body = normalizePayload(rawPayload);
      const { roomId, username } = body;
      if (typeof roomId !== 'string' || !roomId.trim()) {
        const res = { ok: false, code: gameActions.ERR.INVALID_PAYLOAD, message: 'roomId (string) required' };
        return done(res);
      }
      if (typeof username !== 'string' || !username.trim()) {
        const res = { ok: false, code: gameActions.ERR.INVALID_PAYLOAD, message: 'username (string) required' };
        return done(res);
      }
      // THE single normalization funnel: everything downstream (lock key,
      // findGame/createGame, socket.data.roomId, socket.join, GC maps) uses
      // this normalized value. Client-side lowercasing is convenience only —
      // the server never trusts client formatting.
      const room = normalizeRoomId(roomId);
      const name = username.trim();

      // Security review (pre-deploy): cap the STORED identifiers — closes the
      // unbounded-string memory vector. Checked on the NORMALIZED value (what
      // gets stored/compared/used as the room key). Frontend inputs already
      // cap at 32 (maxLength); 40 leaves headroom while rejecting
      // pathological payloads.
      if (room.length > 40) {
        const res = { ok: false, code: gameActions.ERR.INVALID_PAYLOAD, message: 'roomId too long (max 40 characters)' };
        return done(res);
      }
      if (name.length > 40) {
        const res = { ok: false, code: gameActions.ERR.INVALID_PAYLOAD, message: 'username too long (max 40 characters)' };
        return done(res);
      }

      return withRoomLock(room, async () => {
        let game;
        try {
          game = await store.findGame(room);
          if (!game) game = await store.createGame(room);

          let player = game.players.find((p) => p.username === name);
          if (!player) {
            // NEW players may only join before the game starts (a mid-game
            // joiner would have no role and break the state machine); existing
            // players always rebind (reconnect mid-game is essential).
            if (game.phase !== 'waiting') {
              const res = { ok: false, code: gameActions.ERR.GAME_IN_PROGRESS, message: 'game already in progress — rejoin with your exact username to reconnect' };
              socket.emit('game_error', { event: 'join_room', ...res });
              return done(res);
            }
            if (game.players.length >= 10) {
              const res = { ok: false, code: gameActions.ERR.ROOM_FULL, message: 'room is full (10 players max)' };
              socket.emit('game_error', { event: 'join_room', ...res });
              return done(res);
            }
            // Planner ruling A5 (approved): stable server-generated UUID
            // assigned ONCE at first join. The live socket is bound to it here
            // and rebound on rejoin by username; all game references use this
            // stable id, never the ephemeral socket.id.
            // bot-ai-001: `isBot: true` in the join payload requests a BOT
            // seat (QA fill). Bots have no acting socket — the bot controller
            // dispatches their turns through the same room-lock pipeline.
            player = {
              id: crypto.randomUUID(),
              username: name,
              role: null,
              isAlive: true,
              hasVoted: false,
              currentVote: null,
              isBot: body.isBot === true,
            };
            game.players.push(player);
          }

          // Bind/rebind this socket to the stable player identity.
          socket.data.roomId = room;
          socket.data.playerId = player.id;
          socket.data.username = player.username;
          socket.join(room);
          // Empty-room GC: a successful (re)join CANCELS any pending deletion
          // — reconnecting within the grace window restores the game intact
          // (the whole point of the grace period). Under the room lock, so it
          // serializes against the disconnect-time check.
          cancelRoomDeletion(room);
          await store.saveGame(game);
          done({ ok: true, playerId: player.id, username: player.username });
          await broadcastGameState(io, game);
          // Finished-room catch-up (2026-12-24 QA-incident fix): re-send the
          // game_over reveal to the (re)joined socket. Only existing players
          // can reach here for a finished game (new joins are rejected with
          // GAME_IN_PROGRESS above), and other room members already have the
          // reveal, so this is per-socket, not a broadcast. Without it a
          // player reloading into a finished room is stuck on GameOver's
          // placeholder ("waiting for the final role reveal…") with no
          // results table and no Rematch button.
          if (game.phase === 'finished') {
            socket.emit('game_over', gameOverPayload(game));
          }
        } catch (err) {
          log.error('[game-engine] join_room failed:', err);
          const res = { ok: false, code: gameActions.ERR.INTERNAL, message: 'internal error' };
          socket.emit('game_error', { event: 'join_room', ...res });
          done(res);
        }
      }).catch((err) => {
        log.error('[game-engine] join_room lock chain failed:', err);
        done({ ok: false, code: gameActions.ERR.INTERNAL, message: 'internal error' });
      });
    });

    // --- Game actions (STS.md minimum event list + legacy draw_policies) -----
    // (`actions` map itself lives in the attachSocketHandlers scope above —
    // shared with the bot-ai-001 scheduler, which dispatches the same fns.)
    for (const [eventName, actionFn] of Object.entries(actions)) {
      socket.on(eventName, runAction(socket, eventName, actionFn));
    }

    socket.on('disconnect', () => {
      // No game-state change on disconnect: players rejoin by username and the
      // socket rebinds to their stable player id (A5). An absent player stalls
      // their phase's action exactly as the spec's silence on timeouts implies
      // (ruling A2 for the veto window); replacement/timeout logic is out of
      // scope per SRS.md.
      //
      // Empty-room GC (2026-12-24 ops fix): the disconnect ALSO schedules room
      // deletion once the last REAL player's socket is gone (grace period
      // above; a reconnect within the window cancels it). Fire-and-forget:
      // the check is fully guarded (room lock + catch) and must never block
      // or throw into the socket layer. Sockets that never joined have no
      // roomId — nothing to GC for them.
      log.log('User disconnected:', socket.id);
      const roomId = socket.data && socket.data.roomId;
      if (!roomId) return;
      scheduleEmptyRoomDeletionIfAny(roomId).catch((err) => {
        log.error(`[game-engine] empty-room check failed for ${roomId}:`, err);
      });
    });
  });
}

// ============================================================================
// Startup store selection: LOCAL_MODE + automatic Mongo fallback
// ============================================================================

// LOCAL_MODE=1|true (any case, trimmed) => skip mongoose entirely and serve
// from the in-memory store: game state will NOT persist across restarts
// (intentional, for local dev without MongoDB). Env is injectable so tests
// can drive it without mutating process.env.
function isLocalModeEnabled(env = process.env) {
  const v = env && env.LOCAL_MODE;
  if (typeof v !== 'string') return false;
  const n = v.trim().toLowerCase();
  return n === '1' || n === 'true';
}

const MONGO_CONNECT_TIMEOUT_MS = 5000;

// Store selection for the standalone server process. Without a fallback, an
// unreachable MongoDB leaves Mongoose's default command buffering in place:
// every store.findGame/saveGame queues forever and the server LOOKS alive
// while every real game action hangs silently. Rules here:
// - localMode: mongoose is never touched at all (no connect attempt).
// - otherwise: start against createMongooseStore() while connect() races a
//   timeout; on failure/timeout, swap the backing store to memory EXACTLY
//   ONCE (one-time flag). A connect that settles later (success after the
//   fallback, or the delayed rejection) only logs — it never re-swaps and
//   cannot race the swap. The returned `connection` promise always RESOLVES
//   (never rejects), so startup can await/ignore it safely.
// `connect` and `log` are injectable so tests drive every path deterministically.
function createStoreWithFallback(options = {}) {
  const {
    localMode = false,
    connect,
    log = console,
    timeoutMs = MONGO_CONNECT_TIMEOUT_MS,
  } = options;

  if (localMode) {
    // No connect attempt, no buffering — memory from the start.
    return { store: createMemoryStore(), connection: Promise.resolve('memory') };
  }
  if (typeof connect !== 'function') {
    throw new Error('createStoreWithFallback: a connect() function is required unless localMode is set');
  }

  const mongooseStore = createMongooseStore();
  const memoryStore = createMemoryStore();
  let backing = mongooseStore;
  let swapped = false;

  // Thin delegation proxy: lets the backing store be swapped once below while
  // attachSocketHandlers holds this object for the whole process lifetime.
  const store = {
    get name() {
      return backing.name;
    },
    findGame(roomId) {
      return backing.findGame(roomId);
    },
    saveGame(game) {
      return backing.saveGame(game);
    },
    createGame(roomId) {
      return backing.createGame(roomId);
    },
    deleteGame(roomId) {
      return backing.deleteGame(roomId);
    },
  };

  const connection = (async () => {
    // connectResult NEVER rejects (failures become { ok:false, err }), so a
    // timeout winning the race cannot strand an unhandled rejection.
    const connectResult = Promise.resolve()
      .then(() => connect())
      .then(() => ({ ok: true }), (err) => ({ ok: false, err }));
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, err: new Error(`connect timed out after ${timeoutMs}ms`) }), timeoutMs);
      if (typeof timer.unref === 'function') timer.unref(); // never hold the process open
    });
    // If the timeout wins the race and the real connect settles LATER, this
    // observer logs the late outcome for operators. It can never trigger a
    // second store swap: the swap below is guarded by `swapped`, and this
    // observer only fires once the race has already been decided.
    let raceSettled = false;
    connectResult.then((late) => {
      if (!raceSettled) return; // normal path: the race consumer logs it
      const why = (late.err && late.err.message) || String(late.err);
      if (late.ok) {
        log.log('[game-engine] MongoDB connected after the in-memory fallback was already active — keeping in-memory for this process lifetime');
      } else {
        log.error('[game-engine] MongoDB connect failed after the in-memory fallback was already active (ignoring — already serving in memory):', why);
      }
    });
    const outcome = await Promise.race([connectResult, timeout]);
    raceSettled = true;
    clearTimeout(timer);

    if (outcome.ok) {
      log.log('MongoDB connected!');
      return 'mongoose';
    }
    const why = (outcome.err && outcome.err.message) || String(outcome.err);
    if (swapped) {
      // Defensive: unreachable today (the timeout branch is the only way the
      // race can lose while a swap already happened, and that branch is
      // covered by the observer above) — kept so a future refactor cannot
      // silently double-swap.
      log.error('[game-engine] MongoDB connect failed after the in-memory fallback was already active (ignoring — already serving in memory):', why);
      return 'memory';
    }
    swapped = true;
    backing = memoryStore;
    log.error(`[game-engine] MongoDB connection failed (${why}) — falling back to the IN-MEMORY store for this process lifetime; game state will NOT persist across restarts`);
    return 'memory';
  })();

  return { store, connection };
}

// ============================================================================
// Server startup — ONLY when run directly (`node backend/index.js`).
// ============================================================================

if (require.main === module) {
  require('dotenv').config();

  const app = express();
  const server = http.createServer(app);

  // CORS_ORIGIN: comma-separated allowed origins for production (e.g. the
  // real Vercel frontend URL). Defaults to '*' for local dev only — set
  // CORS_ORIGIN explicitly before deploying anywhere public.
  const corsOrigin = process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean)
    : '*';
  if (corsOrigin === '*') {
    console.warn('[game-engine] CORS_ORIGIN not set — allowing ALL origins. Set CORS_ORIGIN to your real frontend URL before deploying publicly.');
  }

  app.use(cors({ origin: corsOrigin }));
  app.use(express.json());

  const io = new Server(server, {
    cors: {
      origin: corsOrigin,
    },
  });

  const PORT = process.env.PORT || 3000;
  const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/secrethitler';

  // Store selection: LOCAL_MODE=1|true skips Mongo entirely; otherwise start
  // against Mongoose and fall back to the in-memory store EXACTLY ONCE if the
  // connect fails or times out — store calls must never hang forever against
  // a dead Mongoose connection (default command buffering). The server keeps
  // listening immediately either way.
  const localMode = isLocalModeEnabled(process.env);
  if (localMode) {
    console.log('[game-engine] LOCAL_MODE enabled — running with the IN-MEMORY store (no MongoDB; game state will NOT persist across restarts)');
  }
  const { store } = createStoreWithFallback({
    localMode,
    connect: () => mongoose.connect(MONGO_URI),
  });

  // No-panic discipline (STS.md): log-and-continue instead of letting a stray
  // rejection/exception take down the process for every player in every room.
  process.on('unhandledRejection', (reason) => {
    console.error('[game-engine] unhandledRejection:', reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[game-engine] uncaughtException:', err);
  });

  attachSocketHandlers(io, store);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on port ${PORT}`);
  });
}

module.exports = {
  attachSocketHandlers,
  withRoomLock,
  onceAck,
  normalizePayload,
  broadcastGameState,
  errorResponse,
  isLocalModeEnabled,
  createStoreWithFallback,
  MONGO_CONNECT_TIMEOUT_MS,
};