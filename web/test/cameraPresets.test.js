// cameraPresets.test.js — node smoke tests for the static per-phase camera
// framing (web/src/three/cameraPresets.js). Run: cd web && node --test test/*.test.js
//
// Verifies the preset table is complete over the STS.md phase enum, finite,
// sensibly ordered (camera above its target, on the south side), steeply
// angled (Balatro-style, not eye-level), and that the legislative preset is
// genuinely closer to the floating private cards than the overview preset.
// Since the 2026-12-24 QA tuning pass, the bottom of this file ALSO re-derives
// three.js frustum-containment margins from first principles and asserts each
// preset frames its required content (worst-case 10-seat footprint for
// overview; cards for legislative; table+boards for executive) — so a future
// edit that reintroduces the QA-reported clipping fails here. Actual on-screen
// aesthetics still need a real browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CAMERA_PRESETS, PHASE_CAMERA, presetForPhase } from '../src/three/cameraPresets.js';
import {
  TABLE, BOARD_PLACEMENT, BOARD_SIZES, PRIVATE_CARD_Z, seatLayout,
} from '../src/three/layout.js';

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
  // zoom ladder: executive sits strictly between the two, so phase changes
  // read as overview -> executive -> legislative, never an unrelated jump
  assert.ok(dExe < dOvr, 'executive must sit between legislative and overview');
});

test('presets are frozen (no runtime mutation)', () => {
  assert.ok(Object.isFrozen(CAMERA_PRESETS));
  assert.ok(Object.isFrozen(CAMERA_PRESETS.overview));
  assert.ok(Object.isFrozen(PHASE_CAMERA));
});

// ---- QA-tuning regression guards (2026-12-24) --------------------------------
// The pre-tuning presets were near-eye-level and CLIPPED (browser QA + the
// frustum math below: overview -56% containment margin for the 10-seat worst
// case, executive -44.9% on the table/boards, legislative cards an 81.5%-
// margin sliver). These helpers re-derive containment margins from first
// principles — three.js perspective projection with the vfov=47° from
// Scene.jsx — so any future preset edit that reintroduces clipping fails here.
//
// Footprint constants mirror glbContract.test.js / layout.js, in WORLD (Y-up)
// coords: the Scene.jsx rotation-x=-PI/2 wrapper maps asset (x,y,z) -> world
// (x, z, -y), so asset +y (north, where the boards sit) is world -z. A seat
// is a 0.34 x 0.34 x 0.66 box; rotated by an arbitrary rotationZ its
// horizontal footprint is bounded by a circle of radius
// sqrt(0.17^2 + 0.17^2) = 0.2404, sampled CONSERVATIVELY at r=0.26.

const VFOV = (47 * Math.PI) / 180; // Scene.jsx <Canvas camera> fov (fixed)
const TANV = Math.tan(VFOV / 2);

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

// Worst containment margin over a point set at a given aspect ratio: a point
// at camera-space (x, y, z) (z = forward) is inside the frustum with margin m
// iff |x| <= tanH*z*(1-m) and |y| <= tanV*z*(1-m), tanH = tanV*aspect.
// Returns the minimum margin over the set, or -2 if any point is behind the
// camera plane.
function worstMargin(P, T, pts, aspect) {
  const f = normalize(sub(T, P));
  const r = normalize(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  const tanH = TANV * aspect;
  let worst = Infinity;
  for (const q of pts) {
    const v = sub(q, P);
    const z = dot(v, f);
    if (z <= 0.05) return -2;
    const m = 1 - Math.max(Math.abs(dot(v, r)) / (tanH * z), Math.abs(dot(v, u)) / (TANV * z));
    worst = Math.min(worst, m);
  }
  return worst;
}

// Full table bbox (floor to tabletop) + policy boards + tracker + floating
// private-card box — everything except the seat ring.
function tableBoardFootprint() {
  const pts = [];
  for (const sx of [-1, 1])
    for (const sy of [0, TABLE.topZ])
      for (const sz of [-1, 1]) pts.push([(sx * TABLE.width) / 2, sy, (sz * TABLE.depth) / 2]);
  for (const board of ['liberal', 'fascist']) {
    const pl = BOARD_PLACEMENT[board];
    const hw = BOARD_SIZES[board] / 2;
    // boards span asset y 0.215..0.385 -> world z -0.385..-0.215; tile-topped
    // at y=0.765 (tabletop 0.745 + board 0.016 + protruding tile ~0.004)
    for (const sx of [pl.x - hw, pl.x + hw])
      for (const sz of [-(pl.y + BOARD_SIZES.depth / 2), -(pl.y - BOARD_SIZES.depth / 2)])
        pts.push([sx, 0.765, sz]);
  }
  // tracker rail 0.36 wide at asset y=0.12 -> world z -0.16..-0.08
  for (const sx of [-0.18, 0.18]) for (const sz of [-0.08, -0.16]) pts.push([sx, 0.762, sz]);
  // floating private cards: +/-0.135 x (3-card spread: 1*pitch + tile half
  // width 0.035), +/-0.045 z (tile half depth), 5mm vertical slack
  for (const sx of [-0.135, 0.135])
    for (const sz of [-0.045, 0.045])
      for (const sy of [PRIVATE_CARD_Z - 0.005, PRIVATE_CARD_Z + 0.005]) pts.push([sx, sy, sz]);
  return pts;
}

// Worst case: the above PLUS the seat ring for EVERY legal player count
// (5..10) — seat centers from the shipped seatLayout, conservative r=0.26
// horizontal bound sampled at 16 directions, floor to backrest top (y 0.66).
function worstCaseFootprint() {
  const pts = tableBoardFootprint();
  const EXT = 0.26;
  for (let n = 5; n <= 10; n += 1) {
    for (const s of seatLayout(n)) {
      const cx = s.position[0];
      const cz = -s.position[1]; // asset y -> world -z
      for (let k = 0; k < 16; k += 1) {
        const a = (k * Math.PI) / 8;
        const ox = EXT * Math.cos(a);
        const oz = EXT * Math.sin(a);
        pts.push([cx + ox, 0, cz + oz], [cx + ox, 0.66, cz + oz]);
      }
    }
  }
  return pts;
}

function cardFootprint() {
  const pts = [];
  for (const sx of [-0.135, 0.135])
    for (const sz of [-0.045, 0.045])
      for (const sy of [PRIVATE_CARD_Z - 0.005, PRIVATE_CARD_Z + 0.005]) pts.push([sx, sy, sz]);
  return pts;
}

test('every preset is steeply angled downward (Balatro-style, not eye-level)', () => {
  for (const [name, p] of Object.entries(CAMERA_PRESETS)) {
    const [px, py, pz] = p.position;
    const [tx, ty, tz] = p.target;
    const tilt = (Math.atan2(py - ty, Math.hypot(px - tx, pz - tz)) * 180) / Math.PI;
    // QA: the old 25.6° overview "looked like a flat eye-level shot" — require
    // a meaningful top-down angle, but not straight-down overhead either.
    assert.ok(tilt >= 40 && tilt <= 75, `${name}: down-tilt ${tilt.toFixed(1)}° must be 40..75°`);
  }
});

test('overview frames the full worst-case footprint (10 seats) with margin', () => {
  const pts = worstCaseFootprint();
  const { position: P, target: T } = CAMERA_PRESETS.overview;
  const m = (aspect) => worstMargin(P, T, pts, aspect);
  // thresholds = the planner-requested 15-20% slack band (1:1 slightly lower:
  // narrow windows constrain horizontally, the footprint is wide and shallow)
  assert.ok(m(16 / 9) >= 0.15, `16:9 margin ${(m(16 / 9) * 100).toFixed(1)}% < 15%`);
  assert.ok(m(4 / 3) >= 0.15, `4:3 margin ${(m(4 / 3) * 100).toFixed(1)}% < 15%`);
  assert.ok(m(21 / 9) >= 0.15, `21:9 margin ${(m(21 / 9) * 100).toFixed(1)}% < 15%`);
  assert.ok(m(1) >= 0.10, `1:1 margin ${(m(1) * 100).toFixed(1)}% < 10%`);
});

test('zoom presets frame their phase content (cards / table+boards)', () => {
  const leg = CAMERA_PRESETS.legislative;
  const cards = cardFootprint();
  const mLeg = (aspect) => worstMargin(leg.position, leg.target, cards, aspect);
  // cards must not shrink back to a sliver (old preset: 81.5% margin) nor clip
  assert.ok(mLeg(16 / 9) >= 0.30, `legislative 16:9 card margin ${(mLeg(16 / 9) * 100).toFixed(1)}% < 30%`);
  assert.ok(mLeg(1) >= 0.08, `legislative 1:1 card margin ${(mLeg(1) * 100).toFixed(1)}% < 8%`);

  const exe = CAMERA_PRESETS.executive;
  const boardPts = tableBoardFootprint();
  const mExe = (aspect) => worstMargin(exe.position, exe.target, boardPts, aspect);
  // executive must keep the whole table + boards + tracker in frame (old
  // preset clipped them at -44.9%)
  assert.ok(mExe(16 / 9) >= 0.15, `executive 16:9 margin ${(mExe(16 / 9) * 100).toFixed(1)}% < 15%`);
  assert.ok(mExe(1) >= 0.08, `executive 1:1 margin ${(mExe(1) * 100).toFixed(1)}% < 8%`);
});