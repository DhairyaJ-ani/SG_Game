// cameraPresets.test.js — node smoke tests for the static per-phase camera
// framing (web/src/three/cameraPresets.js). Run: cd web && node --test test/*.test.js
//
// Verifies the preset table is complete over the STS.md phase enum, finite,
// sensibly ordered (camera above its target, on the south side), and that the
// legislative preset is genuinely closer to the floating private cards than
// the overview preset. Actual on-screen framing needs a real browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CAMERA_PRESETS, PHASE_CAMERA, presetForPhase } from '../src/three/cameraPresets.js';

// STS.md / backend phase enum (App.jsx switches on exactly these).
const PHASES = [
  'waiting',
  'nominating',
  'voting',
  'legislative_president',
  'legislative_chancellor',
  'executive_action',
  'finished',
];

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('PHASE_CAMERA covers exactly the game phase enum', () => {
  assert.deepEqual(Object.keys(PHASE_CAMERA).sort(), [...PHASES].sort());
  for (const name of Object.values(PHASE_CAMERA)) {
    assert.ok(name in CAMERA_PRESETS, `PHASE_CAMERA references unknown preset "${name}"`);
  }
});

test('presetForPhase maps each phase to its approved preset', () => {
  const expected = {
    waiting: 'overview',
    nominating: 'overview',
    voting: 'overview',
    legislative_president: 'legislative',
    legislative_chancellor: 'legislative',
    executive_action: 'executive',
    finished: 'overview',
  };
  for (const phase of PHASES) {
    assert.equal(presetForPhase(phase), CAMERA_PRESETS[expected[phase]], phase);
  }
});

test('presetForPhase falls back to overview for unknown/missing phases', () => {
  assert.equal(presetForPhase('bogus_phase'), CAMERA_PRESETS.overview);
  assert.equal(presetForPhase(undefined), CAMERA_PRESETS.overview);
  assert.equal(presetForPhase(null), CAMERA_PRESETS.overview);
  assert.equal(presetForPhase(''), CAMERA_PRESETS.overview);
});

test('every preset is finite, angled downward, and on the south side', () => {
  for (const [name, p] of Object.entries(CAMERA_PRESETS)) {
    for (const key of ['position', 'target']) {
      assert.ok(Array.isArray(p[key]) && p[key].length === 3, `${name}.${key} shape`);
      p[key].forEach((v) => assert.ok(Number.isFinite(v), `${name}.${key} finite`));
    }
    const [, py, pz] = p.position;
    const [tx, ty, tz] = p.target;
    assert.ok(py > ty, `${name}: camera must sit above its target (angled view)`);
    assert.ok(pz > 0, `${name}: camera on the south (+z) side`);
    assert.ok(Math.abs(tx) < 1e-9 && Math.abs(tz) < 0.5, `${name}: target near table center`);
    const d = dist(p.position, p.target);
    assert.ok(d > 0.3 && d < 4, `${name}: sane viewing distance (${d})`);
  }
});

test('legislative preset is closer to the floating cards than overview', () => {
  const cardPoint = [0, 0.8, 0]; // PRIVATE_CARD_Z above table center (layout.js)
  const dLeg = dist(CAMERA_PRESETS.legislative.position, cardPoint);
  const dOvr = dist(CAMERA_PRESETS.overview.position, cardPoint);
  const dExe = dist(CAMERA_PRESETS.executive.position, cardPoint);
  assert.ok(dLeg < dOvr, 'legislative must zoom in vs overview');
  assert.ok(dLeg < dExe, 'legislative must be the closest framing to the cards');
});

test('presets are frozen (no runtime mutation)', () => {
  assert.ok(Object.isFrozen(CAMERA_PRESETS));
  assert.ok(Object.isFrozen(CAMERA_PRESETS.overview));
  assert.ok(Object.isFrozen(PHASE_CAMERA));
});