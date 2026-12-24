// Scene.jsx — the react-three-fiber root (3d-scene-integration-001).
//
// Coordinate systems: Sculta exports Z-up and the GLB node transforms carry
// NO rotation (verified against the compiled files), while three.js/R3F is
// Y-up — so the entire scene graph is wrapped in a single rotation-x=-PI/2
// group (maps asset +z to world +y). All BoardScene/layout math stays in the
// asset frame; the camera and lights live OUTSIDE the wrapper in world space.
//
// Camera: drei <CameraControls makeDefault> (STS.md's first option). A
// useEffect on state.phase calls setLookAt(...preset, enableTransition=true)
// so phase changes glide (Balatro-style angled framing is the DEFAULT, not a
// cage — the user may still orbit/dolly between phases). Presets are static
// per phase; see cameraPresets.js.
//
// Failure posture: GLB fetch errors are caught by SceneErrorBoundary and
// degrade to the DOM-only UI (the game remains fully playable without 3D).
import { Component, Suspense, useEffect, useRef } from 'react';
import { Canvas } from '@react-three/fiber';
import { CameraControls } from '@react-three/drei';
import BoardScene from './BoardScene';
import { CAMERA_PRESETS, presetForPhase } from './cameraPresets';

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
  return <CameraControls ref={controls} makeDefault smoothTime={SMOOTH_TIME} />;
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

export default function Scene({ state }) {
  return (
    <div className="scene-layer">
      <Canvas
        dpr={[1, 2]}
        camera={{ fov: 47, near: 0.1, far: 60, position: CAMERA_PRESETS.overview.position }}
      >
        <color attach="background" args={['#14100e']} />
        <ambientLight intensity={0.75} />
        <directionalLight position={[2.5, 5, 3]} intensity={1.2} />
        <directionalLight position={[-3, 4, -2]} intensity={0.35} />
        <SceneErrorBoundary>
          <Suspense fallback={null}>
            {/* Z-up (asset frame) -> Y-up (three.js world) wrapper */}
            <group rotation-x={-Math.PI / 2}>
              <BoardScene state={state} />
            </group>
          </Suspense>
          <CameraRig phase={state ? state.phase : 'waiting'} />
        </SceneErrorBoundary>
      </Canvas>
    </div>
  );
}