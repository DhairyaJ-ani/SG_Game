// artwork.js — policy-tile artwork: paths + pure contain-fit math.
// (2026-12-24 policy-artwork task.) Kept dependency-free so node tests can
// import it directly (models.js pulls in react/drei/three and is NOT
// node-importable; this module is the testable core).
//
// WHY A DECAL PLANE INSTEAD OF A MATERIAL MAP: policy_tile.glb ships with no
// TEXCOORD_0 (NORMAL+POSITION only — pinned in glbContract.test.js), so a map
// on the tile would need a runtime UV-unwrap pass, and the recessed border
// (the card's "frame") should stay party-tinted anyway. Instead each tile
// renders the shared GLB mesh (tinted body) PLUS this small textured plane
// floated just above the recessed panel: no GLB regen, no UV surgery, shared
// geometry/materials intact, correct plane normals for free.
//
// ORIENTATION: PlaneGeometry faces +z with v=1 at +y; three.js flipY maps the
// image's TOP edge to v=1, so image-up lands on script +y = north = the
// readable side for the south-viewing camera (same convention as the board
// labels).

export const TEXTURE_PARTIES = Object.freeze(['liberal', 'fascist']);

// Source of truth: repo-root assets/Policies/Liberal_policy.jpg and
// Facist_policy.jpg (note the SOURCE misspelling — the files were copied
// verbatim, byte-identical, and only the public targets are normalized).
export const TEXTURE_PATHS = Object.freeze({
  liberal: '/textures/policy_liberal.jpg',
  fascist: '/textures/policy_fascist.jpg',
});

// Recessed panel opening in policy_tile.glb is 0.058 x 0.078 (from
// policy_tile.sculta's cut(); floor height pinned from the compiled GLB by
// glbContract.test.js). The decal is contain-fit inside a 1mm-smaller box so
// a sliver of the tinted recess floor frames the artwork on every side.
export const ARTWORK_FIT_W = 0.056;
export const ARTWORK_FIT_H = 0.076;

// Recess floor sits at script z=0.005 above the tile bottom (GLB-verified:
// vertices at exactly 0.005; rim top at 0.008). The decal floats 0.3mm above
// the floor: far below depth-buffer resolution at gameplay distances (near
// 0.1 / far 60 => ~5um granularity at 3m), so no z-fighting, and the gap is
// invisible at table scale.
export const TILE_ARTWORK_Z = 0.0053;

// Contain-fit: scale the image aspect into the fit box WITHOUT stretching —
// one axis exactly fills, the other letterboxes. Returns [width, height] in
// meters. Throws on a non-positive image size (fail loud, never silently
// render a 0-sized plane).
export function fitArtworkRect(imgW, imgH, fitW = ARTWORK_FIT_W, fitH = ARTWORK_FIT_H) {
  if (!(imgW > 0) || !(imgH > 0)) {
    throw new Error(`fitArtworkRect: bad image size ${imgW}x${imgH}`);
  }
  const aspect = imgW / imgH;
  let w = fitH * aspect;
  let h = fitH;
  if (w > fitW) {
    w = fitW;
    h = fitW / aspect;
  }
  return [w, h];
}