// models.js — GLB loading + the node/material contract for the 3D scene.
// All assets were compiled by sculta-assets-001 from web/assets-src/*.sculta
// and are served from web/public/models/ at absolute /models/*.glb paths
// (works in dev, `vite build` and `vite preview` with the default config).
//
// CONTRACT: NODE_NAMES below are exactly what BoardScene.jsx looks up via
// useGLTF(...).nodes; web/test/glbContract.test.js asserts every name (plus
// materials, bounding sizes and watertight flags) exists in the compiled GLBs.
// Keep the two in sync.
import { useMemo } from 'react';
import { useGLTF, useTexture } from '@react-three/drei';
import { MeshStandardMaterial, PlaneGeometry, SRGBColorSpace } from 'three';
import {
  TEXTURE_PARTIES,
  TEXTURE_PATHS,
  BOARD_TEXTURE_PATHS,
  fitArtworkRect,
} from './artwork';
import { BOARD_SIZES } from './layout';

// ---- coordinate-frame bridge (2026-12-24 live-QA frame fix) --------------
// The Sculta compiler ALREADY converts geometry to the glTF-standard Y-up
// frame at export: it bakes in Rx(-90deg), i.e. gltf = (x_script, z_script,
// -y_script). Proven against the compiled files: the table's POSITION data
// spans y 0..0.745 (vertical) with z ±0.45 (depth), and board_liberal_labels'
// asymmetric bbox (z -0.0770..0.0645) exactly matches the script's title at
// y=+0.070 / slots at y=-0.058 under that map (glbContract.test.js now pins
// both facts).
//
// BoardScene/layout.js, however, place everything in the SCRIPT frame
// (Z-up: TABLE.topZ=0.745, board placement y=north, ...), and Scene.jsx's
// rotation-x=-PI/2 wrapper converts those script-frame placements to world.
// Feeding the wrapper already-Y-up geometry double-counts the compiler's
// rotation: objects land at the right SPOT but rotated 90° — their script
// vertical axis points horizontally (live QA 2026-12-24: policy boards
// "floating" above the table, enacted tiles buried inside the slab volumes,
// board labels facing away/mirrored, seats lying sideways).
//
// The fix: convert each loaded geometry BACK to the script frame (Rx(+90deg),
// the exact inverse — rotates positions AND normals, det=+1 so winding and
// lighting stay correct) exactly once per cached geometry. The wrapper and
// all placement math stay unchanged. The userData guard makes this idempotent
// across useGLTF's per-URL cache, StrictMode double-renders and the multiple
// components that share one model (e.g. policyTile).
const SCRIPT_FRAME_KEY = 'scultaScriptFrame';

function toScriptFrame(gltf) {
  gltf.scene?.traverse((o) => {
    const g = o.geometry;
    if (!g || g.userData[SCRIPT_FRAME_KEY]) return;
    g.rotateX(Math.PI / 2); // gltf Y-up -> script Z-up
    g.userData[SCRIPT_FRAME_KEY] = true;
  });
  return gltf;
}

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
  // toScriptFrame is idempotent+guarded (see above) — safe on every render.
  return toScriptFrame(useGLTF(path));
}

// Kick off every GLB + texture fetch up-front so Suspense resolves before the
// first game_update arrives. Idempotent (loader cache).
export function preloadAllModels() {
  Object.values(MODEL_PATHS).forEach((url) => useGLTF.preload(url));
  // textures suspend the WHOLE BoardScene subtree (one shared Suspense
  // boundary) — preloading avoids a visible pop on the first game_update
  useTexture.preload([...Object.values(TEXTURE_PATHS), ...Object.values(BOARD_TEXTURE_PATHS)]);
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

// ---- policy tile artwork (2026-12-24 policy-artwork task) ------------------
// Loads both policy-card images and builds ONE decal material+geometry per
// party (see artwork.js for why decals instead of material maps). Suspends
// until both images load — safe: BoardScene renders inside Scene.jsx's
// <Suspense> boundary, and preloadAllModels() warms the cache at boot.
// Returns { liberal: {material, geometry}, fascist: {material, geometry} }.
export function useTileArtwork() {
  const textures = useTexture([TEXTURE_PATHS.liberal, TEXTURE_PATHS.fascist]);
  return useMemo(() => {
    const out = {};
    TEXTURE_PARTIES.forEach((party, i) => {
      // clone before configuring: mutates OUR instance instead of the shared
      // loader-cache object (react-hooks/immutability), and THREE clones share
      // the underlying Source so the image still uploads to the GPU once
      const tex = textures[i].clone();
      // color map => sRGB decode; anisotropy matches the wood-grain precedent
      tex.colorSpace = SRGBColorSpace;
      tex.anisotropy = 4;
      const [w, h] = fitArtworkRect(tex.image.width, tex.image.height);
      out[party] = {
        // white base color: the artwork IS the color (no double-tint like
        // tintedMaterial applies to the tile body underneath)
        material: new MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0 }),
        geometry: new PlaneGeometry(w, h),
      };
    });
    return out;
  }, [textures]);
}

// ---- board artwork (2026-12-24 board-artwork task) --------------------------
// Loads the pre-processed board decal textures (artwork.js BOARD_TEXTURE_PATHS)
// and builds ONE decal material+geometry per board variant, contain-fit into
// the slab top (layout.js BOARD_SIZES) so the art is never stretched. Suspends
// until the images load (safe: BoardScene renders inside Scene.jsx's
// <Suspense>, and preloadAllModels() warms the cache at boot). Returns
// { liberal, board_fascist_5_6, board_fascist_7_8, board_fascist_9_10 }.
// All four load together (small JPEGs) so the hook call stays stable across
// variant switches — PolicyBoards only RENDERS the liberal + selected variant.
const BOARD_ARTWORK_KEYS = Object.freeze([
  'liberal',
  'board_fascist_5_6',
  'board_fascist_7_8',
  'board_fascist_9_10',
]);

export function useBoardArtwork() {
  const textures = useTexture(BOARD_ARTWORK_KEYS.map((k) => BOARD_TEXTURE_PATHS[k]));
  return useMemo(() => {
    const out = {};
    BOARD_ARTWORK_KEYS.forEach((key, i) => {
      // clone before configuring (mutates OUR instance, not the shared
      // loader-cache object); THREE clones share the Source so the image
      // still uploads to the GPU once — same pattern as useTileArtwork.
      const tex = textures[i].clone();
      tex.colorSpace = SRGBColorSpace;
      tex.anisotropy = 4;
      const fitW = key === 'liberal' ? BOARD_SIZES.liberal : BOARD_SIZES.fascist;
      const [w, h] = fitArtworkRect(tex.image.width, tex.image.height, fitW, BOARD_SIZES.depth);
      out[key] = {
        // white base: the board artwork IS the color (the tinted slab body
        // underneath stays as the frame, exactly like the policy-tile decals)
        material: new MeshStandardMaterial({ map: tex, roughness: 0.6, metalness: 0 }),
        geometry: new PlaneGeometry(w, h),
      };
    });
    return out;
  }, [textures]);
}