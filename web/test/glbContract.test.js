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

const MODELS_DIR = fileURLToPath(new URL('../public/models/', import.meta.url));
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

// The table carries the runtime procedural wood-grain map (woodTexture.js),
// which needs real UVs — emitted by unwrap() in table.sculta since the
// 2026-12-24 polish pass. A regeneration that drops the unwrap would render
// the table with a broken/missing map, so pin TEXCOORD_0 here.
test('table.glb carries UVs for the runtime wood-grain map', () => {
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