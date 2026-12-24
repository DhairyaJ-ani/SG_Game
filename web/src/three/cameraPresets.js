// cameraPresets.js — static per-phase camera framing for the Balatro-style
// angled view (3d-scene-integration-001). WORLD coordinates (Y-up, meters):
// tabletop at y=0.745, table centered on the origin; the camera sits on the
// south side (+z) looking down at the table. Scene.jsx drives drei
// <CameraControls> with setLookAt(px,py,pz,tx,ty,tz, enableTransition=true)
// so phase changes glide instead of snapping. Pure data — testable in node
// (web/test/cameraPresets.test.js).
//
// Presets are intentionally STATIC per phase in v1 (no dynamic seat-tracking):
// the SRS gives framing examples, not coordinates; STS.md delegates the exact
// behavior to the implementer ("keep it simple").
//
// 2026-12-24 QA tuning pass: the original overview (0,1.7,2.0)->(0,0.74,0)
// was near-eye-level (25.6° down-tilt) and CLIPPED the seat ring — frustum
// math put the 10-seat worst case at -56% containment margin (browser QA
// confirmed seats cut off at the frame edges). The executive preset clipped
// the table/boards (-44.9%) at a flat 28.9° tilt, and the legislative preset
// rendered the private cards as a tiny sliver (81.5% margin). All three are
// retuned below and re-verified by frustum-containment math (three.js
// perspective projection, vfov 47° from Scene.jsx) against the worst-case
// footprint — full table bbox + seat rings for N=5..10 + boards + tracker +
// floating-card box — at 16:9/4:3/1:1/21:9. The guards live in
// web/test/cameraPresets.test.js; full derivation in AGENT_PERFORMANCE.md.

export const CAMERA_PRESETS = Object.freeze({
  // Full-table overview — nomination / voting / waiting / finished.
  // Steeply angled (50.6° down-tilt, Balatro-style "looking down at the
  // board"), pulled back to frame the ENTIRE worst-case footprint (all 10
  // seats) with >=17.9% margin on every aspect (22.5% at 16:9/4:3/21:9).
  // SRS: "pull back to show the whole table during voting".
  overview: Object.freeze({ position: [0, 3.4, 2.3], target: [0, 0.6, 0] }),
  // Legislative close-up — frames the holder's private tiles floating above
  // the table center (PRIVATE_CARD_Z = 0.80 in layout.js). 54.3° steep so
  // the FLAT tiles read clearly from above; the cards occupy ~2.6x more of
  // the frame than the old sliver framing while staying unclipped on every
  // aspect (min margin 13.6% at 1:1). SRS: "zoom in on the cards during the
  // legislative session".
  legislative: Object.freeze({ position: [0, 1.1, 0.25], target: [0, 0.78, 0.02] }),
  // Intermediate framing for executive action — powers concern the policy
  // boards / table: 45° tilt, the whole table + both boards + tracker inside
  // the frustum (min margin 12.6% at 1:1), and strictly between the other
  // two presets in distance so phase changes read as a zoom ladder
  // (overview 3.62m > executive 2.26m > legislative 0.39m).
  executive: Object.freeze({ position: [0, 2.2, 1.6], target: [0, 0.6, 0] }),
});

// STS.md phase enum -> preset name. Unknown / missing phases fall back to
// 'overview' (safe default: the whole table stays visible).
export const PHASE_CAMERA = Object.freeze({
  waiting: 'overview',
  nominating: 'overview',
  voting: 'overview',
  legislative_president: 'legislative',
  legislative_chancellor: 'legislative',
  executive_action: 'executive',
  finished: 'overview',
});

export function presetForPhase(phase) {
  return CAMERA_PRESETS[PHASE_CAMERA[phase] || 'overview'] || CAMERA_PRESETS.overview;
}