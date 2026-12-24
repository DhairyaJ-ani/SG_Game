// layout.test.js — node smoke tests for the pure scene-layout math
// (web/src/three/layout.js). Run: cd web && node --test test/*.test.js
//
// These assert the placement invariants the 3D scene depends on: seat ring
// geometry + orientation, board-variant selection mirroring the backend,
// tile/tracker positions matching the .sculta-documented constants, and
// deterministic runtime tints. No rendering is verified here (that needs a
// real browser — see the task report).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TABLE,
  SEAT_ELLIPSE,
  BOARD_PLACEMENT,
  BOARD_SIZES,
  LIBERAL_SLOTS,
  FASCIST_SLOTS,
  TRACKER_MARKER_X,
  PRIVATE_CARD_Z,
  PRIVATE_CARD_PITCH,
  seatLayout,
  fascistBoardVariant,
  tileSlotPosition,
  trackerMarkerOffset,
  privateCardPositions,
  seatTintFor,
} from '../src/three/layout.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~= ${b}`);
const nearVec3 = (v, w, eps = 1e-9) => {
  assert.equal(v.length, 3);
  v.forEach((x, i) => near(x, w[i], eps));
};

test('table constants match table.sculta header', () => {
  assert.equal(TABLE.width, 1.4);
  assert.equal(TABLE.depth, 0.9);
  near(TABLE.topZ, 0.745);
});

test('seatLayout: N seats for N players, distinct, outside the table footprint', () => {
  for (let n = 5; n <= 10; n += 1) {
    const seats = seatLayout(n);
    assert.equal(seats.length, n);
    const seen = new Set();
    for (const s of seats) {
      const [x, y, z] = s.position;
      assert.equal(z, 0, 'seats stand on the floor');
      // strictly outside the table rectangle (proved true for the whole
      // ellipse: |y|<=0.45 => |x|>=0.8 > 0.7 and vice versa)
      assert.ok(Math.abs(x) > TABLE.width / 2 || Math.abs(y) > TABLE.depth / 2,
        `seat at (${x},${y}) inside table footprint`);
      const key = `${x.toFixed(6)},${y.toFixed(6)}`;
      assert.ok(!seen.has(key), 'duplicate seat position');
      seen.add(key);
    }
  }
});

test('seatLayout: rotation aims the sitter (local -y) toward the table center', () => {
  for (let n = 5; n <= 10; n += 1) {
    for (const s of seatLayout(n)) {
      const [x, y] = s.position;
      // forward = R(rotationZ) * (0,-1) = (sin(phi), -cos(phi)) with phi = theta - PI/2
      const fx = Math.sin(s.rotationZ);
      const fy = -Math.cos(s.rotationZ);
      // forward must point inward: positive dot with the direction to origin
      const d = Math.hypot(x, y);
      const dot = (-x * fx + -y * fy) / d;
      assert.ok(dot > 0.7, `seat forward barely inward (dot=${dot})`);
      // and rotationZ is exactly theta - PI/2 for the seat's own angle
      near(s.rotationZ, s.angle - Math.PI / 2);
    }
  }
});

test('seatLayout: rejects out-of-range counts', () => {
  for (const bad of [0, 4, 11, -1, 5.5, NaN]) {
    assert.throws(() => seatLayout(bad), /out of range/);
  }
});

test('fascistBoardVariant mirrors backend powerGroupForPlayerCount boundaries', () => {
  // backend/gameLogic.js powerGroupForPlayerCount: <=6 -> '5-6', <=8 -> '7-8', else '9-10'
  assert.equal(fascistBoardVariant(5), 'board_fascist_5_6');
  assert.equal(fascistBoardVariant(6), 'board_fascist_5_6');
  assert.equal(fascistBoardVariant(7), 'board_fascist_7_8');
  assert.equal(fascistBoardVariant(8), 'board_fascist_7_8');
  assert.equal(fascistBoardVariant(9), 'board_fascist_9_10');
  assert.equal(fascistBoardVariant(10), 'board_fascist_9_10');
  // degenerate counts fall where the backend's <=/>= chain puts them
  assert.equal(fascistBoardVariant(3), 'board_fascist_5_6');
  assert.equal(fascistBoardVariant(11), 'board_fascist_9_10');
});

test('tileSlotPosition matches .sculta slot math and recess constants', () => {
  // 2026-12-24 board-artwork: these values are PINNED TO THE PHYSICAL RECESS
  // geometry (the .sculta cut boxes + recess floor) and are deliberately
  // UNCHANGED by the board-texture task — the artwork is a contain-fit decal
  // over the slab top, so artwork-slot vs tile alignment is approximate and
  // pending a real screenshot review (see layout.js tileSlotPosition note +
  // AGENT_PERFORMANCE.md). If a future task measures the printed track and
  // re-anchors the slots, update these pins together with the .sculta recesses.
  // liberal: slotx(i) = (i - 2) * 0.088, i in 0..4
  nearVec3(tileSlotPosition('liberal', 0), [-0.176, 0.01, 0.012]);
  nearVec3(tileSlotPosition('liberal', 2), [0, 0.01, 0.012]);
  nearVec3(tileSlotPosition('liberal', 4), [0.176, 0.01, 0.012]);
  // fascist: slotx(i) = (i - 2.5) * 0.080, i in 0..5
  nearVec3(tileSlotPosition('fascist', 0), [-0.2, 0.01, 0.012]);
  nearVec3(tileSlotPosition('fascist', 5), [0.2, 0.01, 0.012]);
  // recess floor/z + symmetric spread invariants
  for (let i = 0; i < LIBERAL_SLOTS; i += 1) {
    const p = tileSlotPosition('liberal', i);
    near(p[1], 0.01);
    near(p[2], 0.012);
    near(p[0], -tileSlotPosition('liberal', LIBERAL_SLOTS - 1 - i)[0]);
  }
  for (let i = 0; i < FASCIST_SLOTS; i += 1) {
    const p = tileSlotPosition('fascist', i);
    near(p[0], -tileSlotPosition('fascist', FASCIST_SLOTS - 1 - i)[0]);
  }
});

test('tileSlotPosition: rejects out-of-range indices and unknown boards', () => {
  assert.throws(() => tileSlotPosition('liberal', 5), /out of range/);
  assert.throws(() => tileSlotPosition('liberal', -1), /out of range/);
  assert.throws(() => tileSlotPosition('fascist', 6), /out of range/);
  assert.throws(() => tileSlotPosition('fascist', 1.5), /out of range/);
  assert.throws(() => tileSlotPosition('chaos', 0), /unknown board/);
});

test('boards fit on the tabletop with a gap between them', () => {
  const L = BOARD_PLACEMENT.liberal;
  const F = BOARD_PLACEMENT.fascist;
  const half = TABLE.width / 2;
  const halfD = TABLE.depth / 2;
  // x extents inside the table
  assert.ok(L.x - BOARD_SIZES.liberal / 2 >= -half);
  assert.ok(L.x + BOARD_SIZES.liberal / 2 <= half);
  assert.ok(F.x - BOARD_SIZES.fascist / 2 >= -half);
  assert.ok(F.x + BOARD_SIZES.fascist / 2 <= half);
  // y extents inside the table (boards are 0.17 deep)
  assert.ok(L.y - BOARD_SIZES.depth / 2 >= -halfD && L.y + BOARD_SIZES.depth / 2 <= halfD);
  assert.ok(F.y - BOARD_SIZES.depth / 2 >= -halfD && F.y + BOARD_SIZES.depth / 2 <= halfD);
  // positive gap between the two boards
  const gap = F.x - BOARD_SIZES.fascist / 2 - (L.x + BOARD_SIZES.liberal / 2);
  assert.ok(gap > 0, `boards overlap (gap=${gap})`);
});

test('trackerMarkerOffset: deltas from the baked START position, 0..2 only', () => {
  nearVec3(trackerMarkerOffset(0), [0, 0, 0]);
  nearVec3(trackerMarkerOffset(1), [TRACKER_MARKER_X.slot1 - TRACKER_MARKER_X.start, 0, 0]);
  nearVec3(trackerMarkerOffset(2), [TRACKER_MARKER_X.slot2 - TRACKER_MARKER_X.start, 0, 0]);
  near(trackerMarkerOffset(1)[0], 0.085, 1e-12);
  near(trackerMarkerOffset(2)[0], 0.17, 1e-12);
  // monotonic along the rail toward CHAOS
  assert.ok(trackerMarkerOffset(2)[0] > trackerMarkerOffset(1)[0]);
  assert.ok(trackerMarkerOffset(1)[0] > trackerMarkerOffset(0)[0]);
  // defensive clamp: the payload never carries these, but a malformed value
  // degrades to the nearest sane marker position instead of throwing
  nearVec3(trackerMarkerOffset(3), trackerMarkerOffset(2));
  nearVec3(trackerMarkerOffset(99), trackerMarkerOffset(2));
  nearVec3(trackerMarkerOffset(2.7), trackerMarkerOffset(2));
  nearVec3(trackerMarkerOffset(-1), trackerMarkerOffset(0));
  nearVec3(trackerMarkerOffset(NaN), trackerMarkerOffset(0));
});

test('privateCardPositions: symmetric spread above the table center', () => {
  assert.deepEqual(privateCardPositions(0), []);
  const three = privateCardPositions(3);
  assert.equal(three.length, 3);
  three.forEach((p) => { near(p[1], 0); near(p[2], PRIVATE_CARD_Z); });
  near(three[0][0], -PRIVATE_CARD_PITCH);
  near(three[1][0], 0);
  near(three[2][0], PRIVATE_CARD_PITCH);
  const two = privateCardPositions(2);
  near(two[0][0], -PRIVATE_CARD_PITCH / 2);
  near(two[1][0], PRIVATE_CARD_PITCH / 2);
  // floats above the tabletop, below the camera presets' targets' height band
  assert.ok(PRIVATE_CARD_Z > TABLE.topZ);
  // defensive clamp: malformed counts degrade to the nearest sane hand size
  assert.deepEqual(privateCardPositions(4), privateCardPositions(3));
  assert.deepEqual(privateCardPositions(2.9), privateCardPositions(2));
  assert.deepEqual(privateCardPositions(-1), []);
  assert.deepEqual(privateCardPositions(NaN), []);
});

test('seatTintFor: deterministic per player id, valid hsl() string', () => {
  const a = seatTintFor('player-xyz');
  assert.equal(a, seatTintFor('player-xyz'), 'must be deterministic');
  assert.match(a, /^hsl\(\d+, 45%, 55%\)$/);
  // distinct ids across a realistic lobby produce (almost always) distinct hues;
  // only assert the mapping is a pure function of the id, never crashes
  for (let i = 0; i < 50; i += 1) assert.match(seatTintFor(`p${i}`), /^hsl\(/);
  assert.match(seatTintFor(null), /^hsl\(/);
  assert.match(seatTintFor(undefined), /^hsl\(/);
});

test('SEAT_ELLIPSE keeps seats clear of the table', () => {
  assert.ok(SEAT_ELLIPSE.a > TABLE.width / 2);
  assert.ok(SEAT_ELLIPSE.b > TABLE.depth / 2);
});