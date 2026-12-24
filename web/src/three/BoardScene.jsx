// BoardScene.jsx — the state-driven contents of the game table
// (3d-scene-integration-001). Rendered inside Scene.jsx's Z-up wrapper
// group, so EVERY coordinate here is in the asset frame (meters, +z up —
// see layout.js for the constants and their .sculta sources).
//
// This is a pure VISUAL MIRROR of the game_update payload: no game logic,
// no click handling (v1 — every action stays in the DOM panels per STS.md).
// It reads narrow slices of `state` (phase, players, counts, tracker, the
// holder-only private card arrays) and lets React reconciliation do the rest.
import { useMemo } from 'react';
import { Html } from '@react-three/drei';
import { useModel, tintedMaterial, useTileArtwork, useBoardArtwork, NODE_NAMES } from './models';
import { woodGrainMaterial } from './woodTexture';
import { TILE_ARTWORK_Z, BOARD_ARTWORK_Z } from './artwork';
import {
  TABLE,
  BOARD_PLACEMENT,
  TILE_TINTS,
  PRIVATE_CARD_Z,
  LIBERAL_SLOTS,
  FASCIST_SLOTS,
  seatLayout,
  fascistBoardVariant,
  tileSlotPosition,
  trackerMarkerOffset,
  privateCardPositions,
  seatTintFor,
} from './layout';

function Table() {
  const { nodes } = useModel('table');
  const t = nodes[NODE_NAMES.table];
  // procedural wood-grain map over the GLB's own UVs (see woodTexture.js);
  // cloned once per model load so the shared GLB material stays untouched
  const material = useMemo(() => woodGrainMaterial(t.material), [t]);
  return <mesh geometry={t.geometry} material={material} />;
}

function Seat({ mesh, seat, player }) {
  // one cloned material per player (geometry stays shared across all seats)
  const material = useMemo(
    () => tintedMaterial(mesh.material, seatTintFor(player.id)),
    [mesh, player.id],
  );
  return (
    <group position={seat.position} rotation-z={seat.rotationZ}>
      <mesh geometry={mesh.geometry} material={material} />
      <Html position={[0, 0, 0.72]} center distanceFactor={3} style={{ pointerEvents: 'none' }}>
        <div className="seat-tag">
          {player.username}
          {player.isBot ? ' (bot)' : ''}
        </div>
      </Html>
    </group>
  );
}

function Seats({ state }) {
  const { nodes } = useModel('seat');
  const mesh = nodes[NODE_NAMES.seat];
  // index-based layout keeps every seat at a stable position for the whole
  // game; dead players' seats are simply not rendered (approved decision).
  const layout = useMemo(() => seatLayout(state.players.length), [state.players.length]);
  return (
    <group>
      {state.players.map((p, i) =>
        p.isAlive ? <Seat key={p.id} mesh={mesh} seat={layout[i]} player={p} /> : null,
      )}
    </group>
  );
}

// A board = the GLB slab (tinted body + recesses) PLUS the real board artwork
// as a decal plane floated just above the slab top (models.js useBoardArtwork /
// artwork.js BOARD_ARTWORK_Z). The .sculta text3d labels node is deliberately
// NOT rendered any more — the printed artwork replaces it. (The labels node
// still exists in the GLB, so the glbContract manifest is unchanged; this is a
// render-time bypass, not an asset regen.)
function BoardSlab({ model, slabName, placement, artwork }) {
  const slab = model.nodes[slabName];
  return (
    <group position={[placement.x, placement.y, TABLE.topZ]}>
      <mesh geometry={slab.geometry} material={slab.material} />
      {artwork && (
        <mesh
          geometry={artwork.geometry}
          material={artwork.material}
          position={[0, 0, BOARD_ARTWORK_Z]}
        />
      )}
    </group>
  );
}

function PolicyBoards({ state }) {
  const liberal = useModel('boardLiberal');
  // variant selection mirrors backend powerGroupForPlayerCount — the payload's
  // player count is fixed for the whole game, so this key is stable (one load).
  const variant = fascistBoardVariant(state.players.length);
  const fascKey =
    variant === 'board_fascist_5_6'
      ? 'boardFascist56'
      : variant === 'board_fascist_7_8'
        ? 'boardFascist78'
        : 'boardFascist910';
  const fascist = useModel(fascKey);
  // real board artwork decals: liberal + the selected fascist variant's column
  const boardArt = useBoardArtwork();
  return (
    <group>
      <BoardSlab
        model={liberal}
        slabName={NODE_NAMES.boardLiberal}
        placement={BOARD_PLACEMENT.liberal}
        artwork={boardArt.liberal}
      />
      <BoardSlab
        model={fascist}
        slabName={NODE_NAMES.boardFascist}
        placement={BOARD_PLACEMENT.fascist}
        artwork={boardArt[variant]}
      />
    </group>
  );
}

// One policy tile = the shared GLB mesh (party-tinted body: rim/bevel/sides
// keep the tint as the card's frame) + the artwork decal floated just above
// the recessed panel (models.js useTileArtwork / artwork.js). Used by BOTH
// the enacted-board tiles and the floating private hand tiles — same tile,
// same local decal offset, no rotation anywhere (script frame +z = up).
function PolicyTileInstance({ tile, material, artwork, position }) {
  return (
    <group position={position}>
      <mesh geometry={tile.geometry} material={material} />
      <mesh
        geometry={artwork.geometry}
        material={artwork.material}
        position={[0, 0, TILE_ARTWORK_Z]}
      />
    </group>
  );
}

// Enacted policies rendered as tinted tiles sitting in the boards' recesses
// (slot math + recess floor z from layout.js, copied from the .sculta headers).
function EnactedTiles({ state }) {
  const { nodes } = useModel('policyTile');
  const tile = nodes[NODE_NAMES.policyTile];
  const artwork = useTileArtwork();
  const mats = useMemo(
    () => ({
      liberal: tintedMaterial(tile.material, TILE_TINTS.liberal),
      fascist: tintedMaterial(tile.material, TILE_TINTS.fascist),
    }),
    [tile],
  );
  const tiles = [];
  // defensive clamp: victory fires at 5/6 enacted, so counts never exceed the
  // slot count — but a malformed payload should not crash the scene
  const liberalCount = Math.min(state.liberalPolicies, LIBERAL_SLOTS);
  const fascistCount = Math.min(state.fascistPolicies, FASCIST_SLOTS);
  for (let i = 0; i < liberalCount; i += 1) {
    const p = tileSlotPosition('liberal', i);
    tiles.push(
      <PolicyTileInstance
        key={`lib-${i}`}
        tile={tile}
        material={mats.liberal}
        artwork={artwork.liberal}
        position={[BOARD_PLACEMENT.liberal.x + p[0], BOARD_PLACEMENT.liberal.y + p[1], TABLE.topZ + p[2]]}
      />,
    );
  }
  for (let i = 0; i < fascistCount; i += 1) {
    const p = tileSlotPosition('fascist', i);
    tiles.push(
      <PolicyTileInstance
        key={`fas-${i}`}
        tile={tile}
        material={mats.fascist}
        artwork={artwork.fascist}
        position={[BOARD_PLACEMENT.fascist.x + p[0], BOARD_PLACEMENT.fascist.y + p[1], TABLE.topZ + p[2]]}
      />,
    );
  }
  return <group>{tiles}</group>;
}

// Election tracker: static rail + labels, marker translated per
// state.electionTracker (baked at START = tracker 0; payload only carries
// 0..2 — Chaos resets immediately, so position 3 never rests).
function Tracker({ state }) {
  const { nodes } = useModel('tracker');
  const rail = nodes[NODE_NAMES.trackerRail];
  const labels = nodes[NODE_NAMES.trackerLabels];
  const marker = nodes[NODE_NAMES.trackerMarker];
  const offset = trackerMarkerOffset(state.electionTracker);
  return (
    <group position={[0, 0.12, TABLE.topZ]}>
      <mesh geometry={rail.geometry} material={rail.material} />
      <mesh geometry={labels.geometry} material={labels.material} />
      <mesh geometry={marker.geometry} material={marker.material} position={offset} />
    </group>
  );
}

// The current holder's private tiles (presidentCards: 3 / chancellorCards: 2,
// party strings) float flat above the table center — the payload already
// gates these per-recipient server-side, so rendering what exists leaks
// nothing. The legislative camera preset frames them.
function PrivateCards({ state }) {
  const { nodes } = useModel('policyTile');
  const tile = nodes[NODE_NAMES.policyTile];
  const artwork = useTileArtwork();
  const mats = useMemo(
    () => ({
      liberal: tintedMaterial(tile.material, TILE_TINTS.liberal),
      fascist: tintedMaterial(tile.material, TILE_TINTS.fascist),
    }),
    [tile],
  );
  const hand = (cards, keyPrefix) => {
    if (!Array.isArray(cards) || cards.length === 0) return null;
    const positions = privateCardPositions(cards.length);
    return cards.map((party, i) => (
      <PolicyTileInstance
        key={`${keyPrefix}-${i}`}
        tile={tile}
        material={mats[party] || mats.liberal}
        artwork={artwork[party] || artwork.liberal}
        position={[positions[i][0], positions[i][1], PRIVATE_CARD_Z]}
      />
    ));
  };
  return (
    <group>
      {hand(state.presidentCards, 'p')}
      {hand(state.chancellorCards, 'c')}
    </group>
  );
}

export default function BoardScene({ state }) {
  // 'waiting' (lobby) shows the bare table as a backdrop (approved decision);
  // the full scene appears once the game starts. The 5..10 guard mirrors the
  // game's player-count rule so a degenerate payload degrades, never crashes.
  const inGame = state.phase !== 'waiting';
  const playable = state.players.length >= 5 && state.players.length <= 10;
  return (
    <group>
      <Table />
      {inGame && playable && (
        <>
          <Seats state={state} />
          <PolicyBoards state={state} />
          <EnactedTiles state={state} />
          <Tracker state={state} />
          <PrivateCards state={state} />
        </>
      )}
    </group>
  );
}