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
const { createMongooseStore } = require('./store');

// ============================================================================
// Per-room async mutex
// ============================================================================

// Serializes ALL state mutations for a room, so concurrent socket events can
// never interleave load-modify-save (lost updates, double-vote races, e.g.
// two sockets voting for the same player at the same instant). Queued tasks
// run even if the previous task failed; the lock releases itself when the
// queue drains.
const roomLocks = new Map();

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
async function emitGameOver(io, game) {
  const payload = {
    winner: game.winner,
    winCondition: game.winCondition,
    roles: game.players.reduce((acc, p) => {
      acc[p.id] = p.role;
      return acc;
    }, {}),
    players: game.players.map((p) => ({ id: p.id, username: p.username, isAlive: p.isAlive })),
  };
  io.to(game.roomId).emit('game_over', payload);
}

// ============================================================================
// Socket handler attachment (exported for tests: real dispatch code, fake io)
// ============================================================================

function attachSocketHandlers(io, store, options = {}) {
  const log = options.log || console;

  // Central action pipeline: validate -> room-lock -> load -> act -> save ->
  // per-socket filtered broadcast -> ack + private error events. Nothing here
  // can throw at process level: every await sits inside try/catch, the room
  // lock keeps its chain alive on failure, and onceAck guarantees exactly one
  // ack per client event.
  function runAction(socket, eventName, actionFn, payload) {
    return function (rawPayload, rawAck) {
      const done = onceAck(rawAck);
      const data = socket.data || {};
      if (!data.roomId) {
        const res = errorResponse(eventName, gameActions.ERR.NOT_IN_ROOM, 'join_room before playing');
        socket.emit('game_error', res);
        return done(res);
      }
      const roomId = data.roomId;
      withRoomLock(roomId, async () => {
        let game;
        try {
          game = await store.findGame(roomId);
        } catch (err) {
          log.error(`[game-engine] store.findGame failed for ${roomId}:`, err);
          const res = errorResponse(eventName, gameActions.ERR.INTERNAL, 'internal error');
          socket.emit('game_error', res);
          return done(res);
        }
        if (!game) {
          const res = errorResponse(eventName, gameActions.ERR.NOT_IN_GAME, 'no game exists for this room');
          socket.emit('game_error', res);
          return done(res);
        }

        let result;
        try {
          result = await actionFn(game, data.playerId || null, normalizePayload(rawPayload));
        } catch (err) {
          log.error(`[game-engine] action ${eventName} threw:`, err);
          const res = errorResponse(eventName, gameActions.ERR.INTERNAL, 'internal error');
          socket.emit('game_error', res);
          return done(res);
        }

        if (!result || result.ok !== true) {
          // Clean rule-level rejection: private game_error + failed ack. The
          // game was validated-before-mutation, so it is unchanged for everyone.
          const code = (result && result.code) || gameActions.ERR.INTERNAL;
          const message = (result && result.message) || 'action rejected';
          const res = errorResponse(eventName, code, message);
          socket.emit('game_error', res);
          return done(res);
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
            } else {
              socket.emit('power_result', pr);
            }
          }
          if (game.phase === 'finished') {
            await emitGameOver(io, game);
          }
        } catch (err) {
          log.error(`[game-engine] post-action persistence/broadcast for ${eventName} failed:`, err);
        }
        return done({ ok: true });
      }).catch((err) => {
        // Belt-and-braces: runAction's body catches everything, but a bug
        // must never become an unhandled rejection (STS no-panic discipline).
        log.error(`[game-engine] room-lock chain failed for ${eventName}:`, err);
        const res = errorResponse(eventName, gameActions.ERR.INTERNAL, 'internal error');
        socket.emit('game_error', res);
        done(res);
      });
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
      const room = roomId.trim();
      const name = username.trim();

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
            player = {
              id: crypto.randomUUID(),
              username: name,
              role: null,
              isAlive: true,
              hasVoted: false,
              currentVote: null,
              isBot: false,
            };
            game.players.push(player);
          }

          // Bind/rebind this socket to the stable player identity.
          socket.data.roomId = room;
          socket.data.playerId = player.id;
          socket.data.username = player.username;
          socket.join(room);
          await store.saveGame(game);
          done({ ok: true, playerId: player.id, username: player.username });
          await broadcastGameState(io, game);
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
    const actions = {
      start_game: gameActions.startGame,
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
    for (const [eventName, actionFn] of Object.entries(actions)) {
      socket.on(eventName, runAction(socket, eventName, actionFn));
    }

    socket.on('disconnect', () => {
      // No game-state change on disconnect: players rejoin by username and the
      // socket rebinds to their stable player id (A5). An absent player stalls
      // their phase's action exactly as the spec's silence on timeouts implies
      // (ruling A2 for the veto window); replacement/timeout logic is out of
      // scope per SRS.md.
      log.log('User disconnected:', socket.id);
    });
  });
}

// ============================================================================
// Server startup — ONLY when run directly (`node backend/index.js`).
// ============================================================================

if (require.main === module) {
  require('dotenv').config();

  const app = express();
  const server = http.createServer(app);

  app.use(cors());
  app.use(express.json());

  const io = new Server(server, {
    cors: {
      origin: '*',
    },
  });

  const PORT = process.env.PORT || 3000;
  const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/secrethitler';

  mongoose.connect(MONGO_URI)
    .then(() => console.log('MongoDB connected!'))
    .catch(err => console.error('MongoDB connection error:', err));

  // No-panic discipline (STS.md): log-and-continue instead of letting a stray
  // rejection/exception take down the process for every player in every room.
  process.on('unhandledRejection', (reason) => {
    console.error('[game-engine] unhandledRejection:', reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[game-engine] uncaughtException:', err);
  });

  attachSocketHandlers(io, createMongooseStore());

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
};