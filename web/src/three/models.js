// models.js — GLB loading + the node/material contract for the 3D scene.
// All assets were compiled by sculta-assets-001 from web/assets-src/*.sculta
// and are served from web/public/models/ at absolute /models/*.glb paths
// (works in dev, `vite build` and `vite preview` with the default config).
//
// CONTRACT: NODE_NAMES below are exactly what BoardScene.jsx looks up via
// useGLTF(...).nodes; web/test/glbContract.test.js asserts every name (plus
// materials, bounding sizes and watertight flags) exists in the compiled GLBs.
// Keep the two in sync.
import { useGLTF } from '@react-three/drei';

export const MODEL_PATHS = Object.freeze({
  table: '/models/table.glb',
  seat: '/models/seat.glb',
  policyTile: '/models/policy_tile.glb',
  boardLiberal: '/models/board_liberal.glb',
  boardFascist56: '/models/board_fascist_5_6.glb',
  boardFascist78: '/models/board_fascist_7_8.glb',
  boardFascist910: '/models/board_fascist_9_10.glb',
  tracker: '/models/tracker.glb',
});

export const NODE_NAMES = Object.freeze({
  table: 'table',
  seat: 'seat',
  policyTile: 'policy_tile',
  boardLiberal: 'board_liberal',
  boardLiberalLabels: 'board_liberal_labels',
  boardFascist: 'board_fascist',
  boardFascistLabels: 'board_fascist_labels',
  trackerRail: 'tracker_rail',
  trackerLabels: 'tracker_labels',
  trackerMarker: 'tracker_marker',
});

// useGLTF is useLoader-cached per URL — call it at component top level only,
// never in per-state-render paths; a second call with the same key is a
// cache hit (no re-fetch on game_update).
export function useModel(key) {
  const path = MODEL_PATHS[key];
  if (!path) throw new Error(`useModel: unknown model key "${key}"`);
  return useGLTF(path);
}

// Kick off every GLB fetch up-front so Suspense resolves before the first
// game_update arrives. Idempotent (loader cache).
export function preloadAllModels() {
  Object.values(MODEL_PATHS).forEach((url) => useGLTF.preload(url));
}

// The GLBs ship neutral placeholder materials (seat_neutral, tile_neutral —
// per the .sculta header conventions, identity is a runtime tint). Clone the
// shared material per tinted instance so geometries stay shared while each
// seat/tile gets its own color; accepts any THREE.Color-parsable string
// (hex or hsl()).
export function tintedMaterial(baseMaterial, color) {
  const m = baseMaterial.clone();
  m.color.set(color);
  return m;
}