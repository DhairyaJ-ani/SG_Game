// layout.js — pure scene-layout math for 3d-scene-integration-001.
// No three.js / React imports: everything here is testable in plain node
// (web/test/layout.test.js). All coordinates are in the SCRIPT/asset frame:
// meters, Z-up — Scene.jsx wraps the whole scene in a rotation-x=-PI/2 group
// that converts these script-frame placements to the Y-up three.js world
// (NOTE: the compiled GLB geometry is axis-converted to Y-up by the Sculta
// compiler itself; models.js converts it back to this script frame at load —
// see the models.js / Scene.jsx headers and glbContract.test.js for the full
// frame contract).
//
// Geometry constants are copied from the .sculta script headers (the
// authoritative source for asset dimensions); web/test/glbContract.test.js
// re-checks the compiled GLBs (node names, materials, watertight flags).

// table.sculta: floor-referenced; 1.4 x 0.9 m footprint centered on the
// origin, tabletop surface at z=0.745. The table is placed at the identity
// transform (floor at z=0, like every seat).
export const TABLE = Object.freeze({ width: 1.4, depth: 0.9, topZ: 0.745 });

// seat.sculta: bottom-at-z=0, footprint radius ~0.17 m, backrest at local
// +y (the sitter faces local -y). Seats stand on the FLOOR (z=0) around the
// table on this ellipse; player 0 sits south-center (camera side).
export const SEAT_ELLIPSE = Object.freeze({ a: 1.0, b: 0.75 });
export const SEAT_START_ANGLE = -Math.PI / 2;

// Boards lie flat ON the tabletop (bottom at z=topZ), on the far (north, +y)
// half so the south-side camera reads their labels. liberal is 0.500 m wide,
// fascist 0.540 m — centers at -0.30/+0.30 leave a 0.08 m gap and >=0.13 m
// margin to the table edges (both boards span y 0.215..0.385, inside the
// 0.45 m half-depth).
export const BOARD_PLACEMENT = Object.freeze({
  liberal: Object.freeze({ x: -0.3, y: 0.3 }),
  fascist: Object.freeze({ x: 0.3, y: 0.3 }),
});
// Board footprint widths (x-extent, meters) from the .sculta headers; the
// glbContract test asserts the compiled GLBs' actual bounding sizes match.
export const BOARD_SIZES = Object.freeze({ liberal: 0.5, fascist: 0.54, depth: 0.17 });

// board_*.sculta: tile recesses centered at y=+0.010 with recess floor at
// z=0.012 (board-local); slot pitch 0.088 (liberal, 5 slots) / 0.080
// (fascist, 6 slots). A tile dropped in a recess has its bottom at z=0.012
// and protrudes ~4 mm above the 0.016 m board top (per the script headers).
export const TILE_RECESS = Object.freeze({ y: 0.010, z: 0.012 });
export const LIBERAL_SLOT_PITCH = 0.088;
export const LIBERAL_SLOTS = 5;
export const FASCIST_SLOT_PITCH = 0.080;
export const FASCIST_SLOTS = 6;

// tracker.sculta: the gold marker is baked at START (x=-0.130); the two
// failure slots sit at x=-0.045 / +0.040 (CHAOS at +0.130 is terminal).
// Moving the marker = translating its node by the delta from the baked spot.
export const TRACKER_MARKER_X = Object.freeze({ start: -0.130, slot1: -0.045, slot2: 0.040 });

// Election-tracker semantics (backend/gameActions.js castVote/applyChaos):
// the serialized payload only ever carries 0..2 — at 3 the Chaos policy is
// enacted immediately and the tracker resets to 0, so position 3 never rests.
// Defensive clamp (same approach as the enacted-tile count clamps in
// BoardScene.jsx): a momentarily malformed value degrades to the nearest sane
// marker position instead of throwing — the SceneErrorBoundary is the
// last-resort net, not the normal path.
const MARKER_OFFSETS = Object.freeze([
  0,
  TRACKER_MARKER_X.slot1 - TRACKER_MARKER_X.start,
  TRACKER_MARKER_X.slot2 - TRACKER_MARKER_X.start,
]);

export function trackerMarkerOffset(tracker) {
  const t = Number.isFinite(tracker) ? Math.min(Math.max(Math.trunc(tracker), 0), 2) : 0;
  return [MARKER_OFFSETS[t], 0, 0];
}

// Mirrors backend/gameLogic.js powerGroupForPlayerCount (authoritative);
// selects WHICH fascist-board variant GLB loads. Pure visual mirror, same
// category as rules.js eligibility helpers — the server stays authoritative.
export function fascistBoardVariant(playerCount) {
  if (playerCount <= 6) return 'board_fascist_5_6';
  if (playerCount <= 8) return 'board_fascist_7_8';
  return 'board_fascist_9_10';
}

// Board-local position of enacted policy tile i (0-based, fill order).
// The board group is translated to BOARD_PLACEMENT + tabletop; no rotation,
// so world position = placement + this local offset.
//
// (2026-12-24 board-artwork recalibration — DELIBERATELY UNCHANGED VALUES:
// these positions stay anchored to the PHYSICAL recess geometry cut into the
// slab (a tile must sit in its recess; the recess floor z=0.012 and pitch are
// the .sculta hard constraints, re-pinned by glbContract.test.js). The board
// artwork is applied as a contain-fit decal over the slab top (artwork.js
// BOARD_TEXTURE_PATHS / BOARD_ARTWORK_Z), NOT as a re-projection of the slot
// math, so artwork-slot vs tile alignment is APPROXIMATE: the printed track's
// exact pixel position in the source photos was not measured (text-only
// session, planner cut pixel analysis). A real screenshot review should
// confirm the tiles read as sitting in the printed slots and fine-tune the
// pitch/offset here (and/or the decal placement) if they do not. See
// AGENT_PERFORMANCE.md.)
export function tileSlotPosition(board, i) {
  if (board === 'liberal') {
    if (!Number.isInteger(i) || i < 0 || i >= LIBERAL_SLOTS) {
      throw new Error(`tileSlotPosition: liberal slot index out of range 0..${LIBERAL_SLOTS - 1}: ${i}`);
    }
    return [(i - 2) * LIBERAL_SLOT_PITCH, TILE_RECESS.y, TILE_RECESS.z];
  }
  if (board === 'fascist') {
    if (!Number.isInteger(i) || i < 0 || i >= FASCIST_SLOTS) {
      throw new Error(`tileSlotPosition: fascist slot index out of range 0..${FASCIST_SLOTS - 1}: ${i}`);
    }
    return [(i - 2.5) * FASCIST_SLOT_PITCH, TILE_RECESS.y, TILE_RECESS.z];
  }
  throw new Error(`tileSlotPosition: unknown board "${board}"`);
}

// The holder's private tiles (presidentCards: 3 / chancellorCards: 2, party
// strings — sent only to their holder by serializeGameStateFor) float FLAT
// above the table center so the legislative camera preset frames them.
export const PRIVATE_CARD_Z = 0.80;
export const PRIVATE_CARD_PITCH = 0.10;
// Defensive clamp (same approach as trackerMarkerOffset): a President hand is
// 3 cards, a Chancellor hand 2; a malformed count degrades to the nearest
// sane hand size instead of throwing.
export function privateCardPositions(count) {
  const n = Number.isFinite(count) ? Math.min(Math.max(Math.trunc(count), 0), 3) : 0;
  return Array.from({ length: n }, (_, i) => [
    (i - (n - 1) / 2) * PRIVATE_CARD_PITCH,
    0,
    PRIVATE_CARD_Z,
  ]);
}

// Seat i of N on the ellipse; rotation-z aims the seat's local +y (backrest)
// radially OUTWARD so the sitter faces the table center:
//   forward = (-cos(theta), -sin(theta))  →  points at the origin.
// (Derived from the Z-rotation map: local +y -> (-sin(phi), cos(phi));
// with phi = theta - PI/2 that equals (cos(theta), sin(theta)) = outward.)
export function seatLayout(count) {
  if (!Number.isInteger(count) || count < 5 || count > 10) {
    throw new Error(`seatLayout: player count out of range 5..10: ${count}`);
  }
  const { a, b } = SEAT_ELLIPSE;
  return Array.from({ length: count }, (_, i) => {
    const theta = SEAT_START_ANGLE + (i * 2 * Math.PI) / count;
    return {
      angle: theta,
      // asset-frame x,y on the floor (z=0)
      position: [a * Math.cos(theta), b * Math.sin(theta), 0],
      rotationZ: theta - Math.PI / 2,
    };
  });
}

// Runtime tints — the GLBs ship neutral placeholder materials (seat_neutral,
// tile_neutral); party identity is applied at runtime per the script-header
// conventions. Seat hues derive deterministically from the player id so a
// player keeps their color across re-renders and reloads. Policy-tile tints
// mirror the CSS role colors in index.css (--liberal / --fascist).
export const TILE_TINTS = Object.freeze({ liberal: '#8ab4e8', fascist: '#e07a6d' });
const PLAYER_HUES = [8, 32, 55, 95, 145, 175, 200, 230, 265, 300, 330];

export function seatTintFor(playerId) {
  const s = String(playerId ?? '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return `hsl(${PLAYER_HUES[h % PLAYER_HUES.length]}, 45%, 55%)`;
}