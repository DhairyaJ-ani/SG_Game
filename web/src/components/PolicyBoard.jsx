// PolicyBoard.jsx — DOM status strip during a game. Since
// 3d-scene-integration-001 the policy boards and election tracker are
// rendered PHYSICALLY by the 3D scene (three/BoardScene.jsx), so this strip
// keeps only what has no 3D representation: numeric track counts, deck /
// discard counts, veto / pending-power badges, president and your own role.
// All values come straight from the game_update payload — nothing is
// reconstructed client-side, and the server stays authoritative.
import { findPlayer, POWER_LABELS } from '../rules';

export default function PolicyBoard({ state, meId }) {
  const president = findPlayer(state, state.currentPresidentId);
  const me = findPlayer(state, meId);

  return (
    <section className="policy-board" aria-label="game status">
      <div className="meta">
        <span className="track-label">
          Liberal <strong>{state.liberalPolicies}/5</strong>
        </span>
        <span className="track-label">
          Fascist <strong>{state.fascistPolicies}/6</strong>
        </span>
        <span className="track-label">
          Tracker <strong>{state.electionTracker}</strong>/3
        </span>
        <span className="track-count">
          deck {state.deckCount} · discard {state.discardCount}
        </span>
        {state.vetoUnlocked && <span className="badge">veto unlocked</span>}
        {state.pendingPower && (
          <span className="badge">
            power: {POWER_LABELS[state.pendingPower] || state.pendingPower}
          </span>
        )}
        {president && (
          <span className="track-count">
            president: <strong>{president.username}</strong>
          </span>
        )}
        {me && (
          <span className="track-count">
            you: <strong>{me.username}</strong>
            {state.yourRole ? ` (${state.yourRole})` : ''}
          </span>
        )}
      </div>
    </section>
  );
}