// JoinScreen.jsx — room code + username entry (the only pre-game screen).
// Rejoining an existing game: use the SAME username (the backend rebinds the
// socket to your stable player id; a new username mid-game is rejected).
import { useState } from 'react';
import { BACKEND_URL } from '../socket';

export default function JoinScreen({ game }) {
  const [roomId, setRoomId] = useState('');
  const [username, setUsername] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState(null);

  const valid = roomId.trim().length > 0 && username.trim().length > 0 && !joining;

  const submit = async (e) => {
    e.preventDefault();
    if (!valid) return;
    setJoining(true);
    setJoinError(null);
    // Room CODE is normalized (trim+lowercase) before sending — the backend
    // re-normalizes authoritatively, but sending the exact casing the user
    // sees avoids any drift. Usernames keep their capitalization (display
    // names are case-sensitive identities, matched exactly on rebind).
    const res = await game.join(roomId.trim().toLowerCase(), username.trim());
    setJoining(false);
    if (res && res.ok === false) setJoinError(res);
  };

  return (
    <div className="app join-app">
      <form className="panel join-panel" onSubmit={submit}>
        <h1>Secret Hitler</h1>
        <p className="muted">
          Join a game with a room code and username. Share the room code with
          the other players (5–10 total). If you get disconnected, rejoin with
          the same username to reconnect.
        </p>
        <label>
          Room code
          {/* Room codes are case-insensitive (one shared key). Live-lowercase
              on change so the field shows EXACTLY what will be sent, and
              autoCapitalize="none" stops mobile-OS auto-capitalization at the
              source — iOS Safari's default first-letter capitalization made
              "party1" typed on mobile join a DIFFERENT room (2026-12-26
              live bug). The username field below deliberately keeps default
              capitalization behavior. */}
          <input
            value={roomId}
            onChange={(e) => setRoomId(e.target.value.toLowerCase())}
            placeholder="e.g. berlin"
            maxLength={32}
            autoComplete="off"
            autoCapitalize="none"
            disabled={joining}
          />
        </label>
        <label>
          Username
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="your name at the table"
            maxLength={32}
            autoComplete="off"
            disabled={joining}
          />
        </label>
        <button type="submit" disabled={!valid}>
          {joining ? 'Joining…' : 'Join'}
        </button>
        {joinError && (
          <div className="error-inline" role="alert">
            <strong>{joinError.code || 'error'}</strong>: {joinError.message}
          </div>
        )}
        <p className="muted small">
          backend: {BACKEND_URL} · connection: {game.connection}
        </p>
      </form>
    </div>
  );
}