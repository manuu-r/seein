import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, useProgress } from "@react-three/drei";
import { Component, Suspense, type ErrorInfo, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { FadeTissue, startsWithFadedTissue, IsolateOperativeField, isCloseCutaway } from "./AnatomyVisibility";
import { OperatingRoom } from "./OperatingRoom";
import { DEFAULT_OPERATING_ROOM_STATE } from "./OperatingRoomState";
import type { SurgicalModuleDefinition, SurgicalSceneComponent } from "./types";

export type AtlasRenderProfile = {
  showOperatingRoom: boolean;
  shadows: boolean;
  dpr: number | [number, number];
  antialias: boolean;
  preserveDrawingBuffer: boolean;
};

/**
 * Headless Chromium on GPU-less workers renders WebGL through SwiftShader.
 * Keep the complete patient/anatomy coordinate system for QA, but omit the
 * decorative operating-room environment and expensive raster features that do
 * not affect anatomical placement. Interactive browser rendering is unchanged.
 */
export function resolveAtlasRenderProfile(
  qaMode: boolean,
  showOperatingRoom: boolean,
): AtlasRenderProfile {
  if (qaMode) {
    return {
      showOperatingRoom: false,
      shadows: false,
      dpr: 1,
      antialias: false,
      preserveDrawingBuffer: false,
    };
  }
  return {
    showOperatingRoom,
    shadows: true,
    dpr: [1, 1.5],
    antialias: true,
    preserveDrawingBuffer: true,
  };
}

declare global {
  interface Window {
    __SEEIN_READY__?: boolean;
    __SEEIN_ERRORS__?: string[];
    __SEEIN_RENDER_STATE__?: {
      assetsLoaded: boolean;
      moduleCompiled: boolean;
      cameraSettled: boolean;
      stableFrames: number;
      stateId: string;
      viewId: string;
      sceneMounted: boolean;
      assetProgress: number;
      failure?: string;
    };
    __SEEIN_RENDER_FAILURE__?: string;
  }
}

function CameraRig({ step, viewId }: { step: SurgicalModuleDefinition["steps"][number]; viewId: string }) {
  const { camera, invalidate } = useThree();
  const orbitRef = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  useEffect(() => {
    // In an oblique close-up the old screen roll followed the camera azimuth.
    // Project the patient head axis onto the image plane instead.
    if (isCloseCutaway(step)) camera.up.set(0, 1, 0);
    else camera.up.set(0, 0, -1);
    camera.position.fromArray([...step.camera.position]);
    if (camera instanceof THREE.PerspectiveCamera) {
      camera.fov = step.camera.fov;
      camera.updateProjectionMatrix();
    }
    const orbit = orbitRef.current as { target: THREE.Vector3; update(): void } | null;
    orbit?.target.fromArray([...step.camera.target]);
    orbit?.update();
    if (window.__SEEIN_RENDER_STATE__) {
      window.__SEEIN_RENDER_STATE__.cameraSettled = true;
      window.__SEEIN_RENDER_STATE__.stableFrames = 0;
      window.__SEEIN_RENDER_STATE__.stateId = step.id;
      window.__SEEIN_RENDER_STATE__.viewId = viewId;
    }
    invalidate();
  }, [camera, step, viewId, invalidate]);

  // OrbitControls rewrites camera orientation on each damped frame. Reapply
  // the atlas screen convention so cephalad remains at the top of the view.
  useFrame(() => {
    const orbit = orbitRef.current as { target: THREE.Vector3 } | null;
    if (!orbit) return;
    camera.lookAt(orbit.target);
    if (!isCloseCutaway(step)) camera.rotateZ(Math.PI);
  });

  return (
    <OrbitControls
      ref={orbitRef}
      makeDefault
      enableDamping
      dampingFactor={0.075}
      enablePan={false}
      minDistance={isCloseCutaway(step) ? 0.18 : 3}
      maxDistance={40}
    />
  );
}

function ReadinessProbe({ sceneMounted, qaMode }: { sceneMounted: boolean; qaMode: boolean }) {
  const progress = useProgress();
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    if (qaMode && sceneMounted && !progress.active) invalidate();
  }, [invalidate, progress.active, qaMode, sceneMounted]);
  useFrame(() => {
    if (!window.__SEEIN_RENDER_STATE__) return;
    window.__SEEIN_RENDER_STATE__.assetsLoaded = sceneMounted && !progress.active;
    window.__SEEIN_RENDER_STATE__.moduleCompiled = true;
    window.__SEEIN_RENDER_STATE__.sceneMounted = sceneMounted;
    window.__SEEIN_RENDER_STATE__.assetProgress = progress.progress;
    if (sceneMounted && window.__SEEIN_RENDER_STATE__.cameraSettled && !progress.active) {
      window.__SEEIN_RENDER_STATE__.stableFrames += 1;
      if (window.__SEEIN_RENDER_STATE__.stableFrames >= 3 && !window.__SEEIN_READY__) {
        window.__SEEIN_READY__ = true;
        window.parent.postMessage({
          type: "seein-module-ready",
          errors: window.__SEEIN_ERRORS__ ?? [],
          renderState: { ...window.__SEEIN_RENDER_STATE__ },
        }, "*");
      }
    } else {
      window.__SEEIN_RENDER_STATE__.stableFrames = 0;
    }
    // QA only needs a deterministic settled frame set. Demand rendering keeps
    // the complete anatomical geometry while avoiding an endless software-WebGL loop.
    if (qaMode && !window.__SEEIN_READY__ && sceneMounted && !progress.active) invalidate();
  });
  return null;
}

class SceneErrorBoundary extends Component<{
  children: ReactNode;
  onError(message: string): void;
}, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const componentStack = info.componentStack?.trim();
    this.props.onError(componentStack ? `${error.message}\n${componentStack}` : error.message);
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

function SceneMountedProbe({ onMounted }: { onMounted(): void }) {
  useEffect(() => onMounted(), [onMounted]);
  return null;
}

export function AtlasModuleHost({
  definition,
  Scene,
}: {
  definition: SurgicalModuleDefinition;
  Scene: SurgicalSceneComponent;
}) {
  const query = useMemo(() => new URLSearchParams(window.location.search), []);
  const qaMode = query.get("qa") === "1";
  const renderProfile = useMemo(
    () => resolveAtlasRenderProfile(qaMode, definition.showOperatingRoom),
    [definition.showOperatingRoom, qaMode],
  );
  const requestedView = query.get("view") ?? "";
  const requestedStep = query.get("state")
    ?? definition.qaViews.find((view) => view.id === requestedView)?.stepId
    ?? definition.steps[0]!.id;
  const [stepId, setStepId] = useState(
    definition.steps.some((step) => step.id === requestedStep) ? requestedStep : definition.steps[0]!.id,
  );
  const step = definition.steps.find((candidate) => candidate.id === stepId) ?? definition.steps[0]!;
  const close = isCloseCutaway(step);
  const [fade, setFade] = useState(startsWithFadedTissue(step));
  const [isolated, setIsolated] = useState(close);
  const [reset, setReset] = useState(0);
  const [showLabels, setShowLabels] = useState(!qaMode && !close && step.showLabels);
  const [transparentPatient, setTransparentPatient] = useState(step.transparentPatient);
  const [showStepDetails, setShowStepDetails] = useState(false);
  const [sceneMounted, setSceneMounted] = useState(false);
  const markSceneMounted = useMemo(() => () => setSceneMounted(true), []);
  const reportSceneFailure = useMemo(() => (message: string) => {
    const normalized = message.slice(0, 4_000);
    if (!window.__SEEIN_ERRORS__?.includes(normalized)) window.__SEEIN_ERRORS__?.push(normalized);
    window.__SEEIN_RENDER_FAILURE__ = normalized;
    if (window.__SEEIN_RENDER_STATE__) window.__SEEIN_RENDER_STATE__.failure = normalized;
    window.parent.postMessage({
      type: "seein-module-failed",
      error: normalized,
      errors: window.__SEEIN_ERRORS__ ?? [],
      renderState: window.__SEEIN_RENDER_STATE__,
    }, "*");
  }, []);
  const chooseStep = (nextId: string) => {
    const next = definition.steps.find((candidate) => candidate.id === nextId);
    if (!next) return;
    setStepId(next.id);
    setFade(startsWithFadedTissue(next));
    setIsolated(isCloseCutaway(next));
    setShowLabels(!qaMode && !isCloseCutaway(next) && next.showLabels);
    setReset(value => value + 1);
    setTransparentPatient(next.transparentPatient);
    setShowStepDetails(false);
  };

  return (
    <main className="atlas-shell" data-close={close} style={{ background: definition.background }}>
      <style>{ATLAS_UI_STYLES}</style>
      <Canvas
        shadows={renderProfile.shadows}
        dpr={renderProfile.dpr}
        frameloop={qaMode ? "demand" : "always"}
        camera={{ position: [...step.camera.position], fov: step.camera.fov, near: 0.05, far: 100 }}
        gl={{
          antialias: renderProfile.antialias,
          alpha: false,
          powerPreference: "high-performance",
          preserveDrawingBuffer: renderProfile.preserveDrawingBuffer,
        }}
        onCreated={({ gl }) => {
          gl.outputColorSpace = THREE.SRGBColorSpace;
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.02;
        }}
      >
        <color attach="background" args={[definition.background]} />
        <fog attach="fog" args={[definition.background, 24, 52]} />
        <ambientLight intensity={0.42} />
        <hemisphereLight args={["#fff1df", "#163237", 0.65]} />
        <spotLight
          position={[2, 8, 12]}
          intensity={3.1}
          angle={0.52}
          penumbra={0.78}
          color="#fff0dc"
          castShadow={renderProfile.shadows}
          shadow-mapSize={[1024, 1024]}
        />
        <directionalLight position={[-8, -2, 7]} intensity={1.25} color="#bcdad8" />
        <Suspense fallback={null}>
          {renderProfile.showOperatingRoom && !isolated && <OperatingRoom state={DEFAULT_OPERATING_ROOM_STATE} />}
          <SceneErrorBoundary onError={reportSceneFailure}>
            <IsolateOperativeField.Provider value={isolated}>
              <FadeTissue.Provider value={fade}>
                <Scene activeStepId={stepId} showLabels={showLabels} transparentPatient={transparentPatient} />
              </FadeTissue.Provider>
            </IsolateOperativeField.Provider>
            <SceneMountedProbe onMounted={markSceneMounted} />
          </SceneErrorBoundary>
        </Suspense>
        {close && <directionalLight position={[4, -5, 5]} intensity={3.2} color="#fff5eb" />}
        <CameraRig key={reset} step={step} viewId={definition.qaViews.find(v => v.id === requestedView && v.stepId === stepId)?.id ?? ""} />
        <ReadinessProbe sceneMounted={sceneMounted} qaMode={qaMode} />
      </Canvas>

      {!qaMode && <>
      <header className="atlas-head">
        <div className="atlas-head__card">
          <div className="atlas-kicker">Surgical atlas · {definition.laterality}</div>
          <h1>{definition.title}</h1>
          <p>{definition.subtitle}</p>
        </div>
      </header>

      <aside className="atlas-step-card" data-expanded={String(showStepDetails)}>
        <div className="atlas-step-card__head">
          <div>
            <div className="atlas-kicker">{step.shortLabel}</div>
            <h2>{step.title}</h2>
          </div>
          <button
            type="button"
            className="atlas-step-card__toggle"
            aria-expanded={showStepDetails}
            onClick={() => setShowStepDetails((value) => !value)}
          >
            {showStepDetails ? "Less" : "Details"}
          </button>
        </div>
        <div className="atlas-step-card__body">
          <p>{step.description}</p>
          <p>{step.teachingFocus}</p>
        </div>
      </aside>

      <nav className="atlas-sequence" aria-label="Surgical sequence">
        {definition.steps.map((candidate, index) => (
          <button
            key={candidate.id}
            type="button"
            className="atlas-sequence__item"
            aria-current={candidate.id === stepId ? "step" : undefined}
            onClick={() => chooseStep(candidate.id)}
          >
            <span>{String(index + 1).padStart(2, "0")}</span>
            <strong>{candidate.shortLabel}</strong>
          </button>
        ))}
      </nav>

      <div className="atlas-tools">
        <button type="button" onClick={() => setReset(value => value + 1)}>Reset view</button>
        {close && (
          <button type="button" aria-pressed={fade} onClick={() => setFade(value => !value)}>
            {fade ? "Restore tissue" : "Fade tissue"}
          </button>
        )}
        {close ? (
          <button type="button" aria-pressed={!isolated} onClick={() => setIsolated(value => !value)}>
            {isolated ? "Show context" : "Hide context"}
          </button>
        ) : <button type="button" aria-pressed={transparentPatient} onClick={() => setTransparentPatient((value) => !value)}>{transparentPatient ? "Cutaway on" : "Cutaway off"}</button>}
        <button type="button" aria-pressed={showLabels} onClick={() => setShowLabels((value) => !value)}>{showLabels ? "Labels on" : "Labels off"}</button>
      </div>

      <div className="atlas-orientation atlas-orientation--cephalad">Cephalad ↑</div>
      <div className="atlas-orientation atlas-orientation--patient">Patient left</div>
      </>}
    </main>
  );
}

const ATLAS_UI_STYLES = `
  .atlas-shell, .atlas-shell * { box-sizing: border-box; }
  .atlas-shell {
    position: fixed;
    inset: 0;
    overflow: hidden;
    color: #edf7f5;
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
  }
  .atlas-head { position: absolute; inset: 18px 20px auto; display: flex; align-items: flex-start; pointer-events: none; }
  .atlas-head__card {
    width: min(720px, calc(100% - 350px));
    padding: 11px 14px;
    border: 1px solid rgba(180, 226, 218, .2);
    border-radius: 12px;
    background: rgba(5, 18, 21, .78);
    box-shadow: 0 10px 28px rgba(0, 0, 0, .12);
    backdrop-filter: blur(12px);
  }
  .atlas-kicker { color: #7fd7cb; font-size: 10px; font-weight: 800; letter-spacing: .16em; text-transform: uppercase; }
  .atlas-head h1 { margin: 4px 0 2px; font-size: 18px; line-height: 1.2; }
  .atlas-head p { margin: 0; color: #aec6c2; font-size: 12px; line-height: 1.4; }
  .atlas-step-card {
    position: absolute;
    bottom: 20px;
    left: 20px;
    width: 330px;
    padding: 14px;
    border: 1px solid rgba(180, 226, 218, .2);
    border-radius: 14px;
    background: rgba(5, 18, 21, .84);
    box-shadow: 0 16px 38px rgba(0, 0, 0, .14);
    backdrop-filter: blur(14px);
  }
  .atlas-step-card__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
  .atlas-step-card h2 { margin: 5px 0 0; font-size: 16px; line-height: 1.2; }
  .atlas-step-card__body p { margin: 7px 0 0; color: #bdd0cd; font-size: 12px; line-height: 1.45; }
  .atlas-step-card__body p:last-child { color: #f3d8b9; font-size: 11px; line-height: 1.4; }
  .atlas-step-card__toggle { display: none; }
  .atlas-sequence { position: absolute; right: 20px; bottom: 20px; display: flex; flex-direction: column; gap: 6px; width: 220px; }
  .atlas-sequence__item {
    padding: 8px 10px;
    border: 1px solid rgba(180, 226, 218, .14);
    border-radius: 9px;
    color: #a9c0bc;
    background: rgba(5, 18, 21, .78);
    text-align: left;
    cursor: pointer;
    backdrop-filter: blur(10px);
  }
  .atlas-sequence__item:hover { border-color: rgba(180, 226, 218, .34); color: #edf7f5; }
  .atlas-sequence__item[aria-current="step"] { border-color: rgba(113, 216, 202, .55); color: #f3fbf9; background: rgba(25, 102, 96, .88); }
  .atlas-sequence__item span { display: inline-block; width: 24px; color: #7fd7cb; font-size: 10px; font-weight: 500; }
  .atlas-sequence__item strong { font-size: 11px; font-weight: 700; }
  .atlas-tools { position: absolute; top: 20px; right: 20px; display: flex; gap: 8px; }
  .atlas-tools button, .atlas-step-card__toggle {
    padding: 8px 11px;
    border: 1px solid rgba(180, 226, 218, .2);
    border-radius: 999px;
    color: #dceae7;
    background: rgba(5, 18, 21, .78);
    font: inherit;
    font-size: 11px;
    cursor: pointer;
    backdrop-filter: blur(10px);
  }
  .atlas-tools button:hover, .atlas-step-card__toggle:hover { border-color: rgba(127, 215, 203, .6); }
  .atlas-orientation { position: absolute; color: #afd0ca; font-size: 10px; letter-spacing: .14em; text-transform: uppercase; pointer-events: none; }
  .atlas-orientation--cephalad { top: 18px; left: 50%; transform: translateX(-50%); }
  .atlas-orientation--patient { top: 50%; right: 20px; transform: rotate(90deg) translateX(50%); transform-origin: right top; }

  .atlas-shell[data-close="true"] .atlas-orientation,
  .atlas-shell[data-close="true"] .atlas-head { display: none; }
  .atlas-shell[data-close="true"] .atlas-step-card__toggle { display: block; }
  .atlas-shell[data-close="true"] .atlas-step-card[data-expanded="false"] .atlas-step-card__body { display: none; }
  @media (max-width: 900px) {
    .atlas-head__card { width: calc(100% - 340px); }
    .atlas-head h1 { font-size: 16px; }
    .atlas-step-card { width: min(310px, calc(100% - 280px)); }
  }

  @media (max-width: 700px) {
    .atlas-head { inset: 56px 12px auto; }
    .atlas-head__card { width: 100%; padding: 9px 11px; }
    .atlas-head h1 { display: -webkit-box; overflow: hidden; margin-top: 3px; font-size: 15px; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    .atlas-head p { display: none; }
    .atlas-kicker { font-size: 8px; letter-spacing: .14em; }
    .atlas-tools { top: 12px; right: 12px; gap: 4px; }
    .atlas-tools button { padding: 7px 9px; font-size: 10px; }
    .atlas-orientation--cephalad { display: none; }
    .atlas-orientation--patient { display: none; }
    .atlas-step-card {
      right: 12px;
      bottom: 68px;
      left: 12px;
      width: auto;
      max-height: min(34dvh, 250px);
      overflow: auto;
      padding: 10px 12px;
    }
    .atlas-step-card h2 { margin-top: 3px; font-size: 14px; }
    .atlas-step-card__toggle { display: block; flex: none; padding: 6px 9px; font-size: 9px; }
    .atlas-step-card__body { display: none; }
    .atlas-step-card[data-expanded="true"] .atlas-step-card__body { display: block; }
    .atlas-sequence {
      right: 12px;
      bottom: 12px;
      left: 12px;
      width: auto;
      flex-direction: row;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .atlas-sequence::-webkit-scrollbar { display: none; }
    .atlas-sequence__item { flex: 0 0 auto; white-space: nowrap; }
  }

  @media (prefers-reduced-motion: reduce) {
    .atlas-shell *, .atlas-shell *::before, .atlas-shell *::after { scroll-behavior: auto !important; transition-duration: .01ms !important; }
  }
`;
