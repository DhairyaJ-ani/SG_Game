// Lobby.jsx — phase 'waiting': player list + start button (5–10 players).
//
// 2026-12-24 user-requested "Add Bot" control: any lobby player can fill
// seats with bots (e.g. 3 real players + 2 bots = 5). MECHANICS (verified
// end-to-end against the real backend dispatch layer, scratch run in
// AGENT_PERFORMANCE.md): join_room with isBot:true creates the bot seat, but
// backend/index.js binds the CALLING socket to whichever player it joins —
// unconditionally, bot or not — so the bot join temporarily STEALS this
// player's binding. The fix is entirely client-side: immediately re-emit
// join_room with the player's own username (the "existing players always
// rebind" path), restoring the binding. No backend changes needed.
//
// A concurrent double-click racing on the same BotN is benign: the backend
// dedupes by username (second join finds the existing player, rebinds, and
// the rebind-back restores) — at worst one fewer bot than clicked, and the
// game_update between clicks re-renders the list anyway.
import { useState } from 'react';
import { nextBotName } from '../botName';
import { RoleTag } from './PhasePanels';

export default function Lobby({ game }) {
  const { state, meId, identity, emit, showError } = game;
  const [starting, setStarting] = useState(false);
  const [addingBot, setAddingBot] = useState(false);
  const count = state.players.length;
  const canStart = count >= 5 && count <= 10 && !starting;
  // gate per the work order: only while waiting and below the 10-player cap
  const canAddBot = state.phase === 'waiting' && count < 10 && !addingBot;

  const start = async () => {
    if (!canStart) return;
    setStarting(true);
    await game.emit('start_game', {});
    setStarting(false);
  };

  const addBot = async () => {
    if (!canAddBot) return;
    setAddingBot(true);
    try {
      const botName = nextBotName(state.players.map((p) => p.username));
      // 1) create the bot seat (ack ok:false also arrives as a game_error
      //    banner via useGame's listener — nothing to do here)
      const res = await emit('join_room', {
        roomId: state.roomId,
        username: botName,
        isBot: true,
      });
      if (!res || res.ok !== true) return;
      // 2) rebind our socket back to ourselves (see header)
      const me = identity && identity.username;
      if (!me) return;
      const back = await emit('join_room', { roomId: state.roomId, username: me });
      if (!back || back.ok !== true) {
        showError({
          event: 'join_room',
          code: 'REBIND_FAILED',
          message: `added ${botName}, but re-binding your seat failed — if your actions misbehave, rejoin with your username`,
        });
      }
    } finally {
      setAddingBot(false);
    }
  };

  return (
    // lobby-panel class = scoping hook for the short-viewport compact CSS
    // (index.css @media (max-height: 450px)); .panel/.player-list alone are
    // shared with the in-game panels, which must NOT be affected.
    <section className="panel lobby-panel">
      <h2>Lobby</h2>
      <p>
        Room code: <strong className="room-code">{state.roomId}</strong> — share
        this with the other players.
      </p>
      <ul className="player-list">
        {state.players.map((p) => (
          <li key={p.id}>
            {p.username}
            {p.id === meId ? ' (you)' : ''}
            {p.isBot ? ' 🤖' : ''} <RoleTag player={p} />
          </li>
        ))}
      </ul>
      <p className="muted">
        {count} player{count === 1 ? '' : 's'} — 5–10 required to start.
      </p>
      <div className="lobby-actions">
        <button onClick={start} disabled={!canStart}>
          {starting ? 'Starting…' : 'Start game'}
        </button>
        <button
          onClick={addBot}
          disabled={!canAddBot}
          title="Fill a seat with a bot (bots play automatically)"
        >
          {addingBot ? 'Adding…' : '+ Add Bot'}
        </button>
      </div>
      {count < 5 && <p className="muted small">Waiting for more players to join (or add a bot)…</p>}
    </section>
  );
}