// woodTexture.js — procedural wood-grain map for the table (2026-12-24
// visual-polish task 6).
//
// WHY RUNTIME: the Sculta compiler's mat() takes PBR factors only (color/
// metallic/roughness/...) — there is no texture or noise slot, and vcolor()
// bakes gradients/AO ramps, not grain (verified via `sculta spec --topic uv`
// and `--topic deform`, sculta 0.4.7). So the grain is generated here on a
// canvas and mapped through the real glTF UVs that table.sculta now emits via
// unwrap() (LSCM atlas; the regenerated table.glb carries TEXCOORD_0 —
// glbContract.test.js pins that).
//
// The texture is GRAYSCALE (≈0.72..1.0 luminance) and MULTIPLIES the
// material's existing wood-brown baseColorFactor, so the grain inherits the
// authored hue without double-darkening and any future tint still works.
// Grain streaks run along the texture U axis; because LSCM packs each face
// (and bevel facet) as its own chart, streak direction varies between table
// faces — acceptable stylized look, flagged for screenshot review.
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

// Clone a loaded material and attach the grain map. The clone keeps geometry
// shared (same pattern as models.js tintedMaterial) and leaves the GLB's own
// baseColor/roughness intact — the map only modulates them.
export function woodGrainMaterial(baseMaterial) {
  const m = baseMaterial.clone();
  m.map = getWoodGrainTexture();
  return m;
}