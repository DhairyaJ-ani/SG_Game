// Lobby.jsx — phase 'waiting': player list + start button (5–10 players).
import { useState } from 'react';

export default function Lobby({ game }) {
  const { state, meId } = game;
  const [starting, setStarting] = useState(false);
  const count = state.players.length;
  const canStart = count >= 5 && count <= 10 && !starting;

  const start = async () => {
    if (!canStart) return;
    setStarting(true);
    await game.emit('start_game', {});
    setStarting(false);
  };

  return (
    <section className="panel">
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
            {p.isBot ? ' 🤖' : ''}
          </li>
        ))}
      </ul>
      <p className="muted">
        {count} player{count === 1 ? '' : 's'} — 5–10 required to start.
      </p>
      <button onClick={start} disabled={!canStart}>
        {starting ? 'Starting…' : 'Start game'}
      </button>
      {count < 5 && <p className="muted small">Waiting for more players to join…</p>}
    </section>
  );
}