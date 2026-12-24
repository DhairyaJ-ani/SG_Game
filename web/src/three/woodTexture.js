// woodTexture.js — procedural wood-grain map for the table (2026-12-24
// visual-polish task 6; TRIPLANAR rework in the 2026-12-24 follow-up work
// order item 4).
//
// WHY RUNTIME: the Sculta compiler's mat() takes PBR factors only (color/
// metallic/roughness/...) — there is no texture or noise slot, and vcolor()
// bakes gradients/AO ramps, not grain (verified via `sculta spec --topic uv`
// and `--topic deform`, sculta 0.4.7). So the grain is generated here on a
// canvas.
//
// TRIPLANAR (item 4): the grain used to sample through the glTF UVs emitted
// by unwrap() — LSCM packs every face/bevel facet as its own chart, and the
// chart boundaries showed up as DARK UV-SEAM LINES across the tabletop (live
// QA). The fix is seam-free by construction: sample the grain texture in
// OBJECT SPACE per axis (x/y/z projections) and blend by |normal|^sharpness.
// Object space is continuous across the whole mesh, so no chart boundary can
// ever appear; UVs are no longer used for the grain at all (unwrap() stays in
// table.sculta purely so the TEXCOORD_0 contract pin keeps guarding the
// geometry — see glbContract.test.js).
//
// Grain direction per projection (texture bands vary along V, streaks along
// U): x-faces use (pos.z, pos.y), y-faces (pos.z, pos.x) — both keep streaks
// running VERTICALLY down the legs; z-faces (the top) use (pos.x, pos.y) so
// streaks run along the table's long (x) axis.
//
// The texture is GRAYSCALE (≈0.68..1.0 luminance) and MULTIPLIES the
// material's baseColorFactor (authored as a warm walnut/cherry brown in
// table.sculta), so the grain inherits the authored hue without
// double-darkening and any future tint still works.
import * as THREE from 'three';

// deterministic PRNG so every client renders the identical table
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SIZE = 512;

function paintWoodGrain(ctx) {
  const rand = mulberry32(0x5eed1e);
  const img = ctx.createImageData(SIZE, SIZE);
  const d = img.data;
  // pre-drawn wobble tables (cheap fbm stand-in: a few sine octaves)
  const ph = [rand() * 6.283, rand() * 6.283, rand() * 6.283];
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const u = x / SIZE;
      const v = y / SIZE;
      // grain bands vary mostly across V, wavering along U (fiber direction)
      const wobble =
        0.9 * Math.sin(6.283 * (2 * u) + ph[0]) +
        0.45 * Math.sin(6.283 * (5 * u) + ph[1]) +
        0.2 * Math.sin(6.283 * (11 * u) + ph[2]);
      const band = Math.sin(6.283 * (9 * v + 0.16 * wobble));
      // sharpen band into thin dark grain lines (wood pores), keep it subtle
      const grain = Math.pow(Math.max(0, -band), 3) * 0.16;
      // large-scale tonal mottling so flat areas aren't dead
      const mottle =
        0.035 * Math.sin(6.283 * (1.3 * v + 0.7 * u) + ph[1]) +
        0.02 * Math.sin(6.283 * (2.9 * u - 1.7 * v) + ph[2]);
      // fine speckle
      const speckle = (rand() - 0.5) * 0.05;
      let lum = 0.93 - grain + mottle + speckle;
      lum = Math.min(1, Math.max(0.68, lum));
      const i = (y * SIZE + x) * 4;
      const c = Math.round(lum * 255);
      d[i] = c;
      d[i + 1] = c;
      d[i + 2] = c;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

let cached = null;

// Memoized singleton: one canvas + one GPU upload for the whole app life.
export function getWoodGrainTexture() {
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  paintWoodGrain(ctx);
  cached = new THREE.CanvasTexture(canvas);
  cached.colorSpace = THREE.SRGBColorSpace;
  cached.wrapS = THREE.RepeatWrapping;
  cached.wrapT = THREE.RepeatWrapping;
  cached.anisotropy = 4;
  return cached;
}

// object-space grain frequency: texture tiles per meter. ~2.6 tiles/m puts
// the ~9 band-cycles per tile at ≈3.5cm spacing — stylized-plausible pores.
export const GRAIN_SCALE = 2.6;
// blend sharpness for the |normal| weights; high = projections switch fast at
// edges (continuity is guaranteed by object space, this only shapes edges).
export const TRI_SHARPNESS = 6.0;

// PURE shader patch (exported for node unit tests — web/test/triplanarWood
// .test.js): replaces three.js's UV-based map sampling with object-space
// triplanar sampling of the SAME `map` uniform. Expects a standard
// MeshStandardMaterial shader object; mutates vertexShader/fragmentShader
// strings and adds the uGrainScale uniform.
export function applyTriplanarPatch(shader) {
  shader.uniforms.uGrainScale = { value: GRAIN_SCALE };
  const varyings = `
    varying vec3 vTriPos;
    varying vec3 vTriNormal;`;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${varyings}`)
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
    vTriPos = position;
    vTriNormal = normal;`,
    );
  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
    uniform float uGrainScale;${varyings}`,
    )
    .replace(
      '#include <map_fragment>',
      `#ifdef USE_MAP
    // seam-free triplanar: per-axis object-space projections blended by
    // |normal|^sharpness. Swizzles keep leg grain vertical and top grain
    // along the table's long axis (see file header).
    vec3 triW = pow(abs(vTriNormal), vec3(${TRI_SHARPNESS.toFixed(1)}));
    triW /= max(triW.x + triW.y + triW.z, 1e-4);
    vec4 triX = texture2D(map, vTriPos.zy * uGrainScale);
    vec4 triY = texture2D(map, vTriPos.zx * uGrainScale);
    vec4 triZ = texture2D(map, vTriPos.xy * uGrainScale);
    vec4 triSample = triX * triW.x + triY * triW.y + triZ * triW.z;
    diffuseColor *= triSample;
    #endif`,
    );
}

// Clone a loaded material and attach the grain map. The clone keeps geometry
// shared (same pattern as models.js tintedMaterial) and leaves the GLB's own
// baseColor/roughness intact — the map only modulates them.
export function woodGrainMaterial(baseMaterial) {
  const m = baseMaterial.clone();
  m.map = getWoodGrainTexture();
  m.onBeforeCompile = applyTriplanarPatch;
  // three.js caches compiled programs by material parameters; an
  // onBeforeCompile that changes shader source MUST supply a matching cache
  // key or a parameter-identical material without the patch could reuse (or
  // collide with) this program.
  m.customProgramCacheKey = () => 'wood-triplanar-v1';
  return m;
}