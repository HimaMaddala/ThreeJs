import * as THREE from 'three';

export const DURATION = 36.0;

// Shared world-space anchor constants so terrain, cabin, bridge, water, and camera
// stay tightly locked across all 12 stages.
export const ANCHORS = {
  waterLevel: 0.0,
  cabinPos: new THREE.Vector3(-3.3, 0.0, -1.2),
  cabinRotY: 0.58, // ~33 deg toward pool/bridge/camera
  deckY: 2.45,
  bridgeStart: new THREE.Vector3(-2.6, 0.96, 6.7),
  bridgeMid: new THREE.Vector3(1.0, 2.05, 5.55),
  bridgeEnd: new THREE.Vector3(4.8, 1.04, 4.1),
  waterfalls: [
    { id: 'left', x: -4.55, zTop: -12.3, zBot: -11.15, yTop: 9.3, width: 1.15 },
    { id: 'center', x: 0.0, zTop: -13.6, zBot: -12.15, yTop: 10.4, width: 3.05 },
    { id: 'right', x: 4.65, zTop: -12.0, zBot: -10.85, yTop: 9.1, width: 1.75 },
  ],
};

// Stream centerline helper shared by terrain, foliage, water, and props.
export function streamCenterX(z) {
  if (z < 0.0) {
    return 0.1 + Math.sin(z * 0.25) * 0.35;
  }
  return 0.65 + Math.sin(z * 0.24) * 0.95 + Math.min(z, 12.0) * 0.08;
}

export function streamHalfWidth(z) {
  if (z < -1.5) {
    // Wide plunge pool basin under the 3 waterfalls
    const u = (z + 7.2) / 6.2; // roughly -1 to +1
    const basin = Math.sqrt(Math.max(0.08, 1.0 - Math.min(1.0, u * u) * 0.72));
    return 7.1 * basin;
  }
  // Smooth neck from plunge pool into river flowing under footbridge
  const blend = Math.max(0, Math.min(1, (z + 1.5) / 4.2));
  const s = blend * blend * (3 - 2 * blend);
  return 5.4 * (1 - s) + 2.05 * s;
}

// Keyframes mapped explicitly across 0.0s - 46.0s.
// Helper converts cabin-local offset into world space so porch/stairs shots stay exact.
function cabinWorld(lx, ly, lz) {
  const c = Math.cos(ANCHORS.cabinRotY);
  const s = Math.sin(ANCHORS.cabinRotY);
  return new THREE.Vector3(
    ANCHORS.cabinPos.x + lx * c + lz * s,
    ANCHORS.cabinPos.y + ly,
    ANCHORS.cabinPos.z - lx * s + lz * c
  );
}

const KEYFRAMES = [
  // 0.0–5.5s (Baseline): High wide establishing shot pushing slowly forward over bridge
  { t: 0.0, pos: new THREE.Vector3(1.5, 9.2, 24.4), look: new THREE.Vector3(-0.1, 3.85, -4.5) },
  { t: 2.0, pos: new THREE.Vector3(1.3, 8.75, 23.0), look: new THREE.Vector3(-0.1, 3.88, -4.6) },
  { t: 5.5, pos: new THREE.Vector3(1.1, 7.2, 16.8), look: new THREE.Vector3(-0.2, 4.3, -6.2) },

  // 5.5–8.5s (Step 01): Push tight onto cliff rock wall, panning slightly right past center waterfall
  { t: 7.0, pos: new THREE.Vector3(0.4, 5.8, 3.2), look: new THREE.Vector3(1.15, 5.2, -13.0) },
  { t: 7.85, pos: new THREE.Vector3(0.85, 6.0, 3.3), look: new THREE.Vector3(1.45, 5.45, -13.0) },
  { t: 8.5, pos: new THREE.Vector3(1.1, 8.9, 10.6), look: new THREE.Vector3(-0.3, 10.9, -14.2) },

  // 8.5–11.6s (Step 02): Pan left & tilt slightly down along forested hillside toward splitting tree trunks
  { t: 9.2, pos: new THREE.Vector3(1.3, 9.2, 10.4), look: new THREE.Vector3(-2.3, 10.4, -13.8) },
  { t: 10.5, pos: new THREE.Vector3(1.8, 9.6, 10.2), look: new THREE.Vector3(-7.4, 8.4, -10.8) },
  { t: 11.6, pos: new THREE.Vector3(0.8, 4.6, 8.2), look: new THREE.Vector3(-5.2, 2.7, -1.5) },

  // 11.6–15.2s (Step 03): Glide low through undergrowth/ferns, curving left toward cabin corner
  { t: 13.6, pos: new THREE.Vector3(-0.2, 2.15, 5.8), look: new THREE.Vector3(-4.0, 2.1, 0.2) },
  { t: 15.2, pos: cabinWorld(3.9, 3.15, 4.3), look: cabinWorld(0.6, 2.95, 1.45) },

  // 15.2–19.0s (Step 04): Track right-to-left along cabin porch toward front stairs (terracotta pot visible)
  { t: 17.2, pos: cabinWorld(2.65, 3.32, 5.25), look: cabinWorld(0.45, 2.78, 1.55) },
  { t: 19.0, pos: cabinWorld(0.7, 3.1, 4.8), look: cabinWorld(-0.45, 2.55, 1.75) },

  // 19.0–22.0s (Step 05): Tight framing on front steps & left porch railing, slow drift right
  { t: 20.5, pos: cabinWorld(-1.12, 3.35, 5.45), look: cabinWorld(-0.08, 2.48, 1.52) },
  { t: 22.0, pos: cabinWorld(0.42, 3.15, 5.35), look: cabinWorld(0.18, 2.45, 1.55) },

  // 22.0–25.9s (Step 06): Track past porch posts & beams, glide over ferns, pivot back toward pool
  { t: 23.9, pos: cabinWorld(3.15, 2.38, 5.25), look: new THREE.Vector3(-1.85, 2.15, -3.2) },
  { t: 25.9, pos: new THREE.Vector3(1.1, 3.1, 3.2), look: new THREE.Vector3(0.0, 1.8, -11.5) },

  // 25.9–29.2s (Step 07): Center and glide gently toward middle waterfall and glassy mirror pool
  { t: 27.6, pos: new THREE.Vector3(0.55, 2.75, -0.2), look: new THREE.Vector3(0.0, 1.05, -12.3) },
  { t: 29.2, pos: new THREE.Vector3(0.2, 2.65, -2.0), look: new THREE.Vector3(0.0, 1.65, -12.8) },

  // 29.2–31.8s (Step 08): Hold centered on rushing middle waterfall & rippled reflective pool
  { t: 30.8, pos: new THREE.Vector3(0.05, 2.8, -1.25), look: new THREE.Vector3(0.0, 2.25, -13.0) },
  { t: 31.8, pos: new THREE.Vector3(0.0, 3.15, 0.25), look: new THREE.Vector3(0.0, 2.55, -12.6) },

  // 31.8–36.0s (Final Hero Pull-Back): Smooth rise & pull-back mirroring opening layout (all 8 upgrades live)
  { t: 33.4, pos: new THREE.Vector3(0.6, 5.9, 10.6), look: new THREE.Vector3(-0.05, 3.55, -8.5) },
  { t: 35.0, pos: new THREE.Vector3(1.22, 8.25, 20.8), look: new THREE.Vector3(-0.1, 3.82, -4.9) },
  { t: 36.0, pos: new THREE.Vector3(1.45, 8.95, 23.6), look: new THREE.Vector3(-0.1, 3.88, -4.5) },
];

// Parameterize CatmullRomCurve3 by normalized keyframe time using binary lookup on t.
const posCurve = new THREE.CatmullRomCurve3(
  KEYFRAMES.map((k) => k.pos.clone()),
  false,
  'centripetal',
  0.5
);
const lookCurve = new THREE.CatmullRomCurve3(
  KEYFRAMES.map((k) => k.look.clone()),
  false,
  'centripetal',
  0.5
);

function timeToSplineU(t) {
  const clamped = Math.max(0, Math.min(DURATION, t));
  const n = KEYFRAMES.length - 1;
  if (clamped <= KEYFRAMES[0].t) return 0;
  if (clamped >= KEYFRAMES[n].t) return 1;

  for (let i = 0; i < n; i++) {
    const k0 = KEYFRAMES[i];
    const k1 = KEYFRAMES[i + 1];
    if (clamped >= k0.t && clamped <= k1.t) {
      const local = (clamped - k0.t) / (k1.t - k0.t);
      // Slight ease blending keeps transitions silky without stalling
      const smooth = local * 0.65 + local * local * (3 - 2 * local) * 0.35;
      return (i + smooth) / n;
    }
  }
  return 1;
}

const _pos = new THREE.Vector3();
const _look = new THREE.Vector3();

export function applyCameraAtTime(camera, t) {
  const u = timeToSplineU(t);
  posCurve.getPoint(u, _pos);
  lookCurve.getPoint(u, _look);
  camera.position.copy(_pos);
  camera.lookAt(_look);
  camera.updateMatrixWorld();
}

export function createMainCamera(width, height) {
  const camera = new THREE.PerspectiveCamera(52, width / height, 0.15, 160);
  applyCameraAtTime(camera, 2.0);
  return camera;
}
