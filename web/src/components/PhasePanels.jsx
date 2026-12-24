// PhasePanels.jsx — one panel per in-game phase (STS.md phase enum):
// nominating, voting, legislative_president, legislative_chancellor,
// executive_action. Each panel renders ONLY from the game_update payload and
// emits the matching backend event with the exact payload shape validated in
// backend/gameActions.js. Buttons are optimistically enabled/disabled from
// public state; the server re-validates every action and answers rejections
// with a private game_error (shown as a banner by App).
import { useState } from 'react';
import {
  findPlayer,
  livingPlayers,
  isEligibleForChancellor,
  ineligibilityReason,
  roleTag,
  POWER_LABELS,
  POWER_HINTS,
} from '../rules';

// Renders a revealed-role badge (server decides visibility — see rules.roleTag;
// null when the player entry carries no `role` field, i.e. not revealed to me).
// Shared with Lobby.jsx (the only other player-list renderer).
export function RoleTag({ player }) {
  const tag = roleTag(player);
  if (!tag) return null;
  return <span className={`role-tag ${tag.className}`}>{tag.text}</span>;
}

// ---------------------------------------------------------------- nomination

function TermLimitInfo({ state }) {
  const lastP = findPlayer(state, state.lastElectedPresidentId);
  const lastC = findPlayer(state, state.lastElectedChancellorId);
  if (!lastP && !lastC) return <p className="muted small">No term limits in effect.</p>;
  return (
    <p className="muted small">
      Term limits: last elected President{' '}
      <strong>{lastP ? lastP.username : '—'}</strong>, last elected Chancellor{' '}
      <strong>{lastC ? lastC.username : '—'}</strong>
      {livingPlayers(state).length <= 5 && ' (5 or fewer alive: only the last Chancellor is restricted)'}
      .
    </p>
  );
}

export function NominatingPanel({ game, isPresident }) {
  const { state, meId } = game;
  const president = findPlayer(state, state.currentPresidentId);
  const [pending, setPending] = useState(false);

  if (!isPresident) {
    return (
      <section className="panel">
        <h2>Nomination</h2>
        <p>
          President <strong>{president ? president.username : '?'}</strong> is
          choosing a Chancellor candidate…
        </p>
        <TermLimitInfo state={state} />
      </section>
    );
  }

  const nominate = async (chancellorId) => {
    if (pending) return;
    setPending(true);
    await game.emit('nominate_chancellor', { chancellorId });
    setPending(false);
  };

  return (
    <section className="panel">
      <h2>Nomination — you are President</h2>
      <p>Choose a Chancellor candidate. Disabled players are ineligible.</p>
      <div className="button-grid">
        {livingPlayers(state).map((p) => {
          const eligible = isEligibleForChancellor(state, p.id);
          const reason = ineligibilityReason(state, p.id);
          return (
            <button
              key={p.id}
              disabled={!eligible || pending}
              title={reason || undefined}
              onClick={() => nominate(p.id)}
            >
              {p.username}
              {p.id === meId ? ' (you)' : ''} <RoleTag player={p} />
              {!eligible && reason ? ` — ${reason}` : ''}
            </button>
          );
        })}
      </div>
      <TermLimitInfo state={state} />
    </section>
  );
}

// -------------------------------------------------------------------- voting

export function VotingPanel({ game, me }) {
  const { state, meId } = game;
  const president = findPlayer(state, state.currentPresidentId);
  const candidate = findPlayer(state, state.presidentCandidateId);
  const [pending, setPending] = useState(false);

  const vote = async (v) => {
    if (pending) return;
    setPending(true);
    await game.emit('cast_vote', { vote: v });
    setPending(false);
  };

  const canVote = me && me.isAlive && !me.hasVoted;

  return (
    <section className="panel">
      <h2>Election Vote</h2>
      <p>
        President <strong>{president ? president.username : '?'}</strong> nominated{' '}
        <strong>{candidate ? candidate.username : '—'}</strong> as Chancellor.
      </p>
      {canVote ? (
        <div className="vote-buttons">
          <button className="ja" disabled={pending} onClick={() => vote('ja')}>
            Ja
          </button>
          <button className="nein" disabled={pending} onClick={() => vote('nein')}>
            Nein
          </button>
        </div>
      ) : (
        <p className="muted">
          {me && !me.isAlive
            ? 'You were executed — you do not vote.'
            : 'Your vote is recorded — waiting for the others…'}
        </p>
      )}
      <ul className="player-list">
        {livingPlayers(state).map((p) => (
          <li key={p.id}>
            {p.username}
            {p.id === meId ? ' (you)' : ''} <RoleTag player={p} /> —{' '}
            {p.hasVoted ? 'voted' : 'yet to vote'}
            {p.currentVote ? `: ${String(p.currentVote).toUpperCase()}` : ''}
          </li>
        ))}
      </ul>
      <p className="muted small">
        Votes are secret until every living player has voted (then revealed
        together). A strict majority of living players is required.
      </p>
    </section>
  );
}

// --------------------------------------------------- legislative: president

export function LegislativePresidentPanel({ game, isPresident }) {
  const { state } = game;
  const president = findPlayer(state, state.currentPresidentId);
  const [pending, setPending] = useState(false);
  // presidentCards is present in the payload ONLY for the sitting President
  // during this phase (serializeGameStateFor) — exactly the tiles to choose from.
  const cards = state.presidentCards;

  if (!isPresident || !Array.isArray(cards) || cards.length === 0) {
    return (
      <section className="panel">
        <h2>Legislative Session</h2>
        <p>
          President <strong>{president ? president.username : '?'}</strong> drew
          3 policy tiles and is choosing one to discard…
        </p>
        <p className="muted small">
          Deck: {state.deckCount} · Discard: {state.discardCount}
        </p>
      </section>
    );
  }

  const discard = async (cardIndex) => {
    if (pending) return;
    setPending(true);
    await game.emit('president_discard', { cardIndex });
    setPending(false);
  };

  return (
    <section className="panel">
      <h2>Legislative Session — your draw (President)</h2>
      <p>Pick ONE tile to discard face-down. The other two go to the Chancellor.</p>
      <div className="card-row">
        {cards.map((c, i) => (
          <button
            key={i}
            className={`policy-card ${c}`}
            disabled={pending}
            onClick={() => discard(i)}
          >
            {c === 'liberal' ? 'Liberal' : 'Fascist'}
          </button>
        ))}
      </div>
    </section>
  );
}

// ----------------------------------------------- legislative: chancellor/veto

export function LegislativeChancellorPanel({ game, isPresident, isChancellor }) {
  const { state } = game;
  const president = findPlayer(state, state.currentPresidentId);
  const chancellor = findPlayer(state, state.chancellorId);
  const [pending, setPending] = useState(false);
  // Veto votes are secret (never serialized), so track locally whether WE have
  // decided for the CURRENT legislative session. Keyed by session identity and
  // derived during render (no effect): a new session simply reads as not-yet-sent.
  const sessionKey = `${state.phase}:${state.chancellorId}:${state.currentPresidentId}`;
  const [vetoRecord, setVetoRecord] = useState({ key: null, sent: false });
  const vetoSent = vetoRecord.key === sessionKey && vetoRecord.sent;

  // chancellorCards is present ONLY for the elected Chancellor (2 tiles).
  const cards = state.chancellorCards;

  // FIX (browser-QA-confirmed bug, 2026-12-24): the backend's
  // `chancellor_discard` interprets `cardIndex` as the tile to DISCARD — the
  // OTHER of the 2 tiles is what gets enacted (gameActions.chancellorDiscard:
  // splice(idx) -> discard pile, remaining cards[0] -> enacted). This UI's
  // semantics are "click the tile you want ENACTED" (see the button-row
  // label), so the index sent to the server MUST be the complement of the
  // clicked index. With exactly 2 tiles (guaranteed by the render guard
  // `cards.length === 2` above the buttons), complement = 1 - i. Sending the
  // clicked index directly inverted the choice — clicking "Fascist" enacted
  // "Liberal". Do not "simplify" this back; regression tripwire:
  // web/test/enactIndexMapping.test.js.
  const enact = async (clickedIndex) => {
    if (pending) return;
    setPending(true);
    const cardIndex = 1 - clickedIndex; // server's cardIndex = DISCARD index
    await game.emit('chancellor_discard', { cardIndex });
    setPending(false);
  };

  const veto = async (accept) => {
    if (vetoSent || pending) return;
    setVetoRecord({ key: sessionKey, sent: true });
    await game.emit('cast_veto_vote', { accept });
  };

  const mayVeto = state.vetoUnlocked && (isPresident || isChancellor);

  return (
    <section className="panel">
      <h2>Legislative Session — Chancellor</h2>
      <p>
        Chancellor <strong>{chancellor ? chancellor.username : '?'}</strong> holds{' '}
        {state.chancellorCardCount} tile{state.chancellorCardCount === 1 ? '' : 's'};
        President is <strong>{president ? president.username : '?'}</strong>.
      </p>

      {isChancellor && Array.isArray(cards) && cards.length === 2 && (
        <>
          <p>Enact ONE tile — the other is discarded face-down:</p>
          <div className="card-row">
            {cards.map((c, i) => (
              <button
                key={i}
                className={`policy-card ${c}`}
                disabled={pending}
                onClick={() => enact(i)}
              >
                {c === 'liberal' ? 'Liberal' : 'Fascist'}
              </button>
            ))}
          </div>
        </>
      )}

      {mayVeto && (
        <div className="veto-box">
          <p>
            <strong>Veto available.</strong> If BOTH the President and the
            Chancellor accept, all 3 tiles are discarded (nothing enacted) and
            the government is inactive (election tracker +1). Votes are secret;
            if either side rejects, normal enactment proceeds.
          </p>
          <div className="vote-buttons">
            <button className="ja" disabled={vetoSent} onClick={() => veto(true)}>
              Accept veto
            </button>
            <button className="nein" disabled={vetoSent} onClick={() => veto(false)}>
              Reject veto
            </button>
          </div>
          {vetoSent && (
            <p className="muted small">Your decision was sent — waiting for the other side…</p>
          )}
        </div>
      )}

      {!isChancellor && !mayVeto && (
        <p className="muted">Waiting for the Chancellor to enact a policy…</p>
      )}
    </section>
  );
}

// ---------------------------------------------------------- executive action

const POWER_EVENT = {
  investigate: 'use_investigate',
  special_election: 'use_special_election',
  execution: 'use_execution',
};

export function ExecutiveActionPanel({ game, isPresident }) {
  const { state, meId } = game;
  const president = findPlayer(state, state.currentPresidentId);
  const [pending, setPending] = useState(false);
  const power = state.pendingPower;

  if (!isPresident) {
    return (
      <section className="panel">
        <h2>Executive Action</h2>
        <p>
          President <strong>{president ? president.username : '?'}</strong> must
          use: <strong>{POWER_LABELS[power] || power || 'a power'}</strong>
        </p>
      </section>
    );
  }

  const runPower = async (event, payload) => {
    if (pending) return;
    setPending(true);
    await game.emit(event, payload);
    setPending(false);
  };

  if (power === 'policy_peek') {
    return (
      <section className="panel">
        <h2>Executive Action — Policy Peek</h2>
        <p>
          The top 3 tiles were shown to you privately (see the overlay). They
          return to the deck unchanged — acknowledge to begin the next election.
        </p>
        <button disabled={pending} onClick={() => runPower('acknowledge_policy_peek', {})}>
          Acknowledge &amp; continue
        </button>
      </section>
    );
  }

  const event = POWER_EVENT[power];
  if (!event) {
    return (
      <section className="panel">
        <h2>Executive Action</h2>
        <p className="muted">No pending power recognized (pendingPower={String(power)}).</p>
      </section>
    );
  }

  // Target lists (server rules): investigate/execution = any living player
  // (self allowed); special election = any OTHER living player.
  const targets =
    power === 'special_election' ? livingPlayers(state).filter((p) => p.id !== meId) : livingPlayers(state);

  return (
    <section className="panel">
      <h2>Executive Action — {POWER_LABELS[power] || power}</h2>
      <p className="muted">{POWER_HINTS[power]}</p>
      <div className="button-grid">
        {targets.map((p) => (
          <button key={p.id} disabled={pending} onClick={() => runPower(event, { targetId: p.id })}>
            {p.username}
            {p.id === meId ? ' (you)' : ''} <RoleTag player={p} />
          </button>
        ))}
      </div>
    </section>
  );
}