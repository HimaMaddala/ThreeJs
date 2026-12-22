import * as THREE from 'three';
import { createPRNG, range, fbm2D, fbm3D, ridgedFbm3D, smoothstep, clamp } from '../prng.js';
import { ANCHORS, streamCenterX, streamHalfWidth } from '../camera.js';

// Shared deterministic terrain height function used by terrain mesh, cabin stilts,
// foliage placement, boulders, and bridge landings.
export function getGroundHeight(x, z) {
  const cx = streamCenterX(z);
  const hw = streamHalfWidth(z);
  const distStream = Math.abs(x - cx);

  // Base rolling valley floor
  const undul = (fbm2D(x * 0.14 + 3.1, z * 0.14 - 2.4, 3, 2.0, 0.5, 19) - 0.5) * 0.65;

  // River / plunge pool channel carving
  const waterCut = 1.0 - smoothstep(hw - 0.9, hw + 1.15, distStream);
  let h = 1.02 + undul * (0.4 + 0.6 * (1.0 - waterCut));
  // Keep back pool closed behind cliff line, and ensure waterfall plunge floor stays cleanly underwater
  if (z < -13.6) {
    h = 9.4 + fbm2D(x * 0.18, z * 0.18, 3, 2.0, 0.5, 7) * 2.2;
  } else {
    h = h * (1.0 - waterCut) + (-1.35 + undul * 0.25) * waterCut;
    if (z > -13.5 && z < -10.8 && Math.abs(x) < 5.8) {
      h = Math.min(h, -0.45);
    }
  }

  // Smooth dry terrace around the cabin footprint & front stair landing
  const dxCab = x - (ANCHORS.cabinPos.x + 0.3);
  const dzCab = z - (ANCHORS.cabinPos.z + 0.7);
  const dCab = Math.hypot(dxCab * 0.95, dzCab * 0.85);
  const cabFlat = 1.0 - smoothstep(2.4, 4.4, dCab);
  if (distStream > hw - 0.25) {
    h = h * (1.0 - cabFlat * 0.82) + 0.96 * (cabFlat * 0.82);
  }

  // Left & right forested valley hillsides rising steeply away from the stream
  const leftHill = smoothstep(-5.2, -15.5, x);
  const rightHill = smoothstep(5.4, 15.5, x);
  const backRamp = smoothstep(-9.2, -13.6, z);

  // Keep a small dip right along the waterfall pool rim so cliffs tower cleanly behind water
  const waterfallRimMask = smoothstep(-1.0, 3.0, Math.abs(x) - 5.2);
  const sideRise =
    leftHill * (8.5 + fbm2D(x * 0.15, z * 0.15, 3, 2.0, 0.5, 41) * 3.2) +
    rightHill * (8.2 + fbm2D(x * 0.16, z * 0.16, 3, 2.0, 0.5, 53) * 3.0);

  // Only raise banks outside the cabin pad slightly further out on the left side
  const cabKeepClear = 1.0 - (1.0 - smoothstep(2.8, 5.8, Math.hypot(x - ANCHORS.cabinPos.x, z - ANCHORS.cabinPos.z))) * 0.75;
  h += sideRise * cabKeepClear;

  // Back amphitheater plateau rising behind the 3 waterfalls
  const backHeight = 9.5 + waterfallRimMask * 2.8 + fbm2D(x * 0.22 + 1.0, z * 0.22, 3, 2.0, 0.5, 77) * 2.2;
  if (z < -10.8 && z >= -13.6) {
    // Let water plunge up to the cliff wall while side wings slope up naturally
    const sideMask = smoothstep(6.2, 11.0, Math.abs(x));
    if (sideMask > 0.001) {
      h = Math.max(h, backHeight * backRamp * sideMask);
    }
  } else if (z < -13.6) {
    h = backHeight + Math.max(0, (-13.6 - z) * 0.35);
  }

  // Gently lower camera-side foreground so bridge sits clearly over riverbanks
  const camFront = smoothstep(10.0, 18.0, z);
  if (Math.abs(x) < 6.0) {
    h -= camFront * 0.25;
  }

  return h;
}

function createMossyFloorMaps() {
  const rand = createPRNG(4801);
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

  // Neutral-bright moss/soil multiplier so existing terrain vertexColors (path, mud, grass) stay balanced
  for (let y = 0; y < h; y++) {
    const ya = (y / h) * Math.PI * 2;
    const ny1 = Math.cos(ya) * 2.2;
    const ny2 = Math.sin(ya) * 2.2;
    for (let x = 0; x < w; x++) {
      const xa = (x / w) * Math.PI * 2;
      const nx1 = Math.cos(xa) * 2.2;
      const nx2 = Math.sin(xa) * 2.2;

      const patch = fbm3D(nx1, ny1, nx2 + ny2 * 0.7, 4, 2.05, 0.52, 4813);
      const grain = fbm3D(nx1 * 3.4, ny1 * 3.4, nx2 * 3.4 - ny2 * 2.1, 3, 2.0, 0.5, 4831);
      const mossMask = clamp((patch - 0.36) * 2.4, 0, 1);

      // Rich mossy patches (slightly cooler bright green) vs dark humus soil specks
      const rr = (0.76 + (grain - 0.5) * 0.28) * (1 - mossMask * 0.14) + 0.08 * mossMask;
      const gg = (0.70 + (grain - 0.5) * 0.28) * (1 - mossMask * 0.04) + 0.24 * mossMask;
      const bb = (0.58 + (grain - 0.5) * 0.22) * (1 - mossMask * 0.18) + 0.04 * mossMask;

      const idx = (y * w + x) * 4;
      ic.data[idx] = Math.round(clamp(rr, 0, 1) * 255);
      ic.data[idx + 1] = Math.round(clamp(gg, 0, 1) * 255);
      ic.data[idx + 2] = Math.round(clamp(bb, 0, 1) * 255);
      ic.data[idx + 3] = 255;

      const bByte = Math.round(clamp(0.45 + grain * 0.38 + mossMask * 0.18, 0, 1) * 255);
      ib.data[idx] = ib.data[idx + 1] = ib.data[idx + 2] = bByte;
      ib.data[idx + 3] = 255;

      const rByte = Math.round(clamp(0.95 - mossMask * 0.08, 0.80, 0.99) * 255);
      ir.data[idx] = ir.data[idx + 1] = ir.data[idx + 2] = rByte;
      ir.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(ic, 0, 0);
  btx.putImageData(ib, 0, 0);
  rtx.putImageData(ir, 0, 0);

  // Scatter crisp fallen brown/ochre jungle leaves & tiny twigs onto the mossy soil
  const leafCols = ['#7b5029', '#946233', '#613c1d', '#a8763c', '#53351b', '#7a5a2d'];
  for (let i = 0; i < 165; i++) {
    const lx = range(rand, 0, w);
    const ly = range(rand, 0, h);
    const len = range(rand, 7, 17);
    const wid = len * range(rand, 0.36, 0.56);
    const ang = range(rand, 0, Math.PI * 2);
    const col = leafCols[Math.floor(rand() * leafCols.length)];

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(ang);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(-len * 0.5, 0);
    ctx.quadraticCurveTo(0, -wid, len * 0.5, 0);
    ctx.quadraticCurveTo(0, wid, -len * 0.5, 0);
    ctx.fill();
    ctx.restore();

    btx.save();
    btx.translate(lx, ly);
    btx.rotate(ang);
    btx.fillStyle = '#cfcfcf';
    btx.beginPath();
    btx.ellipse(0, 0, len * 0.48, wid * 0.5, 0, 0, Math.PI * 2);
    btx.fill();
    btx.restore();
  }

  const setup = (canvas, isColor) => {
    const tex = new THREE.CanvasTexture(canvas);
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(11, 14);
    tex.anisotropy = 2;
    return tex;
  };
  return {
    map: setup(colC, true),
    bumpMap: setup(bmpC, false),
    roughnessMap: setup(rghC, false),
  };
}

function createRockDetailMaps(repeatX = 2.0, repeatY = 3.5) {
  const w = 256;
  const h = 256;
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

  for (let y = 0; y < h; y++) {
    const ya = (y / h) * Math.PI * 2;
    for (let x = 0; x < w; x++) {
      const xa = (x / w) * Math.PI * 2;
      const nx = Math.cos(xa) * 2.4;
      const ny = Math.sin(xa) * 2.4;
      const nz = Math.cos(ya) * 2.4 + Math.sin(ya) * 1.1;

      const grit = fbm3D(nx * 2.5, ny * 2.5, nz * 2.5, 4, 2.1, 0.5, 4903);
      const crack = ridgedFbm3D(nx * 1.2, ny * 1.2 + Math.sin(ya) * 1.8, nz * 1.2, 3, 4931);
      const crackLine = smoothstep(0.68, 0.92, crack);
      const mossSpeck = smoothstep(0.64, 0.85, fbm3D(nx * 1.1 + 3.0, ny * 1.1, nz * 1.1, 3, 2.0, 0.5, 4967));

      // Bright-neutral multiplier so Stage 01 strata vertexColors remain true
      let rr = 0.82 + (grit - 0.5) * 0.34 - crackLine * 0.36;
      let gg = 0.82 + (grit - 0.5) * 0.34 - crackLine * 0.35 + mossSpeck * 0.14;
      let bb = 0.80 + (grit - 0.5) * 0.30 - crackLine * 0.34 - mossSpeck * 0.08;

      const idx = (y * w + x) * 4;
      ic.data[idx] = Math.round(clamp(rr, 0, 1) * 255);
      ic.data[idx + 1] = Math.round(clamp(gg, 0, 1) * 255);
      ic.data[idx + 2] = Math.round(clamp(bb, 0, 1) * 255);
      ic.data[idx + 3] = 255;

      const bv = Math.round(clamp(0.55 + (grit - 0.5) * 0.55 - crackLine * 0.52, 0, 1) * 255);
      ib.data[idx] = ib.data[idx + 1] = ib.data[idx + 2] = bv;
      ib.data[idx + 3] = 255;

      const rv = Math.round(clamp(0.86 - grit * 0.14 + crackLine * 0.12 + mossSpeck * 0.1, 0.62, 0.98) * 255);
      ir.data[idx] = ir.data[idx + 1] = ir.data[idx + 2] = rv;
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
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = 2;
    return tex;
  };
  return {
    map: setup(colC, true),
    bumpMap: setup(bmpC, false),
    roughnessMap: setup(rghC, false),
  };
}

export function buildTerrain(scene) {
  const rand = createPRNG(1007);
  const group = new THREE.Group();
  group.name = 'terrain-group';

  // --- Low-poly valley ground mesh (Stage 00 flat-shaded matte green/mud) ---
  const segX = 44;
  const segZ = 52;
  const groundGeo = new THREE.PlaneGeometry(38, 48, segX, segZ);
  groundGeo.rotateX(-Math.PI / 2);
  // Shift Z so terrain covers z = [-26, +22]
  groundGeo.translate(0, 0, -2);

  const pos = groundGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, getGroundHeight(x, z));
  }

  const nonIndexedGround = groundGeo.toNonIndexed();
  groundGeo.dispose();
  nonIndexedGround.computeVertexNormals();

  // Per-triangle flat vertex colors: mossy olive green on banks, darker muddy bed underwater,
  // slightly worn earth footpath between cabin stairs and footbridge landing.
  const gPos = nonIndexedGround.attributes.position;
  const colors = new Float32Array(gPos.count * 3);
  const colGrassA = new THREE.Color('#4f7339');
  const colGrassB = new THREE.Color('#3f5f2e');
  const colMud = new THREE.Color('#4b4232');
  const colPath = new THREE.Color('#786348');
  const colRimRock = new THREE.Color('#666257');
  const tmp = new THREE.Color();

  for (let i = 0; i < gPos.count; i += 3) {
    const mx = (gPos.getX(i) + gPos.getX(i + 1) + gPos.getX(i + 2)) / 3;
    const my = (gPos.getY(i) + gPos.getY(i + 1) + gPos.getY(i + 2)) / 3;
    const mz = (gPos.getZ(i) + gPos.getZ(i + 1) + gPos.getZ(i + 2)) / 3;

    const patch = fbm2D(mx * 0.35, mz * 0.35, 2, 2.0, 0.5, 91);
    tmp.copy(colGrassA).lerp(colGrassB, patch);

    if (my < 0.12) {
      tmp.copy(colMud);
    } else if (my < 0.55) {
      tmp.lerp(colMud, 1.0 - smoothstep(0.12, 0.55, my));
    }

    // Subtle dirt path connecting cabin stairs (-1.1, 2.2) to footbridge west (-2.6, 6.7)
    // and extending briefly east from bridge end (4.8, 4.1)
    const pWest = distToSegment(mx, mz, -1.1, 2.2, -2.5, 6.7);
    const pEast = distToSegment(mx, mz, 4.8, 4.1, 7.6, 3.0);
    const pDist = Math.min(pWest, pEast);
    if (pDist < 1.1 && my > 0.35 && my < 2.2) {
      tmp.lerp(colPath, (1.0 - smoothstep(0.25, 1.1, pDist)) * 0.72);
    }

    // Greyish tint on very steep upper cliff shoulders
    if (my > 7.5 && mz < -10.5) {
      tmp.lerp(colRimRock, smoothstep(7.5, 11.0, my) * 0.45);
    }

    for (let k = 0; k < 3; k++) {
      colors[(i + k) * 3] = tmp.r;
      colors[(i + k) * 3 + 1] = tmp.g;
      colors[(i + k) * 3 + 2] = tmp.b;
    }
  }
  nonIndexedGround.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const groundMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.0,
    flatShading: true,
  });

  const floorMaps = createMossyFloorMaps();
  const groundTexMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: floorMaps.map,
    bumpMap: floorMaps.bumpMap,
    bumpScale: 0.06,
    roughnessMap: floorMaps.roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
    flatShading: false,
  });

  const cliffRockMaps = createRockDetailMaps(2.0, 3.8);
  const displacedCliffTexMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: cliffRockMaps.map,
    bumpMap: cliffRockMaps.bumpMap,
    bumpScale: 0.085,
    roughnessMap: cliffRockMaps.roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
    flatShading: false,
  });

  const boulderRockMaps = createRockDetailMaps(2.0, 2.0);
  const displacedBoulderTexMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    map: boulderRockMaps.map,
    bumpMap: boulderRockMaps.bumpMap,
    bumpScale: 0.065,
    roughnessMap: boulderRockMaps.roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
    flatShading: false,
  });

  const groundMesh = new THREE.Mesh(nonIndexedGround, groundMat);
  groundMesh.receiveShadow = true;
  groundMesh.castShadow = false;
  groundMesh.name = 'ground-mesh';
  group.add(groundMesh);

  // --- Low-poly amphitheater cliff slabs (Stage 00 faceted baseline) ---
  // Stored as descriptors so Stage 01 can subdivide + displace exact same anchors.
  const cliffDescriptors = [
    // Far left wall & shoulder
    { x: -9.8, y: 5.8, z: -9.8, sx: 4.8, sy: 12.6, sz: 4.8, ry: 0.65, col: '#69665e', hero: false },
    { x: -7.8, y: 5.6, z: -11.9, sx: 4.0, sy: 12.2, sz: 4.2, ry: 0.38, col: '#6e6a61', hero: true },
    // Cliff face flanking Left Waterfall (x = -4.55)
    { x: -5.95, y: 5.0, z: -13.1, sx: 2.3, sy: 11.0, sz: 3.1, ry: 0.18, col: '#615f58', hero: true },
    { x: -4.55, y: 4.5, z: -13.85, sx: 2.4, sy: 10.0, sz: 2.4, ry: 0.04, col: '#5a5852', hero: true },
    { x: -2.85, y: 5.5, z: -13.7, sx: 2.9, sy: 12.1, sz: 3.4, ry: -0.06, col: '#6f6b62', hero: true },
    // Broad center cliff backing Center Waterfall (x = 0.0)
    { x: 0.0, y: 5.1, z: -15.05, sx: 5.4, sy: 11.2, sz: 2.8, ry: 0.0, col: '#5d5a53', hero: true },
    { x: 2.9, y: 5.6, z: -13.6, sx: 2.9, sy: 12.3, sz: 3.4, ry: -0.14, col: '#6c685f', hero: true },
    // Cliff face backing Right Waterfall (x = +4.65)
    { x: 4.65, y: 4.45, z: -13.55, sx: 2.7, sy: 9.8, sz: 2.4, ry: -0.22, col: '#5c5952', hero: true },
    { x: 6.45, y: 5.1, z: -12.45, sx: 2.9, sy: 11.2, sz: 3.3, ry: -0.35, col: '#6b675e', hero: true },
    // Far right wing buttress
    { x: 8.6, y: 5.9, z: -10.4, sx: 4.2, sy: 12.6, sz: 4.6, ry: -0.58, col: '#646159', hero: false },
    { x: 10.4, y: 6.4, z: -7.5, sx: 4.6, sy: 13.0, sz: 4.6, ry: -0.82, col: '#5f5d55', hero: false },
    // Lower rock ledges framing the amphitheater rim and behind waterfall tops
    { x: -1.65, y: 10.2, z: -14.8, sx: 3.2, sy: 3.2, sz: 3.4, ry: 0.12, col: '#747065', hero: true },
    { x: 1.9, y: 10.3, z: -14.6, sx: 3.0, sy: 3.0, sz: 3.2, ry: -0.18, col: '#716d63', hero: true },
    { x: -6.5, y: 9.9, z: -13.2, sx: 3.6, sy: 3.4, sz: 3.5, ry: 0.3, col: '#726d62', hero: false },
    { x: 6.6, y: 9.8, z: -12.4, sx: 3.8, sy: 3.5, sz: 3.6, ry: -0.3, col: '#706b60', hero: false },
  ];

  const cliffGroup = new THREE.Group();
  cliffGroup.name = 'cliff-group-stage00';
  group.add(cliffGroup);

  const baseSlabGeo = new THREE.DodecahedronGeometry(0.62, 0);
  const cliffMats = new Map();
  function getCliffMat(hex) {
    if (!cliffMats.has(hex)) {
      cliffMats.set(
        hex,
        new THREE.MeshStandardMaterial({
          color: hex,
          roughness: 0.94,
          metalness: 0.0,
          flatShading: true,
        })
      );
    }
    return cliffMats.get(hex);
  }

  // Save deterministic per-cliff rotations so Stage 01 matches exact anchors
  const cliffRotations = [];
  for (let i = 0; i < cliffDescriptors.length; i++) {
    const d = cliffDescriptors[i];
    const rx = range(rand, -0.06, 0.06);
    const rz = range(rand, -0.05, 0.05);
    cliffRotations.push({ rx, ry: d.ry, rz });

    const m = new THREE.Mesh(baseSlabGeo, getCliffMat(d.col));
    m.position.set(d.x, d.y, d.z);
    m.scale.set(d.sx, d.sy, d.sz);
    m.rotation.set(rx, d.ry, rz);
    m.castShadow = true;
    m.receiveShadow = true;
    cliffGroup.add(m);
  }

  // Rock cap ledges tucked behind waterfall lips so water pours smoothly over rock with zero box ears
  const lipGeo = new THREE.DodecahedronGeometry(0.65, 0);
  for (const wf of ANCHORS.waterfalls) {
    const cap = new THREE.Mesh(lipGeo, getCliffMat('#5a5851'));
    cap.position.set(wf.x, wf.yTop - 0.55, wf.zTop - 0.88);
    cap.scale.set(wf.width * 1.15, 0.85, 1.15);
    cap.castShadow = true;
    cap.receiveShadow = true;
    cliffGroup.add(cap);
  }

  // --- Stage 01: Subdivided stratified & cracked displaced cliff columns ---
  const cliffGroupDisplaced = new THREE.Group();
  cliffGroupDisplaced.name = 'cliff-group-stage01';
  cliffGroupDisplaced.visible = false;
  group.add(cliffGroupDisplaced);

  const displacedCliffMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.0,
    flatShading: false,
  });

  // Auto-smooth creased normals: averages adjacent face normals when angle is below threshold
  // (smooth rock faces, zero triangle-grid checkerboard) while keeping sharp creases along
  // stratified ledges and angular fracture cracks!
  function computeCreasedNormals(nonIndexedGeo, cosThreshold = 0.62) {
    const pos = nonIndexedGeo.attributes.position;
    const triCount = pos.count / 3;
    const faceNormals = new Float32Array(triCount * 3);
    const vBuckets = new Map();

    const ax = 0, ay = 0, az = 0; // unused placeholders kept clear below
    void ax; void ay; void az;

    for (let t = 0; t < triCount; t++) {
      const i0 = t * 3;
      const x0 = pos.getX(i0), y0 = pos.getY(i0), z0 = pos.getZ(i0);
      const x1 = pos.getX(i0 + 1), y1 = pos.getY(i0 + 1), z1 = pos.getZ(i0 + 1);
      const x2 = pos.getX(i0 + 2), y2 = pos.getY(i0 + 2), z2 = pos.getZ(i0 + 2);

      const ex1 = x1 - x0, ey1 = y1 - y0, ez1 = z1 - z0;
      const ex2 = x2 - x0, ey2 = y2 - y0, ez2 = z2 - z0;
      let nx = ey1 * ez2 - ez1 * ey2;
      let ny = ez1 * ex2 - ex1 * ez2;
      let nz = ex1 * ey2 - ey1 * ex2;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      faceNormals[t * 3] = nx;
      faceNormals[t * 3 + 1] = ny;
      faceNormals[t * 3 + 2] = nz;

      for (let k = 0; k < 3; k++) {
        const idx = i0 + k;
        const key = `${Math.round(pos.getX(idx) * 2000)}_${Math.round(pos.getY(idx) * 2000)}_${Math.round(pos.getZ(idx) * 2000)}`;
        let list = vBuckets.get(key);
        if (!list) {
          list = [];
          vBuckets.set(key, list);
        }
        list.push(t);
      }
    }

    const outNormals = new Float32Array(pos.count * 3);
    for (let t = 0; t < triCount; t++) {
      const fnx = faceNormals[t * 3];
      const fny = faceNormals[t * 3 + 1];
      const fnz = faceNormals[t * 3 + 2];
      const i0 = t * 3;
      for (let k = 0; k < 3; k++) {
        const idx = i0 + k;
        const key = `${Math.round(pos.getX(idx) * 2000)}_${Math.round(pos.getY(idx) * 2000)}_${Math.round(pos.getZ(idx) * 2000)}`;
        const list = vBuckets.get(key);
        let sx = 0, sy = 0, sz = 0;
        for (let j = 0; j < list.length; j++) {
          const nt = list[j];
          const nnx = faceNormals[nt * 3];
          const nny = faceNormals[nt * 3 + 1];
          const nnz = faceNormals[nt * 3 + 2];
          if (fnx * nnx + fny * nny + fnz * nnz >= cosThreshold) {
            sx += nnx;
            sy += nny;
            sz += nnz;
          }
        }
        const slen = Math.hypot(sx, sy, sz) || 1;
        outNormals[idx * 3] = sx / slen;
        outNormals[idx * 3 + 1] = sy / slen;
        outNormals[idx * 3 + 2] = sz / slen;
      }
    }
    nonIndexedGeo.setAttribute('normal', new THREE.BufferAttribute(outNormals, 3));
  }

  function buildDisplacedCliffMesh(desc, rot) {
    const segXZ = desc.hero ? 18 : 12;
    const segY = desc.hero ? 44 : 24;
    // Slightly larger box envelope rounded smoothly to match Stage 00 dodecahedron massing
    const geo = new THREE.BoxGeometry(1.06, 1.04, 1.06, segXZ, segY, segXZ);
    const p = geo.attributes.position;
    const cR = Math.cos(rot.ry);
    const sR = Math.sin(rot.ry);
    const maxSafeDisp = Math.min(desc.sx, desc.sz) * 0.25;

    for (let i = 0; i < p.count; i++) {
      let lx = p.getX(i);
      let ly = p.getY(i);
      let lz = p.getZ(i);

      // Softly round cube corners into chunky angular rock column profile
      const rx = lx / 0.53;
      const rz = lz / 0.53;
      const rad = Math.hypot(rx, rz);
      const cornerPull = 1.0 - smoothstep(0.88, 1.44, rad) * 0.24;
      lx *= cornerPull;
      lz *= cornerPull;
      const capTaper = 1.0 - smoothstep(0.37, 0.52, Math.abs(ly)) * 0.16;
      lx *= capTaper;
      lz *= capTaper;

      // Convert local point to approximate world coords for continuous cross-column strata
      const sx = lx * desc.sx;
      const sy = ly * desc.sy;
      const sz = lz * desc.sz;
      const wx = desc.x + sx * cR + sz * sR;
      const wy = desc.y + sy;
      const wz = desc.z - sx * sR + sz * cR;

      // Organic tilted/warped sedimentary rock strata with crisp angular ridge creases
      const tiltDip = wx * 0.18 + wz * 0.09;
      const warp =
        (fbm3D(wx * 0.22, wy * 0.19, wz * 0.22, 3, 2.0, 0.52, 13) - 0.5) * 2.8 +
        (fbm3D(wx * 0.55, wy * 0.48, wz * 0.55, 2, 2.0, 0.5, 29) - 0.5) * 0.78;
      const wyW = wy + tiltDip + warp;
      const strataEnable = smoothstep(2.2, 5.5, desc.sy);
      const bandMask = smoothstep(0.30, 0.76, fbm3D(wx * 0.34, wy * 0.25, wz * 0.34, 2, 2.0, 0.5, 51));
      const saw = wyW * 0.95 - Math.floor(wyW * 0.95);
      // Asymmetric sharp sedimentary ridge shelf (sharp step crease + gently sloping rock slab)
      const strataEdge = saw < 0.18 ? saw / 0.18 : 1.0 - (saw - 0.18) / 0.82;
      const strata =
        strataEnable *
        (0.35 + 0.65 * bandMask) *
        ((strataEdge - 0.42) * 0.26 + Math.sin(wyW * 3.15 + warp * 0.65) * 0.05);

      // Sharp diagonal & vertical rock fractures / fault joints
      const ridgeV1 = ridgedFbm3D(wx * 0.64 + wy * 0.14 + warp * 0.12, wy * 0.22, wz * 0.64 - wy * 0.1, 4, 37);
      const ridgeV2 = ridgedFbm3D(wx * 1.28, wy * 0.46 + wx * 0.18, wz * 1.28, 3, 73);
      const crackMask = clamp(smoothstep(0.62, 0.88, ridgeV1) * 0.8 + smoothstep(0.70, 0.92, ridgeV2) * 0.38, 0, 1);
      const crack = -crackMask * 0.34;

      // Bold angular macro rock slabs & jagged crag silhouettes
      const blockMacro = (ridgedFbm3D(wx * 0.30, wy * 0.24, wz * 0.30, 3, 61) - 0.45) * 0.72;
      const blockMid = (ridgedFbm3D(wx * 0.92, wy * 0.82, wz * 0.92, 3, 89) - 0.46) * 0.30;
      const cragFine = (ridgedFbm3D(wx * 2.1, wy * 2.2, wz * 2.1, 2, 109) - 0.48) * 0.12;

      let dispW = strata + crack + blockMacro + blockMid + cragFine;
      dispW = clamp(dispW, -maxSafeDisp, maxSafeDisp * 1.14);

      // Feathered waterfall clearance so rock frames water organically without razor-vertical cuts
      for (const wf of ANCHORS.waterfalls) {
        const dxW = Math.abs(wx - wf.x);
        const maskX = 1.0 - smoothstep(wf.width * 0.42, wf.width * 0.72, dxW);
        const maskY = 1.0 - smoothstep(wf.yTop - 0.4, wf.yTop + 0.5, wy);
        const maskZ = smoothstep(wf.zTop - 1.5, wf.zTop - 0.6, wz);
        const wfClear = maskX * maskY * maskZ;
        if (wfClear > 0) {
          dispW = dispW * (1.0 - wfClear) + Math.min(dispW, 0.04) * wfClear;
        }
      }

      // Watertight displacement direction derived purely from position (lx, ly, lz)
      const horizLen = Math.hypot(lx, lz) || 1;
      const hx = lx / horizLen;
      const hz = lz / horizLen;
      const capMask = smoothstep(0.38, 0.50, Math.abs(ly));
      const dirX = hx * (1.0 - capMask * 0.65);
      const dirZ = hz * (1.0 - capMask * 0.65);
      const dirY =
        Math.sign(ly || 1) * capMask * 0.8 +
        (1.0 - capMask) * (fbm3D(wx * 0.7, wy * 0.7, wz * 0.7, 2, 2, 0.5, 43) - 0.5) * 0.12;
      const dispScale = 1.0 - capMask * 0.35;

      p.setXYZ(
        i,
        lx + (dirX * dispW * dispScale) / desc.sx,
        ly + (dirY * dispW * dispScale) / desc.sy,
        lz + (dirZ * dispW * dispScale) / desc.sz
      );
    }

    // Creased auto-smooth normals: smooth across gentle slopes (zero triangle-grid look),
    // retaining crisp creases strictly along deep vertical cracks & sharp strata ledges!
    const rockGeo = geo.toNonIndexed();
    geo.dispose();
    computeCreasedNormals(rockGeo, 0.34); // ~70° crease threshold for clean organic rock

    const rp = rockGeo.attributes.position;
    const rn = rockGeo.attributes.normal;
    const baseCol = new THREE.Color(desc.col);
    const colCrevice = new THREE.Color('#3f3b36');
    const colLedge = new THREE.Color('#928a7b');
    const colWarmStrata = new THREE.Color('#7a7060');
    const colWet = new THREE.Color('#3f453f');
    const colMoss = new THREE.Color('#4f6738');
    const cols = new Float32Array(rp.count * 3);
    const tmpC = new THREE.Color();

    // Smooth per-vertex mineral & moss shading with softened normal bias so faces blend seamlessly
    for (let i = 0; i < rp.count; i++) {
      const sx = rp.getX(i) * desc.sx;
      const sy = rp.getY(i) * desc.sy;
      const sz = rp.getZ(i) * desc.sz;
      const wx = desc.x + sx * cR + sz * sR;
      const wy = desc.y + sy;
      const wz = desc.z - sx * sR + sz * cR;
      const upDot = rn.getY(i);

      const warp = (fbm3D(wx * 0.22, wy * 0.19, wz * 0.22, 2, 2.0, 0.5, 13) - 0.5) * 2.8;
      const wyW = wy + wx * 0.18 + wz * 0.09 + warp;
      const bandTone = smoothstep(-0.45, 0.65, Math.sin(wyW * 1.35));
      const ridgeV = ridgedFbm3D(wx * 0.64 + wy * 0.14 + warp * 0.12, wy * 0.22, wz * 0.64 - wy * 0.1, 3, 37);
      const cm = smoothstep(0.60, 0.90, ridgeV);
      const grain = (fbm3D(wx * 1.5, wy * 1.5, wz * 1.5, 3, 2.0, 0.5, 97) - 0.5) * 0.16;

      tmpC.copy(baseCol);
      tmpC.multiplyScalar(1.0 + grain);
      tmpC.lerp(colWarmStrata, bandTone * 0.28);
      tmpC.lerp(colLedge, smoothstep(0.22, 0.78, upDot) * 0.32);
      tmpC.lerp(colCrevice, clamp(cm * 0.62 + clamp(-upDot, 0, 1) * 0.22, 0, 0.68));
      tmpC.lerp(colWet, (1.0 - smoothstep(0.0, 2.1, wy)) * 0.42);
      const shelfMoss = smoothstep(0.38, 0.85, upDot) * (0.25 + 0.5 * smoothstep(2.4, 8.8, wy));
      tmpC.lerp(colMoss, clamp(shelfMoss * 0.58, 0, 0.58));

      cols[i * 3] = tmpC.r;
      cols[i * 3 + 1] = tmpC.g;
      cols[i * 3 + 2] = tmpC.b;
    }
    rockGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));

    const mesh = new THREE.Mesh(rockGeo, displacedCliffMat);
    mesh.position.set(desc.x, desc.y, desc.z);
    mesh.scale.set(desc.sx, desc.sy, desc.sz);
    mesh.rotation.set(rot.rx, rot.ry, rot.rz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  for (let i = 0; i < cliffDescriptors.length; i++) {
    cliffGroupDisplaced.add(buildDisplacedCliffMesh(cliffDescriptors[i], cliffRotations[i]));
  }

  for (let i = 0; i < ANCHORS.waterfalls.length; i++) {
    const wf = ANCHORS.waterfalls[i];
    const lipDesc = {
      x: wf.x,
      y: wf.yTop - 0.58,
      z: wf.zTop - 1.18,
      sx: wf.width * 0.94,
      sy: 0.72,
      sz: 1.05,
      col: '#5a5851',
      hero: false,
    };
    cliffGroupDisplaced.add(buildDisplacedCliffMesh(lipDesc, { rx: 0, ry: 0, rz: 0 }));
  }

  // --- Low-poly faceted boulders (InstancedMesh) ---
  const boulderSpecs = [
    // Around waterfall plunge bases
    [-5.3, -10.8, 0.95, 0.65],
    [-3.7, -10.9, 0.85, 0.58],
    [-2.0, -11.5, 1.35, 0.95],
    [1.95, -11.7, 1.25, 0.88],
    [3.55, -10.5, 0.92, 0.62],
    [5.65, -10.2, 1.1, 0.72],
    // Pool rim left & right
    [-5.8, -6.4, 1.15, 0.78],
    [-5.0, -3.5, 0.9, 0.6],
    [5.6, -7.2, 1.25, 0.82],
    [5.1, -3.8, 1.0, 0.68],
    [4.4, -0.6, 0.95, 0.62],
    // Riverbank rocks near cabin & bridge
    [-0.95, 0.85, 0.62, 0.45],
    [-1.4, 3.6, 0.72, 0.48],
    [-2.2, 5.2, 0.58, 0.38],
    [3.3, 1.8, 0.82, 0.52],
    [3.8, 5.8, 0.75, 0.5],
    [4.5, 7.6, 0.9, 0.58],
    [-1.6, 8.2, 0.85, 0.55],
    [-3.4, 8.0, 0.72, 0.48],
    // Subtle moss-topped rocks poking through shallows
    [2.65, -6.8, 0.7, 0.38],
    [-2.95, -8.2, 0.68, 0.36],
    [0.55, 1.4, 0.46, 0.28],
    [2.85, 3.85, 0.52, 0.32],
    [-0.65, 6.2, 0.48, 0.3],
    // Additional bank scatter
    [-4.8, 2.5, 0.65, 0.42],
    [-5.6, 4.9, 0.85, 0.56],
    [6.1, 2.6, 0.82, 0.54],
    [5.8, 6.1, 0.7, 0.45],
  ];

  // Add deterministic extra scatter pebbles
  for (let i = 0; i < 24; i++) {
    const z = range(rand, -10.5, 10.5);
    const side = rand() < 0.5 ? -1 : 1;
    const hw = streamHalfWidth(z);
    const x = streamCenterX(z) + side * (hw + range(rand, -0.3, 1.8));
    if (Math.hypot(x - ANCHORS.cabinPos.x, z - ANCHORS.cabinPos.z) < 2.5) continue;
    boulderSpecs.push([x, z, range(rand, 0.3, 0.65), range(rand, 0.22, 0.45)]);
  }

  const boulderGeo = new THREE.IcosahedronGeometry(0.65, 0);
  const boulderMat = new THREE.MeshStandardMaterial({
    color: '#737067',
    roughness: 0.92,
    metalness: 0.0,
    flatShading: true,
  });

  const boulderMesh = new THREE.InstancedMesh(boulderGeo, boulderMat, boulderSpecs.length);
  boulderMesh.castShadow = true;
  boulderMesh.receiveShadow = true;
  boulderMesh.name = 'boulders-stage00';

  // Capture exact per-instance transforms & colors so Stage 01 displaced boulders lock 1:1
  const boulderMatrices = [];
  const boulderColors = [];
  const waterBoulderFootprints = [];
  const dummy = new THREE.Object3D();
  const bColor = new THREE.Color();
  for (let i = 0; i < boulderSpecs.length; i++) {
    const [bx, bz, rx, ry] = boulderSpecs[i];
    const gy = Math.max(-0.22, getGroundHeight(bx, bz));
    const sx = rx * range(rand, 0.85, 1.2);
    const sy = ry * range(rand, 0.85, 1.2);
    const sz = rx * range(rand, 0.8, 1.15);
    const by = gy + ry * 0.22;
    dummy.position.set(bx, by, bz);
    dummy.rotation.set(range(rand, 0, Math.PI), range(rand, 0, Math.PI * 2), range(rand, 0, 0.5));
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    boulderMatrices.push(dummy.matrix.clone());
    boulderMesh.setMatrixAt(i, dummy.matrix);

    // Record boulders intersecting the water surface y = 0.0 for Stage 08 shoreline lap foam
    if (by - sy * 0.68 < 0.06 && by + sy * 0.72 > 0.01 && Math.abs(bx - streamCenterX(bz)) < streamHalfWidth(bz) + 0.85) {
      waterBoulderFootprints.push({ x: bx, z: bz, r: Math.max(sx, sz) * 0.65 });
    }

    const shade = range(rand, 0.78, 1.12);
    const mossMix = rand() < 0.32 ? 0.22 : 0.0;
    bColor.set('#7a766d').multiplyScalar(shade).lerp(new THREE.Color('#5a6f45'), mossMix);
    boulderColors.push(bColor.clone());
    boulderMesh.setColorAt(i, bColor);
  }
  boulderMesh.instanceMatrix.needsUpdate = true;
  if (boulderMesh.instanceColor) boulderMesh.instanceColor.needsUpdate = true;
  group.add(boulderMesh);

  // --- Stage 01: 3 subdivided displaced rock boulder variants (InstancedMesh) ---
  const boulderGroupDisplaced = new THREE.Group();
  boulderGroupDisplaced.name = 'boulders-stage01';
  boulderGroupDisplaced.visible = false;
  group.add(boulderGroupDisplaced);

  function buildDisplacedBoulderGeo(seed) {
    const g = new THREE.IcosahedronGeometry(0.65, 3);
    const bp = g.attributes.position;
    const crevices = new Float32Array(bp.count);
    for (let i = 0; i < bp.count; i++) {
      const vx = bp.getX(i);
      const vy = bp.getY(i);
      const vz = bp.getZ(i);
      const len = Math.hypot(vx, vy, vz) || 1;
      const nx = vx / len;
      const ny = vy / len;
      const nz = vz / len;

      // Cracked angular rock ridges + subtle irregular bedding planes (not smooth spheres or rings)
      const strataWarp = fbm3D(nx * 2.1, ny * 2.1, nz * 2.1, 2, 2, 0.5, seed) * 3.0;
      const strata = Math.sin(ny * 3.4 + nx * 1.4 + strataWarp) * 0.04;
      const ridged = (ridgedFbm3D(nx * 2.3, ny * 2.3, nz * 2.3, 4, seed + 17) - 0.45) * 0.28;
      const crack = smoothstep(0.65, 0.9, ridgedFbm3D(nx * 3.5, ny * 2.4, nz * 3.5, 3, seed + 43));
      const fine = (fbm3D(nx * 5.0, ny * 5.0, nz * 5.0, 3, 2.05, 0.5, seed + 71) - 0.5) * 0.09;
      // Flatten underside slightly so boulders seat firmly
      const flatBot = ny < -0.35 ? (ny + 0.35) * 0.18 : 0;

      const radScale = 1.0 + strata + ridged - crack * 0.14 + fine + flatBot;
      crevices[i] = clamp(crack * 0.72 + (ridged < -0.02 ? 0.28 : 0), 0, 0.85);
      bp.setXYZ(i, vx * radScale, vy * radScale, vz * radScale);
    }
    computeCreasedNormals(g, 0.38);

    // Subtle vertex crevice shading (keeps instanceColor multiplication clean)
    const vc = new Float32Array(bp.count * 3);
    for (let i = 0; i < bp.count; i++) {
      const shade = 1.0 - crevices[i] * 0.48;
      vc[i * 3] = shade;
      vc[i * 3 + 1] = shade;
      vc[i * 3 + 2] = shade;
    }
    g.setAttribute('color', new THREE.BufferAttribute(vc, 3));
    return g;
  }

  const displacedBoulderMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.0,
    flatShading: false,
  });

  const variantCount = 3;
  const variantIndices = [[], [], []];
  for (let i = 0; i < boulderSpecs.length; i++) {
    variantIndices[i % variantCount].push(i);
  }
  const displacedBoulderMeshes = [];
  for (let v = 0; v < variantCount; v++) {
    const idxs = variantIndices[v];
    if (idxs.length === 0) continue;
    const vGeo = buildDisplacedBoulderGeo(211 + v * 57);
    const inst = new THREE.InstancedMesh(vGeo, displacedBoulderMat, idxs.length);
    inst.castShadow = true;
    inst.receiveShadow = true;
    for (let k = 0; k < idxs.length; k++) {
      const srcIdx = idxs[k];
      inst.setMatrixAt(k, boulderMatrices[srcIdx]);
      inst.setColorAt(k, boulderColors[srcIdx]);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    boulderGroupDisplaced.add(inst);
    displacedBoulderMeshes.push(inst);
  }

  function setDisplacementEnabled(enabled) {
    cliffGroup.visible = !enabled;
    cliffGroupDisplaced.visible = enabled;
    boulderMesh.visible = !enabled;
    boulderGroupDisplaced.visible = enabled;
  }

  function setProceduralTexturesEnabled(enabled) {
    groundMesh.material = enabled ? groundTexMat : groundMat;
    const cMat = enabled ? displacedCliffTexMat : displacedCliffMat;
    cliffGroupDisplaced.traverse((obj) => {
      if (obj.isMesh) obj.material = cMat;
    });
    const bMat = enabled ? displacedBoulderTexMat : displacedBoulderMat;
    for (let i = 0; i < displacedBoulderMeshes.length; i++) {
      displacedBoulderMeshes[i].material = bMat;
    }
  }

  scene.add(group);
  return {
    group,
    groundMesh,
    cliffGroup,
    cliffGroupDisplaced,
    boulderMesh,
    boulderGroupDisplaced,
    displacedBoulderMeshes,
    waterBoulderFootprints,
    cliffDescriptors,
    setDisplacementEnabled,
    setProceduralTexturesEnabled,
  };
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(px - ax, py - ay);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(px - bx, py - by);
  const b = c1 / c2;
  return Math.hypot(px - (ax + b * vx), py - (ay + b * vy));
}
