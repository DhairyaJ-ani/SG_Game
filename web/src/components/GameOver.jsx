// GameOver.jsx — phase 'finished': winner + FULL role reveal from the
// game_over event (every player's role is public at game end, per SRS/STS).
// The final game_update (phase='finished') arrives just before game_over, so
// handle the brief window where the reveal payload has not landed yet.
import { useState } from 'react';
import { WIN_CONDITION_LABELS } from '../rules';

export default function GameOver({ game }) {
  const { state, gameOver, meId, emit } = game;
  const [rematching, setRematching] = useState(false);

  // Rematch (2026-12-24 user-requested): request a fresh 'waiting' game with
  // the SAME players/room. On success the server broadcasts game_update with
  // phase='waiting', which re-renders the Lobby — nothing else to do here.
  // Rejections arrive as private game_error banners via useGame's listener
  // (same convention as Lobby's start/addBot).
  const rematch = async () => {
    if (rematching) return;
    setRematching(true);
    await emit('request_rematch', {});
    setRematching(false);
  };

  if (!gameOver) {
    return (
      <section className="panel">
        <h2>Game over</h2>
        <p className="muted">
          {state.winner ? 'Game finished — ' : ''}waiting for the final role reveal…
        </p>
      </section>
    );
  }

  const winner = gameOver.winner;
  const roles = gameOver.roles || {};
  const players = Array.isArray(gameOver.players) ? gameOver.players : [];

  return (
    <section className="panel game-over">
      <h1 className={winner === 'fascist' ? 'role-fascist' : 'role-liberal'}>
        {winner === 'liberal' ? 'Liberal victory!' : winner === 'fascist' ? 'Fascist victory!' : 'Game over'}
      </h1>
      <p>
        {WIN_CONDITION_LABELS[gameOver.winCondition] || gameOver.winCondition || '—'}
      </p>
      <table className="reveal-table">
        <thead>
          <tr>
            <th>Player</th>
            <th>Role</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {players.map((p) => (
            <tr key={p.id}>
              <td>
                {p.username}
                {p.id === meId ? ' (you)' : ''}
              </td>
              <td className={roles[p.id] === 'fascist' || roles[p.id] === 'hitler' ? 'role-fascist' : 'role-liberal'}>
                {roles[p.id] || '—'}
              </td>
              <td>{p.isAlive ? 'alive' : 'executed'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button onClick={rematch} disabled={rematching}>
        {rematching ? 'Starting rematch…' : 'Rematch (same players)'}
      </button>
      <p className="muted small">
        Rematch replays with the same room and players (needs 5–10); otherwise
        open a new room code.
      </p>
    </section>
  );
}