import * as THREE from 'three';
import { ANCHORS, streamCenterX, streamHalfWidth } from '../camera.js';

// Stage 00–06: 3 solid light-blue curved waterfall strips + flat uniform cyan pool plane at y = 0.0
// Stage 07: Real-time planar mirror reflection (capped 512x1024 RT + Lengyel oblique clip plane)
// blended with dark-tinted deep jungle-green/teal glassy Fresnel water shader.
// Stage 08 (Final Visual Stage): Animated procedural UV flow-map waterfalls (streaky white rushing water
// with translucent gaps revealing dark wet rock), frothy plunge-pool foam rings hiding bottom seams,
// subtle boulder shoreline foam, and directional ripples distorting the mirror reflection into shimmering streaks.

const NOISE_GLSL = /* glsl */ `
  float wHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float wNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = wHash(i);
    float b = wHash(i + vec2(1.0, 0.0));
    float c = wHash(i + vec2(0.0, 1.0));
    float d = wHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  float wFbm(vec2 p) {
    float sum = 0.0;
    float amp = 0.52;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      sum += amp * wNoise(p);
      p = rot * p * 2.04 + vec2(13.1, 7.7);
      amp *= 0.48;
    }
    return sum;
  }
`;

export function buildWater(scene, waterBoulderFootprints = []) {
  const root = new THREE.Group();
  root.name = 'water-group';

  const waterfallMat = new THREE.MeshStandardMaterial({
    color: '#6ec7f5',
    roughness: 0.34,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });

  const poolMat = new THREE.MeshStandardMaterial({
    color: '#3eb2d6',
    roughness: 0.24,
    metalness: 0.05,
  });

  // --- Stage 08: Animated Flow-Map Waterfall Shader ---
  const flowWaterfallMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0.0 },
      uSunDir: { value: new THREE.Vector3(-4.8, 12.2, 27.5).normalize() },
      uFoamColor: { value: new THREE.Color('#f0f8fc') },
      uAquaColor: { value: new THREE.Color('#6ea9be') },
      uDeepColor: { value: new THREE.Color('#214552') },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNorm = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uFoamColor;
      uniform vec3 uAquaColor;
      uniform vec3 uDeepColor;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      ${NOISE_GLSL}

      void main() {
        // PlaneGeometry UV.y = 1 at top lip, 0 at plunge pool -> vDown = 0 top, 1 bottom
        float u = vUv.x;
        float vDown = 1.0 - vUv.y;

        // Slight gravity acceleration down the drop
        float vGrav = pow(clamp(vDown, 0.001, 1.0), 0.72);
        // Scale horizontally by world span so narrow/wide waterfalls share consistent streak width
        float xCoord = vWorldPos.x * 1.45;

        // Gentle lateral flow-map wobble so water weaves around invisible rock bumps
        float flowWarp = (wFbm(vec2(xCoord * 0.75, vGrav * 1.8 - uTime * 0.42)) - 0.5) * 0.42;

        // Two staggered continuous scrolling streak layers (zero repeat pop!)
        float sA = wFbm(vec2(xCoord * 2.35 + flowWarp, vGrav * 2.5 - uTime * 1.38));
        float sB = wFbm(vec2(xCoord * 4.8 - flowWarp * 0.65 + 4.1, vGrav * 3.8 - uTime * 1.92));
        float sFine = wNoise(vec2(xCoord * 9.5 + flowWarp * 1.2, vGrav * 6.5 - uTime * 2.6));

        // Crisp vertical rushing chutes vs dark translucent gaps revealing wet rock behind
        float chuteMask = wFbm(vec2(xCoord * 1.35 + 1.7, vGrav * 0.9 - uTime * 0.55));
        float streakEnergy = sA * 0.52 + sB * 0.34 + sFine * 0.22;

        // Aerated white crest spilling over top lip + uneven billowing spray plumes near plunge base
        float topCrest = (1.0 - smoothstep(0.0, 0.14, vDown)) * (0.45 + 0.55 * sB);
        float sprayHeight = 0.62 + sA * 0.24;
        float bottomSpray = smoothstep(sprayHeight, 1.0, vDown) * (0.58 + 0.42 * sFine);

        float foam = smoothstep(0.45, 0.78, streakEnergy + chuteMask * 0.16);
        foam = clamp(foam + topCrest * 0.62 + bottomSpray * 0.68, 0.0, 1.0);

        // Soft feathered horizontal edges so sheets tuck organically inside jagged rock notches
        float edgeFade = smoothstep(0.0, 0.12, u) * smoothstep(1.0, 0.88, u);
        // Translucent rock-peeking troughs between bright aerated rushing ribbons
        float waterBody = smoothstep(0.26, 0.62, streakEnergy + chuteMask * 0.18);
        float alpha = mix(0.20, 0.96, clamp(waterBody * 0.56 + foam * 0.74 + bottomSpray * 0.42, 0.0, 1.0));
        alpha *= mix(0.04, 1.0, edgeFade);
        alpha = max(alpha, bottomSpray * edgeFade * 0.94);

        // Sunlit vs shadowed rock-trough shading (cap highlight so froth stays textured, never blown white)
        float ndl = clamp(dot(normalize(vWorldNorm), uSunDir) * 0.5 + 0.5, 0.0, 1.0);
        vec3 baseWater = mix(uDeepColor, uAquaColor, waterBody * (0.55 + 0.45 * ndl));
        vec3 col = mix(baseWater, uFoamColor * 0.92, foam);

        // Subtle cool shadow tint on the left portion of the center waterfall matching cabin shade
        float shadeHint = smoothstep(0.6, -2.2, vWorldPos.x) * smoothstep(7.2, 2.2, vWorldPos.y)
                        * smoothstep(-10.5, -12.0, vWorldPos.z) * smoothstep(0.0, -0.5, vWorldPos.x + 2.6);
        col *= mix(1.0, 0.78, clamp(shadeHint, 0.0, 1.0) * (1.0 - foam * 0.45));

        // Crisp sunlit crest glint
        col += vec3(0.12, 0.14, 0.15) * pow(foam, 3.0) * ndl;

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  // Slightly gentler horizontal scrolling mat for upper lip feed strips
  const flowFeedMat = flowWaterfallMat.clone();
  flowFeedMat.uniforms = {
    uTime: flowWaterfallMat.uniforms.uTime,
    uSunDir: flowWaterfallMat.uniforms.uSunDir,
    uFoamColor: flowWaterfallMat.uniforms.uFoamColor,
    uAquaColor: flowWaterfallMat.uniforms.uAquaColor,
    uDeepColor: flowWaterfallMat.uniforms.uDeepColor,
  };

  // --- 3 Waterfalls ---
  const waterfallsGroup = new THREE.Group();
  waterfallsGroup.name = 'waterfalls-group';
  const waterfallMeshes = [];
  const feedMeshes = [];

  for (const wf of ANCHORS.waterfalls) {
    const segU = 12;
    const segV = 18;
    const geo = new THREE.PlaneGeometry(wf.width, 1, segU, segV);
    const pos = geo.attributes.position;

    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const u = px / wf.width + 0.5; // 0..1 across width
      const v = 0.5 - pos.getY(i); // 0 at top lip, 1 at pool surface

      // Gentle parabolic arc pouring forward over the cliff lip into the pool
      const y = (wf.yTop + 0.12) * (1.0 - Math.pow(v, 1.32)) - 0.12;
      const z = wf.zTop + (wf.zBot - wf.zTop) * Math.sin(v * Math.PI * 0.5);
      const edgeWidthScale = 0.94 + Math.sin(v * Math.PI * 0.85) * 0.14;
      pos.setXYZ(i, wf.x + (u - 0.5) * wf.width * edgeWidthScale, y, z);
    }
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, waterfallMat);
    mesh.name = `waterfall-${wf.id}`;
    mesh.receiveShadow = true;
    waterfallsGroup.add(mesh);
    waterfallMeshes.push(mesh);

    // Horizontal lip feed strip so water emerges seamlessly from the upper cliff notch
    const feedGeo = new THREE.PlaneGeometry(wf.width * 0.92, 1.6);
    feedGeo.rotateX(-Math.PI / 2);
    const feed = new THREE.Mesh(feedGeo, waterfallMat);
    feed.position.set(wf.x, wf.yTop - 0.01, wf.zTop - 0.78);
    feed.receiveShadow = true;
    waterfallsGroup.add(feed);
    feedMeshes.push(feed);
  }
  root.add(waterfallsGroup);

  // --- Stage 08: Frothy Plunge-Pool Foam Rings (hide waterfall bottom mesh seam completely!) ---
  const plungeFoamGroup = new THREE.Group();
  plungeFoamGroup.name = 'stage08-plunge-foam';
  plungeFoamGroup.visible = false;

  const plungeFoamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: flowWaterfallMat.uniforms.uTime,
      uFoamColor: { value: new THREE.Color('#f2fafd') },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uFoamColor;
      varying vec2 vUv;
      ${NOISE_GLSL}

      void main() {
        // Impact boil center sits slightly back toward cliff wall (v = 0.72) spreading forward into pool
        vec2 p = (vUv - vec2(0.5, 0.70)) * vec2(2.0, 2.55);
        float d = length(p);
        float ang = atan(p.y, p.x);

        float swirl = wFbm(vec2(cos(ang) * 1.4 + d * 2.2, sin(ang) * 1.4 + d * 2.2 - uTime * 0.85));
        float cellular = wFbm(p * 4.5 + vec2(0.0, -uTime * 0.75) + swirl * 0.55);

        // Dense churning froth hiding the bottom waterfall mesh seam + crisp lacy outward boil rings
        float boilTex = wFbm(p * 6.5 + vec2(0.0, -uTime * 1.15));
        float coreBoil = (1.0 - smoothstep(0.16, 0.62, d + (swirl - 0.5) * 0.28)) * (0.72 + 0.28 * boilTex);
        float rings = sin(d * 18.0 - uTime * 3.4 + swirl * 4.2) * 0.5 + 0.5;
        float ringMask = smoothstep(0.56, 0.90, rings) * (1.0 - smoothstep(0.30, 1.05, d)) * smoothstep(0.12, 0.34, d);
        float lacyOuter = smoothstep(0.52, 0.80, cellular) * (1.0 - smoothstep(0.28, 1.02, d));

        float alpha = clamp(coreBoil * 0.98 + ringMask * 0.58 + lacyOuter * 0.42, 0.0, 0.98);
        alpha *= 1.0 - smoothstep(0.74, 1.04, d);

        vec3 col = mix(vec3(0.66, 0.84, 0.89), uFoamColor * 0.96, clamp(coreBoil * 0.85 + boilTex * 0.25 + ringMask * 0.45, 0.0, 1.0));
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  for (const wf of ANCHORS.waterfalls) {
    const fGeo = new THREE.PlaneGeometry(wf.width * 2.45, 4.1);
    fGeo.rotateX(-Math.PI / 2);
    const fMesh = new THREE.Mesh(fGeo, plungeFoamMat);
    fMesh.position.set(wf.x, ANCHORS.waterLevel + 0.04, wf.zBot + 0.62);
    plungeFoamGroup.add(fMesh);
  }
  root.add(plungeFoamGroup);

  // --- Stage 08: Subtle Animated Shoreline Foam Rings Around Pool Boulders ---
  const boulderFoamGroup = new THREE.Group();
  boulderFoamGroup.name = 'stage08-boulder-foam';
  boulderFoamGroup.visible = false;

  const boulderFoamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: flowWaterfallMat.uniforms.uTime,
      uFoamColor: { value: new THREE.Color('#e8f4f7') },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uFoamColor;
      varying vec2 vUv;
      ${NOISE_GLSL}

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float d = length(p);
        float wobble = (wFbm(p * 3.1 + vec2(uTime * 0.18, -uTime * 0.25)) - 0.5) * 0.22;
        float pulse = sin(d * 14.0 - uTime * 2.1 + wobble * 5.0) * 0.5 + 0.5;
        float ring = exp(-pow((d - 0.58 + wobble) / 0.11, 2.0)) * 0.55;
        float outerLap = smoothstep(0.55, 0.88, pulse) * exp(-pow((d - 0.74) / 0.16, 2.0)) * 0.34;
        float alpha = clamp(ring + outerLap, 0.0, 0.62) * (1.0 - smoothstep(0.84, 1.0, d));
        gl_FragColor = vec4(uFoamColor, alpha);
      }
    `,
  });

  if (waterBoulderFootprints.length > 0) {
    const bfGeo = new THREE.PlaneGeometry(1.0, 1.0);
    bfGeo.rotateX(-Math.PI / 2);
    const bfInst = new THREE.InstancedMesh(bfGeo, boulderFoamMat, waterBoulderFootprints.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < waterBoulderFootprints.length; i++) {
      const bf = waterBoulderFootprints[i];
      dummy.position.set(bf.x, ANCHORS.waterLevel + 0.018, bf.z);
      dummy.rotation.set(0, (i * 1.7) % (Math.PI * 2), 0);
      const diam = bf.r * 3.05;
      dummy.scale.set(diam, 1.0, diam);
      dummy.updateMatrix();
      bfInst.setMatrixAt(i, dummy.matrix);
    }
    bfInst.instanceMatrix.needsUpdate = true;
    boulderFoamGroup.add(bfInst);
  }
  root.add(boulderFoamGroup);

  // --- Plunge Pool & Downstream River Plane ---
  const zMin = -14.4;
  const zMax = 21.0;
  const segZ = 56;
  const segX = 16;
  const poolGeo = new THREE.PlaneGeometry(1, 1, segX, segZ);
  const pPos = poolGeo.attributes.position;
  for (let i = 0; i < pPos.count; i++) {
    const ux = pPos.getX(i); // -0.5 .. +0.5
    const uz = 0.5 - pPos.getY(i); // 0 .. 1
    const z = zMin + uz * (zMax - zMin);
    const cx = streamCenterX(z);
    const hw = streamHalfWidth(z) + 1.25; // generous margin tucked beneath riverbank slopes
    pPos.setXYZ(i, cx + ux * 2.0 * hw, ANCHORS.waterLevel, z);
  }
  poolGeo.computeVertexNormals();

  // --- Stage 07: Real-Time Planar Reflection RenderTarget (capped 512x1024 for 128MB GPU safety) ---
  const reflectionRT = new THREE.WebGLRenderTarget(512, 1024, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.HalfFloatType,
    depthBuffer: true,
    stencilBuffer: false,
  });

  const textureMatrix = new THREE.Matrix4();
  const reflectionCamera = new THREE.PerspectiveCamera();
  const reflectorPlane = new THREE.Plane();
  const planeNormal = new THREE.Vector3(0, 1, 0);
  const reflectorWorldPos = new THREE.Vector3(0, ANCHORS.waterLevel, 0);
  const camWorldPos = new THREE.Vector3();
  const rotMat = new THREE.Matrix4();
  const lookAtPos = new THREE.Vector3();
  const clipPlane = new THREE.Vector4();
  const viewVec = new THREE.Vector3();
  const targetVec = new THREE.Vector3();
  const qVec = new THREE.Vector4();
  const clipBias = 0.0025;

  const reflectivePoolMat = new THREE.ShaderMaterial({
    uniforms: {
      tReflection: { value: reflectionRT.texture },
      uTextureMatrix: { value: textureMatrix },
      uDeepColor: { value: new THREE.Color('#072220') },
      uShallowColor: { value: new THREE.Color('#1a4a42') },
      uWaterTint: { value: new THREE.Color('#92bcb4') },
      uCamPos: { value: new THREE.Vector3() },
      uTime: flowWaterfallMat.uniforms.uTime,
      uFlowEnabled: { value: 0.0 },
      uSunDir: { value: new THREE.Vector3(-4.8, 12.2, 27.5).normalize() },
      uWfLeft: { value: new THREE.Vector2(ANCHORS.waterfalls[0].x, ANCHORS.waterfalls[0].zBot) },
      uWfCenter: { value: new THREE.Vector2(ANCHORS.waterfalls[1].x, ANCHORS.waterfalls[1].zBot) },
      uWfRight: { value: new THREE.Vector2(ANCHORS.waterfalls[2].x, ANCHORS.waterfalls[2].zBot) },
    },
    vertexShader: /* glsl */ `
      uniform mat4 uTextureMatrix;
      varying vec4 vReflUv;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vReflUv = uTextureMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tReflection;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uWaterTint;
      uniform vec3 uCamPos;
      uniform float uTime;
      uniform float uFlowEnabled;
      uniform vec3 uSunDir;
      uniform vec2 uWfLeft;
      uniform vec2 uWfCenter;
      uniform vec2 uWfRight;
      varying vec4 vReflUv;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      ${NOISE_GLSL}

      // Evaluates procedural wave height from downstream flow + concentric waterfall plunge ripples
      float waveHeight(vec2 xz) {
        // Dual-phase downstream flow advected smoothly toward +Z (under wooden footbridge)
        float fPhaseA = fract(uTime * 0.22);
        float fPhaseB = fract(uTime * 0.22 + 0.5);
        float blend = abs(fPhaseA * 2.0 - 1.0);

        vec2 flowDir = vec2(0.0, -1.0); // advect pattern toward +Z
        vec2 uvA = xz * vec2(1.15, 2.25) + flowDir * fPhaseA * 2.6;
        vec2 uvB = xz * vec2(1.15, 2.25) + flowDir * fPhaseB * 2.6 + vec2(3.7, 1.9);

        float flowA = wFbm(uvA) - 0.5;
        float flowB = wFbm(uvB) - 0.5;
        float h = mix(flowA, flowB, blend) * 0.055;

        // Cross-stream fine shimmer ripples
        h += (wNoise(vec2(xz.x * 3.1, xz.y * 6.2 - uTime * 2.1)) - 0.5) * 0.014;

        // Concentric expanding ripples radiating outward from all 3 waterfall plunge points
        float dL = length(xz - uWfLeft);
        float dC = length(xz - uWfCenter);
        float dR = length(xz - uWfRight);
        h += sin(dL * 8.5 - uTime * 4.4) * exp(-dL * 0.24) * 0.018;
        h += sin(dC * 7.2 - uTime * 4.1) * exp(-dC * 0.16) * 0.032;
        h += sin(dR * 8.0 - uTime * 4.2) * exp(-dR * 0.21) * 0.022;
        return h;
      }

      void main() {
        vec2 xz = vWorldPos.xz;
        vec3 N = vec3(0.0, 1.0, 0.0);
        vec2 rippleOffset = vec2(0.0);
        float waveSparkle = 0.0;
        float surfaceFoam = 0.0;

        float edgeDist = min(vUv.x, 1.0 - vUv.x);
        float shallowMask = 1.0 - smoothstep(0.05, 0.24, edgeDist);

        if (uFlowEnabled > 0.5) {
          float eps = 0.08;
          float hC = waveHeight(xz);
          float hX = waveHeight(xz + vec2(eps, 0.0));
          float hZ = waveHeight(xz + vec2(0.0, eps));
          vec3 flowN = normalize(vec3((hC - hX) / eps * 0.72, 1.0, (hC - hZ) / eps * 0.92));
          N = flowN;

          // Strong shimmering reflection distortion across horizontal bands + gentle vertical stretch
          float dC = length(xz - uWfCenter);
          float plungeBoost = 1.0 + exp(-dC * 0.22) * 1.15;
          rippleOffset = vec2(N.x * 0.068, N.z * 0.036) * plungeBoost;

          // Crisp sparkling morning sun glints dancing across tilted wave crests
          vec3 V0 = normalize(uCamPos - vWorldPos);
          vec3 H = normalize(uSunDir + V0);
          waveSparkle = pow(max(dot(N, H), 0.0), 72.0) * 0.65 + pow(max(dot(N, H), 0.0), 16.0) * 0.08;

          // Subtle crisp lacy downstream foam wakes trailing away from all 3 waterfall plunges
          float wakeN = wFbm(vec2(xz.x * 2.4, xz.y * 1.15 - uTime * 0.75));
          float wakeFine = wFbm(vec2(xz.x * 5.2 + 1.3, xz.y * 2.6 - uTime * 1.1));
          float wakePat = smoothstep(0.54, 0.78, wakeN * 0.62 + wakeFine * 0.48);
          float dL = length(xz - uWfLeft);
          float dR = length(xz - uWfRight);
          float plungeWake =
            exp(-dC * 0.34) * wakePat * 0.62 +
            exp(-dL * 0.44) * wakePat * 0.42 +
            exp(-dR * 0.42) * wakePat * 0.45;

          // Delicate shoreline foam clinging softly along riverbank edges
          float shoreNoise = wFbm(vec2(xz.x * 2.8, xz.y * 2.2 - uTime * 0.48));
          float bankFoam = (1.0 - smoothstep(0.08, 0.16, edgeDist)) * smoothstep(0.50, 0.76, shoreNoise) * 0.28;
          surfaceFoam = clamp(plungeWake + bankFoam, 0.0, 0.72);
        }

        vec3 V = normalize(uCamPos - vWorldPos);
        float ndotv = clamp(dot(N, V), 0.0, 1.0);

        // Glassy Fresnel blend: rich dark teal depth looking steeply down, crisp mirror at grazing angles
        float fresnel = 0.16 + 0.84 * pow(1.0 - ndotv, 3.6);
        float reflMix = clamp(fresnel * 1.12 + 0.14, 0.24, 0.90);

        vec3 bodyColor = mix(uDeepColor, uShallowColor, shallowMask * 0.72);

        vec2 projUv = vReflUv.xy / max(vReflUv.w, 0.0001) + rippleOffset;
        vec3 reflCol = texture2D(tReflection, clamp(projUv, vec2(0.002), vec2(0.998))).rgb;

        reflCol *= mix(uWaterTint, vec3(1.0), 0.35);

        vec3 finalCol = mix(bodyColor, reflCol, reflMix);
        finalCol += vec3(0.96, 0.98, 1.0) * waveSparkle;
        finalCol = mix(finalCol, vec3(0.86, 0.94, 0.96), surfaceFoam * 0.78);
        finalCol *= mix(0.68, 1.0, smoothstep(0.0, 0.14, edgeDist));

        gl_FragColor = vec4(finalCol, 1.0);
      }
    `,
  });

  const poolMesh = new THREE.Mesh(poolGeo, poolMat);
  poolMesh.name = 'pool-mesh';
  poolMesh.receiveShadow = true;
  root.add(poolMesh);

  function updateReflection(renderer, sceneRef, camera) {
    reflectorWorldPos.set(0, ANCHORS.waterLevel, 0);
    camWorldPos.setFromMatrixPosition(camera.matrixWorld);
    reflectivePoolMat.uniforms.uCamPos.value.copy(camWorldPos);

    viewVec.subVectors(reflectorWorldPos, camWorldPos);
    if (viewVec.dot(planeNormal) > 0) return;

    viewVec.reflect(planeNormal).negate().add(reflectorWorldPos);
    rotMat.extractRotation(camera.matrixWorld);
    lookAtPos.set(0, 0, -1).applyMatrix4(rotMat).add(camWorldPos);
    targetVec.subVectors(reflectorWorldPos, lookAtPos);
    targetVec.reflect(planeNormal).negate().add(reflectorWorldPos);

    reflectionCamera.fov = camera.fov;
    reflectionCamera.aspect = camera.aspect;
    reflectionCamera.near = camera.near;
    reflectionCamera.far = camera.far;
    reflectionCamera.position.copy(viewVec);
    reflectionCamera.up.set(0, 1, 0).applyMatrix4(rotMat).reflect(planeNormal);
    reflectionCamera.lookAt(targetVec);
    reflectionCamera.updateMatrixWorld();
    reflectionCamera.projectionMatrix.copy(camera.projectionMatrix);

    reflectionCamera.projectionMatrix.elements[8] *= -1;
    reflectionCamera.projectionMatrix.elements[12] *= -1;

    textureMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0
    );
    textureMatrix.multiply(reflectionCamera.projectionMatrix);
    textureMatrix.multiply(reflectionCamera.matrixWorldInverse);
    textureMatrix.multiply(poolMesh.matrixWorld);

    reflectorPlane.setFromNormalAndCoplanarPoint(planeNormal, reflectorWorldPos);
    reflectorPlane.applyMatrix4(reflectionCamera.matrixWorldInverse);
    clipPlane.set(
      reflectorPlane.normal.x,
      reflectorPlane.normal.y,
      reflectorPlane.normal.z,
      reflectorPlane.constant
    );

    const pm = reflectionCamera.projectionMatrix;
    qVec.x = (Math.sign(clipPlane.x) + pm.elements[8]) / pm.elements[0];
    qVec.y = (Math.sign(clipPlane.y) + pm.elements[9]) / pm.elements[5];
    qVec.z = -1.0;
    qVec.w = (1.0 + pm.elements[10]) / pm.elements[14];

    clipPlane.multiplyScalar(2.0 / clipPlane.dot(qVec));
    pm.elements[2] = clipPlane.x;
    pm.elements[6] = clipPlane.y;
    pm.elements[10] = clipPlane.z + 1.0 - clipBias;
    pm.elements[14] = clipPlane.w;

    // Hide pool surface AND foam rings during reflection pass to prevent feedback/self-reflection
    const prevTarget = renderer.getRenderTarget();
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevPoolVis = poolMesh.visible;
    const prevPlungeVis = plungeFoamGroup.visible;
    const prevBoulderVis = boulderFoamGroup.visible;
    poolMesh.visible = false;
    plungeFoamGroup.visible = false;
    boulderFoamGroup.visible = false;
    renderer.shadowMap.autoUpdate = false;

    renderer.setRenderTarget(reflectionRT);
    renderer.clear();
    renderer.render(sceneRef, reflectionCamera);

    poolMesh.visible = prevPoolVis;
    plungeFoamGroup.visible = prevPlungeVis;
    boulderFoamGroup.visible = prevBoulderVis;
    renderer.shadowMap.autoUpdate = prevShadowAuto;
    renderer.setRenderTarget(prevTarget);
  }

  function setPlanarReflectionEnabled(enabled) {
    poolMesh.material = enabled ? reflectivePoolMat : poolMat;
  }

  function setFlowMapEnabled(enabled) {
    reflectivePoolMat.uniforms.uFlowEnabled.value = enabled ? 1.0 : 0.0;
    plungeFoamGroup.visible = enabled;
    boulderFoamGroup.visible = enabled;
    const wfMat = enabled ? flowWaterfallMat : waterfallMat;
    const fMat = enabled ? flowFeedMat : waterfallMat;
    for (let i = 0; i < waterfallMeshes.length; i++) {
      waterfallMeshes[i].material = wfMat;
    }
    for (let i = 0; i < feedMeshes.length; i++) {
      feedMeshes[i].material = fMat;
    }
  }

  function setTime(t) {
    flowWaterfallMat.uniforms.uTime.value = t;
  }

  scene.add(root);
  return {
    root,
    waterfallsGroup,
    waterfallMeshes,
    poolMesh,
    waterfallMat,
    flowWaterfallMat,
    poolMat,
    reflectivePoolMat,
    plungeFoamGroup,
    boulderFoamGroup,
    reflectionRT,
    updateReflection,
    setPlanarReflectionEnabled,
    setFlowMapEnabled,
    setTime,
  };
}
