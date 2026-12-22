import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createPRNG, range, fbm2D, fbm3D, ridgedFbm3D, clamp } from '../prng.js';
import { ANCHORS, streamCenterX, streamHalfWidth } from '../camera.js';
import { getGroundHeight } from './terrain.js';

// Stage 00 Baseline: stacked cone trees + pyramidal ground bushes.
// Stage 02 Upgrade: procedural recursive fractal branching trees (2–3 levels) with smooth untextured
// brown trunks/limbs and layered olive/bright-green canopy clusters (InstancedMesh, 4 variations).
// Reserved containers for Stage 03 ferns/vines and Stage 11 parallax branch.

const _up = new THREE.Vector3(0, 1, 0);

function buildBranchSegmentGeo(p0, p1, r0, r1, sides, curveOffset) {
  const dir = new THREE.Vector3().subVectors(p1, p0);
  const len = dir.length();
  const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5).add(curveOffset);

  // Build 2-ring curved lofted cylinder along p0 -> mid -> p1 so trunks/limbs feel organic
  const rings = 3;
  const positions = [];
  const uvs = [];
  const indices = [];

  const q0 = new THREE.Quaternion().setFromUnitVectors(_up, dir.clone().normalize());
  const samples = [p0, mid, p1];
  const radii = [r0, (r0 + r1) * 0.52, r1];

  for (let r = 0; r < rings; r++) {
    const center = samples[r];
    const rad = radii[r];
    const v = r / (rings - 1);
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const local = new THREE.Vector3(Math.cos(a) * rad, 0, Math.sin(a) * rad).applyQuaternion(q0);
      positions.push(center.x + local.x, center.y + local.y, center.z + local.z);
      uvs.push(s / sides, v);
    }
  }

  const stride = sides + 1;
  for (let r = 0; r < rings - 1; r++) {
    for (let s = 0; s < sides; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function buildCanopyClusterGeo(center, rx, ry, rz, yaw, brightnessBias, seed) {
  // Low-poly irregular flattened leaf-pad silhouette (olive + bright green layered canopy)
  const g = new THREE.IcosahedronGeometry(1.0, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const vx = p.getX(i);
    const vy = p.getY(i);
    const vz = p.getZ(i);
    const n = fbm3D(vx * 1.4 + seed * 0.1, vy * 1.4, vz * 1.4 - seed * 0.07, 2, 2.0, 0.5, seed);
    const jitter = 0.72 + n * 0.56;
    // Gently flatten underside so layered jungle pads sit naturally on branch tips
    const ySquash = vy < 0 ? 0.58 : 1.05;
    p.setXYZ(i, vx * rx * jitter, vy * ry * jitter * ySquash, vz * rz * jitter);
  }
  g.rotateY(yaw);
  g.translate(center.x, center.y, center.z);
  g.computeVertexNormals();

  // Vertex color gradient: deep shaded forest green underneath -> olive mid -> bright lime tops
  const vn = g.attributes.normal;
  const cols = new Float32Array(p.count * 3);
  const colDeep = new THREE.Color('#2c5823');
  const colOlive = new THREE.Color('#537e30');
  const colBright = new THREE.Color('#80b541');
  const tmp = new THREE.Color();

  for (let i = 0; i < p.count; i++) {
    const up = clamp(vn.getY(i) * 0.5 + 0.5, 0, 1);
    const hBias = clamp((p.getY(i) - (center.y - ry * 0.7)) / (ry * 1.55), 0, 1);
    const sunMix = clamp(up * 0.62 + hBias * 0.38 + brightnessBias, 0, 1);
    if (sunMix < 0.52) {
      tmp.copy(colDeep).lerp(colOlive, sunMix / 0.52);
    } else {
      tmp.copy(colOlive).lerp(colBright, (sunMix - 0.52) / 0.48);
    }
    cols[i * 3] = tmp.r;
    cols[i * 3 + 1] = tmp.g;
    cols[i * 3 + 2] = tmp.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return g;
}

function generateFractalTreeVariant(seed) {
  const rand = createPRNG(seed);
  const woodParts = [];
  const leafParts = [];
  const branchTips = [];
  let puffSeed = seed + 300;

  // Trunk root embedded slightly below ground so hillsides never reveal floating bases
  const trunkH = range(rand, 2.55, 3.15);
  const leanX = range(rand, -0.22, 0.22);
  const leanZ = range(rand, -0.22, 0.22);
  const rootPos = new THREE.Vector3(0, -0.35, 0);
  const trunkTop = new THREE.Vector3(leanX, trunkH, leanZ);
  const trunkCurve = new THREE.Vector3(range(rand, -0.14, 0.14), 0, range(rand, -0.14, 0.14));

  // Subtle flared root collar
  woodParts.push(buildBranchSegmentGeo(rootPos, new THREE.Vector3(leanX * 0.22, 0.55, leanZ * 0.22), 0.31, 0.22, 7, new THREE.Vector3()));
  // Main tapered trunk
  woodParts.push(buildBranchSegmentGeo(new THREE.Vector3(leanX * 0.2, 0.42, leanZ * 0.2), trunkTop, 0.225, 0.135, 7, trunkCurve));

  function growBranch(start, dir, length, rStart, depth) {
    const end = start.clone().addScaledVector(dir, length);
    const bend = new THREE.Vector3(
      range(rand, -0.12, 0.12) * length,
      range(rand, 0.04, 0.18) * length,
      range(rand, -0.12, 0.12) * length
    );
    const rEnd = rStart * (depth === 1 ? 0.62 : 0.56);
    const sides = depth === 1 ? 6 : depth === 2 ? 5 : 4;
    woodParts.push(buildBranchSegmentGeo(start, end, rStart, rEnd, sides, bend));

    if (depth >= 3 || (depth === 2 && rand() < 0.32)) {
      // Branch tip -> irregular layered olive/bright-green canopy clusters (Stage 02)
      // + saved tip anchor for Stage 03 alpha-masked leaf sprig cards
      const mainRx = range(rand, 0.72, 1.12);
      const mainRy = range(rand, 0.38, 0.58);
      const mainRz = range(rand, 0.68, 1.08);
      const crownBright = clamp((end.y - 3.6) * 0.08 + range(rand, -0.06, 0.16), -0.12, 0.28);
      const mainCenter = end.clone().add(new THREE.Vector3(0, mainRy * 0.22, 0));
      leafParts.push(
        buildCanopyClusterGeo(mainCenter, mainRx, mainRy, mainRz, range(rand, 0, Math.PI * 2), crownBright, puffSeed++)
      );
      branchTips.push({ pos: mainCenter.clone(), rx: mainRx, ry: mainRy, rz: mainRz, bright: crownBright });

      // Offset side sub-pad for lush layered umbrella silhouette
      const subOff = new THREE.Vector3(range(rand, -0.58, 0.58), range(rand, 0.12, 0.42), range(rand, -0.58, 0.58));
      const subCenter = end.clone().add(subOff);
      const subRx = mainRx * range(rand, 0.58, 0.78);
      const subRy = mainRy * range(rand, 0.68, 0.88);
      const subRz = mainRz * range(rand, 0.58, 0.78);
      leafParts.push(
        buildCanopyClusterGeo(subCenter, subRx, subRy, subRz, range(rand, 0, Math.PI * 2), crownBright + 0.08, puffSeed++)
      );
      branchTips.push({ pos: subCenter.clone(), rx: subRx, ry: subRy, rz: subRz, bright: crownBright + 0.08 });
      return;
    }

    // Spawn 2–3 recursive child limbs
    const childCount = depth === 1 ? (rand() < 0.55 ? 3 : 2) : 2;
    const baseAz = range(rand, 0, Math.PI * 2);
    for (let c = 0; c < childCount; c++) {
      const az = baseAz + (c / childCount) * Math.PI * 2 + range(rand, -0.45, 0.45);
      const spread = depth === 1 ? range(rand, 0.42, 0.78) : range(rand, 0.48, 0.86);
      const horiz = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
      const childDir = dir
        .clone()
        .multiplyScalar(1.0 - spread * 0.52)
        .addScaledVector(horiz, spread)
        .add(new THREE.Vector3(0, depth === 1 ? 0.34 : 0.24, 0))
        .normalize();

      const spawnFrac = c === 0 ? 1.0 : range(rand, 0.68, 0.96);
      const childStart = start.clone().lerp(end, spawnFrac);
      const childLen = length * range(rand, 0.64, 0.78);
      growBranch(childStart, childDir, childLen, rEnd * 0.95, depth + 1);
    }
  }

  // Level 1: 4 primary limbs radiating from upper trunk (3–4 angled limbs + 1 tall central fork)
  const primaryCount = rand() < 0.5 ? 4 : 3;
  const azStart = range(rand, 0, Math.PI * 2);
  for (let i = 0; i < primaryCount; i++) {
    const az = azStart + (i / primaryCount) * Math.PI * 2 + range(rand, -0.32, 0.32);
    const tilt = range(rand, 0.46, 0.78);
    const pDir = new THREE.Vector3(Math.cos(az) * Math.sin(tilt), Math.cos(tilt), Math.sin(az) * Math.sin(tilt)).normalize();
    const attach = rootPos.clone().lerp(trunkTop, range(rand, 0.70, 0.98));
    growBranch(attach, pDir, range(rand, 1.55, 2.08), 0.125, 1);
  }
  // Central leader limb reaching crown apex
  const leaderDir = new THREE.Vector3(range(rand, -0.22, 0.22), 0.97, range(rand, -0.22, 0.22)).normalize();
  growBranch(trunkTop.clone().add(new THREE.Vector3(0, -0.1, 0)), leaderDir, range(rand, 1.55, 2.15), 0.132, 1);

  const woodGeo = mergeGeometries(woodParts, false);
  const foliageGeo = mergeGeometries(leafParts, false);
  woodParts.forEach((g) => g.dispose());
  leafParts.forEach((g) => g.dispose());
  return { woodGeo, foliageGeo, branchTips };
}

// ================= STAGE 03: PROCEDURAL ALPHA-MASKED CUTOUT TEXTURES =================

function createBarkMaps() {
  const w = 512;
  const h = 512;
  const colC = document.createElement('canvas');
  const bmpC = document.createElement('canvas');
  const rghC = document.createElement('canvas');
  colC.width = bmpC.width = rghC.width = w;
  colC.height = bmpC.height = rghC.height = h;
  const ctx = colC.getContext('2d');
  const btx = bmpC.getContext('2d');
  const rtx = rghC.getContext('2d');
  const ic = ctx.createImageData(w, h);
  const ib = btx.createImageData(w, h);
  const ir = rtx.createImageData(w, h);

  // Extract true sRGB channels so Uint8 canvas bytes are NOT double-gamma-darkened!
  const toSRGB = (hex) => {
    const out = { r: 0, g: 0, b: 0 };
    new THREE.Color(hex).getRGB(out, THREE.SRGBColorSpace);
    return out;
  };
  const cFurrow = toSRGB('#3c2618');
  const cMid = toSRGB('#744f32');
  const cRidge = toSRGB('#967150');
  const cMoss = toSRGB('#56703a');

  for (let y = 0; y < h; y++) {
    const vy = Math.cos((y / h) * Math.PI * 2) * 1.45;
    const vz = Math.sin((y / h) * Math.PI * 2) * 1.45;
    for (let x = 0; x < w; x++) {
      // Seamless cylindrical wrapping around trunk circumference (U) & along branch (V)
      const ua = (x / w) * Math.PI * 2;
      const ux = Math.cos(ua) * 3.8;
      const uz = Math.sin(ua) * 3.8;

      const warp = (fbm3D(ux * 0.7, vy * 1.2, uz * 0.7 + vz * 0.4, 3, 2.0, 0.5, 5501) - 0.5) * 1.3;
      const groove = ridgedFbm3D(ux * 1.65 + warp, vy * 0.55, uz * 1.65 + vz * 0.55, 4, 5521);
      const plate = fbm2D((x / w) * 16 + warp, (y / h) * 6, 3, 2.0, 0.5, 5563);
      // Deep vertical fissures (low values) & rough bark plates (high values)
      const hVal = clamp((1.0 - groove) * 0.72 + plate * 0.42 - 0.14, 0, 1);

      let rr, gg, bb;
      if (hVal < 0.45) {
        const t = hVal / 0.45;
        rr = cFurrow.r + (cMid.r - cFurrow.r) * t;
        gg = cFurrow.g + (cMid.g - cFurrow.g) * t;
        bb = cFurrow.b + (cMid.b - cFurrow.b) * t;
      } else {
        const t = (hVal - 0.45) / 0.55;
        rr = cMid.r + (cRidge.r - cMid.r) * t;
        gg = cMid.g + (cRidge.g - cMid.g) * t;
        bb = cMid.b + (cRidge.b - cMid.b) * t;
      }

      // Subtle patchy jungle lichen/moss clinging to bark ridges
      const mossN = fbm3D(ux * 0.55 + 2.0, vy * 0.85, uz * 0.55 + vz * 0.85, 3, 2.0, 0.5, 5617);
      if (mossN > 0.62) {
        const mm = clamp((mossN - 0.62) * 3.0, 0, 0.48);
        rr = rr * (1 - mm) + cMoss.r * mm;
        gg = gg * (1 - mm) + cMoss.g * mm;
        bb = bb * (1 - mm) + cMoss.b * mm;
      }

      const idx = (y * w + x) * 4;
      ic.data[idx] = Math.round(clamp(rr, 0, 1) * 255);
      ic.data[idx + 1] = Math.round(clamp(gg, 0, 1) * 255);
      ic.data[idx + 2] = Math.round(clamp(bb, 0, 1) * 255);
      ic.data[idx + 3] = 255;

      const bByte = Math.round(hVal * 255);
      ib.data[idx] = ib.data[idx + 1] = ib.data[idx + 2] = bByte;
      ib.data[idx + 3] = 255;

      const rByte = Math.round(clamp(0.96 - hVal * 0.14, 0.78, 0.98) * 255);
      ir.data[idx] = ir.data[idx + 1] = ir.data[idx + 2] = rByte;
      ir.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(ic, 0, 0);
  btx.putImageData(ib, 0, 0);
  rtx.putImageData(ir, 0, 0);

  const setup = (canvas, isColor) => {
    const tex = new THREE.CanvasTexture(canvas);
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1.0, 2.0);
    tex.anisotropy = 2;
    return tex;
  };
  return {
    map: setup(colC, true),
    bumpMap: setup(bmpC, false),
    roughnessMap: setup(rghC, false),
  };
}

function setupCutoutTexture(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false; // Crisp binary edges with zero dark mip-bleed halo!
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function createFernFrondTexture() {
  const rand = createPRNG(3103);
  const w = 256;
  const h = 512;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  // Central rachis stem tapering bottom -> tip
  ctx.strokeStyle = '#3a5f22';
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(w * 0.5, h * 0.99);
  ctx.quadraticCurveTo(w * 0.5 + 3, h * 0.5, w * 0.5, h * 0.04);
  ctx.stroke();

  // 17 pairs of serrated lance-shaped fern pinnae leaflets
  const pairs = 17;
  for (let i = 0; i < pairs; i++) {
    const t = i / (pairs - 1); // 0 bottom -> 1 tip
    const yBase = h * (0.91 - t * 0.85);
    const spanEnv = Math.sin(Math.pow(t, 0.72) * Math.PI * 0.94 + 0.14);
    const leafLen = 28 + spanEnv * 92 + range(rand, -4, 4);
    const leafW = 10 + spanEnv * 11;

    for (const side of [-1, 1]) {
      const ang = side * (1.28 - t * 0.42 + range(rand, -0.05, 0.05));
      const tipX = w * 0.5 + Math.sin(ang) * leafLen;
      const tipY = yBase - Math.cos(Math.abs(ang)) * leafLen * 0.92;
      const midX = (w * 0.5 + tipX) * 0.5;
      const midY = (yBase + tipY) * 0.5;
      const perpX = -Math.cos(ang) * side * leafW * 0.52;
      const perpY = -Math.sin(Math.abs(ang)) * leafW * 0.35;

      const grad = ctx.createLinearGradient(w * 0.5, yBase, tipX, tipY);
      grad.addColorStop(0, i < 5 ? '#2f5920' : '#3c7126');
      grad.addColorStop(0.55, t > 0.6 ? '#6ca334' : '#538a2d');
      grad.addColorStop(1, '#84bc42');

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(w * 0.5, yBase + 3);
      ctx.quadraticCurveTo(midX + perpX, midY - leafW * 0.62 + perpY, tipX, tipY);
      ctx.quadraticCurveTo(midX - perpX * 0.45, midY + leafW * 0.58 - perpY, w * 0.5, yBase - 4);
      ctx.closePath();
      ctx.fill();

      // Subtle mid-vein highlight
      ctx.strokeStyle = 'rgba(162, 206, 86, 0.55)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(w * 0.5, yBase);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();
    }
  }
  return setupCutoutTexture(c);
}

function createFanPalmTexture() {
  const rand = createPRNG(3217);
  const w = 256;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  const ox = w * 0.5;
  const oy = h * 0.88;

  // Stem petiole
  ctx.strokeStyle = '#3a5c22';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(ox, h);
  ctx.lineTo(ox, oy);
  ctx.stroke();

  // 13 radiating palm blade fingers spanning ~210°
  const fingers = 13;
  for (let i = 0; i < fingers; i++) {
    const f = i / (fingers - 1) - 0.5; // -0.5..+0.5
    const ang = f * 3.15 + range(rand, -0.04, 0.04);
    const len = 104 + (1.0 - Math.abs(f) * 1.45) * 96 + range(rand, -8, 8);
    const tx = ox + Math.sin(ang) * len;
    const ty = oy - Math.cos(ang) * len;
    const spread = 0.145;

    const lx = ox + Math.sin(ang - spread) * (len * 0.62);
    const ly = oy - Math.cos(ang - spread) * (len * 0.62);
    const rx = ox + Math.sin(ang + spread) * (len * 0.62);
    const ry = oy - Math.cos(ang + spread) * (len * 0.62);

    const grad = ctx.createLinearGradient(ox, oy, tx, ty);
    grad.addColorStop(0, '#2c531e');
    grad.addColorStop(0.5, i % 2 === 0 ? '#4d822a' : '#588f2f');
    grad.addColorStop(1, '#7eb43d');
    ctx.fillStyle = grad;

    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.quadraticCurveTo(lx, ly, tx, ty);
    ctx.quadraticCurveTo(rx, ry, ox, oy);
    ctx.closePath();
    ctx.fill();
  }
  return setupCutoutTexture(c);
}

function createLeafSprigTexture() {
  const rand = createPRNG(3329);
  const w = 256;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  // Subtle branching twig backbone inside card
  const cx = w * 0.5;
  const cy = h * 0.54;
  ctx.strokeStyle = '#3f4925';
  ctx.lineWidth = 4;
  for (let i = 0; i < 4; i++) {
    const ang = -Math.PI * 0.5 + (i - 1.5) * 0.72 + range(rand, -0.15, 0.15);
    ctx.beginPath();
    ctx.moveTo(cx, cy + 52);
    ctx.lineTo(cx + Math.cos(ang) * 78, cy + Math.sin(ang) * 78);
    ctx.stroke();
  }

  // ~34 crisp pointed oval tropical leaves overlapping naturally with airy sky gaps
  const palette = ['#2d5a22', '#3d7029', '#4f8630', '#639b36', '#76ae3d', '#86bd47'];
  for (let i = 0; i < 34; i++) {
    const ang = range(rand, 0, Math.PI * 2);
    const rad = Math.sqrt(rand()) * 86;
    const lx = cx + Math.cos(ang) * rad;
    const ly = cy + Math.sin(ang) * rad * 0.92;
    const leafLen = range(rand, 32, 54);
    const leafW = leafLen * range(rand, 0.42, 0.56);
    const rot = ang + range(rand, -0.75, 0.75);

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(rot);
    // Bias brighter leaves toward upper half of cluster
    const pIdx = Math.min(
      palette.length - 1,
      Math.max(0, Math.floor((1.0 - ly / h) * 4.5 + range(rand, -0.8, 1.8)))
    );
    ctx.fillStyle = palette[pIdx];
    ctx.beginPath();
    ctx.moveTo(-leafLen * 0.45, 0);
    ctx.quadraticCurveTo(0, -leafW, leafLen * 0.55, 0);
    ctx.quadraticCurveTo(0, leafW, -leafLen * 0.45, 0);
    ctx.closePath();
    ctx.fill();

    // Crisp subtle central vein
    ctx.strokeStyle = 'rgba(175, 218, 96, 0.35)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(-leafLen * 0.36, 0);
    ctx.lineTo(leafLen * 0.45, 0);
    ctx.stroke();
    ctx.restore();
  }
  return setupCutoutTexture(c);
}

function createHangingVineTexture() {
  const rand = createPRNG(3449);
  const w = 256;
  const h = 512;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  const strands = [
    { x0: w * 0.24, len: h * 0.90, amp: 14, freq: 3.1 },
    { x0: w * 0.52, len: h * 0.98, amp: 18, freq: 2.5 },
    { x0: w * 0.78, len: h * 0.76, amp: 12, freq: 3.6 },
  ];
  const greens = ['#2e5b22', '#3f7329', '#558b32', '#6ea43a'];

  for (const s of strands) {
    ctx.strokeStyle = '#364d21';
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    for (let y = 0; y <= s.len; y += 8) {
      const t = y / h;
      const sx = s.x0 + Math.sin(t * Math.PI * 2 * s.freq) * s.amp;
      if (y === 0) ctx.moveTo(sx, y);
      else ctx.lineTo(sx, y);
    }
    ctx.stroke();

    // Alternating heart/lance ivy leaves tapering gently downward
    const leafCount = Math.floor(s.len / 20);
    for (let i = 0; i < leafCount; i++) {
      const y = i * 20 + range(rand, 4, 14);
      const t = y / h;
      const sx = s.x0 + Math.sin(t * Math.PI * 2 * s.freq) * s.amp;
      const side = i % 2 === 0 ? -1 : 1;
      const sz = (1.0 - t * 0.45) * range(rand, 22, 34);

      ctx.save();
      ctx.translate(sx, y);
      ctx.rotate(side * range(rand, 0.55, 1.15) + Math.PI * 0.5);
      ctx.fillStyle = greens[Math.floor(rand() * greens.length)];
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(sz * 0.45, -sz * 0.52, sz, 0);
      ctx.quadraticCurveTo(sz * 0.45, sz * 0.52, 0, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
  return setupCutoutTexture(c);
}

function createGroundTuftTexture() {
  const rand = createPRNG(3557);
  const w = 256;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  const greens = ['#2f5d22', '#41772b', '#569034', '#6fa73d', '#82ba45'];
  // 16 broad arched broadleaf grass/jungle shoots fanning upward from soil
  for (let i = 0; i < 16; i++) {
    const bx = w * 0.5 + range(rand, -48, 48);
    const lean = (bx - w * 0.5) * 1.45 + range(rand, -42, 42);
    const topY = range(rand, 24, 128);
    const bw = range(rand, 14, 26);

    ctx.fillStyle = greens[Math.floor(rand() * greens.length)];
    ctx.beginPath();
    ctx.moveTo(bx - bw * 0.45, h);
    ctx.quadraticCurveTo(bx + lean * 0.4 - bw * 0.5, (h + topY) * 0.52, bx + lean, topY);
    ctx.quadraticCurveTo(bx + lean * 0.4 + bw * 0.5, (h + topY) * 0.52, bx + bw * 0.45, h);
    ctx.closePath();
    ctx.fill();
  }
  return setupCutoutTexture(c);
}

function createCurvedFrondGeo(width, length, archDrop, vFold = 0.05) {
  const g = new THREE.PlaneGeometry(width, length, 2, 6);
  // Shift base to origin (y: 0 -> length)
  g.translate(0, length * 0.5, 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const t = y / length;
    // Arch gracefully outward along +Z and droop toward tip
    const zOut = t * length * 0.78;
    const yArch = Math.sin(t * Math.PI * 0.72) * length * 0.48 - t * t * archDrop;
    const trough = Math.abs(x) / (width * 0.5) * vFold;
    p.setXYZ(i, x, yArch + trough, zOut);
  }
  g.computeVertexNormals();
  return g;
}

function buildFernRosetteGeo(frondCount, scale, seed) {
  const rand = createPRNG(seed);
  const parts = [];
  for (let i = 0; i < frondCount; i++) {
    const ang = (i / frondCount) * Math.PI * 2 + range(rand, -0.22, 0.22);
    const len = scale * range(rand, 0.78, 1.18);
    const wid = len * range(rand, 0.36, 0.46);
    const drop = len * range(rand, 0.16, 0.34);
    const fg = createCurvedFrondGeo(wid, len, drop, 0.04 * scale);
    // Elevate inner fronds slightly steeper for lush 3D volume
    fg.rotateX(i % 2 === 0 ? range(rand, -0.32, -0.1) : range(rand, -0.05, 0.18));
    fg.rotateY(ang);
    parts.push(fg);
  }
  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return merged;
}

function buildFanPalmClusterGeo(frondCount, scale, seed) {
  const rand = createPRNG(seed);
  const parts = [];
  for (let i = 0; i < frondCount; i++) {
    const ang = (i / frondCount) * Math.PI * 2 + range(rand, -0.25, 0.25);
    const len = scale * range(rand, 0.95, 1.35);
    const fg = new THREE.PlaneGeometry(len * 0.92, len * 0.92, 2, 3);
    fg.translate(0, len * 0.46, 0);
    const fp = fg.attributes.position;
    for (let k = 0; k < fp.count; k++) {
      const x = fp.getX(k);
      const y = fp.getY(k);
      const t = y / (len * 0.92);
      fp.setXYZ(k, x, t * len * 0.72 - t * t * len * 0.16, t * len * 0.64 + Math.abs(x) * 0.09);
    }
    fg.computeVertexNormals();
    fg.rotateX(range(rand, -0.45, -0.06));
    fg.rotateY(ang);
    parts.push(fg);
  }
  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return merged;
}

function buildAlphaCanopyCardsGeo(branchTips, seed) {
  const rand = createPRNG(seed);
  const parts = [];
  const colDeep = new THREE.Color('#406636');
  const colMid = new THREE.Color('#7a9e5d');
  const colSun = new THREE.Color('#bcd989');
  const tmpC = new THREE.Color();

  for (const tip of branchTips) {
    // 9 overlapping gently dished leaf-sprig cards per tip -> crisp cut-out leaf crown silhouette
    const cardsPerTip = 9;
    for (let i = 0; i < cardsPerTip; i++) {
      const sz = Math.max(tip.rx, tip.rz) * range(rand, 1.15, 1.75);
      const cg = new THREE.PlaneGeometry(sz, sz, 2, 2);
      const cp = cg.attributes.position;
      for (let k = 0; k < cp.count; k++) {
        const px = cp.getX(k);
        const py = cp.getY(k);
        const d2 = (px * px + py * py) / (sz * sz + 0.001);
        cp.setZ(k, -d2 * sz * 0.42); // shallow convex dish so silhouette never goes razor-flat
      }
      cg.rotateX(range(rand, -Math.PI * 0.48, Math.PI * 0.25));
      cg.rotateY(range(rand, 0, Math.PI * 2));
      cg.rotateZ(range(rand, -0.4, 0.4));

      const off = new THREE.Vector3(
        range(rand, -tip.rx * 0.58, tip.rx * 0.58),
        range(rand, -tip.ry * 0.45, tip.ry * 0.72),
        range(rand, -tip.rz * 0.58, tip.rz * 0.58)
      );
      cg.translate(tip.pos.x + off.x, tip.pos.y + off.y, tip.pos.z + off.z);
      cg.computeVertexNormals();

      // Subtle tint gradient keeping texture's own multi-green palette rich & luminous
      const sunFactor = clamp(0.45 + (off.y / (tip.ry + 0.1)) * 0.45 + tip.bright, 0, 1);
      tmpC.copy(colDeep).lerp(colMid, clamp(sunFactor * 1.4, 0, 1)).lerp(colSun, clamp((sunFactor - 0.55) * 1.6, 0, 0.75));
      const cols = new Float32Array(cp.count * 3);
      for (let k = 0; k < cp.count; k++) {
        cols[k * 3] = tmpC.r;
        cols[k * 3 + 1] = tmpC.g;
        cols[k * 3 + 2] = tmpC.b;
      }
      cg.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      parts.push(cg);
    }
  }
  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return merged;
}

export function buildFoliage(scene) {
  const rand = createPRNG(4207);
  const root = new THREE.Group();
  root.name = 'foliage-group';

  // --- Shared tree anchor list (exact coordinates reused in Stage 02 fractal trees!) ---
  const treeAnchors = [];

  function isTreeBlocked(x, z) {
    // Keep stream & plunge pool clear
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z);
    if (z > -13.0 && Math.abs(x - cx) < hw + 1.05) return true;

    // Keep cabin + front stairs footprint & sightline clear
    if (Math.hypot(x - (ANCHORS.cabinPos.x + 0.1), z - (ANCHORS.cabinPos.z + 0.4)) < 3.65) return true;

    // Keep bridge landing & camera establishing corridor completely open
    if (z > 2.2 && z < 26.0 && x > -3.4 && x < 5.2) return true;

    // Keep Step 01-08 camera fly-through path over pool open
    if (z > -12.5 && z < 5.5 && x > -2.2 && x < 3.8) return true;

    // Minimum tree spacing so cones don't collapse into one blob
    for (let i = 0; i < treeAnchors.length; i++) {
      if (Math.hypot(x - treeAnchors[i].x, z - treeAnchors[i].z) < 2.05) return true;
    }
    return false;
  }

  // Hero framing trees (explicitly positioned for balanced 9:16 silhouette)
  const heroTrees = [
    { x: -6.8, z: -2.2, s: 1.18 },
    { x: -8.3, z: -5.4, s: 1.32 },
    { x: -6.6, z: -8.2, s: 1.12 },
    { x: -6.9, z: 2.3, s: 1.05 },
    { x: -5.3, z: 5.5, s: 1.15 },
    { x: 6.4, z: -1.8, s: 1.16 },
    { x: 7.4, z: -5.2, s: 1.24 },
    { x: 6.8, z: 1.9, s: 1.1 },
    { x: 6.9, z: 6.2, s: 1.22 },
    // Cliff-top crown trees framing all 3 waterfalls
    { x: -6.2, z: -14.8, s: 1.22 },
    { x: -3.2, z: -15.6, s: 1.28 },
    { x: -1.1, z: -16.8, s: 1.18 },
    { x: 1.8, z: -16.6, s: 1.22 },
    { x: 3.6, z: -15.3, s: 1.12 },
    { x: 6.4, z: -14.2, s: 1.28 },
  ];

  for (const h of heroTrees) {
    treeAnchors.push({
      x: h.x,
      z: h.z,
      scale: h.s,
      rot: range(rand, 0, Math.PI * 2),
      hueShift: range(rand, -0.06, 0.08),
    });
  }

  // Procedural fill trees on left hillside, right hillside, and upper cliff rim
  for (let attempt = 0; attempt < 550 && treeAnchors.length < 90; attempt++) {
    let x, z;
    const zone = rand();
    if (zone < 0.36) {
      // Left forested hillside
      x = range(rand, -15.5, -5.0);
      z = range(rand, -13.0, 11.5);
    } else if (zone < 0.72) {
      // Right forested hillside
      x = range(rand, 5.2, 15.5);
      z = range(rand, -13.0, 11.5);
    } else {
      // Upper cliff plateau behind the 3 waterfalls
      x = range(rand, -12.5, 12.5);
      z = range(rand, -22.5, -14.2);
    }
    if (isTreeBlocked(x, z)) continue;
    treeAnchors.push({
      x,
      z,
      scale: range(rand, 0.85, 1.42),
      rot: range(rand, 0, Math.PI * 2),
      hueShift: range(rand, -0.08, 0.08),
    });
  }

  // --- Stage 00: Stacked green cone trees (InstancedMesh) ---
  const coneTreesGroup = new THREE.Group();
  coneTreesGroup.name = 'stage00-cone-trees';

  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.24, 2.35, 6);
  const trunkMat = new THREE.MeshStandardMaterial({
    color: '#6b4a30',
    roughness: 0.94,
    metalness: 0.0,
    flatShading: true,
  });
  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeAnchors.length);
  trunkInst.castShadow = true;
  trunkInst.receiveShadow = true;

  // 3 stacked cones per tree -> single InstancedMesh!
  const coneGeo = new THREE.ConeGeometry(1.0, 1.9, 6);
  const coneMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.92,
    metalness: 0.0,
    flatShading: true,
  });
  const coneInst = new THREE.InstancedMesh(coneGeo, coneMat, treeAnchors.length * 3);
  coneInst.castShadow = true;
  coneInst.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const cTmp = new THREE.Color();
  const baseGreens = ['#34632b', '#3f7631', '#4d8739'];

  for (let i = 0; i < treeAnchors.length; i++) {
    const t = treeAnchors[i];
    const gy = getGroundHeight(t.x, t.z);

    // Trunk
    dummy.position.set(t.x, gy + 1.1 * t.scale - 0.15, t.z);
    dummy.rotation.set(0, t.rot, range(rand, -0.04, 0.04));
    dummy.scale.set(t.scale, t.scale, t.scale);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);

    // 3 stacked low-poly cones
    const tiers = [
      { y: 2.35, r: 1.55, h: 1.05 },
      { y: 3.45, r: 1.24, h: 0.98 },
      { y: 4.48, r: 0.88, h: 0.95 },
    ];
    for (let k = 0; k < 3; k++) {
      const tr = tiers[k];
      dummy.position.set(t.x, gy + tr.y * t.scale, t.z);
      dummy.rotation.set(0, t.rot + k * 0.6, 0);
      dummy.scale.set(tr.r * t.scale, tr.h * t.scale, tr.r * t.scale);
      dummy.updateMatrix();
      const idx = i * 3 + k;
      coneInst.setMatrixAt(idx, dummy.matrix);
      cTmp.set(baseGreens[k]);
      cTmp.offsetHSL(t.hueShift * 0.35, 0, t.hueShift * 0.25);
      coneInst.setColorAt(idx, cTmp);
    }
  }
  trunkInst.instanceMatrix.needsUpdate = true;
  coneInst.instanceMatrix.needsUpdate = true;
  if (coneInst.instanceColor) coneInst.instanceColor.needsUpdate = true;

  coneTreesGroup.add(trunkInst, coneInst);
  root.add(coneTreesGroup);

  // --- Stage 00: Pyramidal ground bushes (InstancedMesh) ---
  const bushAnchors = [
    // Foreground framing bushes flanking the footbridge & riverbanks
    { x: -3.7, y: getGroundHeight(-3.7, 7.6), z: 7.6, s: 0.92, rot: 0.4, hue: 0.02 },
    { x: -2.9, y: getGroundHeight(-2.9, 8.9), z: 8.9, s: 1.02, rot: 1.1, hue: -0.02 },
    { x: -4.6, y: getGroundHeight(-4.6, 5.2), z: 5.2, s: 0.85, rot: 0.9, hue: 0.03 },
    { x: 4.5, y: getGroundHeight(4.5, 6.2), z: 6.2, s: 0.95, rot: 0.2, hue: 0.01 },
    { x: 5.1, y: getGroundHeight(5.1, 7.8), z: 7.8, s: 1.05, rot: 1.4, hue: -0.03 },
    { x: 4.2, y: getGroundHeight(4.2, 2.3), z: 2.3, s: 0.78, rot: 0.6, hue: 0.04 },
    { x: 4.9, y: getGroundHeight(4.9, -1.6), z: -1.6, s: 0.82, rot: 2.1, hue: -0.01 },
    { x: -1.9, y: getGroundHeight(-1.9, 2.9), z: 2.9, s: 0.62, rot: 1.8, hue: 0.02 },
  ];
  for (let attempt = 0; attempt < 600 && bushAnchors.length < 125; attempt++) {
    const z = range(rand, -13.0, 12.5);
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z);
    const side = rand() < 0.5 ? -1 : 1;
    const x = cx + side * (hw + range(rand, 0.35, 6.2));
    if (Math.abs(x) > 13.5) continue;

    // Keep cabin interior & stairs landing clear (allow bushes hugging stilts!)
    if (Math.hypot(x - (ANCHORS.cabinPos.x + 0.3), z - (ANCHORS.cabinPos.z + 0.7)) < 2.25) continue;
    // Keep footbridge deck & immediate west/east path clear
    if (z > 3.2 && z < 7.6 && x > -3.1 && x < 5.3) continue;

    const gy = getGroundHeight(x, z);
    if (gy < 0.25) continue;

    bushAnchors.push({
      x,
      y: gy,
      z,
      s: range(rand, 0.45, 1.05),
      rot: range(rand, 0, Math.PI * 2),
      hue: range(rand, -0.05, 0.06),
    });
  }

  const bushGroup = new THREE.Group();
  bushGroup.name = 'stage00-pyramidal-bushes';
  const bushGeo = new THREE.ConeGeometry(0.68, 0.92, 4);
  const bushMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.94,
    metalness: 0.0,
    flatShading: true,
  });
  const bushInst = new THREE.InstancedMesh(bushGeo, bushMat, bushAnchors.length);
  bushInst.castShadow = true;
  bushInst.receiveShadow = true;

  for (let i = 0; i < bushAnchors.length; i++) {
    const b = bushAnchors[i];
    dummy.position.set(b.x, b.y + 0.36 * b.s, b.z);
    dummy.rotation.set(range(rand, -0.08, 0.08), b.rot, range(rand, -0.08, 0.08));
    dummy.scale.set(b.s * range(rand, 0.85, 1.25), b.s * range(rand, 0.75, 1.25), b.s * range(rand, 0.85, 1.25));
    dummy.updateMatrix();
    bushInst.setMatrixAt(i, dummy.matrix);
    cTmp.set(i % 2 === 0 ? '#467d34' : '#3a6b2d').offsetHSL(b.hue * 0.4, 0, b.hue * 0.3);
    bushInst.setColorAt(i, cTmp);
  }
  bushInst.instanceMatrix.needsUpdate = true;
  if (bushInst.instanceColor) bushInst.instanceColor.needsUpdate = true;
  bushGroup.add(bushInst);
  root.add(bushGroup);

  // --- Stage 02 + Stage 03 Shared Smooth Brown Tree Wood + Stage 02 Solid Canopies ---
  const treeWoodGroup = new THREE.Group();
  treeWoodGroup.name = 'stage02plus-tree-wood';
  treeWoodGroup.visible = false;
  root.add(treeWoodGroup);

  const fractalTreesGroup = new THREE.Group();
  fractalTreesGroup.name = 'stage02-solid-canopies';
  fractalTreesGroup.visible = false;
  root.add(fractalTreesGroup);

  const alphaFoliageGroup = new THREE.Group();
  alphaFoliageGroup.name = 'stage03-alpha-foliage';
  alphaFoliageGroup.visible = false;
  root.add(alphaFoliageGroup);

  const smoothWoodMat = new THREE.MeshStandardMaterial({
    color: '#6b492f', // Smooth untextured brown (Stage 02–03)
    roughness: 0.91,
    metalness: 0.0,
    flatShading: false,
  });
  const barkMaps = createBarkMaps();
  const barkWoodMat = new THREE.MeshStandardMaterial({
    map: barkMaps.map,
    bumpMap: barkMaps.bumpMap,
    bumpScale: 0.075,
    roughnessMap: barkMaps.roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
    flatShading: false,
  });
  const treeWoodMeshes = [];
  const canopyLeafMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.0,
    flatShading: false,
  });

  const sprigTex = createLeafSprigTexture();
  const alphaCanopyMat = new THREE.MeshStandardMaterial({
    map: sprigTex,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.0,
  });

  const treeVariants = [
    generateFractalTreeVariant(7101),
    generateFractalTreeVariant(7294),
    generateFractalTreeVariant(7487),
    generateFractalTreeVariant(7680),
  ];

  const varBuckets = [[], [], [], []];
  for (let i = 0; i < treeAnchors.length; i++) {
    varBuckets[i % 4].push(treeAnchors[i]);
  }

  for (let v = 0; v < 4; v++) {
    const bucket = varBuckets[v];
    if (bucket.length === 0) continue;
    const { woodGeo, foliageGeo, branchTips } = treeVariants[v];
    const alphaCanopyGeo = buildAlphaCanopyCardsGeo(branchTips, 8100 + v * 137);

    const woodInst = new THREE.InstancedMesh(woodGeo, smoothWoodMat, bucket.length);
    woodInst.castShadow = true;
    woodInst.receiveShadow = true;

    const leafInst = new THREE.InstancedMesh(foliageGeo, canopyLeafMat, bucket.length);
    leafInst.castShadow = true;
    leafInst.receiveShadow = true;

    const alphaLeafInst = new THREE.InstancedMesh(alphaCanopyGeo, alphaCanopyMat, bucket.length);
    alphaLeafInst.castShadow = true;
    alphaLeafInst.receiveShadow = true;

    for (let k = 0; k < bucket.length; k++) {
      const t = bucket[k];
      const gy = getGroundHeight(t.x, t.z);
      dummy.position.set(t.x, gy, t.z);
      dummy.rotation.set(0, t.rot, range(rand, -0.04, 0.04));
      const sxz = t.scale * range(rand, 0.94, 1.08);
      const sy = t.scale * range(rand, 0.95, 1.12);
      dummy.scale.set(sxz, sy, sxz);
      dummy.updateMatrix();

      woodInst.setMatrixAt(k, dummy.matrix);
      leafInst.setMatrixAt(k, dummy.matrix);
      alphaLeafInst.setMatrixAt(k, dummy.matrix);

      cTmp.setRGB(1, 1, 1).offsetHSL(t.hueShift * 0.25, 0.04, t.hueShift * 0.35);
      leafInst.setColorAt(k, cTmp);
      alphaLeafInst.setColorAt(k, cTmp);
    }
    woodInst.instanceMatrix.needsUpdate = true;
    leafInst.instanceMatrix.needsUpdate = true;
    alphaLeafInst.instanceMatrix.needsUpdate = true;
    if (leafInst.instanceColor) leafInst.instanceColor.needsUpdate = true;
    if (alphaLeafInst.instanceColor) alphaLeafInst.instanceColor.needsUpdate = true;

    treeWoodGroup.add(woodInst);
    treeWoodMeshes.push(woodInst);
    fractalTreesGroup.add(leafInst);
    alphaFoliageGroup.add(alphaLeafInst);
  }

  // --- Stage 03: Replace every pyramidal ground bush with multi-frond tropical ferns & fan palms ---
  const fernTex = createFernFrondTexture();
  const fernMat = new THREE.MeshStandardMaterial({
    map: fernTex,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    roughness: 0.85,
    metalness: 0.0,
  });
  const palmTex = createFanPalmTexture();
  const palmMat = new THREE.MeshStandardMaterial({
    map: palmTex,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    roughness: 0.82,
    metalness: 0.0,
  });

  const fernAnchors = [];
  const palmAnchors = [];
  for (let i = 0; i < bushAnchors.length; i++) {
    const b = bushAnchors[i];
    if (i % 4 === 1 && b.s > 0.72) palmAnchors.push(b);
    else fernAnchors.push(b);
  }

  const fernGeoA = buildFernRosetteGeo(9, 1.02, 4101);
  const fernGeoB = buildFernRosetteGeo(11, 1.12, 4219);
  const fernHalf = Math.ceil(fernAnchors.length / 2);

  for (const [subArr, fGeo] of [
    [fernAnchors.slice(0, fernHalf), fernGeoA],
    [fernAnchors.slice(fernHalf), fernGeoB],
  ]) {
    if (subArr.length === 0) continue;
    const fInst = new THREE.InstancedMesh(fGeo, fernMat, subArr.length);
    fInst.castShadow = true;
    fInst.receiveShadow = true;
    for (let i = 0; i < subArr.length; i++) {
      const b = subArr[i];
      dummy.position.set(b.x, b.y - 0.04, b.z);
      dummy.rotation.set(range(rand, -0.06, 0.06), b.rot, range(rand, -0.06, 0.06));
      const sc = b.s * range(rand, 0.92, 1.24);
      dummy.scale.set(sc, sc * range(rand, 0.88, 1.16), sc);
      dummy.updateMatrix();
      fInst.setMatrixAt(i, dummy.matrix);
      cTmp.setRGB(1, 1, 1).offsetHSL(b.hue * 0.25, 0.05, b.hue * 0.45);
      fInst.setColorAt(i, cTmp);
    }
    fInst.instanceMatrix.needsUpdate = true;
    if (fInst.instanceColor) fInst.instanceColor.needsUpdate = true;
    alphaFoliageGroup.add(fInst);
  }

  if (palmAnchors.length > 0) {
    const palmGeo = buildFanPalmClusterGeo(6, 1.18, 4391);
    const pInst = new THREE.InstancedMesh(palmGeo, palmMat, palmAnchors.length);
    pInst.castShadow = true;
    pInst.receiveShadow = true;
    for (let i = 0; i < palmAnchors.length; i++) {
      const b = palmAnchors[i];
      dummy.position.set(b.x, b.y - 0.06, b.z);
      dummy.rotation.set(range(rand, -0.06, 0.06), b.rot, range(rand, -0.06, 0.06));
      const sc = b.s * range(rand, 1.0, 1.32);
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      pInst.setMatrixAt(i, dummy.matrix);
      cTmp.setRGB(1, 1, 1).offsetHSL(b.hue * 0.2, 0.04, b.hue * 0.35);
      pInst.setColorAt(i, cTmp);
    }
    pInst.instanceMatrix.needsUpdate = true;
    if (pInst.instanceColor) pInst.instanceColor.needsUpdate = true;
    alphaFoliageGroup.add(pInst);
  }

  // --- Stage 03: Hanging cliff vines draped over ledges & framing all 3 waterfalls ---
  const vineTex = createHangingVineTexture();
  const vineMat = new THREE.MeshStandardMaterial({
    map: vineTex,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    roughness: 0.88,
    metalness: 0.0,
  });
  const vineSpecs = [];
  // Explicitly drape clusters flanking each waterfall lip and cliff shoulder
  const vineLedges = [
    { x: -7.5, y: 10.6, z: -10.0, ry: 0.55, w: 2.0, h: 4.8 },
    { x: -6.3, y: 10.2, z: -11.4, ry: 0.28, w: 1.9, h: 5.2 },
    { x: -5.35, y: 9.8, z: -12.0, ry: 0.14, w: 1.4, h: 4.5 },
    { x: -3.55, y: 10.4, z: -12.1, ry: -0.05, w: 1.8, h: 5.6 },
    { x: -2.25, y: 10.8, z: -12.0, ry: -0.1, w: 2.0, h: 4.9 },
    { x: -1.45, y: 10.6, z: -13.0, ry: 0.0, w: 1.5, h: 3.8 },
    { x: 1.55, y: 10.7, z: -12.8, ry: 0.05, w: 1.6, h: 4.1 },
    { x: 2.45, y: 10.6, z: -12.0, ry: -0.12, w: 2.1, h: 5.8 },
    { x: 3.65, y: 9.9, z: -11.7, ry: -0.18, w: 1.6, h: 4.4 },
    { x: 5.75, y: 10.1, z: -11.0, ry: -0.35, w: 1.9, h: 5.4 },
    { x: 7.2, y: 10.6, z: -9.5, ry: -0.58, w: 2.2, h: 5.0 },
  ];
  for (const vl of vineLedges) {
    for (let k = 0; k < 4; k++) {
      vineSpecs.push({
        x: vl.x + range(rand, -0.75, 0.75),
        y: vl.y + range(rand, -0.9, 0.35),
        z: vl.z + range(rand, -0.15, 0.45),
        ry: vl.ry + range(rand, -0.38, 0.38),
        w: vl.w * range(rand, 0.72, 1.15),
        h: vl.h * range(rand, 0.62, 1.18),
      });
    }
  }
  const vineGeo = new THREE.PlaneGeometry(1.0, 1.0, 1, 4);
  vineGeo.translate(0, -0.5, 0); // Anchor at top rim so vines hang downward
  // Subtle outward curve so vines drape naturally off ledges
  const vp = vineGeo.attributes.position;
  for (let i = 0; i < vp.count; i++) {
    const vy = -vp.getY(i);
    vp.setZ(i, Math.sin(vy * Math.PI * 0.65) * 0.14);
  }
  vineGeo.computeVertexNormals();

  const vineInst = new THREE.InstancedMesh(vineGeo, vineMat, vineSpecs.length);
  vineInst.castShadow = true;
  vineInst.receiveShadow = true;
  for (let i = 0; i < vineSpecs.length; i++) {
    const vs = vineSpecs[i];
    dummy.position.set(vs.x, vs.y, vs.z);
    dummy.rotation.set(range(rand, -0.05, 0.08), vs.ry, range(rand, -0.05, 0.05));
    dummy.scale.set(vs.w, vs.h, 1.0);
    dummy.updateMatrix();
    vineInst.setMatrixAt(i, dummy.matrix);
    cTmp.setRGB(1, 1, 1).offsetHSL(range(rand, -0.03, 0.03), 0.02, range(rand, -0.14, 0.1));
    vineInst.setColorAt(i, cTmp);
  }
  vineInst.instanceMatrix.needsUpdate = true;
  if (vineInst.instanceColor) vineInst.instanceColor.needsUpdate = true;
  alphaFoliageGroup.add(vineInst);

  // --- Stage 03: Low leafy ground cover tufts along banks, path & Stage 03 glide zone ---
  const tuftTex = createGroundTuftTexture();
  const tuftMat = new THREE.MeshStandardMaterial({
    map: tuftTex,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    roughness: 0.88,
    metalness: 0.0,
  });
  const cardA = new THREE.PlaneGeometry(0.82, 0.62);
  cardA.translate(0, 0.28, 0);
  const cardB = cardA.clone();
  cardB.rotateY(Math.PI / 2);
  const tuftGeo = mergeGeometries([cardA, cardB], false);
  cardA.dispose();
  cardB.dispose();

  const tuftAnchors = [];
  // Dense inviting tufts right along the Stage 03 cabin-approach glide path
  for (let i = 0; i < 48; i++) {
    const x = range(rand, -5.2, -0.6);
    const z = range(rand, 0.5, 8.2);
    if (Math.hypot(x - ANCHORS.cabinPos.x, z - ANCHORS.cabinPos.z) < 2.1) continue;
    const gy = getGroundHeight(x, z);
    if (gy < 0.28) continue;
    tuftAnchors.push({ x, y: gy, z, s: range(rand, 0.65, 1.35) });
  }
  // General riverbank & hillside ground cover scatter
  for (let attempt = 0; attempt < 420 && tuftAnchors.length < 175; attempt++) {
    const z = range(rand, -11.5, 11.5);
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z);
    const side = rand() < 0.5 ? -1 : 1;
    const x = cx + side * (hw + range(rand, 0.15, 5.2));
    if (Math.abs(x) > 12.0) continue;
    if (Math.hypot(x - (ANCHORS.cabinPos.x + 0.3), z - (ANCHORS.cabinPos.z + 0.7)) < 2.1) continue;
    if (z > 3.8 && z < 7.1 && x > -2.8 && x < 4.9) continue;
    const gy = getGroundHeight(x, z);
    if (gy < 0.22) continue;
    tuftAnchors.push({ x, y: gy, z, s: range(rand, 0.55, 1.25) });
  }

  const tuftInst = new THREE.InstancedMesh(tuftGeo, tuftMat, tuftAnchors.length);
  tuftInst.castShadow = true;
  tuftInst.receiveShadow = true;
  for (let i = 0; i < tuftAnchors.length; i++) {
    const t = tuftAnchors[i];
    dummy.position.set(t.x, t.y - 0.04, t.z);
    dummy.rotation.set(0, range(rand, 0, Math.PI * 2), 0);
    dummy.scale.set(t.s, t.s * range(rand, 0.75, 1.25), t.s);
    dummy.updateMatrix();
    tuftInst.setMatrixAt(i, dummy.matrix);
    cTmp.setRGB(1, 1, 1).offsetHSL(range(rand, -0.04, 0.04), 0.05, range(rand, -0.14, 0.12));
    tuftInst.setColorAt(i, cTmp);
  }
  tuftInst.instanceMatrix.needsUpdate = true;
  if (tuftInst.instanceColor) tuftInst.instanceColor.needsUpdate = true;
  alphaFoliageGroup.add(tuftInst);

  // Build miniature fern rosette for the cabin terracotta pot (toggled in main.js at Stage 03)
  const potFernGeo = buildFernRosetteGeo(7, 0.36, 4507);
  const potFernMesh = new THREE.Mesh(potFernGeo, fernMat);
  potFernMesh.position.y = 0.36;
  potFernMesh.castShadow = true;
  potFernMesh.visible = false;

  const parallaxBranch = new THREE.Group();
  parallaxBranch.name = 'stage11-parallax-branch';
  parallaxBranch.visible = false;
  root.add(parallaxBranch);

  function setProceduralTexturesEnabled(enabled) {
    const mat = enabled ? barkWoodMat : smoothWoodMat;
    for (let i = 0; i < treeWoodMeshes.length; i++) {
      treeWoodMeshes[i].material = mat;
    }
  }

  scene.add(root);
  return {
    root,
    treeAnchors,
    bushAnchors,
    coneTreesGroup,
    bushGroup,
    treeWoodGroup,
    fractalTreesGroup,
    alphaFoliageGroup,
    potFernMesh,
    parallaxBranch,
    fernMat,
    palmMat,
    sprigMat: alphaCanopyMat,
    vineMat,
    tuftMat,
    setProceduralTexturesEnabled,
  };
}
