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

// ---- board artwork (2026-12-24 board-artwork task) --------------------------
// Real board images from repo-root assets/Boards/, pre-processed ONCE (PIL;
// the generation script is not committed) into landscape decal textures under
// public/textures/:
//   - board_liberal.jpg   = Board_Liberal.jpg (1360x4096) rotated 90 deg CW.
//   - board_fascist_*.jpg = Board_Facist.jpg (1030x2600) split into its 3
//     side-by-side player-count COLUMNS, each rotated 90 deg CW. Column split
//     is the planner's 2026-12-24 decision: equal thirds of the 1030px width —
//     col1 x[0,343)=9-10, col2 x[343,686)=7-8, col3 x[686,1030)=5-6 (left to
//     right). A single pixel probe (x850-950/y250-350, dark_frac 0.0 = no
//     dense linework) was consistent with that default order.
// Applied as DECAL PLANES over the slab top — same rationale + orientation
// convention as the policy-tile decals above (image-up -> script +y/north).
// CAVEAT (best-effort, needs a real screenshot review): the column split and
// the CW rotation direction were NOT verified visually (text-only session);
// if a board renders rotated/mirrored or the wrong column shows for a variant,
// fix the PIL pre-process or this mapping — see AGENT_PERFORMANCE.md.
// Contain-fit keeps the art undistorted; the slab's own tinted material frames
// it (a fascist single-column strip letterboxes more because one column is a
// long thin track, not a full board).
export const BOARD_TEXTURE_PATHS = Object.freeze({
  liberal: '/textures/board_liberal.jpg',
  board_fascist_5_6: '/textures/board_fascist_5_6.jpg',
  board_fascist_7_8: '/textures/board_fascist_7_8.jpg',
  board_fascist_9_10: '/textures/board_fascist_9_10.jpg',
});

// Board slabs are 0.016 m thick, bottom-referenced (top at board-local
// z=0.016 — board_*.sculta box() / glbContract manifest). The decal floats
// 0.3 mm above the top: the same no-z-fighting margin as TILE_ARTWORK_Z.
export const BOARD_ARTWORK_Z = 0.0163;