import * as THREE from 'three';

// Fullscreen WebGL diagonal wipe compositor pass.
// Sweeps left-to-right over 0.7s angled ~18 deg clockwise from vertical,
// revealing targetAfter behind a thin bright-white core + soft warm-gold outer glow.

export const WIPE_DURATION = 0.7;

export const WIPE_TRANSITIONS = [
  { start: 5.8, from: 0, to: 1 },
  { start: 8.5, from: 1, to: 2 },
  { start: 11.6, from: 2, to: 3 },
  { start: 15.2, from: 3, to: 4 },
  { start: 19.0, from: 4, to: 5 },
  { start: 22.0, from: 5, to: 6 },
  { start: 25.9, from: 6, to: 7 },
  { start: 29.2, from: 7, to: 8 },
];

export function getStageStateAtTime(t) {
  const clamped = Math.max(0, t);
  for (let i = 0; i < WIPE_TRANSITIONS.length; i++) {
    const tr = WIPE_TRANSITIONS[i];
    if (clamped >= tr.start && clamped < tr.start + WIPE_DURATION) {
      return {
        wiping: true,
        fromStage: tr.from,
        toStage: tr.to,
        progress: (clamped - tr.start) / WIPE_DURATION,
      };
    }
  }
  let active = 0;
  for (let i = 0; i < WIPE_TRANSITIONS.length; i++) {
    if (clamped >= WIPE_TRANSITIONS[i].start + WIPE_DURATION) {
      active = WIPE_TRANSITIONS[i].to;
    }
  }
  return { wiping: false, activeStage: active, fromStage: active, toStage: active, progress: 1 };
}

export function createWipeCompositor(width, height) {
  const rtOpts = {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    depthBuffer: true,
    stencilBuffer: false,
  };

  const targetBefore = new THREE.WebGLRenderTarget(width, height, rtOpts);
  const targetAfter = new THREE.WebGLRenderTarget(width, height, rtOpts);

  const quadScene = new THREE.Scene();
  const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const uniforms = {
    tBefore: { value: targetBefore.texture },
    tAfter: { value: targetAfter.texture },
    uProgress: { value: 0.5 },
    uAspect: { value: width / height },
    // ~18° clockwise from vertical -> tan(18°) = 0.3249
    uTilt: { value: Math.tan((18 * Math.PI) / 180) },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tBefore;
      uniform sampler2D tAfter;
      uniform float uProgress;
      uniform float uAspect;
      uniform float uTilt;
      varying vec2 vUv;

      void main() {
        vec4 colBefore = texture2D(tBefore, vUv);
        vec4 colAfter  = texture2D(tAfter, vUv);

        // Diagonal coordinate oriented ~18° clockwise from vertical
        // At 18° CW, top edge leads to the right relative to bottom edge:
        float diag = (vUv.x - 0.5) * uAspect + (0.5 - vUv.y) * uTilt;
        float halfSpan = 0.5 * uAspect + 0.5 * uTilt + 0.08;

        // Smooth ease-in-out sweep across the full diagonal span
        float p = clamp(uProgress, 0.0, 1.0);
        float eased = p * p * (3.0 - 2.0 * p);
        float edgePos = mix(-halfSpan, halfSpan, eased);

        // Signed distance from wipe seam (negative = revealed/after, positive = before)
        float dist = diag - edgePos;
        float reveal = smoothstep(0.0018, -0.0018, dist);

        vec3 base = mix(colBefore.rgb, colAfter.rgb, reveal);

        // Narrowed (~35% thinner) crisp white core + softer warm-gold outer halo
        float ad = abs(dist);
        float core = exp(-ad * ad / (0.0028 * 0.0028));
        float innerGold = exp(-ad * ad / (0.0135 * 0.0135));
        float outerGold = exp(-ad / 0.036);

        // Fade glow gently in/out right at boundaries so start/end frames are seamless
        float env = smoothstep(0.0, 0.06, p) * smoothstep(1.0, 0.94, p);
        vec3 glowCol = vec3(1.0, 0.99, 0.94) * core * 1.18
                     + vec3(1.0, 0.78, 0.34) * innerGold * 0.56
                     + vec3(0.95, 0.62, 0.18) * outerGold * 0.18;

        gl_FragColor = vec4(base + glowCol * env, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quadScene.add(quad);

  function setSize(w, h) {
    targetBefore.setSize(w, h);
    targetAfter.setSize(w, h);
    uniforms.uAspect.value = w / h;
  }

  function renderWipe(renderer, progress, renderStageFn) {
    // Render Stage N-1 into targetBefore
    renderer.setRenderTarget(targetBefore);
    renderer.clear();
    renderStageFn('before', targetBefore);

    // Render Stage N into targetAfter
    renderer.setRenderTarget(targetAfter);
    renderer.clear();
    renderStageFn('after', targetAfter);

    // Composite to screen
    uniforms.uProgress.value = progress;
    renderer.setRenderTarget(null);
    renderer.render(quadScene, quadCamera);
  }

  function dispose() {
    targetBefore.dispose();
    targetAfter.dispose();
    quad.geometry.dispose();
    material.dispose();
  }

  return { targetBefore, targetAfter, setSize, renderWipe, dispose };
}
