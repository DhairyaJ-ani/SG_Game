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

export const CAMERA_PRESETS = Object.freeze({
  // Full-table overview — nomination / voting / waiting / finished.
  // SRS: "pull back to show the whole table during voting".
  overview: Object.freeze({ position: [0, 1.7, 2.0], target: [0, 0.74, 0] }),
  // Legislative zoom — frames the holder's private tiles floating above the
  // table center (PRIVATE_CARD_Z = 0.80 in layout.js). SRS's exact example:
  // "zoom in on the cards during the legislative session".
  legislative: Object.freeze({ position: [0, 1.3, 0.85], target: [0, 0.8, 0.05] }),
  // Intermediate framing for executive action — powers concern the policy
  // boards / table, not private cards.
  executive: Object.freeze({ position: [0, 1.45, 1.25], target: [0, 0.76, 0] }),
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