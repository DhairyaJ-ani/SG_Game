// App.jsx — phase-driven router + 3D scene host. The server's `phase` field
// (STS.md enum) is the ONLY thing that decides which screen renders; the
// client never infers game progress locally.
//
// 3d-scene-integration-001: the react-three-fiber scene (three/Scene.jsx) is
// a fixed full-screen visual layer BEHIND the DOM UI — every button/text
// stays in the existing DOM panels (STS.md: overlays stay DOM). The scene is
// a pure visual mirror of the game_update payload; no game logic lives here.
import { useEffect, useState } from 'react';
import { Loader } from '@react-three/drei';
import { useGame } from './useGame';
import JoinScreen from './components/JoinScreen';
import Lobby from './components/Lobby';
import PolicyBoard from './components/PolicyBoard';
import GameOver from './components/GameOver';
import PowerResultOverlay from './components/PowerResult';
import {
  NominatingPanel,
  VotingPanel,
  LegislativePresidentPanel,
  LegislativeChancellorPanel,
  ExecutiveActionPanel,
} from './components/PhasePanels';
import { PHASE_LABELS } from './rules';
import Scene from './three/Scene';
import { preloadAllModels } from './three/models';

export default function App() {
  const game = useGame();
  const { state, identity, connection, lastError, meId } = game;

  // Kick off every GLB fetch up front so Suspense resolves before the first
  // game_update arrives (idempotent — the three.js loader cache dedupes).
  // Must sit above the early return so hook order is unconditional.
  useEffect(() => {
    preloadAllModels();
  }, []);

  // UX fix 2026-12-24 (user-requested): the main phase panel covered most of
  // the 3D table view; the topbar chevron collapses/expands it. Plain
  // component state — panels stay MOUNTED while hidden (CSS display:none on
  // <main>), so nothing resets mid-action and the toggle's aria-controls keeps
  // resolving. Must sit above the early return so hook order is unconditional.
  const [panelCollapsed, setPanelCollapsed] = useState(false);

  // Not joined (or state not yet received) -> join / lobby entry screen.
  if (!identity || !state) {
    return <JoinScreen game={game} />;
  }

  const me = state.players.find((p) => p.id === meId) || null;
  const isPresident = state.currentPresidentId === meId;
  const isChancellor = state.chancellorId === meId;

  let body;
  switch (state.phase) {
    case 'waiting':
      body = <Lobby game={game} />;
      break;
    case 'nominating':
      body = <NominatingPanel game={game} isPresident={isPresident} />;
      break;
    case 'voting':
      body = <VotingPanel game={game} me={me} />;
      break;
    case 'legislative_president':
      body = <LegislativePresidentPanel game={game} isPresident={isPresident} />;
      break;
    case 'legislative_chancellor':
      body = <LegislativeChancellorPanel game={game} isPresident={isPresident} isChancellor={isChancellor} />;
      break;
    case 'executive_action':
      body = <ExecutiveActionPanel game={game} isPresident={isPresident} />;
      break;
    case 'finished':
      body = <GameOver game={game} />;
      break;
    default:
      body = <section className="panel"><p>Unknown phase: {String(state.phase)}</p></section>;
  }

  return (
    <>
      {/* full-screen 3D backdrop (table/boards/seats/tracker); DOM UI floats above */}
      <Scene state={state} />
      <Loader />
      <div className="app">
        <header className="topbar">
          <span className="brand">Secret Hitler</span>
          <span className="phase-label">{PHASE_LABELS[state.phase] || state.phase}</span>
          <span className={`conn conn-${connection}`} title="socket.io connection status">
            {connection}
          </span>
          {/* collapse/expand the phase panel below; the topbar itself (brand +
              phase name) doubles as the thin "collapsed bar" — see index.css */}
          <button
            className="panel-toggle"
            onClick={() => setPanelCollapsed((v) => !v)}
            aria-expanded={!panelCollapsed}
            aria-controls="phase-panel"
            aria-label={panelCollapsed ? 'show game panel' : 'hide game panel'}
            title={panelCollapsed ? 'Show game panel' : 'Hide game panel'}
          >
            {panelCollapsed ? '▲' : '▼'}
          </button>
        </header>

        {state.phase !== 'waiting' && <PolicyBoard state={state} meId={meId} />}

        {lastError && (
          <div className="error-banner" role="alert">
            <strong>{lastError.code || 'error'}</strong>
            {lastError.event ? ` (${lastError.event})` : ''}: {lastError.message}
            <button className="close-x" onClick={game.dismissError} aria-label="dismiss">
              ×
            </button>
          </div>
        )}

        <main id="phase-panel" className={panelCollapsed ? 'panel-hidden' : undefined}>{body}</main>

        <PowerResultOverlay game={game} />

        <footer className="footer">
          room <strong>{state.roomId}</strong> · you are <strong>{me ? me.username : identity.username}</strong>
          {state.yourRole ? <> · role: <strong className={`role-${state.yourRole}`}>{state.yourRole}</strong></> : null}
        </footer>
      </div>
    </>
  );
}