// GameOver.jsx — phase 'finished': winner + FULL role reveal from the
// game_over event (every player's role is public at game end, per SRS/STS).
// The final game_update (phase='finished') arrives just before game_over, so
// handle the brief window where the reveal payload has not landed yet.
import { useState } from 'react';
import { WIN_CONDITION_LABELS } from '../rules';

export default function GameOver({ game }) {
  const { state, gameOver, meId, emit, showError } = game;
  const [rematching, setRematching] = useState(false);

  // Rematch (2026-12-24 user-requested): request a fresh 'waiting' game with
  // the SAME players/room. On success the server broadcasts game_update with
  // phase='waiting', which re-renders the Lobby — nothing else to do here.
  // Failed acks are surfaced EXPLICITLY (2026-12-24 QA-incident fix): the
  // first version ignored the ack result and silently reverted on any
  // failure (NO_ACK timeout, NOT_CONNECTED, rule rejection) — exactly the
  // "button reverts with no error" report. Rule rejections also arrive via
  // useGame's game_error listener; showing the same error twice just
  // overwrites the one banner, which is harmless.
  const rematch = async () => {
    if (rematching) return;
    setRematching(true);
    const res = await emit('request_rematch', {});
    setRematching(false);
    if (res && res.ok === false) {
      showError({ event: 'request_rematch', code: res.code, message: res.message });
    }
  };

  // Shared controls — rendered in BOTH branches below so the finished screen
  // can never dead-end (the placeholder shows while the game_over reveal is
  // in flight or was missed; a rematch is valid from phase 'finished'
  // regardless of whether the reveal was seen).
  const rematchControls = (
    <>
      <button onClick={rematch} disabled={rematching}>
        {rematching ? 'Starting rematch…' : 'Rematch (same players)'}
      </button>
      <p className="muted small">
        Rematch replays with the same room and players (needs 5–10); otherwise
        open a new room code.
      </p>
    </>
  );

  if (!gameOver) {
    return (
      <section className="panel">
        <h2>Game over</h2>
        <p className="muted">
          {state.winner ? 'Game finished — ' : ''}waiting for the final role reveal…
        </p>
        {rematchControls}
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
      {rematchControls}
    </section>
  );
}