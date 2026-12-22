import * as THREE from 'three';

// Stage 00–04: Hard baseline DirectionalLight shadows (BasicShadowMap, single-tap when shadow.radius <= 0.05)
// Stage 05+: Contact-hardening PCSS (blocker search + variable penumbra deterministic Vogel/Poisson PCF)
// injected cleanly into Three.js's BasicShadowMap getShadow(...) shader chunk so toggling sunLight.shadow.radius
// swaps hard <-> PCSS instantaneously inside the Stage 04 -> 05 wipe with zero shader recompiles!

let pcssChunkPatched = false;

function patchShadowChunkWithPCSS() {
  if (pcssChunkPatched) return;
  pcssChunkPatched = true;

  const original = THREE.ShaderChunk.shadowmap_pars_fragment;
  const target = `	#else
		float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
			float shadow = 1.0;
			shadowCoord.xyz /= shadowCoord.w;
			#ifdef USE_REVERSED_DEPTH_BUFFER
				shadowCoord.z -= shadowBias;
			#else
				shadowCoord.z += shadowBias;
			#endif
			bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
			bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
			if ( frustumTest ) {
				float depth = textureLod( shadowMap, shadowCoord.xy, 0.0 ).r;
				#ifdef USE_REVERSED_DEPTH_BUFFER
					shadow = step( depth, shadowCoord.z );
				#else
					shadow = step( shadowCoord.z, depth );
				#endif
			}
			return mix( 1.0, shadow, shadowIntensity );
		}
	#endif`;

  if (!original.includes(target)) {
    console.warn('PCSS patch: expected BasicShadowMap getShadow chunk not found.');
    return;
  }

  const pcssReplacement = `	#else
		float pcssNoise( vec2 pos ) {
			return fract( 52.9829189 * fract( dot( pos, vec2( 0.06711056, 0.00583715 ) ) ) );
		}
		vec2 pcssDiskSample( int idx, int total, float phi ) {
			const float golden = 2.399963229728653;
			float r = sqrt( ( float( idx ) + 0.5 ) / float( total ) );
			float a = float( idx ) * golden + phi;
			return vec2( cos( a ), sin( a ) ) * r;
		}
		float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
			float shadow = 1.0;
			shadowCoord.xyz /= shadowCoord.w;
			#ifdef USE_REVERSED_DEPTH_BUFFER
				shadowCoord.z -= shadowBias;
			#else
				shadowCoord.z += shadowBias;
			#endif
			bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
			bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
			if ( frustumTest ) {
				// Stage 00–04: shadowRadius <= 0.05 keeps exact crisp single-tap BasicShadowMap
				if ( shadowRadius <= 0.05 ) {
					float depth = textureLod( shadowMap, shadowCoord.xy, 0.0 ).r;
					#ifdef USE_REVERSED_DEPTH_BUFFER
						shadow = step( depth, shadowCoord.z );
					#else
						shadow = step( shadowCoord.z, depth );
					#endif
				} else {
					// Stage 05+: True Contact-Hardening PCSS (deterministic Vogel/Poisson blocker search + penumbra PCF)
					vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
					float phi = pcssNoise( gl_FragCoord.xy ) * 6.28318530718;
					float receiverZ = shadowCoord.z;

					// 1) Blocker search (16-tap deterministic disk scaled by shadowRadius, slightly tightened clamp)
					float searchRadius = 0.0115 * shadowRadius;
					float blockerSum = 0.0;
					float blockerCount = 0.0;
					for ( int i = 0; i < 16; i ++ ) {
						vec2 off = pcssDiskSample( i, 16, phi ) * searchRadius;
						float d = textureLod( shadowMap, clamp( shadowCoord.xy + off, vec2( 0.0 ), vec2( 1.0 ) ), 0.0 ).r;
						if ( d < receiverZ - 0.00032 ) {
							blockerSum += d;
							blockerCount += 1.0;
						}
					}

					if ( blockerCount < 0.5 ) {
						shadow = 1.0;
					} else {
						// 2) Penumbra estimation (orthographic contact hardening):
						// tiny dz (contact at feet/pot/baluster) -> razor-sharp (~0.9 texel)
						// large dz (roof eave / high tree canopy) -> silky wide feathered shadow
						float avgBlocker = blockerSum / blockerCount;
						float blockerDist = max( receiverZ - avgBlocker, 0.0 );
						float penumbraUV = blockerDist * 0.12 * shadowRadius;
						float filterRadius = clamp( penumbraUV, texelSize.x * 0.9, 0.0078 * shadowRadius );

						// 3) Variable-penumbra PCF filter (32-tap deterministic disk, fixed low-noise angle)
						float litSum = 0.0;
						float filterPhi = pcssNoise( floor( gl_FragCoord.xy * 0.5 ) ) * 0.35;
						for ( int i = 0; i < 32; i ++ ) {
							vec2 off = pcssDiskSample( i, 32, filterPhi ) * filterRadius;
							float d = textureLod( shadowMap, clamp( shadowCoord.xy + off, vec2( 0.0 ), vec2( 1.0 ) ), 0.0 ).r;
							litSum += step( receiverZ, d );
						}
						shadow = litSum / 32.0;
					}
				}
			}
			return mix( 1.0, shadow, shadowIntensity );
		}
	#endif`;

  THREE.ShaderChunk.shadowmap_pars_fragment = original.replace(target, pcssReplacement);
}

export function buildAtmosphere(scene, renderer) {
  patchShadowChunkWithPCSS();

  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.BasicShadowMap; // Single-tap hard (r=0) or PCSS (r>0)

  // Procedural vertical gradient sky dome
  const skyGeo = new THREE.SphereGeometry(92, 24, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTopColor: { value: new THREE.Color('#70a8dc') },
      uMidColor: { value: new THREE.Color('#b6d9f2') },
      uHorizonColor: { value: new THREE.Color('#e1eff7') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTopColor;
      uniform vec3 uMidColor;
      uniform vec3 uHorizonColor;
      varying vec3 vWorldPos;
      void main() {
        float h = normalize(vWorldPos).y;
        vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.25, h));
        col = mix(col, uTopColor, smoothstep(0.25, 0.78, h));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.name = 'sky-dome';
  scene.add(sky);

  // Low golden-morning sun from upper-left-front (~23° elevation) so sunlight passes under
  // the cabin roof overhang and misses the foreground-left tree, casting crisp-at-base,
  // softening-with-distance PCSS shadows across the porch deck, balusters, stairs, and grass!
  const sunLight = new THREE.DirectionalLight('#fff5e0', 2.45);
  sunLight.position.set(-4.8, 12.2, 27.5);
  sunLight.target.position.set(0, 2.0, -4.0);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 6;
  sunLight.shadow.camera.far = 74;
  sunLight.shadow.camera.left = -16;
  sunLight.shadow.camera.right = 16;
  sunLight.shadow.camera.top = 18;
  sunLight.shadow.camera.bottom = -14;
  sunLight.shadow.bias = -0.00055;
  sunLight.shadow.normalBias = 0.042;
  sunLight.shadow.radius = 0.0; // Stage 00–04 hard crisp shadows; Stage 05+ sets 1.25 for PCSS
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Mild cool sky/ground hemisphere bounce so shadow interiors stay crisp without washing out contrast
  const hemiLight = new THREE.HemisphereLight('#cde6ff', '#425434', 0.68);
  scene.add(hemiLight);

  function setSoftShadowsEnabled(enabled) {
    sunLight.shadow.radius = enabled ? 1.2 : 0.0;
    // Slightly raised normalBias eliminates tiny upper-stair stipple while preserving tight contacts
    sunLight.shadow.normalBias = enabled ? 0.044 : 0.055;
  }

  // --- Stage 06: Lightweight Depth-Reconstructed GTAO + Edge-Preserving Bilateral Blur ---
  // Uses a single DepthTexture attached to the scene render target (NO extra MeshNormalMaterial pass),
  // so alpha-masked ferns, palms, leaf sprigs, vines & thatched roof fringes punch exact holes cleanly!
  function createGTAOPipeline(width, height) {
    const depthTex = new THREE.DepthTexture(width, height);
    depthTex.type = THREE.UnsignedIntType;
    depthTex.format = THREE.DepthFormat;
    depthTex.minFilter = THREE.NearestFilter;
    depthTex.magFilter = THREE.NearestFilter;

    const sceneRT = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: depthTex,
    });

    const aoRT = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const blurRT = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quadGeo = new THREE.PlaneGeometry(2, 2);

    const aoMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tDepth: { value: depthTex },
        uTexelSize: { value: new THREE.Vector2(1 / width, 1 / height) },
        uNear: { value: 0.15 },
        uFar: { value: 160.0 },
        uTanHalfFov: { value: Math.tan((52 * Math.PI) / 360) },
        uAspect: { value: width / height },
        uRadius: { value: 1.15 }, // world meters: catches 90° beam joints, porch eaves, stair stringers & stilts
        uThickness: { value: 1.25 },
        uIntensity: { value: 1.65 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        #include <packing>
        uniform sampler2D tDepth;
        uniform vec2 uTexelSize;
        uniform float uNear;
        uniform float uFar;
        uniform float uTanHalfFov;
        uniform float uAspect;
        uniform float uRadius;
        uniform float uThickness;
        uniform float uIntensity;
        varying vec2 vUv;

        float linearEyeDepth(vec2 uv) {
          float fragDepth = texture2D(tDepth, clamp(uv, vec2(0.0), vec2(1.0))).x;
          float viewZ = perspectiveDepthToViewZ(fragDepth, uNear, uFar);
          return -viewZ;
        }

        vec3 getViewPos(vec2 uv, float eyeZ) {
          vec2 ndc = uv * 2.0 - 1.0;
          return vec3(ndc.x * uAspect * uTanHalfFov * eyeZ, ndc.y * uTanHalfFov * eyeZ, -eyeZ);
        }

        // Edge-safe normal reconstruction using minimum-delta neighbors (no dark silhouette halos)
        vec3 reconstructNormal(vec2 uv, vec3 P, float zC) {
          float zR = linearEyeDepth(uv + vec2(uTexelSize.x, 0.0));
          float zL = linearEyeDepth(uv - vec2(uTexelSize.x, 0.0));
          float zU = linearEyeDepth(uv + vec2(0.0, uTexelSize.y));
          float zD = linearEyeDepth(uv - vec2(0.0, uTexelSize.y));

          vec3 dPdx = abs(zR - zC) < abs(zC - zL)
            ? getViewPos(uv + vec2(uTexelSize.x, 0.0), zR) - P
            : P - getViewPos(uv - vec2(uTexelSize.x, 0.0), zL);
          vec3 dPdy = abs(zU - zC) < abs(zC - zD)
            ? getViewPos(uv + vec2(0.0, uTexelSize.y), zU) - P
            : P - getViewPos(uv - vec2(0.0, uTexelSize.y), zD);

          vec3 n = cross(dPdx, dPdy);
          float len = length(n);
          return len > 1e-6 ? n / len : vec3(0.0, 0.0, 1.0);
        }

        float bayerNoise(vec2 p) {
          vec2 m = mod(floor(p), 4.0);
          float idx = m.x + m.y * 4.0;
          return fract(sin(idx * 12.9898 + 4.1414) * 43758.5453);
        }

        void main() {
          float zC = linearEyeDepth(vUv);
          // Skip sky dome & far horizon completely
          if (zC >= uFar * 0.85) {
            gl_FragColor = vec4(1.0, zC / uFar, 0.0, 1.0);
            return;
          }

          vec3 P = getViewPos(vUv, zC);
          vec3 N = reconstructNormal(vUv, P, zC);

          // Projected screen radius (clamped so tight close-ups & wide vistas both look crisp)
          float uvRadius = clamp(uRadius / (2.0 * uTanHalfFov * max(zC, 0.35)), 0.008, 0.085);
          float rot = bayerNoise(gl_FragCoord.xy) * 1.5707963; // ordered 4x4 low-frequency rotation

          // Lightweight GTAO: 4 slice directions × 2 sides × 2 steps = 16 deterministic depth fetches
          float occSum = 0.0;
          float totalW = 0.0;
          const float TWO_PI = 6.2831853;
          const int DIRS = 4;

          for (int d = 0; d < DIRS; d++) {
            float ang = rot + (float(d) / float(DIRS)) * 3.14159265;
            vec2 sliceDir = vec2(cos(ang) / uAspect, sin(ang));

            for (int side = -1; side <= 1; side += 2) {
              vec2 dir = sliceDir * float(side);
              float maxHorizonCos = 0.0;

              for (int st = 1; st <= 2; st++) {
                float frac = (float(st) - 0.15) / 2.0;
                // Slightly quadratic radial spacing packs more precision into tight 90° beam/post corners
                float distUV = uvRadius * (0.35 * frac + 0.65 * frac * frac);
                vec2 sUv = vUv + dir * distUV;
                if (sUv.x < 0.0 || sUv.x > 1.0 || sUv.y < 0.0 || sUv.y > 1.0) continue;

                float zS = linearEyeDepth(sUv);
                vec3 S = getViewPos(sUv, zS);
                vec3 V = S - P;
                float dist = length(V);
                if (dist < 0.015 || dist > uRadius * 2.2) continue;

                // Soft thickness falloff prevents distant cliffs behind foreground posts from haloing
                float falloff = smoothstep(uRadius * 1.65, uRadius * 0.25, dist)
                              * smoothstep(uThickness * 1.8, uThickness * 0.25, abs(zS - zC));
                float ndotv = dot(N, V / dist);
                // Small bias avoids self-occlusion on flat sloped wood planks & grazing water
                float h = clamp((ndotv - 0.12) * falloff, 0.0, 1.0);
                maxHorizonCos = max(maxHorizonCos, h);
              }
              occSum += maxHorizonCos;
              totalW += 1.0;
            }
          }

          float occ = totalW > 0.0 ? (occSum / totalW) : 0.0;
          // Shape curve so flat sunlit surfaces stay bright while 90° joints & crevices deepen unmistakably
          float ao = clamp(1.0 - pow(occ, 1.02) * uIntensity, 0.12, 1.0);
          // Fade AO gently in extreme distance so horizon mountains don't muddy
          ao = mix(ao, 1.0, smoothstep(26.0, 58.0, zC));
          gl_FragColor = vec4(ao, clamp(zC / uFar, 0.0, 1.0), 0.0, 1.0);
        }
      `,
    });

    const blurMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tAO: { value: aoRT.texture },
        uTexelStep: { value: new THREE.Vector2(1 / width, 0) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tAO;
        uniform vec2 uTexelStep;
        varying vec2 vUv;

        void main() {
          vec2 center = texture2D(tAO, vUv).rg;
          float sum = center.r * 0.24;
          float wSum = 0.24;

          for (int i = -3; i <= 3; i++) {
            if (i == 0) continue;
            float fi = float(i);
            vec2 s = texture2D(tAO, clamp(vUv + uTexelStep * fi, vec2(0.0), vec2(1.0))).rg;
            // Edge-preserving depth bilateral weight (snaps crisply at beam/post/boulder silhouettes)
            float zDiff = abs(s.g - center.g) * 160.0;
            float dzW = exp(-zDiff * zDiff * 4.5);
            float gW = exp(-fi * fi / 7.2);
            float w = dzW * gW;
            sum += s.r * w;
            wSum += w;
          }
          gl_FragColor = vec4(sum / max(wSum, 1e-4), center.g, 0.0, 1.0);
        }
      `,
    });

    const compMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tColor: { value: sceneRT.texture },
        tAO: { value: aoRT.texture },
        uAOStrength: { value: 0.92 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor;
        uniform sampler2D tAO;
        uniform float uAOStrength;
        varying vec2 vUv;
        void main() {
          vec4 col = texture2D(tColor, vUv);
          float ao = mix(1.0, texture2D(tAO, vUv).r, uAOStrength);
          // Stronger cool-neutral crevice depth keeps sunlit wood clean while grounding joints clearly
          vec3 aoTint = mix(vec3(ao * 0.86, ao * 0.90, ao * 0.98), vec3(1.0), ao * 0.62);
          gl_FragColor = vec4(col.rgb * aoTint, col.a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    const aoScene = new THREE.Scene();
    const quadMesh = new THREE.Mesh(quadGeo, aoMat);
    aoScene.add(quadMesh);

    function renderWithGTAO(targetRT, sceneRef, cameraRef) {
      aoMat.uniforms.uNear.value = cameraRef.near;
      aoMat.uniforms.uFar.value = cameraRef.far;
      aoMat.uniforms.uTanHalfFov.value = Math.tan((cameraRef.fov * Math.PI) / 360);
      aoMat.uniforms.uAspect.value = cameraRef.aspect;

      // 1) Single forward scene pass producing color + DepthTexture simultaneously
      renderer.setRenderTarget(sceneRT);
      renderer.clear();
      renderer.render(sceneRef, cameraRef);

      // 2) Compute lightweight depth-reconstructed GTAO
      quadMesh.material = aoMat;
      renderer.setRenderTarget(aoRT);
      renderer.clear();
      renderer.render(aoScene, quadCam);

      // 3) Separable edge-preserving bilateral blur (H then V)
      quadMesh.material = blurMat;
      blurMat.uniforms.tAO.value = aoRT.texture;
      blurMat.uniforms.uTexelStep.value.set(1 / aoRT.width, 0);
      renderer.setRenderTarget(blurRT);
      renderer.render(aoScene, quadCam);

      blurMat.uniforms.tAO.value = blurRT.texture;
      blurMat.uniforms.uTexelStep.value.set(0, 1 / aoRT.height);
      renderer.setRenderTarget(aoRT);
      renderer.render(aoScene, quadCam);

      // 4) Composite AO onto color -> targetRT (linear for wipe.js, or screen null for direct output)
      quadMesh.material = compMat;
      compMat.uniforms.tColor.value = sceneRT.texture;
      compMat.uniforms.tAO.value = aoRT.texture;
      renderer.setRenderTarget(targetRT);
      renderer.render(aoScene, quadCam);
    }

    function setSize(w, h) {
      sceneRT.setSize(w, h);
      aoRT.setSize(w, h);
      blurRT.setSize(w, h);
      aoMat.uniforms.uTexelSize.value.set(1 / w, 1 / h);
      aoMat.uniforms.uAspect.value = w / h;
    }

    return { sceneRT, aoRT, blurRT, renderWithGTAO, setSize, aoMat, compMat };
  }

  return { sky, sunLight, hemiLight, setSoftShadowsEnabled, createGTAOPipeline };
}
