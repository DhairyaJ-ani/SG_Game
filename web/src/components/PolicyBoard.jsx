// PolicyBoard.jsx — persistent status bar during a game: policy tracks,
// election tracker, deck/discard counts, veto/pending-power badges, president,
// and your own (server-filtered) role. All values come straight from the
// game_update payload — nothing is reconstructed client-side.
import { findPlayer, POWER_LABELS } from '../rules';

function Slots({ filled, total, className }) {
  return (
    <span className="slots">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={`slot ${className} ${i < filled ? 'filled' : ''}`} />
      ))}
    </span>
  );
}

export default function PolicyBoard({ state, meId }) {
  const president = findPlayer(state, state.currentPresidentId);
  const me = findPlayer(state, meId);

  return (
    <section className="policy-board" aria-label="game status">
      <div className="track">
        <span className="track-label">Liberal</span>
        <Slots filled={state.liberalPolicies} total={5} className="liberal" />
        <span className="track-count">
          {state.liberalPolicies}/5
        </span>
      </div>
      <div className="track">
        <span className="track-label">Fascist</span>
        <Slots filled={state.fascistPolicies} total={6} className="fascist" />
        <span className="track-count">
          {state.fascistPolicies}/6
        </span>
      </div>
      <div className="meta">
        <span title="Election tracker — at 3, Chaos enacts the top policy">
          Tracker: {state.electionTracker}/3
          {state.electionTracker >= 2 ? ' ⚠' : ''}
        </span>
        <span>
          Deck: {state.deckCount} · Discard: {state.discardCount}
        </span>
        {state.vetoUnlocked && <span className="badge">veto unlocked</span>}
        {state.pendingPower && (
          <span className="badge">
            power pending: {POWER_LABELS[state.pendingPower] || state.pendingPower}
          </span>
        )}
        {state.specialElectionActive && <span className="badge">special election active</span>}
        <span>
          President: <strong>{president ? president.username : '—'}</strong>
        </span>
        {me && me.role && <span className="badge">your role: {me.role}</span>}
      </div>
    </section>
  );
}