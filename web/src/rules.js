// rules.js — client-side helpers computed ONLY from public serialized fields.
//
// Everything here mirrors logic the backend already validated; the server is
// authoritative and re-checks every action, so these are UI aids (enabling /
// disabling buttons, labels), never the source of truth — and nothing here
// tries to reconstruct hidden information (roles, deck contents, secret veto
// votes, investigated-player list) that serializeGameStateFor withholds.

export function findPlayer(state, id) {
  if (!state || !id) return null;
  return state.players.find((p) => p.id === id) || null;
}

export function livingPlayers(state) {
  return state.players.filter((p) => p.isAlive);
}

// Mirrors backend gameLogic.isChancellorEligible using public fields only:
// self-nomination ban, term limits on the last ELECTED pair, and the
// 5-or-fewer-living special case (only the last elected Chancellor is
// restricted; the last elected President may be renominated).
export function isEligibleForChancellor(state, playerId) {
  const p = findPlayer(state, playerId);
  if (!p || !p.isAlive) return false;
  if (playerId === state.currentPresidentId) return false;
  if (playerId === state.lastElectedChancellorId) return false;
  if (livingPlayers(state).length > 5 && playerId === state.lastElectedPresidentId) return false;
  return true;
}

// Human-readable reason a player cannot be nominated (empty string = eligible).
export function ineligibilityReason(state, playerId) {
  const p = findPlayer(state, playerId);
  if (!p) return '';
  if (!p.isAlive) return 'executed';
  if (playerId === state.currentPresidentId) return 'is President (no self-nomination)';
  if (playerId === state.lastElectedChancellorId) return 'term limit: last elected Chancellor';
  if (livingPlayers(state).length > 5 && playerId === state.lastElectedPresidentId) {
    return 'term limit: last elected President';
  }
  return '';
}

// roleTag(player) — display descriptor for a player's role IF (and only if)
// the server revealed it to us. serializeGameStateFor includes `role` on a
// player entry ONLY for the recipient themself and for players the rules make
// visible to them (fascist teammates + Hitler at all counts; the other
// fascist for Hitler in 5-6p games) — the key is OMITTED (never sent as null)
// otherwise, so `!player.role` means "not revealed to me". WHO sees what is
// 100% server-side (gameLogic.roleKnownToRecipient); this only renders
// whatever is present, defensively. Hitler is styled with the fascist class
// (same mapping GameOver.jsx uses). Returns null when nothing should render.
const ROLE_TAG_STYLES = {
  hitler: { text: '(hitler)', className: 'role-fascist' },
  fascist: { text: '(fascist)', className: 'role-fascist' },
  liberal: { text: '(liberal)', className: 'role-liberal' },
};

export function roleTag(player) {
  if (!player || !player.role) return null;
  return ROLE_TAG_STYLES[player.role] || null; // unknown role value: render nothing
}

export const PHASE_LABELS = {
  waiting: 'Waiting for players',
  nominating: 'Election — Nomination',
  voting: 'Election — Voting',
  legislative_president: 'Legislative Session — President',
  legislative_chancellor: 'Legislative Session — Chancellor',
  executive_action: 'Executive Action',
  finished: 'Game over',
};

// game_over payload winCondition values (backend gameActions.endGame).
export const WIN_CONDITION_LABELS = {
  liberal_policies: '5 Liberal policies enacted',
  fascist_policies: '6 Fascist policies enacted',
  hitler_executed: 'Hitler was executed',
  hitler_chancellor: 'Hitler was elected Chancellor with 3+ Fascist policies already enacted',
};

// pendingPower values (STS.md phase enum / gameLogic POWERS).
export const POWER_LABELS = {
  investigate: 'Investigate Loyalty',
  special_election: 'Call Special Election',
  policy_peek: 'Policy Peek',
  execution: 'Execution',
};

export const POWER_HINTS = {
  investigate:
    'Pick a living player. Their Party Membership (Liberal or Fascist — never specifically Hitler) is revealed to YOU alone. Each player may be investigated only once per game (the server enforces this; the list of who was investigated is secret, so pick carefully).',
  special_election:
    'Pick ANY OTHER living player (term-limited ones allowed) to be the next President. The normal rotation pauses for one round, then resumes from the player to the right of you.',
  execution:
    'Pick a living player to eliminate. If it is Hitler, the Liberals win immediately. Nobody is told whether the executed player was Liberal or Fascist. Self-execution is allowed.',
};