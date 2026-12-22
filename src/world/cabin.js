import * as THREE from 'three';
import { ANCHORS } from '../camera.js';
import { createPRNG, range, fbm2D, clamp } from '../prng.js';
import { getGroundHeight } from './terrain.js';

// Smooth untextured low-poly wooden cabin on stilts (Stage 00–03)
// + Stage 04 procedural CanvasTexture albedo/bump/roughness maps (wood planks, timber grain, thatch roof, terracotta, hemp rope).

function configureTiledTexture(canvas, repeatX = 1, repeatY = 1, isColor = true) {
  const tex = new THREE.CanvasTexture(canvas);
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 2;
  return tex;
}

// Re-projects BoxGeometry UVs so wood grain runs along each board's longest axis at consistent world scale.
function applyLengthwiseBoxUVs(geometry, sx, sy, sz, tileLen = 2.0, tileWid = 1.0) {
  const uv = geometry.attributes.uv;
  const norm = geometry.attributes.normal;
  const pos = geometry.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    let a, b, lenA, lenB;
    if (nx > 0.5) {
      // ±X face: axes are Z and Y
      a = z; b = y; lenA = sz; lenB = sy;
    } else if (ny > 0.5) {
      // ±Y face: axes are X and Z
      a = x; b = z; lenA = sx; lenB = sz;
    } else {
      // ±Z face: axes are X and Y
      a = x; b = y; lenA = sx; lenB = sy;
    }
    // Orient U along whichever face dimension is longer so grain always runs lengthwise!
    if (lenA >= lenB) {
      uv.setXY(i, (a + lenA * 0.5) / tileLen, (b + lenB * 0.5) / tileWid);
    } else {
      uv.setXY(i, (b + lenB * 0.5) / tileLen, (a + lenA * 0.5) / tileWid);
    }
  }
  uv.needsUpdate = true;
}

function createWoodPlankMaps(seed, baseHex, darkHex, plankRows = 8, includeSeams = true) {
  const rand = createPRNG(seed);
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

  // Extract sRGB channels directly so Uint8 canvas bytes are NOT double-gamma-darkened!
  const cBase = new THREE.Color(baseHex);
  const cDarkLin = new THREE.Color(darkHex);
  const cLightLin = cBase.clone().offsetHSL(0.01, -0.02, 0.11);
  const cDark = { r: 0, g: 0, b: 0 };
  const cLight = { r: 0, g: 0, b: 0 };
  cDarkLin.getRGB(cDark, THREE.SRGBColorSpace);
  cLightLin.getRGB(cLight, THREE.SRGBColorSpace);

  const imgCol = ctx.createImageData(w, h);
  const imgBmp = btx.createImageData(w, h);
  const imgRgh = rtx.createImageData(w, h);

  const rowH = h / plankRows;
  const rowOffsets = [];
  const rowTint = [];
  const rowJointX = [];
  const knots = [];

  for (let r = 0; r < plankRows; r++) {
    rowOffsets.push(range(rand, 0, 50));
    rowTint.push(range(rand, -0.11, 0.11));
    rowJointX.push(Math.floor(range(rand, 70, w - 70)));
    if (rand() < 0.72) {
      knots.push({
        row: r,
        x: range(rand, 40, w - 40),
        y: (r + range(rand, 0.28, 0.72)) * rowH,
        rx: range(rand, 16, 30),
        ry: range(rand, 6, 11),
      });
    }
  }

  for (let y = 0; y < h; y++) {
    const r = Math.min(plankRows - 1, Math.floor(y / rowH));
    const localY = y - r * rowH;
    const seamDistY = includeSeams ? Math.min(localY, rowH - localY) : 99;

    for (let x = 0; x < w; x++) {
      // Seamless horizontal wrapping via periodic domain projection
      const ang = (x / w) * Math.PI * 2;
      const sx = Math.cos(ang) * 1.9 + rowOffsets[r];
      const sz = Math.sin(ang) * 1.9 + r * 3.1;

      let knotWarp = 0;
      let knotShade = 0;
      for (let k = 0; k < knots.length; k++) {
        const kn = knots[k];
        if (kn.row !== r) continue;
        const dx = (x - kn.x) / kn.rx;
        const dy = (y - kn.y) / kn.ry;
        const d = Math.hypot(dx, dy);
        if (d < 2.2) {
          knotWarp += (1.0 - d / 2.2) * (dy >= 0 ? 1 : -1) * 1.9;
          if (d < 1.05) knotShade = Math.max(knotShade, 1.0 - d / 1.05);
        }
      }

      const warp = fbm2D(sx * 0.9, y * 0.032 + sz, 3, 2.0, 0.5, seed) * 2.2;
      const grainWave = Math.sin((localY * 0.24 + warp + knotWarp) * Math.PI);
      const fineFiber = fbm2D(sx * 2.5, y * 0.22 + sz, 2, 2.0, 0.5, seed + 19);
      const tone = clamp(0.5 + grainWave * 0.24 + (fineFiber - 0.5) * 0.36 + rowTint[r], 0, 1);

      let rr = cDark.r + (cLight.r - cDark.r) * tone;
      let gg = cDark.g + (cLight.g - cDark.g) * tone;
      let bb = cDark.b + (cLight.b - cDark.b) * tone;

      // Darken knot rings
      if (knotShade > 0) {
        const ks = knotShade * 0.62;
        rr = rr * (1 - ks) + cDark.r * 0.38 * ks;
        gg = gg * (1 - ks) + cDark.g * 0.35 * ks;
        bb = bb * (1 - ks) + cDark.b * 0.32 * ks;
      }

      // Butt-joint & horizontal bevel seams between planks
      const jointDist = includeSeams ? Math.abs(x - rowJointX[r]) : 99;
      let seamMask = 0;
      if (seamDistY < 3.0) seamMask = Math.max(seamMask, 1.0 - seamDistY / 3.0);
      if (jointDist < 2.2) seamMask = Math.max(seamMask, 1.0 - jointDist / 2.2);

      // Tiny recessed nail heads near butt-joints
      let nail = 0;
      if (includeSeams && jointDist > 6 && jointDist < 12) {
        const ny1 = Math.abs(localY - rowH * 0.28);
        const ny2 = Math.abs(localY - rowH * 0.72);
        if (ny1 < 2.6 || ny2 < 2.6) nail = 1;
      }

      if (seamMask > 0) {
        const s = seamMask * 0.78;
        rr *= 1 - s;
        gg *= 1 - s;
        bb *= 1 - s;
      }
      if (nail) {
        rr *= 0.36; gg *= 0.34; bb *= 0.32;
      }

      const idx = (y * w + x) * 4;
      imgCol.data[idx] = Math.round(clamp(rr, 0, 1) * 255);
      imgCol.data[idx + 1] = Math.round(clamp(gg, 0, 1) * 255);
      imgCol.data[idx + 2] = Math.round(clamp(bb, 0, 1) * 255);
      imgCol.data[idx + 3] = 255;

      const bumpVal = clamp(0.55 + (tone - 0.5) * 0.45 - seamMask * 0.52 - knotShade * 0.22 - nail * 0.3, 0, 1);
      const bByte = Math.round(bumpVal * 255);
      imgBmp.data[idx] = imgBmp.data[idx + 1] = imgBmp.data[idx + 2] = bByte;
      imgBmp.data[idx + 3] = 255;

      const rghVal = clamp(0.76 + (1.0 - tone) * 0.14 + seamMask * 0.18 + knotShade * 0.08, 0.62, 0.98);
      const rByte = Math.round(rghVal * 255);
      imgRgh.data[idx] = imgRgh.data[idx + 1] = imgRgh.data[idx + 2] = rByte;
      imgRgh.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(imgCol, 0, 0);
  btx.putImageData(imgBmp, 0, 0);
  rtx.putImageData(imgRgh, 0, 0);

  return {
    map: configureTiledTexture(colC, 1, 1, true),
    bumpMap: configureTiledTexture(bmpC, 1, 1, false),
    roughnessMap: configureTiledTexture(rghC, 1, 1, false),
  };
}

function createThatchRoofMaps() {
  const rand = createPRNG(4409);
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

  // Base warm golden-brown straw bed matching Stage 03 overhang fringes
  ctx.fillStyle = '#997743';
  ctx.fillRect(0, 0, w, h);
  btx.fillStyle = '#5c5c5c';
  btx.fillRect(0, 0, w, h);
  rtx.fillStyle = '#e8e8e8';
  rtx.fillRect(0, 0, w, h);

  const courses = 7;
  const cH = h / courses;
  const tones = ['#a8864d', '#b89457', '#8a6b3b', '#c4a060', '#7c5f34', '#9e7d47'];

  for (let row = 0; row < courses; row++) {
    const yBase = row * cH;
    // Soft dark overhang shadow line under each overlapping bundle tier
    const grad = ctx.createLinearGradient(0, yBase, 0, yBase + 26);
    grad.addColorStop(0, 'rgba(38, 26, 12, 0.58)');
    grad.addColorStop(1, 'rgba(38, 26, 12, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, yBase, w, 26);

    const bGrad = btx.createLinearGradient(0, yBase, 0, yBase + 22);
    bGrad.addColorStop(0, '#222222');
    bGrad.addColorStop(1, '#787878');
    btx.fillStyle = bGrad;
    btx.fillRect(0, yBase, w, 22);

    // Dense layered downward straw stalks within each course
    for (let i = 0; i < 650; i++) {
      const x = range(rand, 0, w);
      const y0 = yBase + range(rand, -10, cH * 0.45);
      const len = cH * range(rand, 0.65, 1.18);
      const sway = range(rand, -6, 6);
      const col = tones[Math.floor(rand() * tones.length)];
      const lw = range(rand, 1.5, 3.6);

      // Wrap across horizontal seam for seamless tiling
      for (const ox of x < 12 ? [0, w] : x > w - 12 ? [0, -w] : [0]) {
        ctx.strokeStyle = col;
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.moveTo(x + ox, y0);
        ctx.quadraticCurveTo(x + ox + sway * 0.5, y0 + len * 0.5, x + ox + sway, y0 + len);
        ctx.stroke();

        const bv = Math.round(range(rand, 105, 240));
        btx.strokeStyle = `rgb(${bv},${bv},${bv})`;
        btx.lineWidth = lw;
        btx.beginPath();
        btx.moveTo(x + ox, y0);
        btx.lineTo(x + ox + sway, y0 + len);
        btx.stroke();

        const rv = Math.round(range(rand, 205, 248));
        rtx.strokeStyle = `rgb(${rv},${rv},${rv})`;
        rtx.lineWidth = lw;
        rtx.beginPath();
        rtx.moveTo(x + ox, y0);
        rtx.lineTo(x + ox + sway, y0 + len);
        rtx.stroke();
      }
    }
  }

  return {
    map: configureTiledTexture(colC, 2.2, 1.8, true),
    bumpMap: configureTiledTexture(bmpC, 2.2, 1.8, false),
    roughnessMap: configureTiledTexture(rghC, 2.2, 1.8, false),
  };
}

function createTerracottaMaps() {
  const rand = createPRNG(4513);
  const w = 256;
  const h = 256;
  const colC = document.createElement('canvas');
  const bmpC = document.createElement('canvas');
  colC.width = bmpC.width = w;
  colC.height = bmpC.height = h;
  const ctx = colC.getContext('2d');
  const btx = bmpC.getContext('2d');

  ctx.fillStyle = '#c4603c';
  ctx.fillRect(0, 0, w, h);
  btx.fillStyle = '#808080';
  btx.fillRect(0, 0, w, h);

  // Subtle wheel-thrown clay horizontal ribs + mineral speckles
  for (let y = 0; y < h; y++) {
    const rib = Math.sin(y * 0.36) * 0.5 + 0.5;
    const band = fbm2D(y * 0.08, 1.3, 2, 2.0, 0.5, 4513);
    ctx.fillStyle = `rgba(${band > 0.52 ? 225 : 118}, ${band > 0.52 ? 140 : 52}, ${band > 0.52 ? 98 : 30}, ${0.09 + rib * 0.06})`;
    ctx.fillRect(0, y, w, 1);
    const bv = Math.round(115 + rib * 42);
    btx.fillStyle = `rgb(${bv},${bv},${bv})`;
    btx.fillRect(0, y, w, 1);
  }
  for (let i = 0; i < 900; i++) {
    const x = range(rand, 0, w);
    const y = range(rand, 0, h);
    ctx.fillStyle = rand() < 0.5 ? 'rgba(85,38,22,0.16)' : 'rgba(232,188,150,0.14)';
    ctx.fillRect(x, y, range(rand, 1, 3), range(rand, 1, 3));
  }
  return {
    map: configureTiledTexture(colC, 1, 1, true),
    bumpMap: configureTiledTexture(bmpC, 1, 1, false),
  };
}

function createRopeMaps() {
  const w = 128;
  const h = 128;
  const colC = document.createElement('canvas');
  const bmpC = document.createElement('canvas');
  colC.width = bmpC.width = w;
  colC.height = bmpC.height = h;
  const ctx = colC.getContext('2d');
  const btx = bmpC.getContext('2d');
  const ic = ctx.createImageData(w, h);
  const ib = btx.createImageData(w, h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const strand = Math.sin((x / w) * Math.PI * 2 * 6 + (y / h) * Math.PI * 2 * 3) * 0.5 + 0.5;
      const fiber = fbm2D((x / w) * 18, (y / h) * 10, 2, 2.0, 0.5, 4601);
      const t = clamp(strand * 0.65 + fiber * 0.35, 0, 1);
      const idx = (y * w + x) * 4;
      ic.data[idx] = Math.round((0.46 + t * 0.32) * 255);
      ic.data[idx + 1] = Math.round((0.39 + t * 0.27) * 255);
      ic.data[idx + 2] = Math.round((0.28 + t * 0.19) * 255);
      ic.data[idx + 3] = 255;
      const bv = Math.round(t * 255);
      ib.data[idx] = ib.data[idx + 1] = ib.data[idx + 2] = bv;
      ib.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(ic, 0, 0);
  btx.putImageData(ib, 0, 0);
  return {
    map: configureTiledTexture(colC, 6, 1, true),
    bumpMap: configureTiledTexture(bmpC, 6, 1, false),
  };
}

function createLanternMesh(mats, hanging = true) {
  const g = new THREE.Group();

  // Top cap
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.125, 0.055, 6), mats.iron);
  cap.position.y = 0.12;
  cap.castShadow = true;
  g.add(cap);

  // Cream glass core (unlit baseline -> glowing amber in Stage 11)
  const core = new THREE.Mesh(new THREE.CylinderGeometry(0.078, 0.068, 0.165, 6), mats.lanternCore);
  core.position.y = 0.02;
  g.add(core);

  // Base plate
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.105, 0.036, 6), mats.iron);
  base.position.y = -0.075;
  base.castShadow = true;
  g.add(base);

  // 4 thin corner struts
  const strutGeo = new THREE.BoxGeometry(0.014, 0.18, 0.014);
  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) / 2 + Math.PI / 4;
    const strut = new THREE.Mesh(strutGeo, mats.iron);
    strut.position.set(Math.cos(ang) * 0.088, 0.02, Math.sin(ang) * 0.088);
    g.add(strut);
  }

  if (hanging) {
    const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.24, 5), mats.iron);
    chain.position.y = 0.25;
    g.add(chain);
  } else {
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.08, 6), mats.iron);
    stem.position.y = -0.12;
    g.add(stem);
  }

  g.userData.coreMesh = core;
  return g;
}

function createFourPaneWindow(width, height, mats) {
  const g = new THREE.Group();
  const frameDepth = 0.12;
  const bar = 0.065;

  // Recessed dark-blue glass (baseline -> warm interior glow in Stage 11)
  const glass = new THREE.Mesh(new THREE.BoxGeometry(width - bar, height - bar, 0.03), mats.glass);
  glass.position.z = -0.01;
  g.add(glass);

  // Outer frame pieces
  const top = new THREE.Mesh(new THREE.BoxGeometry(width + 0.06, bar, frameDepth), mats.woodTrim);
  top.position.set(0, height / 2 - bar / 2, 0.01);
  top.castShadow = true;
  g.add(top);

  const bot = new THREE.Mesh(new THREE.BoxGeometry(width + 0.12, bar * 1.15, frameDepth + 0.06), mats.woodTrim);
  bot.position.set(0, -height / 2 + bar / 2, 0.03);
  bot.castShadow = true;
  g.add(bot);

  const left = new THREE.Mesh(new THREE.BoxGeometry(bar, height, frameDepth), mats.woodTrim);
  left.position.set(-width / 2 + bar / 2, 0, 0.01);
  left.castShadow = true;
  g.add(left);

  const right = new THREE.Mesh(new THREE.BoxGeometry(bar, height, frameDepth), mats.woodTrim);
  right.position.set(width / 2 - bar / 2, 0, 0.01);
  right.castShadow = true;
  g.add(right);

  // Cross mullions creating 4 crisp panes
  const vMul = new THREE.Mesh(new THREE.BoxGeometry(0.038, height - bar, 0.055), mats.woodTrim);
  vMul.position.z = 0.025;
  vMul.castShadow = true;
  g.add(vMul);

  const hMul = new THREE.Mesh(new THREE.BoxGeometry(width - bar, 0.038, 0.055), mats.woodTrim);
  hMul.position.z = 0.025;
  hMul.castShadow = true;
  g.add(hMul);

  g.userData.glassMesh = glass;
  return g;
}

function createTerracottaPot(mats) {
  const g = new THREE.Group();
  const profile = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.14, 0.0),
    new THREE.Vector2(0.21, 0.30),
    new THREE.Vector2(0.23, 0.36),
    new THREE.Vector2(0.235, 0.42),
    new THREE.Vector2(0.20, 0.42),
    new THREE.Vector2(0.185, 0.35),
    new THREE.Vector2(0.0, 0.35),
  ];
  const potGeo = new THREE.LatheGeometry(profile, 14);
  const pot = new THREE.Mesh(potGeo, mats.terracotta);
  pot.castShadow = true;
  pot.receiveShadow = true;
  g.add(pot);

  // Soil disc
  const soil = new THREE.Mesh(new THREE.CylinderGeometry(0.185, 0.185, 0.04, 10), mats.soil);
  soil.position.y = 0.355;
  soil.receiveShadow = true;
  g.add(soil);

  // Cute low-poly baseline sprout plant (upgraded to alpha-masked fern in Stage 03)
  const potPlantBase = new THREE.Group();
  const leafGeo = new THREE.ConeGeometry(0.12, 0.38, 4);
  for (let i = 0; i < 5; i++) {
    const ang = (i / 5) * Math.PI * 2 + 0.3;
    const leaf = new THREE.Mesh(leafGeo, mats.potPlant);
    leaf.position.set(Math.cos(ang) * 0.07, 0.50, Math.sin(ang) * 0.07);
    leaf.rotation.set(Math.sin(ang) * 0.45, ang, -Math.cos(ang) * 0.45);
    leaf.castShadow = true;
    potPlantBase.add(leaf);
  }
  g.add(potPlantBase);
  g.userData.potPlantBase = potPlantBase;
  return g;
}

function createThatchFringeTexture() {
  const rand = createPRNG(9311);
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  // Solid base top band tucked under fascia, breaking into dense ragged drooping straw tufts
  const colTones = ['#9e7d47', '#b28f54', '#866838', '#c09c5f', '#7a5d32'];
  for (let x = 0; x < w; x += 2) {
    // Scalloped hanging silhouette height (seamless horizontal wrap via sine waves + jitter)
    const wave =
      Math.sin((x / w) * Math.PI * 2 * 7) * 14 +
      Math.sin((x / w) * Math.PI * 2 * 19 + 1.2) * 9 +
      Math.sin((x / w) * Math.PI * 2 * 41 + 0.5) * 6;
    const len = Math.max(24, Math.min(h - 4, 58 + wave + range(rand, -18, 28)));
    ctx.strokeStyle = colTones[Math.floor(rand() * colTones.length)];
    ctx.lineWidth = range(rand, 2.2, 4.4);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.quadraticCurveTo(x + range(rand, -4, 4), len * 0.55, x + range(rand, -7, 7), len);
    ctx.stroke();
  }
  // Fill dense dark shadow undercut at top edge so silhouette reads thick & layered
  for (let i = 0; i < 420; i++) {
    const x = range(rand, 0, w);
    const len = range(rand, 18, 92);
    ctx.strokeStyle = i % 3 === 0 ? '#6e522c' : colTones[Math.floor(rand() * colTones.length)];
    ctx.lineWidth = range(rand, 1.5, 3.2);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + range(rand, -6, 6), len);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

export function buildCabinAndBridge(scene) {
  const root = new THREE.Group();
  root.name = 'architecture-group';

  const mats = {
    woodWall: new THREE.MeshStandardMaterial({ color: '#9c6a43', roughness: 0.86, metalness: 0.0 }),
    woodDeck: new THREE.MeshStandardMaterial({ color: '#8a5d3b', roughness: 0.88, metalness: 0.0 }),
    woodDark: new THREE.MeshStandardMaterial({ color: '#5f3e26', roughness: 0.9, metalness: 0.0 }),
    woodTrim: new THREE.MeshStandardMaterial({ color: '#6b472b', roughness: 0.84, metalness: 0.0 }),
    woodBridge: new THREE.MeshStandardMaterial({ color: '#8f633e', roughness: 0.88, metalness: 0.0 }),
    roof: new THREE.MeshStandardMaterial({ color: '#b59257', roughness: 0.94, metalness: 0.0 }),
    roofEdge: new THREE.MeshStandardMaterial({ color: '#8c6e3d', roughness: 0.95, metalness: 0.0 }),
    rope: new THREE.MeshStandardMaterial({ color: '#a8926d', roughness: 0.96, metalness: 0.0 }),
    iron: new THREE.MeshStandardMaterial({ color: '#2b2826', roughness: 0.65, metalness: 0.35 }),
    glass: new THREE.MeshStandardMaterial({ color: '#1b385a', roughness: 0.25, metalness: 0.15 }),
    lanternCore: new THREE.MeshStandardMaterial({ color: '#f3ebd4', roughness: 0.72, metalness: 0.0 }),
    terracotta: new THREE.MeshStandardMaterial({ color: '#c4603c', roughness: 0.82, metalness: 0.0 }),
    soil: new THREE.MeshStandardMaterial({ color: '#453322', roughness: 0.98, metalness: 0.0 }),
    potPlant: new THREE.MeshStandardMaterial({ color: '#487f39', roughness: 0.88, metalness: 0.0, flatShading: true }),
    brass: new THREE.MeshStandardMaterial({ color: '#c29b4e', roughness: 0.38, metalness: 0.6 }),
  };

  // --- Stage 04 Procedural PBR Material Set (instant swap inside wipe window) ---
  const wallMaps = createWoodPlankMaps(4001, '#9e6b43', '#6b4426', 8, true);
  wallMaps.map.repeat.set(1.4, 1.0);
  wallMaps.bumpMap.repeat.set(1.4, 1.0);
  wallMaps.roughnessMap.repeat.set(1.4, 1.0);

  const deckMaps = createWoodPlankMaps(4109, '#8c5f3c', '#5a3a21', 4, false);
  const darkTimberMaps = createWoodPlankMaps(4211, '#684329', '#3f2716', 3, false);
  const trimTimberMaps = createWoodPlankMaps(4273, '#764e30', '#482d1a', 3, false);
  const bridgeMaps = createWoodPlankMaps(4337, '#946741', '#5f3e24', 3, false);
  const thatchMaps = createThatchRoofMaps();
  const clayMaps = createTerracottaMaps();
  const ropeMaps = createRopeMaps();

  const texMats = {
    woodWall: new THREE.MeshStandardMaterial({
      map: wallMaps.map,
      bumpMap: wallMaps.bumpMap,
      bumpScale: 0.045,
      roughnessMap: wallMaps.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
    }),
    woodDeck: new THREE.MeshStandardMaterial({
      map: deckMaps.map,
      bumpMap: deckMaps.bumpMap,
      bumpScale: 0.032,
      roughnessMap: deckMaps.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
    }),
    woodDark: new THREE.MeshStandardMaterial({
      map: darkTimberMaps.map,
      bumpMap: darkTimberMaps.bumpMap,
      bumpScale: 0.035,
      roughnessMap: darkTimberMaps.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
    }),
    woodTrim: new THREE.MeshStandardMaterial({
      map: trimTimberMaps.map,
      bumpMap: trimTimberMaps.bumpMap,
      bumpScale: 0.028,
      roughnessMap: trimTimberMaps.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
    }),
    woodBridge: new THREE.MeshStandardMaterial({
      map: bridgeMaps.map,
      bumpMap: bridgeMaps.bumpMap,
      bumpScale: 0.038,
      roughnessMap: bridgeMaps.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
    }),
    roof: new THREE.MeshStandardMaterial({
      map: thatchMaps.map,
      bumpMap: thatchMaps.bumpMap,
      bumpScale: 0.075,
      roughnessMap: thatchMaps.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
    }),
    roofEdge: new THREE.MeshStandardMaterial({
      map: darkTimberMaps.map,
      color: '#a88958',
      bumpMap: darkTimberMaps.bumpMap,
      bumpScale: 0.03,
      roughness: 0.94,
      metalness: 0.0,
    }),
    rope: new THREE.MeshStandardMaterial({
      map: ropeMaps.map,
      bumpMap: ropeMaps.bumpMap,
      bumpScale: 0.035,
      roughness: 0.96,
      metalness: 0.0,
    }),
    terracotta: new THREE.MeshStandardMaterial({
      map: clayMaps.map,
      bumpMap: clayMaps.bumpMap,
      bumpScale: 0.018,
      roughness: 0.84,
      metalness: 0.0,
    }),
  };

  const matSwapMap = new Map([
    [mats.woodWall, texMats.woodWall],
    [mats.woodDeck, texMats.woodDeck],
    [mats.woodDark, texMats.woodDark],
    [mats.woodTrim, texMats.woodTrim],
    [mats.woodBridge, texMats.woodBridge],
    [mats.roof, texMats.roof],
    [mats.roofEdge, texMats.roofEdge],
    [mats.rope, texMats.rope],
    [mats.terracotta, texMats.terracotta],
  ]);
  const swappableMeshes = [];

  const lanterns = [];
  const windows = [];

  // ==================== STILTED CABIN ====================
  const cabin = new THREE.Group();
  cabin.name = 'cabin-group';
  cabin.position.copy(ANCHORS.cabinPos);
  cabin.rotation.y = ANCHORS.cabinRotY;
  root.add(cabin);

  const deckY = ANCHORS.deckY; // 2.45
  const deckW = 3.95; // X in [-1.975, +1.975]
  const deckZMin = -2.0;
  const deckZMax = 2.15;
  const deckD = deckZMax - deckZMin;
  const deckZMid = (deckZMin + deckZMax) * 0.5;

  // Stilts (3x3 under cabin + extra porch corners) reaching deep into bank
  const stiltX = [-1.72, 0.0, 1.72];
  const stiltZ = [-1.75, 0.35, 1.98];
  const stiltGeo = new THREE.CylinderGeometry(0.11, 0.125, deckY + 1.15, 7);
  for (const sx of stiltX) {
    for (const sz of stiltZ) {
      const stilt = new THREE.Mesh(stiltGeo, mats.woodDark);
      stilt.position.set(sx, (deckY - 1.15) * 0.5, sz);
      stilt.castShadow = true;
      stilt.receiveShadow = true;
      cabin.add(stilt);
    }
  }

  // Sub-deck cross beams & joists (great for Step 06 GTAO joints)
  const beamXGeo = new THREE.BoxGeometry(deckW + 0.06, 0.18, 0.16);
  for (const sz of stiltZ) {
    const beam = new THREE.Mesh(beamXGeo, mats.woodDark);
    beam.position.set(0, deckY - 0.18, sz);
    beam.castShadow = true;
    beam.receiveShadow = true;
    cabin.add(beam);
  }
  const beamZGeo = new THREE.BoxGeometry(0.14, 0.16, deckD);
  for (const sx of stiltX) {
    const joist = new THREE.Mesh(beamZGeo, mats.woodDark);
    joist.position.set(sx, deckY - 0.14, deckZMid);
    joist.castShadow = true;
    joist.receiveShadow = true;
    cabin.add(joist);
  }

  // Deck floor planks (discrete boards for crisp shadow seams & later procedural wood grain)
  const deckPlankCount = 18;
  const plankDepth = deckD / deckPlankCount;
  const plankGeo = new THREE.BoxGeometry(deckW, 0.09, plankDepth - 0.018);
  for (let i = 0; i < deckPlankCount; i++) {
    const plank = new THREE.Mesh(plankGeo, mats.woodDeck);
    plank.position.set(0, deckY - 0.045, deckZMin + (i + 0.5) * plankDepth);
    plank.castShadow = true;
    plank.receiveShadow = true;
    cabin.add(plank);
  }

  // Enclosed cabin body
  const wallH = 2.25;
  const bodyW = 3.7;
  const bodyZMin = -1.88;
  const bodyZMax = 0.72;
  const bodyD = bodyZMax - bodyZMin;
  const bodyZMid = (bodyZMin + bodyZMax) * 0.5;

  const walls = new THREE.Mesh(new THREE.BoxGeometry(bodyW, wallH, bodyD), mats.woodWall);
  walls.position.set(0, deckY + wallH * 0.5, bodyZMid);
  walls.castShadow = true;
  walls.receiveShadow = true;
  cabin.add(walls);

  // Corner vertical trim posts
  const cornerPostGeo = new THREE.BoxGeometry(0.14, wallH + 0.05, 0.14);
  for (const sx of [-bodyW / 2, bodyW / 2]) {
    for (const sz of [bodyZMin, bodyZMax]) {
      const cp = new THREE.Mesh(cornerPostGeo, mats.woodTrim);
      cp.position.set(sx, deckY + wallH * 0.5, sz);
      cp.castShadow = true;
      cp.receiveShadow = true;
      cabin.add(cp);
    }
  }

  // Triangular gable walls (ridge aligned flush with roofPeakZ)
  const roofPeakZ = -0.52;
  const roofPeakY = 6.52;
  const gableShape = new THREE.Shape();
  gableShape.moveTo(bodyZMin, deckY + wallH);
  gableShape.lineTo(bodyZMax, deckY + wallH);
  gableShape.lineTo(roofPeakZ, roofPeakY - 0.14);
  gableShape.closePath();

  const gableGeo = new THREE.ExtrudeGeometry(gableShape, { depth: bodyW, bevelEnabled: false });
  // ExtrudeGeometry extrudes along +Z from x,y shape; rotate so shape X maps to local Z
  gableGeo.rotateY(-Math.PI / 2);
  gableGeo.translate(bodyW / 2, 0, 0);
  const gableMesh = new THREE.Mesh(gableGeo, mats.woodWall);
  gableMesh.castShadow = true;
  gableMesh.receiveShadow = true;
  cabin.add(gableMesh);

  // Front porch roof support posts (from deck up to front roof eave beam)
  const eaveFrontZ = 2.02;
  const eaveFrontY = deckY + wallH - 0.12; // 4.58
  const porchPostXs = [-1.86, -0.62, 0.42, 1.86];
  const porchPostGeo = new THREE.BoxGeometry(0.13, eaveFrontY - deckY, 0.13);
  for (const px of porchPostXs) {
    const post = new THREE.Mesh(porchPostGeo, mats.woodTrim);
    post.position.set(px, deckY + (eaveFrontY - deckY) * 0.5, eaveFrontZ);
    post.castShadow = true;
    post.receiveShadow = true;
    cabin.add(post);
  }

  // Horizontal front porch header beam + angled knee braces
  const headerBeam = new THREE.Mesh(new THREE.BoxGeometry(deckW, 0.16, 0.16), mats.woodDark);
  headerBeam.position.set(0, eaveFrontY + 0.04, eaveFrontZ);
  headerBeam.castShadow = true;
  headerBeam.receiveShadow = true;
  cabin.add(headerBeam);

  // Pitched gabled roof overhanging porch (+Z) and back (-Z)
  const roofW = deckW + 0.92;
  const roofFrontZ = 2.66;
  const roofBackZ = -2.48;
  const roofFrontY = 4.22;
  const roofBackY = 4.42;

  function addRoofSlope(zA, yA, zB, yB) {
    const dz = zB - zA;
    const dy = yB - yA;
    const len = Math.hypot(dz, dy);
    const ang = Math.atan2(dy, dz);
    const slope = new THREE.Mesh(new THREE.BoxGeometry(roofW, 0.24, len), mats.roof);
    slope.position.set(0, (yA + yB) * 0.5 + 0.08, (zA + zB) * 0.5);
    slope.rotation.x = -ang;
    slope.castShadow = true;
    slope.receiveShadow = true;
    cabin.add(slope);

    // Subtle fascia board along lower drip edge
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(roofW + 0.04, 0.2, 0.06), mats.roofEdge);
    fascia.position.set(0, yB - 0.02, zB);
    fascia.castShadow = true;
    fascia.receiveShadow = true;
    cabin.add(fascia);
  }

  addRoofSlope(roofPeakZ, roofPeakY, roofFrontZ, roofFrontY);
  addRoofSlope(roofPeakZ, roofPeakY, roofBackZ, roofBackY);

  // Exposed ridge cap beam
  const ridgeCap = new THREE.Mesh(new THREE.BoxGeometry(roofW + 0.12, 0.26, 0.28), mats.roofEdge);
  ridgeCap.position.set(0, roofPeakY + 0.16, roofPeakZ);
  ridgeCap.castShadow = true;
  ridgeCap.receiveShadow = true;
  cabin.add(ridgeCap);

  // Stage 03: Ragged alpha-masked thatched overhang fringes lining lower eaves & gable edges
  const roofFringeGroup = new THREE.Group();
  roofFringeGroup.name = 'stage03-roof-thatch-fringe';
  roofFringeGroup.visible = false;
  const fringeTex = createThatchFringeTexture();
  fringeTex.repeat.set(3, 1);
  const fringeMat = new THREE.MeshStandardMaterial({
    map: fringeTex,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    roughness: 0.94,
    metalness: 0.0,
  });

  // Hanging curtain strips along front porch eave & back eave
  const fringeFrontGeo = new THREE.PlaneGeometry(roofW + 0.14, 0.42, 10, 1);
  const fringeFrontA = new THREE.Mesh(fringeFrontGeo, fringeMat);
  fringeFrontA.position.set(0, roofFrontY - 0.16, roofFrontZ + 0.05);
  fringeFrontA.rotation.x = 0.24;
  fringeFrontA.castShadow = true;
  fringeFrontA.receiveShadow = true;
  roofFringeGroup.add(fringeFrontA);

  // Second staggered layer slightly tucked back for plush thatched depth
  const fringeFrontB = new THREE.Mesh(fringeFrontGeo, fringeMat);
  fringeFrontB.position.set(0.08, roofFrontY - 0.06, roofFrontZ - 0.02);
  fringeFrontB.rotation.x = 0.52;
  fringeFrontB.castShadow = true;
  roofFringeGroup.add(fringeFrontB);

  const fringeBack = new THREE.Mesh(fringeFrontGeo, fringeMat);
  fringeBack.position.set(0, roofBackY - 0.16, roofBackZ - 0.05);
  fringeBack.rotation.y = Math.PI;
  fringeBack.rotation.x = -0.24;
  fringeBack.castShadow = true;
  roofFringeGroup.add(fringeBack);

  // Ragged thatch strips sloping along left & right gable overhang edges
  const sideLenFront = Math.hypot(roofFrontZ - roofPeakZ, roofPeakY - roofFrontY);
  const sideAngFront = Math.atan2(roofPeakY - roofFrontY, roofFrontZ - roofPeakZ);
  const sideLenBack = Math.hypot(roofBackZ - roofPeakZ, roofPeakY - roofBackY);
  const sideAngBack = Math.atan2(roofPeakY - roofBackY, roofPeakZ - roofBackZ);
  const sideFringeTex = fringeTex.clone();
  sideFringeTex.needsUpdate = true;
  sideFringeTex.repeat.set(2, 1);
  const sideFringeMat = fringeMat.clone();
  sideFringeMat.map = sideFringeTex;

  for (const sx of [-roofW * 0.5 - 0.03, roofW * 0.5 + 0.03]) {
    const sf = new THREE.Mesh(new THREE.PlaneGeometry(sideLenFront + 0.12, 0.30), sideFringeMat);
    sf.position.set(sx, (roofPeakY + roofFrontY) * 0.5 - 0.06, (roofPeakZ + roofFrontZ) * 0.5);
    sf.rotation.order = 'YXZ';
    sf.rotation.y = sx < 0 ? -Math.PI / 2 : Math.PI / 2;
    sf.rotation.z = sx < 0 ? -sideAngFront : sideAngFront;
    sf.castShadow = true;
    roofFringeGroup.add(sf);

    const sb = new THREE.Mesh(new THREE.PlaneGeometry(sideLenBack + 0.12, 0.30), sideFringeMat);
    sb.position.set(sx, (roofPeakY + roofBackY) * 0.5 - 0.06, (roofPeakZ + roofBackZ) * 0.5);
    sb.rotation.order = 'YXZ';
    sb.rotation.y = sx < 0 ? -Math.PI / 2 : Math.PI / 2;
    sb.rotation.z = sx < 0 ? sideAngBack : -sideAngBack;
    sb.castShadow = true;
    roofFringeGroup.add(sb);
  }
  cabin.add(roofFringeGroup);

  // Porch railings & balusters (gap at X in [-0.62, +0.42] for stairs)
  function addRailingSegment(x1, z1, x2, z2) {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    const ang = Math.atan2(dx, dz);
    const seg = new THREE.Group();
    seg.position.set((x1 + x2) * 0.5, deckY, (z1 + z2) * 0.5);
    seg.rotation.y = ang;

    const topRail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.075, len), mats.woodTrim);
    topRail.position.y = 0.88;
    topRail.castShadow = true;
    topRail.receiveShadow = true;
    seg.add(topRail);

    const botRail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, len), mats.woodTrim);
    botRail.position.y = 0.14;
    botRail.castShadow = true;
    botRail.receiveShadow = true;
    seg.add(botRail);

    const count = Math.max(2, Math.floor(len / 0.19));
    const balGeo = new THREE.BoxGeometry(0.042, 0.72, 0.042);
    for (let i = 1; i < count; i++) {
      const f = i / count - 0.5;
      const b = new THREE.Mesh(balGeo, mats.woodWall);
      b.position.set(0, 0.51, f * len);
      b.castShadow = true;
      b.receiveShadow = true;
      seg.add(b);
    }
    cabin.add(seg);
  }

  // Front left railing (featured tightly in Step 05!)
  addRailingSegment(-1.86, eaveFrontZ, -0.62, eaveFrontZ);
  // Front right railing (behind hero terracotta pot!)
  addRailingSegment(0.42, eaveFrontZ, 1.86, eaveFrontZ);
  // Left side porch railing
  addRailingSegment(-1.86, bodyZMax, -1.86, eaveFrontZ);
  // Right side porch railing
  addRailingSegment(1.86, bodyZMax, 1.86, eaveFrontZ);

  // Front door (centered with stair gap X = -0.1)
  const door = new THREE.Group();
  door.position.set(-0.1, deckY + 0.96, bodyZMax + 0.02);
  const doorSlab = new THREE.Mesh(new THREE.BoxGeometry(0.84, 1.9, 0.07), mats.woodDark);
  doorSlab.castShadow = true;
  doorSlab.receiveShadow = true;
  door.add(doorSlab);
  const doorFrameTop = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.09, 0.11), mats.woodTrim);
  doorFrameTop.position.y = 0.96;
  door.add(doorFrameTop);
  const doorFrameL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.96, 0.11), mats.woodTrim);
  doorFrameL.position.x = -0.45;
  door.add(doorFrameL);
  const doorFrameR = doorFrameL.clone();
  doorFrameR.position.x = 0.45;
  door.add(doorFrameR);
  const doorWin = createFourPaneWindow(0.48, 0.52, mats);
  doorWin.position.set(0, 0.42, 0.055);
  door.add(doorWin);
  windows.push(doorWin);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), mats.brass);
  knob.position.set(0.28, -0.05, 0.065);
  door.add(knob);
  cabin.add(door);

  // Front-right 4-pane window
  const winFrontR = createFourPaneWindow(0.86, 0.92, mats);
  winFrontR.position.set(1.08, deckY + 1.24, bodyZMax + 0.02);
  cabin.add(winFrontR);
  windows.push(winFrontR);

  // Front-left 4-pane window
  const winFrontL = createFourPaneWindow(0.82, 0.92, mats);
  winFrontL.position.set(-1.14, deckY + 1.24, bodyZMax + 0.02);
  cabin.add(winFrontL);
  windows.push(winFrontL);

  // Right-side wall 4-pane window facing pool & waterfalls
  const winSideR = createFourPaneWindow(0.96, 0.96, mats);
  winSideR.position.set(bodyW / 2 + 0.02, deckY + 1.26, -0.58);
  winSideR.rotation.y = Math.PI / 2;
  cabin.add(winSideR);
  windows.push(winSideR);

  // Hero terracotta pot on front-right porch corner (visible in Steps 04 & 05!)
  const terracottaPot = createTerracottaPot(mats);
  terracottaPot.position.set(1.26, deckY, 1.66);
  cabin.add(terracottaPot);

  // Front wooden stairs descending from X = -0.1, Z = 2.02 down to dry bank
  const stairCenterX = -0.1;
  const stairW = 0.98;
  const stairTopZ = eaveFrontZ;
  const stairBotZ = 4.05;
  // Compute world ground height at bottom of stairs
  const cR = Math.cos(ANCHORS.cabinRotY);
  const sR = Math.sin(ANCHORS.cabinRotY);
  const landingWX = ANCHORS.cabinPos.x + stairCenterX * cR + stairBotZ * sR;
  const landingWZ = ANCHORS.cabinPos.z - stairCenterX * sR + stairBotZ * cR;
  const stairBotY = Math.max(0.65, getGroundHeight(landingWX, landingWZ));

  const rise = deckY - stairBotY;
  const run = stairBotZ - stairTopZ;
  const stairLen = Math.hypot(run, rise);
  const stairPitch = Math.atan2(rise, run);

  // Twin side stringers
  const stringerGeo = new THREE.BoxGeometry(0.085, 0.22, stairLen + 0.15);
  for (const sx of [stairCenterX - stairW * 0.5, stairCenterX + stairW * 0.5]) {
    const str = new THREE.Mesh(stringerGeo, mats.woodDark);
    str.position.set(sx, (deckY + stairBotY) * 0.5 - 0.12, (stairTopZ + stairBotZ) * 0.5);
    str.rotation.x = stairPitch;
    str.castShadow = true;
    str.receiveShadow = true;
    cabin.add(str);

    // Bottom newel post
    const np = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.25, 0.12), mats.woodTrim);
    np.position.set(sx, stairBotY + 0.52, stairBotZ);
    np.castShadow = true;
    np.receiveShadow = true;
    cabin.add(np);

    // Sloped handrail
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.065, stairLen + 0.12), mats.woodTrim);
    rail.position.set(sx, (deckY + stairBotY) * 0.5 + 0.88, (stairTopZ + stairBotZ) * 0.5);
    rail.rotation.x = stairPitch;
    rail.castShadow = true;
    rail.receiveShadow = true;
    cabin.add(rail);

    // Vertical stair balusters
    for (let i = 1; i <= 4; i++) {
      const f = i / 5;
      const bz = stairTopZ + run * f;
      const by = deckY - rise * f;
      const bal = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.88, 0.04), mats.woodWall);
      bal.position.set(sx, by + 0.44, bz);
      bal.castShadow = true;
      cabin.add(bal);
    }
  }

  // Stair treads
  const numSteps = 7;
  const treadGeo = new THREE.BoxGeometry(stairW + 0.08, 0.06, run / numSteps + 0.07);
  for (let i = 0; i < numSteps; i++) {
    const f = (i + 0.5) / numSteps;
    const tr = new THREE.Mesh(treadGeo, mats.woodDeck);
    tr.position.set(stairCenterX, deckY - rise * f + 0.01, stairTopZ + run * f);
    tr.castShadow = true;
    tr.receiveShadow = true;
    cabin.add(tr);
  }

  // Lanterns on porch eaves & bottom stair posts
  const porchLanternL = createLanternMesh(mats, true);
  porchLanternL.position.set(-1.35, eaveFrontY - 0.5, eaveFrontZ - 0.04);
  cabin.add(porchLanternL);
  lanterns.push(porchLanternL);

  const porchLanternR = createLanternMesh(mats, true);
  porchLanternR.position.set(1.32, eaveFrontY - 0.5, eaveFrontZ - 0.04);
  cabin.add(porchLanternR);
  lanterns.push(porchLanternR);

  const stairLanternL = createLanternMesh(mats, false);
  stairLanternL.position.set(stairCenterX - stairW * 0.5, stairBotY + 1.28, stairBotZ);
  cabin.add(stairLanternL);
  lanterns.push(stairLanternL);

  const stairLanternR = createLanternMesh(mats, false);
  stairLanternR.position.set(stairCenterX + stairW * 0.5, stairBotY + 1.28, stairBotZ);
  cabin.add(stairLanternR);
  lanterns.push(stairLanternR);

  // ==================== CURVED WOODEN ROPE FOOTBRIDGE ====================
  const bridge = new THREE.Group();
  bridge.name = 'footbridge-group';
  root.add(bridge);

  const bCurve = new THREE.CatmullRomCurve3([
    ANCHORS.bridgeStart.clone(),
    ANCHORS.bridgeStart.clone().lerp(ANCHORS.bridgeMid, 0.5).add(new THREE.Vector3(0, 0.16, 0)),
    ANCHORS.bridgeMid.clone(),
    ANCHORS.bridgeMid.clone().lerp(ANCHORS.bridgeEnd, 0.5).add(new THREE.Vector3(0, 0.16, 0)),
    ANCHORS.bridgeEnd.clone(),
  ]);

  const halfBridgeW = 0.68;
  const upVec = new THREE.Vector3(0, 1, 0);

  // Two curved structural timber stringers beneath planks
  for (const side of [-1, 1]) {
    const pts = [];
    for (let i = 0; i <= 20; i++) {
      const u = i / 20;
      const p = bCurve.getPoint(u);
      const tan = bCurve.getTangent(u).normalize();
      const perp = new THREE.Vector3().crossVectors(upVec, tan).normalize();
      pts.push(p.clone().addScaledVector(perp, side * (halfBridgeW - 0.14)).add(new THREE.Vector3(0, -0.09, 0)));
    }
    const sCurve = new THREE.CatmullRomCurve3(pts);
    const sGeo = new THREE.TubeGeometry(sCurve, 28, 0.085, 6, false);
    const sMesh = new THREE.Mesh(sGeo, mats.woodDark);
    sMesh.castShadow = true;
    sMesh.receiveShadow = true;
    bridge.add(sMesh);
  }

  // Individual wooden plank treads
  const plankCount = 27;
  const bPlankGeo = new THREE.BoxGeometry(halfBridgeW * 2.08, 0.065, 0.23);
  const dummy = new THREE.Object3D();
  const bPlankInst = new THREE.InstancedMesh(bPlankGeo, mats.woodBridge, plankCount);
  bPlankInst.castShadow = true;
  bPlankInst.receiveShadow = true;

  for (let i = 0; i < plankCount; i++) {
    const u = i / (plankCount - 1);
    const p = bCurve.getPoint(u);
    const tan = bCurve.getTangent(u).normalize();
    dummy.position.copy(p);
    dummy.lookAt(p.clone().add(tan));
    dummy.updateMatrix();
    bPlankInst.setMatrixAt(i, dummy.matrix);
  }
  bPlankInst.instanceMatrix.needsUpdate = true;
  bridge.add(bPlankInst);

  // Rail posts + sagging hemp rope handrails along both sides
  const postStations = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0];
  for (const side of [-1, 1]) {
    const postTops = [];
    const postMids = [];

    for (let i = 0; i < postStations.length; i++) {
      const u = postStations[i];
      const p = bCurve.getPoint(u);
      const tan = bCurve.getTangent(u).normalize();
      const perp = new THREE.Vector3().crossVectors(upVec, tan).normalize();
      const basePos = p.clone().addScaledVector(perp, side * halfBridgeW);
      const isEnd = i === 0 || i === postStations.length - 1;
      const isMidLantern = side === -1 && i === 2;
      const postH = isEnd || isMidLantern ? 1.32 : 1.04;

      const post = new THREE.Mesh(
        new THREE.BoxGeometry(isEnd ? 0.13 : 0.095, postH + 0.55, isEnd ? 0.13 : 0.095),
        mats.woodDark
      );
      post.position.set(basePos.x, basePos.y + postH * 0.5 - 0.27, basePos.z);
      post.castShadow = true;
      post.receiveShadow = true;
      bridge.add(post);

      postTops.push(new THREE.Vector3(basePos.x, basePos.y + 0.92, basePos.z));
      postMids.push(new THREE.Vector3(basePos.x, basePos.y + 0.48, basePos.z));

      // Place unlit lanterns on entrance posts + one mid-upstream post
      if (isMidLantern || (isEnd && side === -1)) {
        const bl = createLanternMesh(mats, false);
        bl.position.set(basePos.x, basePos.y + postH + 0.16, basePos.z);
        bridge.add(bl);
        lanterns.push(bl);
      }
    }

    // Build sagging catenary rope segments between consecutive posts
    for (let i = 0; i < postTops.length - 1; i++) {
      for (const [arr, rad, sag] of [
        [postTops, 0.026, 0.11],
        [postMids, 0.018, 0.08],
      ]) {
        const a = arr[i];
        const b = arr[i + 1];
        const mid = a.clone().lerp(b, 0.5).add(new THREE.Vector3(0, -sag, 0));
        const rCurve = new THREE.CatmullRomCurve3([a, mid, b]);
        const rMesh = new THREE.Mesh(new THREE.TubeGeometry(rCurve, 10, rad, 5, false), mats.rope);
        rMesh.castShadow = true;
        bridge.add(rMesh);
      }
    }
  }

  // Timber abutment blocks embedding bridge ends firmly into the dry riverbanks
  for (const [u, sign] of [
    [0, -1],
    [1, 1],
  ]) {
    const p = bCurve.getPoint(u);
    const tan = bCurve.getTangent(u).normalize();
    const abut = new THREE.Mesh(new THREE.BoxGeometry(halfBridgeW * 2.25, 0.85, 0.52), mats.woodDark);
    abut.position.set(p.x + tan.x * sign * 0.15, p.y - 0.4, p.z + tan.z * sign * 0.15);
    abut.lookAt(abut.position.clone().add(tan));
    abut.castShadow = true;
    abut.receiveShadow = true;
    bridge.add(abut);
  }

  // Scale UVs along every timber element's longest axis so wood grain always runs lengthwise
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    if (matSwapMap.has(obj.material)) {
      swappableMeshes.push({ mesh: obj, baseMat: obj.material, texMat: matSwapMap.get(obj.material) });
    }
    const g = obj.geometry;
    if (
      g &&
      g.type === 'BoxGeometry' &&
      obj.material !== mats.roof &&
      obj.material !== mats.woodWall &&
      g.parameters
    ) {
      applyLengthwiseBoxUVs(g, g.parameters.width, g.parameters.height, g.parameters.depth, 1.85, 0.95);
    }
  });

  // Scale gable ExtrudeGeometry UVs cleanly to match wall plank height
  if (gableGeo.attributes.uv) {
    const guv = gableGeo.attributes.uv;
    for (let i = 0; i < guv.count; i++) {
      guv.setXY(i, guv.getX(i) * 0.42, guv.getY(i) * 0.45);
    }
    guv.needsUpdate = true;
  }

  // Flip balustrade woodWall pieces onto woodTrim grain? Better: balusters use woodWall's plank seams ->
  // actually give small woodWall balusters the seam-free trim timber texture so balusters read as single turned spindles!
  for (const entry of swappableMeshes) {
    const g = entry.mesh.geometry;
    if (
      entry.baseMat === mats.woodWall &&
      g?.type === 'BoxGeometry' &&
      g.parameters &&
      g.parameters.width < 0.08
    ) {
      entry.texMat = texMats.woodTrim;
    }
    // Bridge plank InstancedMesh gets crisp lengthwise UVs
    if (entry.baseMat === mats.woodBridge && g?.type === 'BoxGeometry' && g.parameters) {
      applyLengthwiseBoxUVs(g, g.parameters.width, g.parameters.height, g.parameters.depth, 1.3, 0.55);
    }
  }

  // Rotate cylinder UV check: stilt cylinders already have V running lengthwise along Y -> rotate woodDark copy on stilts?
  // Note: deck planks are horizontal along X, posts/stilts vertical along Y! Clone darkTimber rotated 90° for stilts.
  const stiltMaps = {
    map: darkTimberMaps.map.clone(),
    bumpMap: darkTimberMaps.bumpMap.clone(),
    roughnessMap: darkTimberMaps.roughnessMap.clone(),
  };
  for (const t of [stiltMaps.map, stiltMaps.bumpMap, stiltMaps.roughnessMap]) {
    t.needsUpdate = true;
    t.center.set(0.5, 0.5);
    t.rotation = Math.PI / 2;
    t.repeat.set(1.5, 1.0);
  }
  const stiltTexMat = new THREE.MeshStandardMaterial({
    map: stiltMaps.map,
    bumpMap: stiltMaps.bumpMap,
    bumpScale: 0.04,
    roughnessMap: stiltMaps.roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
  });
  for (const entry of swappableMeshes) {
    if (entry.mesh.geometry?.type === 'CylinderGeometry' && entry.baseMat === mats.woodDark) {
      entry.texMat = stiltTexMat;
    }
  }

  function setRoofFringeVisible(visible) {
    roofFringeGroup.visible = visible;
  }

  function setProceduralTexturesEnabled(enabled) {
    for (let i = 0; i < swappableMeshes.length; i++) {
      const e = swappableMeshes[i];
      e.mesh.material = enabled ? e.texMat : e.baseMat;
    }
  }

  scene.add(root);
  return {
    root,
    cabin,
    bridge,
    mats,
    texMats,
    lanterns,
    windows,
    terracottaPot,
    roofFringeGroup,
    setRoofFringeVisible,
    setProceduralTexturesEnabled,
  };
}
