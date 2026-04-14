const mongoose = require('mongoose');

const playerSchema = new mongoose.Schema({
  id: String,
  username: String,
  role: { type: String, enum: ['liberal', 'fascist', 'hitler', null], default: null },
  isAlive: { type: Boolean, default: true },
});

const gameSchema = new mongoose.Schema({
  roomId: { type: String, required: true, unique: true },
  state: { type: String, enum: ['waiting', 'playing', 'finished'], default: 'waiting' },
  players: [playerSchema],
  deck: [String], // Array of 'liberal' or 'fascist'
  discard: [String],
  presidentIndex: { type: Number, default: 0 },
  chancellorId: { type: String, default: null },
  lastChancellorId: { type: String, default: null },
  lastPresidentId: { type: String, default: null },
  fascistPolicies: { type: Number, default: 0 },
  liberalPolicies: { type: Number, default: 0 },
  electionTracker: { type: Number, default: 0 },
  phase: { type: String, default: 'legislative_president' },
  presidentCards: [String],
  chancellorCards: [String],
});

module.exports = mongoose.model('Game', gameSchema);
