// Scene.jsx — the react-three-fiber root (3d-scene-integration-001).
//
// Coordinate frames (corrected by the 2026-12-24 live-QA frame fix): the
// Sculta compiler ALREADY exports geometry in the glTF-standard Y-up frame
// (it bakes in Rx(-90deg); the old "Sculta exports Z-up as-is" note here was
// wrong — node transforms are indeed rotation-free, but the POSITION data is
// axis-converted). BoardScene/layout.js place things in the SCRIPT frame
// (meters, Z-up — table top z=0.745 etc.), and three.js/R3F is Y-up, so:
//   - the scene-root wrapper below (rotation-x=-PI/2) converts script-frame
//     PLACEMENTS to world space (asset +z up -> world +y up);
//   - models.js converts each loaded GEOMETRY back to the script frame
//     (Rx(+90deg), once, guarded) so wrapper + placement apply uniformly.
// Dropping either half double-counts or cancels the compiler's rotation and
// renders every object sideways (see models.js header for the QA symptoms).
// The camera and lights live OUTSIDE the wrapper in world space.
//
// Camera: drei <CameraControls makeDefault> (STS.md's first option). A
// useEffect on state.phase calls setLookAt(...preset, enableTransition=true)
// so phase changes glide (Balatro-style angled framing is the DEFAULT, not a
// cage — the user may still orbit/dolly between phases). Presets are static
// per phase; see cameraPresets.js.
//
// Failure posture: GLB fetch errors are caught by SceneErrorBoundary and
// degrade to the DOM-only UI (the game remains fully playable without 3D).
//
// 2026-12-24 visual-polish pass (planner-approved):
//   - IBL via drei <Environment preset="apartment"> (HDRI Haven CDN HDR —
//     the dispatch-approved "practical equivalent of GI" for a real-time
//     scene; true path-traced GI is NOT attempted). The ambient+directional
//     rig is AUGMENTED, not replaced: ambient drops 0.75->0.45 so the IBL
//     adds fill instead of doubling it, directionals stay as the key lights.
//     The CDN fetch is isolated in its own boundary+Suspense (drei docs:
//     presets "may fail due to CDN reliance") — a failed/slow HDR degrades
//     to the flat rig, never to a black scene or a dead 3D canvas.
//   - Subtle postprocessing chain (@react-three/postprocessing): low-intensity
//     Bloom (only >0.9-luminance highlights can glow — nothing emissive in
//     the scene, so no blowout), a stylistic near-default ChromaticAberration
//     offset, and a light Vignette to frame the table. Multisampling 4 (not
//     the default 8) to halve MSAA cost at dpr<=2; every frame still pays
//     three fullscreen passes — fine at this poly count, tunable post-review.
import { Component, Suspense, useEffect, useRef } from 'react';
import { Canvas } from '@react-three/fiber';
import { CameraControls, Environment } from '@react-three/drei';
import { EffectComposer, Bloom, ChromaticAberration, Vignette } from '@react-three/postprocessing';
import BoardScene from './BoardScene';
import { CAMERA_PRESETS, ORBIT_LIMITS, presetForPhase } from './cameraPresets';

// seconds for a camera glide between phase presets
const SMOOTH_TIME = 0.6;

function CameraRig({ phase }) {
  const controls = useRef(null);
  useEffect(() => {
    const p = presetForPhase(phase);
    if (controls.current) {
      controls.current.setLookAt(...p.position, ...p.target, true);
    }
  }, [phase]);
  return (
    <CameraControls
      ref={controls}
      makeDefault
      smoothTime={SMOOTH_TIME}
      // "printed side" cone: keeps board/tracker text legible (never viewed
      // from behind/below) — derivation + proofs in cameraPresets.js
      minAzimuthAngle={ORBIT_LIMITS.minAzimuthAngle}
      maxAzimuthAngle={ORBIT_LIMITS.maxAzimuthAngle}
      maxPolarAngle={ORBIT_LIMITS.maxPolarAngle}
    />
  );
}

class SceneErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    // 3D is a visual enhancement — log and fall through to the DOM-only UI
    console.error('3D scene failed to load; continuing with DOM-only UI', error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// Narrower net than SceneErrorBoundary: a failed IBL fetch must degrade to
// "no environment map" (the flat ambient+directional rig below still lights
// the scene), NOT to "no 3D". Wraps the Environment's own Suspense so an
// async CDN rejection lands here instead of taking the whole scene down.
class EnvironmentErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.warn('Environment IBL failed to load; continuing with flat lighting', error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export default function Scene({ state }) {
  return (
    <div className="scene-layer">
      <Canvas
        dpr={[1, 2]}
        camera={{ fov: 47, near: 0.1, far: 60, position: CAMERA_PRESETS.overview.position }}
      >
        <color attach="background" args={['#14100e']} />
        {/* flat rig = baseline + IBL fallback; ambient reduced so the
            Environment adds fill instead of doubling it (see header) */}
        <ambientLight intensity={0.45} />
        <directionalLight position={[2.5, 5, 3]} intensity={1.2} />
        <directionalLight position={[-3, 4, -2]} intensity={0.35} />
        <SceneErrorBoundary>
          <Suspense fallback={null}>
            {/* Z-up (asset frame) -> Y-up (three.js world) wrapper */}
            <group rotation-x={-Math.PI / 2}>
              <BoardScene state={state} />
            </group>
          </Suspense>
          <EnvironmentErrorBoundary>
            <Suspense fallback={null}>
              <Environment preset="apartment" environmentIntensity={0.35} />
            </Suspense>
          </EnvironmentErrorBoundary>
          <CameraRig phase={state ? state.phase : 'waiting'} />
          <EffectComposer multisampling={4}>
            <Bloom intensity={0.35} luminanceThreshold={0.9} luminanceSmoothing={0.15} />
            <ChromaticAberration offset={[0.0008, 0.0005]} />
            <Vignette offset={0.35} darkness={0.4} />
          </EffectComposer>
        </SceneErrorBoundary>
      </Canvas>
    </div>
  );
}