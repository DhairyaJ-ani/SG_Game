const mongoose = require('mongoose');

// Player identity (planner ruling A5, approved): `id` is a STABLE
// server-generated UUID assigned once at first join and never changed —
// the live socket is bound to it at the socket layer and rebound on
// reconnect/rejoin by username. All game references (term limits,
// investigations, veto votes, special-election caller) use this stable id,
// never the ephemeral socket.id.
const playerSchema = new mongoose.Schema({
  id: String,
  username: String,
  role: { type: String, enum: ['liberal', 'fascist', 'hitler', null], default: null },
  isAlive: { type: Boolean, default: true },
  // Per-round voting state — reset when each election's voting begins.
  hasVoted: { type: Boolean, default: false },
  currentVote: { type: String, enum: ['ja', 'nein', null], default: null },
  isBot: { type: Boolean, default: false },
});

const gameSchema = new mongoose.Schema({
  roomId: { type: String, required: true, unique: true },
  state: { type: String, enum: ['waiting', 'playing', 'finished'], default: 'waiting' },
  players: [playerSchema],
  deck: [String], // Array of 'liberal' or 'fascist'
  discard: [String],
  presidentIndex: { type: Number, default: 0 },
  chancellorId: { type: String, default: null },
  // Nominee set by nominate_chancellor; becomes chancellorId only on vote success.
  presidentCandidateId: { type: String, default: null },
  // Term limits — the last ELECTED pair (set at election success, forgotten on
  // Chaos). Replaces the former dead-code lastChancellorId/lastPresidentId
  // fields (STS.md: "wire them up or rename for clarity, your call").
  lastElectedPresidentId: { type: String, default: null },
  lastElectedChancellorId: { type: String, default: null },
  fascistPolicies: { type: Number, default: 0 },
  liberalPolicies: { type: Number, default: 0 },
  electionTracker: { type: Number, default: 0 },
  // Unlocks permanently once the 5th Fascist policy has been enacted (SRS veto rule).
  vetoUnlocked: { type: Boolean, default: false },
  // Set after a Fascist policy enactment that grants a power; blocks the next
  // Election from starting until the President resolves it.
  pendingPower: {
    type: String,
    enum: ['investigate', 'special_election', 'policy_peek', 'execution', null],
    default: null,
  },
  // "No player may be investigated more than once in the same game" (SRS).
  investigatedPlayerIds: { type: [String], default: [] },
  // Special Election (SRS executive power): rotation pauses for one round and
  // resumes from the player to the RIGHT OF THE CALLER once it concludes.
  specialElectionActive: { type: Boolean, default: false },
  specialElectionCallerId: { type: String, default: null },
  // Secret veto decisions (president & chancellor each send cast_veto_vote);
  // never serialized to clients — only the outcome is public (SRS).
  presidentVetoVote: { type: Boolean, default: null },
  chancellorVetoVote: { type: Boolean, default: null },
  // FULL phase state enum (STS.md). Source of truth for the state machine;
  // `state` above is kept in sync for backwards compatibility.
  phase: {
    type: String,
    enum: ['waiting', 'nominating', 'voting', 'legislative_president', 'legislative_chancellor', 'executive_action', 'finished'],
    default: 'waiting',
  },
  presidentCards: [String],
  chancellorCards: [String],
  winner: { type: String, enum: ['liberal', 'fascist', null], default: null },
  // Why the game ended — powers the game_over event's winCondition field.
  winCondition: {
    type: String,
    enum: ['hitler_executed', 'hitler_chancellor', 'liberal_policies', 'fascist_policies', null],
    default: null,
  },
});

module.exports = mongoose.model('Game', gameSchema);