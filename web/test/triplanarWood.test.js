// triplanarWood.test.js — node tests for the seam-free triplanar wood-grain
// patch (web/src/three/woodTexture.js, 2026-12-24 work order item 4). The
// patch is a pure GLSL-string transform, so it is unit-testable without a
// DOM/WebGL context: we feed it minimal fake shader objects carrying the real
// three.js include markers and pin the invariants that remove the UV-seam
// lines. Run: cd web && node --test test/*.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTriplanarPatch,
  GRAIN_SCALE,
  TRI_SHARPNESS,
} from '../src/three/woodTexture.js';

// Minimal fake carrying the exact include markers three.js (r187) emits in
// MeshStandardMaterial's shaders; the patch only ever touches these.
function fakeShader() {
  return {
    uniforms: {},
    vertexShader: [
      '#include <common>',
      'void main() {',
      '  #include <begin_vertex>',
      '  #include <project_vertex>',
      '}',
    ].join('\n'),
    fragmentShader: [
      '#include <common>',
      'void main() {',
      '  #include <map_fragment>',
      '  #include <opaque_fragment>',
      '}',
    ].join('\n'),
  };
}

test('patch declares the triplanar varyings in BOTH shader stages', () => {
  const s = fakeShader();
  applyTriplanarPatch(s);
  for (const stage of [s.vertexShader, s.fragmentShader]) {
    assert.match(stage, /varying vec3 vTriPos;/);
    assert.match(stage, /varying vec3 vTriNormal;/);
  }
  assert.match(s.fragmentShader, /uniform float uGrainScale;/);
  assert.equal(s.uniforms.uGrainScale.value, GRAIN_SCALE);
});

test('vertex stage feeds OBJECT-space position+normal into the varyings', () => {
  const s = fakeShader();
  applyTriplanarPatch(s);
  // position/normal (object space) — not `transformed`, not world space
  assert.match(s.vertexShader, /vTriPos = position;/);
  assert.match(s.vertexShader, /vTriNormal = normal;/);
  // writes must come after the begin_vertex include they anchor to
  const idx = s.vertexShader.indexOf('#include <begin_vertex>');
  assert.ok(idx >= 0 && s.vertexShader.indexOf('vTriPos = position;') > idx);
});

test('fragment stage REPLACES uv-based map sampling with triplanar sampling', () => {
  const s = fakeShader();
  applyTriplanarPatch(s);
  assert.ok(
    !s.fragmentShader.includes('#include <map_fragment>'),
    'the UV-based map_fragment include must be consumed',
  );
  // all three object-space axis projections, with the grain-direction
  // swizzles pinned by the file header (x:zy, y:zx, z:xy)
  assert.match(s.fragmentShader, /texture2D\(map, vTriPos\.zy \* uGrainScale\)/);
  assert.match(s.fragmentShader, /texture2D\(map, vTriPos\.zx \* uGrainScale\)/);
  assert.match(s.fragmentShader, /texture2D\(map, vTriPos\.xy \* uGrainScale\)/);
  // NO uv-based sampling may survive (that is what produced the seam lines)
  assert.ok(!/texture2D\(map, vMapUv/.test(s.fragmentShader));
});

test('blend weights are |normal|^sharpness, normalized with a zero guard', () => {
  const s = fakeShader();
  applyTriplanarPatch(s);
  assert.match(
    s.fragmentShader,
    new RegExp(`pow\\(abs\\(vTriNormal\\), vec3\\(${TRI_SHARPNESS.toFixed(1)}\\)\\)`),
  );
  assert.match(s.fragmentShader, /triW \/= max\(triW\.x \+ triW\.y \+ triW\.z, 1e-4\);/);
  assert.match(s.fragmentShader, /diffuseColor \*= triSample;/);
  // guarded by USE_MAP so the patch is inert if a map is ever removed
  assert.match(s.fragmentShader, /#ifdef USE_MAP[\s\S]*triSample[\s\S]*#endif/);
});

test('constants are sane', () => {
  assert.ok(GRAIN_SCALE > 0 && GRAIN_SCALE < 100, 'grain scale must be a positive frequency');
  assert.ok(TRI_SHARPNESS >= 1, 'sharpness < 1 would blur projections together');
});