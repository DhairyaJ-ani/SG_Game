// PowerResult.jsx — private side-channel results (power_result event), shown
// ONLY to the socket they were sent to (investigating President / peeking
// President). Never part of any broadcast.
import { useState } from 'react';
import { findPlayer } from '../rules';

export default function PowerResultOverlay({ game }) {
  const { powerResult, state } = game;
  const [acking, setAcking] = useState(false);

  if (!powerResult) return null;

  if (powerResult.power === 'investigate') {
    const target = state ? findPlayer(state, powerResult.targetId) : null;
    return (
      <div className="overlay" role="dialog" aria-label="investigation result">
        <div className="modal">
          <h3>Investigation result (private — only you can see this)</h3>
          <p>
            <strong>{target ? target.username : powerResult.targetId}</strong> is{' '}
            <strong className={powerResult.party === 'liberal' ? 'role-liberal' : 'role-fascist'}>
              {powerResult.party === 'liberal' ? 'Liberal' : 'Fascist'}
            </strong>
            .
          </p>
          <p className="muted small">
            Party Membership only — never whether they are specifically Hitler.
            You may lie or withhold this from the table.
          </p>
          <button onClick={game.dismissPowerResult}>Close</button>
        </div>
      </div>
    );
  }

  if (powerResult.power === 'policy_peek') {
    const cards = Array.isArray(powerResult.cards) ? powerResult.cards : [];
    const acknowledge = async () => {
      if (acking) return;
      setAcking(true);
      await game.emit('acknowledge_policy_peek', {});
      setAcking(false);
      game.dismissPowerResult();
    };
    return (
      <div className="overlay" role="dialog" aria-label="policy peek">
        <div className="modal">
          <h3>Policy Peek (private — top 3 tiles, in order)</h3>
          <div className="card-row">
            {cards.map((c, i) => (
              <span key={i} className={`policy-card static ${c}`}>
                {c === 'liberal' ? 'Liberal' : 'Fascist'}
              </span>
            ))}
          </div>
          <p className="muted small">
            Tiles return to the deck unchanged (no reordering, no discarding).
          </p>
          <div className="modal-buttons">
            <button disabled={acking} onClick={acknowledge}>
              {acking ? 'Acknowledging…' : 'Acknowledge & continue'}
            </button>
            <button disabled={acking} onClick={game.dismissPowerResult}>
              Close (keep power pending)
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
}