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