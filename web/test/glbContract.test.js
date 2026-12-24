// glbContract.test.js — static contract re-check between the compiled GLB
// assets (web/public/models/) and what the 3D scene code looks up. Run:
//   cd web && node --test test/*.test.js
//
// Catches rename/geometry drift between sculta-assets-001 and
// 3d-scene-integration-001 WITHOUT a browser: parses each GLB's JSON chunk
// and asserts the exact node names, material names, bounding sizes (from the
// .sculta headers) and watertight flags the scene relies on. Keep the
// MANIFEST below in sync with web/src/three/models.js (MODEL_PATHS / NODES).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ARTWORK_FIT_H,
  ARTWORK_FIT_W,
  TEXTURE_PATHS,
  BOARD_TEXTURE_PATHS,
  BOARD_ARTWORK_Z,
  TILE_ARTWORK_Z,
  fitArtworkRect,
} from '../src/three/artwork.js';

const MODELS_DIR = fileURLToPath(new URL('../public/models/', import.meta.url));
const TEXTURES_DIR = fileURLToPath(new URL('../public/textures/', import.meta.url));
const EPS = 2e-3; // sizes are exported floats; allow tiny rounding

// node name -> [expected x, y, z size] or null = presence-only check.
const FASCIST_NODES = { board_fascist: [0.54, 0.17, null], board_fascist_labels: null };
const MANIFEST = {
  'table.glb': { nodes: { table: [1.4, 0.9, 0.745] }, materials: ['wood'] },
  'seat.glb': { nodes: { seat: [0.34, 0.34, 0.66] }, materials: ['seat_neutral'] },
  'policy_tile.glb': { nodes: { policy_tile: [0.07, 0.09, 0.008] }, materials: ['tile_neutral'] },
  'board_liberal.glb': {
    nodes: { board_liberal: [0.5, 0.17, 0.016], board_liberal_labels: null },
    materials: ['liberal_blue', 'label_white'],
  },
  'board_fascist_5_6.glb': { nodes: FASCIST_NODES, materials: ['fascist_red', 'label_white'] },
  'board_fascist_7_8.glb': { nodes: FASCIST_NODES, materials: ['fascist_red', 'label_white'] },
  'board_fascist_9_10.glb': { nodes: FASCIST_NODES, materials: ['fascist_red', 'label_white'] },
  'tracker.glb': {
    nodes: {
      tracker_rail: [0.36, 0.08, 0.012],
      tracker_labels: null,
      tracker_marker: [0.032, 0.032, 0.016],
    },
    materials: ['tracker_gray', 'label_white', 'marker_gold'],
  },
};

function readGlbJson(file) {
  const b = fs.readFileSync(file);
  assert.equal(b.readUInt32LE(0), 0x46546c67, `${file}: missing glTF binary magic`);
  assert.equal(b.toString('utf8', 16, 20), 'JSON', `${file}: first chunk is not JSON`);
  const jsonLen = b.readUInt32LE(12);
  return JSON.parse(b.toString('utf8', 20, 20 + jsonLen));
}

for (const [file, expected] of Object.entries(MANIFEST)) {
  test(`${file} exposes the node/material contract the scene looks up`, () => {
    const gltf = readGlbJson(`${MODELS_DIR}${file}`);
    assert.ok(Array.isArray(gltf.scenes) && gltf.scenes.length > 0, 'has a scene');

    const nodeNames = (gltf.nodes || []).map((n) => n.name);
    const matNames = (gltf.materials || []).map((m) => m.name);

    for (const [nodeName, size] of Object.entries(expected.nodes)) {
      const node = (gltf.nodes || []).find((n) => n.name === nodeName);
      assert.ok(node, `missing node "${nodeName}" (have: ${nodeNames.join(', ')})`);
      const sculta = node.extras && node.extras.sculta;
      assert.ok(sculta, `node "${nodeName}" missing extras.sculta metadata`);
      assert.equal(sculta.watertight, true, `node "${nodeName}" not watertight`);
      assert.equal(sculta.non_manifold_edges, 0, `node "${nodeName}" has non-manifold edges`);
      if (size) {
        size.forEach((want, i) => {
          if (want == null) return;
          assert.ok(
            Math.abs(sculta.size[i] - want) <= EPS,
            `node "${nodeName}" size[${i}]=${sculta.size[i]} expected ~${want}`,
          );
        });
      }
    }
    for (const mat of expected.materials) {
      assert.ok(matNames.includes(mat), `missing material "${mat}" (have: ${matNames.join(', ')})`);
    }
  });
}

test('every model file in public/models is covered by the manifest (no drift)', () => {
  const onDisk = fs.readdirSync(MODELS_DIR).filter((f) => f.endsWith('.glb')).sort();
  assert.deepEqual(onDisk, Object.keys(MANIFEST).sort());
});

// The table emits real UVs via unwrap() in table.sculta (2026-12-24 polish
// pass). NOTE: since the 2026-12-24 work-order item 4 the runtime wood grain
// (woodTexture.js) is TRIPLANAR (object-space sampling, seam-free) and no
// longer reads UVs — unwrap() is deliberately retained so this pin keeps
// guarding the geometry contract (a regeneration that silently dropped UVs
// would also signal a sculta-version behavior change worth catching).
test('table.glb carries UVs (geometry contract; grain map is triplanar)', () => {
  const gltf = readGlbJson(`${MODELS_DIR}table.glb`);
  const node = gltf.nodes.find((n) => n.name === 'table');
  const attrs = gltf.meshes[node.mesh].primitives[0].attributes;
  assert.ok(attrs.TEXCOORD_0, 'table.glb primitive missing TEXCOORD_0 (unwrap() dropped from table.sculta?)');
});

// ---- coordinate-frame contract (added by the 2026-12-24 live-QA fix) -------
// The MANIFEST sizes above are the SCRIPT frame (meters, Z-up, as authored in
// web/assets-src/*.sculta — extras.sculta.size is compiler-reported in that
// frame). The compiled POSITION data, however, is Y-UP: the Sculta compiler
// bakes in Rx(-90deg), i.e. gltf = (x_script, z_script, -y_script), because
// glTF mandates Y-up. The old contract test only checked extras.sculta.size
// and never compared it against the vertex data, so this mismatch passed
// silently and rendered the whole scene sideways (Scene.jsx's Z-up->Y-up
// wrapper double-counted the compiler's rotation: boards "floated", enacted
// tiles buried, labels mirrored — live QA 2026-12-24).
//
// models.js converts geometry back to the script frame at load (Rx(+90deg),
// guarded/idempotent) so the wrapper + placement math apply uniformly. The
// two tests below pin the FILE-side convention so the bridge can neither be
// dropped nor doubled without failing here:
//   1. file bbox extents must equal the script sizes with y/z SWAPPED
//      (file y = script z = vertical, file z = script y);
//   2. bottom-referenced assets must start at file y = 0 (grounded placement
//      depends on it; markers/labels legitimately float above their bases).
function extents(gltf, nodeName) {
  const node = gltf.nodes.find((n) => n.name === nodeName);
  const acc = gltf.accessors[gltf.meshes[node.mesh].primitives[0].attributes.POSITION];
  return {
    min: acc.min,
    x: acc.max[0] - acc.min[0],
    y: acc.max[1] - acc.min[1],
    z: acc.max[2] - acc.min[2],
  };
}

test('compiled geometry is Y-up: file extents = script sizes with y/z swapped', () => {
  for (const [file, entry] of Object.entries(MANIFEST)) {
    const gltf = readGlbJson(`${MODELS_DIR}${file}`);
    for (const [nodeName, size] of Object.entries(entry.nodes)) {
      if (!size) continue;
      const e = extents(gltf, nodeName);
      const [sx, sy, sz] = size; // script frame (x, y, z)
      assert.ok(Math.abs(e.x - sx) <= EPS, `${file}:${nodeName} file x-extent ${e.x} != script ${sx}`);
      if (sz != null) {
        assert.ok(Math.abs(e.y - sz) <= EPS, `${file}:${nodeName} file y-extent ${e.y} != script z ${sz} (Y-up file convention)`);
      }
      if (sy != null) {
        assert.ok(Math.abs(e.z - sy) <= EPS, `${file}:${nodeName} file z-extent ${e.z} != script y ${sy} (Y-up file convention)`);
      }
    }
  }
});

test('bottom-referenced assets start at file y=0 (grounded placement)', () => {
  const GROUNDED = {
    'table.glb': ['table'],
    'seat.glb': ['seat'],
    'policy_tile.glb': ['policy_tile'],
    'board_liberal.glb': ['board_liberal'],
    'board_fascist_5_6.glb': ['board_fascist'],
    'board_fascist_7_8.glb': ['board_fascist'],
    'board_fascist_9_10.glb': ['board_fascist'],
    'tracker.glb': ['tracker_rail'],
  };
  for (const [file, nodes] of Object.entries(GROUNDED)) {
    const gltf = readGlbJson(`${MODELS_DIR}${file}`);
    for (const nodeName of nodes) {
      const e = extents(gltf, nodeName);
      assert.ok(Math.abs(e.min[1]) <= EPS, `${file}:${nodeName} file y-min ${e.min[1]} != 0 (not bottom-referenced?)`);
    }
  }
});

// ---- policy tile artwork contract (2026-12-24 policy-artwork task) ----------
// The real STS policy-card images are applied at runtime as DECAL PLANES
// (src/three/artwork.js + models.js useTileArtwork) because (a)
// policy_tile.glb ships no TEXCOORD_0 and (b) the tinted recessed border must
// stay visible as the card's frame. Three load-bearing facts, pinned here:
//   1. the texture files exist under public/textures/ and are real JPEGs;
//   2. fitArtworkRect contain-fits the real image aspect (no stretch) inside
//      the fit box, which itself sits inside the 0.058 x 0.078 recess opening;
//   3. policy_tile.glb's recess floor is at script z=0.005 (file y=0.005 under
//      the Y-up file convention) with the rim top at 0.008 — so
//      TILE_ARTWORK_Z=0.0053 floats INSIDE the recess. A regeneration that
//      moves the floor would sink or float the decal; this test fails first.
function positionHeights(file, nodeName) {
  const b = fs.readFileSync(`${MODELS_DIR}${file}`);
  const jsonLen = b.readUInt32LE(12);
  const gltf = JSON.parse(b.toString('utf8', 20, 20 + jsonLen));
  const binStart = 20 + jsonLen + 8;
  const node = gltf.nodes.find((n) => n.name === nodeName);
  const prim = gltf.meshes[node.mesh].primitives[0];
  const pos = gltf.accessors[prim.attributes.POSITION];
  const off = binStart + (pos.byteOffset || 0);
  const heights = new Set();
  for (let i = 0; i < pos.count; i += 1) {
    // file y = script z (vertical) — see the Y-up frame contract above
    heights.add(Math.round(b.readFloatLE(off + i * 12 + 4) * 1e6) / 1e6);
  }
  return { heights: [...heights], attrs: Object.keys(prim.attributes) };
}

test('policy artwork textures exist under public/textures and are JPEGs', () => {
  const want = { liberal: 'policy_liberal.jpg', fascist: 'policy_fascist.jpg' };
  for (const [party, name] of Object.entries(want)) {
    assert.equal(TEXTURE_PATHS[party], `/textures/${name}`, `TEXTURE_PATHS.${party} drifted`);
    const file = `${TEXTURES_DIR}${name}`;
    assert.ok(fs.existsSync(file), `missing ${file} (copy from repo-root assets/Policies/ — note source filename misspelling "Facist_policy.jpg")`);
    const head = fs.readFileSync(file).subarray(0, 3);
    assert.deepEqual([...head], [0xff, 0xd8, 0xff], `${name}: not a JPEG (no FFD8FF magic)`);
  }
});

test('fitArtworkRect contain-fits the real card art without stretching', () => {
  // real dimensions of the copied sources, verified with `file` on
  // 2026-12-24: Liberal_policy.jpg 2846x4096, Facist_policy.jpg 2856x4096
  const SOURCES = [
    ['liberal', 2846, 4096],
    ['fascist', 2856, 4096],
  ];
  for (const [party, imgW, imgH] of SOURCES) {
    const [w, h] = fitArtworkRect(imgW, imgH);
    const aspect = imgW / imgH;
    assert.ok(Math.abs(w / h - aspect) < 1e-9, `${party}: decal aspect ${w / h} != image aspect ${aspect} (stretched!)`);
    assert.ok(w <= ARTWORK_FIT_W + 1e-12 && h <= ARTWORK_FIT_H + 1e-12, `${party}: decal ${w}x${h} exceeds fit box`);
    assert.ok(
      Math.abs(w - ARTWORK_FIT_W) < 1e-12 || Math.abs(h - ARTWORK_FIT_H) < 1e-12,
      `${party}: contain-fit must fill one axis exactly`,
    );
    // the fit box (1mm margin per side) must sit inside the recess opening
    // 0.058 x 0.078 (policy_tile.sculta cut()) — else the decal overlaps the rim
    assert.ok(w < 0.058 && h < 0.078, `${party}: decal ${w}x${h} does not fit the 0.058x0.078 recess opening`);
  }
  // fail-loud on garbage input (never a silent 0-sized plane)
  assert.throws(() => fitArtworkRect(0, 100));
});

test('policy_tile recess floor/rim heights pin the decal offset (and there are no UVs)', () => {
  const { heights, attrs } = positionHeights('policy_tile.glb', 'policy_tile');
  const has = (z) => heights.some((h) => Math.abs(h - z) <= EPS);
  assert.ok(has(0.005), `recess floor plane at file y=0.005 missing (heights: ${heights.join(',')}) — decal offset stale`);
  assert.ok(has(0.008), `rim top at file y=0.008 missing — tile geometry changed`);
  assert.ok(
    TILE_ARTWORK_Z > 0.005 && TILE_ARTWORK_Z < 0.008,
    `TILE_ARTWORK_Z=${TILE_ARTWORK_Z} not inside the recess (floor 0.005 .. rim 0.008)`,
  );
  // the decal approach EXISTS because the tile has no UVs — if a future regen
  // adds them, update artwork.js/models.js rationale rather than ignore this
  assert.ok(!attrs.includes('TEXCOORD_0'), 'policy_tile.glb grew TEXCOORD_0 — artwork.js decal rationale is stale');
});

// ---- board artwork contract (2026-12-24 board-artwork task) -----------------
// The real board images are applied at runtime as DECAL PLANES over the slab
// top (src/three/artwork.js BOARD_TEXTURE_PATHS + models.js useBoardArtwork),
// pre-processed ONCE into landscape JPEGs under public/textures/. The liberal
// board is the full image; each fascist variant is one of the source's 3
// side-by-side player-count columns (planner decision 2026-12-24). Pinned here
// so a missing/renamed texture or a drifted path fails the suite without a
// browser. NOTE: the column split + rotation direction are best-effort (the
// source photos were never viewed — text-only session); a real screenshot
// review must confirm they read correctly (see AGENT_PERFORMANCE.md).
test('board artwork textures exist under public/textures and are JPEGs', () => {
  const want = {
    liberal: 'board_liberal.jpg',
    board_fascist_5_6: 'board_fascist_5_6.jpg',
    board_fascist_7_8: 'board_fascist_7_8.jpg',
    board_fascist_9_10: 'board_fascist_9_10.jpg',
  };
  for (const [key, name] of Object.entries(want)) {
    assert.equal(BOARD_TEXTURE_PATHS[key], `/textures/${name}`, `BOARD_TEXTURE_PATHS.${key} drifted`);
    const file = `${TEXTURES_DIR}${name}`;
    assert.ok(fs.existsSync(file), `missing ${file} (regenerate from repo-root assets/Boards/)`);
    const head = fs.readFileSync(file).subarray(0, 3);
    assert.deepEqual([...head], [0xff, 0xd8, 0xff], `${name}: not a JPEG (no FFD8FF magic)`);
  }
});

test('board decal floats above the 0.016 slab top and contain-fits without stretch', () => {
  // slab top is board-local z=0.016 (board_*.sculta box depth / manifest);
  // the decal must clear it without z-fighting (same margin idea as TILE_ARTWORK_Z)
  assert.ok(
    BOARD_ARTWORK_Z > 0.016 && BOARD_ARTWORK_Z < 0.017,
    `BOARD_ARTWORK_Z=${BOARD_ARTWORK_Z} not just above the 0.016 slab top`,
  );
  // current generated decal dimensions (board_liberal 2048x680, a fascist
  // single-column strip 2048x271) — contain-fit must preserve aspect and fill
  // one axis exactly (never stretch), and stay inside the slab footprint.
  const liberalArt = fitArtworkRect(2048, 680, 0.5, 0.17);
  assert.ok(Math.abs(liberalArt[0] / liberalArt[1] - 2048 / 680) < 1e-9, 'liberal board decal stretched');
  assert.ok(liberalArt[0] <= 0.5 + 1e-12 && liberalArt[1] <= 0.17 + 1e-12, 'liberal decal exceeds slab');
  const fascArt = fitArtworkRect(2048, 271, 0.54, 0.17);
  assert.ok(Math.abs(fascArt[0] / fascArt[1] - 2048 / 271) < 1e-9, 'fascist board decal stretched');
  assert.ok(fascArt[0] <= 0.54 + 1e-12 && fascArt[1] <= 0.17 + 1e-12, 'fascist decal exceeds slab');
});