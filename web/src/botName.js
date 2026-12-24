// botName.js — pure bot-name generation for the lobby "Add Bot" control
// (2026-12-24 user-requested UI). Dependency-free so node tests import it
// directly (web/test/botName.test.js).
//
// Names are Bot1, Bot2, ... — the first index whose name is not already taken
// (case-insensitively: the backend matches players by EXACT username, so a
// human named "bot1" would technically coexist with "Bot1", but two seats
// differing only in case is confusing — cheap to avoid). The room caps at 10
// players, so exhaustion is unreachable in practice; the throw is purely
// defensive (a caller bug, not a game state).
export function nextBotName(existingUsernames) {
  const taken = new Set(
    (Array.isArray(existingUsernames) ? existingUsernames : [])
      .map((n) => String(n).trim().toLowerCase()),
  );
  for (let i = 1; i <= 99; i += 1) {
    const name = `Bot${i}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
  throw new Error('nextBotName: no free BotN name in 1..99 (room should be full)');
}