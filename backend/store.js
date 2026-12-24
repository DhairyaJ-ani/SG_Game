'use strict';

// ============================================================================
// store.js — persistence adapters.
//
// The socket layer talks ONLY to this interface ({ findGame, saveGame,
// createGame, deleteGame }), so the full game flow can be exercised with an
// in-memory store in tests (no MongoDB required — see backend/test/) while
// production runs on Mongoose. Actions in gameActions.js mutate a plain game
// object and never touch the store directly.
//
// deleteGame (2026-12-24 ops fix): rooms are garbage-collected once the last
// REAL player's socket is gone (grace-period timer in index.js) — without it
// the in-memory Map (the LIVE deployment's store, LOCAL_MODE) grows without
// bound for the process lifetime.
// ============================================================================

const Game = require('./models/Game');
const logic = require('./gameLogic');

function createMongooseStore() {
  return {
    name: 'mongoose',
    async findGame(roomId) {
      // Mongoose document; gameActions treats it as plain data (only ordinary
      // property/array operations are used), and saveGame persists it.
      return Game.findOne({ roomId });
    },
    async saveGame(game) {
      await game.save();
    },
    async createGame(roomId) {
      const fields = Object.assign(logic.newGameFields(roomId), { deck: logic.createDeck() });
      return new Game(fields);
    },
    async deleteGame(roomId) {
      await Game.deleteOne({ roomId });
    },
  };
}

function createMemoryStore() {
  const games = new Map();
  // Game state is plain JSON-able data; structuredClone keeps stored games
  // isolated from caller mutations (find -> mutate -> save semantics).
  const clone = (g) => structuredClone(g);
  return {
    name: 'memory',
    async findGame(roomId) {
      const g = games.get(roomId);
      return g ? clone(g) : null;
    },
    async saveGame(game) {
      games.set(game.roomId, clone(game));
    },
    async createGame(roomId) {
      const g = Object.assign(logic.newGameFields(roomId), { deck: logic.createDeck() });
      games.set(roomId, clone(g));
      return clone(g);
    },
    async deleteGame(roomId) {
      games.delete(roomId);
    },
    // Test-only introspection (not part of the store interface).
    _games: games,
  };
}

module.exports = { createMongooseStore, createMemoryStore };