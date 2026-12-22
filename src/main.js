import * as THREE from 'three';
import { DURATION, applyCameraAtTime, createMainCamera } from './camera.js';
import { createWipeCompositor, getStageStateAtTime } from './wipe.js';
import { buildTerrain } from './world/terrain.js';
import { buildCabinAndBridge } from './world/cabin.js';
import { buildFoliage } from './world/foliage.js';
import { buildWater } from './world/water.js';
import { buildAtmosphere } from './world/atmosphere.js';

// Feature flags driving each shader progression stage (0..11).
// Stage 00 baseline is active now; subsequent stages flip these on after approval.
export const STAGE_FLAGS = {
  displacement: 1,
  fractalTrees: 2,
  alphaMasking: 3,
  proceduralTextures: 4,
  softShadows: 5,
  gtao: 6,
  planarReflection: 7,
  flowMap: 8,
  particles: 9,
  volumetricLighting: 10,
  emissiveBloom: 11,
};

const params = new URLSearchParams(window.location.search);
const isRenderMode = params.get('render') === '1';
const scaleParam = Math.max(0.5, Math.min(2, Number(params.get('scale')) || 1));
const width = Number(params.get('w')) || Math.round(540 * scaleParam);
const height = Number(params.get('h')) || Math.round(960 * scaleParam);
const forceStageParam = params.get('stage');
const forceStage = forceStageParam !== null ? Math.max(0, Math.min(11, Number(forceStageParam))) : null;

// Currently implemented ceiling (Stage 08 is final visual stage; Stages 09–11 skipped)
const MAX_IMPLEMENTED_STAGE = 8;

if (isRenderMode) {
  document.body.classList.add('render-mode');
}

const container = document.getElementById('viewport-wrap');
if (isRenderMode) {
  container.style.width = `${width}px`;
  container.style.height = `${height}px`;
}

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'default',
  preserveDrawingBuffer: true,
});
renderer.setPixelRatio(1); // Guardrail: cap pixelRatio at 1 for 128MB integrated GPU safety
renderer.setSize(width, height, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping; // ACESFilmic enabled in Stage 11
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#c8e2f5');

const camera = createMainCamera(width, height);
const wipe = createWipeCompositor(width, height);

// Build procedural world modules
const terrain = buildTerrain(scene);
const cabinAndBridge = buildCabinAndBridge(scene);
const foliage = buildFoliage(scene);
const water = buildWater(scene, terrain.waterBoulderFootprints);
const atmosphere = buildAtmosphere(scene, renderer);
const gtao = atmosphere.createGTAOPipeline(width, height);

// Mount miniature Stage 03 alpha-masked fern inside cabin terracotta pot
cabinAndBridge.terracottaPot.add(foliage.potFernMesh);

// Shadow-map cache: all geometry & sunlight are static within each geometry stage,
// so skipping redundant 2048x2048 shadow redraws gives identical output at much higher export speed!
renderer.shadowMap.autoUpdate = false;
let lastShadowKey = '';

// Apply stage state deterministically (extensible per stage as Stages 01–11 land)
function applyStage(stageNum, t) {
  const effective = Math.min(stageNum, MAX_IMPLEMENTED_STAGE);
  // Stage 01: Multi-octave vertex displacement on cliffs & boulders
  const useDisp = effective >= STAGE_FLAGS.displacement;
  terrain.setDisplacementEnabled(useDisp);
  // Stage 02: Recursive fractal trees (shared smooth wood trunks for Stage 02+, solid canopy only in Stage 02)
  const useTrees = effective >= STAGE_FLAGS.fractalTrees;
  foliage.coneTreesGroup.visible = !useTrees;
  foliage.treeWoodGroup.visible = useTrees;
  foliage.fractalTreesGroup.visible = useTrees && effective < STAGE_FLAGS.alphaMasking;
  // Stage 03: Alpha-masked cutout ferns, palms, leafy tree crowns, cliff vines, ground tufts & thatched roof fringes
  const useAlpha = effective >= STAGE_FLAGS.alphaMasking;
  foliage.bushGroup.visible = !useAlpha;
  foliage.alphaFoliageGroup.visible = useAlpha;
  foliage.potFernMesh.visible = useAlpha;
  cabinAndBridge.terracottaPot.userData.potPlantBase.visible = !useAlpha;
  cabinAndBridge.setRoofFringeVisible(useAlpha);
  // Stage 04: Procedural albedo + bump + roughness textures (wood, bark, thatch, moss, rock, clay, rope)
  const useTex = effective >= STAGE_FLAGS.proceduralTextures;
  cabinAndBridge.setProceduralTexturesEnabled(useTex);
  foliage.setProceduralTexturesEnabled(useTex);
  terrain.setProceduralTexturesEnabled(useTex);
  // Stage 05: Contact-hardening PCSS soft shadows
  atmosphere.setSoftShadowsEnabled(effective >= STAGE_FLAGS.softShadows);
  // Stage 07: Real-time planar mirror reflection on plunge pool & river
  water.setPlanarReflectionEnabled(effective >= STAGE_FLAGS.planarReflection);
  // Stage 08 (Final visual stage): Flow-map waterfalls, plunge & boulder foam, directional rippled reflection
  water.setFlowMapEnabled(effective >= STAGE_FLAGS.flowMap);
  water.setTime(t);

  foliage.parallaxBranch.visible = false;

  // Rebuild shadow map strictly when geometry casters actually change (Stages 0, 1, 2, 3)
  const shadowKey = `${useDisp ? 1 : 0}:${useTrees ? 1 : 0}:${useAlpha ? 1 : 0}`;
  if (shadowKey !== lastShadowKey) {
    lastShadowKey = shadowKey;
    renderer.shadowMap.needsUpdate = true;
  }
}

function renderFrameAt(t) {
  const clamped = Math.max(0, Math.min(DURATION, Number(t) || 0));
  applyCameraAtTime(camera, clamped);

  if (forceStage !== null) {
    const eff = Math.min(forceStage, MAX_IMPLEMENTED_STAGE);
    applyStage(eff, clamped);
    if (eff >= STAGE_FLAGS.planarReflection) {
      water.updateReflection(renderer, scene, camera);
    }
    if (eff >= STAGE_FLAGS.gtao) {
      gtao.renderWithGTAO(null, scene, camera);
    } else {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    }
    return;
  }

  const state = getStageStateAtTime(clamped);
  if (state.wiping) {
    const minEff = Math.min(Math.min(state.fromStage, state.toStage), MAX_IMPLEMENTED_STAGE);
    const maxEff = Math.min(Math.max(state.fromStage, state.toStage), MAX_IMPLEMENTED_STAGE);
    const needPerSideRefl =
      minEff >= STAGE_FLAGS.planarReflection &&
      maxEff >= STAGE_FLAGS.flowMap &&
      minEff < STAGE_FLAGS.flowMap;

    // Pre-update reflection ONCE when both sides reflect the same scene;
    // update per side specifically during the Stage 07 -> 08 wipe so Stage 07 reflects
    // the solid blue waterfall while Stage 08 reflects the rushing flow-map waterfall!
    if (maxEff >= STAGE_FLAGS.planarReflection && !needPerSideRefl) {
      applyStage(maxEff, clamped);
      water.updateReflection(renderer, scene, camera);
    }
    wipe.renderWipe(renderer, state.progress, (which, targetRT) => {
      const sNum = which === 'before' ? state.fromStage : state.toStage;
      const eff = Math.min(sNum, MAX_IMPLEMENTED_STAGE);
      applyStage(eff, clamped);
      if (needPerSideRefl) {
        water.updateReflection(renderer, scene, camera);
      }
      if (eff >= STAGE_FLAGS.gtao) {
        gtao.renderWithGTAO(targetRT, scene, camera);
      } else {
        renderer.setRenderTarget(targetRT);
        renderer.render(scene, camera);
      }
    });
  } else {
    // Single direct pass outside 0.7s wipe windows
    const eff = Math.min(state.activeStage, MAX_IMPLEMENTED_STAGE);
    applyStage(eff, clamped);
    if (eff >= STAGE_FLAGS.planarReflection) {
      water.updateReflection(renderer, scene, camera);
    }
    if (eff >= STAGE_FLAGS.gtao) {
      gtao.renderWithGTAO(null, scene, camera);
    } else {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    }
  }
}

// Expose deterministic render entry point for Playwright capture.js / render.js
window.render = renderFrameAt;
window.__JUNGLE_DEBUG__ = {
  scene,
  camera,
  renderer,
  terrain,
  cabinAndBridge,
  foliage,
  water,
  atmosphere,
  DURATION,
};
window.__READY__ = true;

// Render initial baseline frame at t = 2.0s immediately
let currentTime = Number(params.get('t')) || 2.0;
renderFrameAt(currentTime);

// Dev-only playback & scrubber (completely disabled when ?render=1)
if (!isRenderMode) {
  const slider = document.getElementById('time-slider');
  const label = document.getElementById('time-label');
  const toggleBtn = document.getElementById('play-toggle');

  let playing = true;
  let lastTs = performance.now();

  const updateLabel = (tVal) => {
    const st = getStageStateAtTime(tVal);
    const sTxt = st.wiping ? `W${st.fromStage}→${st.toStage}` : `S${String(st.activeStage).padStart(2, '0')}`;
    label.textContent = `${tVal.toFixed(1).padStart(4, '0')}s / ${sTxt}`;
    slider.value = String(tVal);
  };

  toggleBtn.addEventListener('click', () => {
    playing = !playing;
    toggleBtn.textContent = playing ? 'Pause' : 'Play';
    lastTs = performance.now();
  });

  slider.addEventListener('input', () => {
    currentTime = Number(slider.value);
    renderFrameAt(currentTime);
    updateLabel(currentTime);
  });

  function tick(now) {
    if (playing) {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      currentTime = (currentTime + dt) % DURATION;
      renderFrameAt(currentTime);
      updateLabel(currentTime);
    }
    lastTs = now;
    requestAnimationFrame(tick);
  }
  updateLabel(currentTime);
  requestAnimationFrame(tick);
}
