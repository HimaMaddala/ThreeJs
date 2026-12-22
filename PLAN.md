# Jungle 11-Steps — Procedural 3D Shader-Progression Showcase

A **36-second vertical 9:16** (`540×960` preview, `1080×1920` final) 100% procedural Three.js + Vite showcase depicting a **jungle cabin with 3 waterfalls and a curved wooden footbridge**, progressing seamlessly through 8 visual shader/rendering upgrades via glowing diagonal wipes. (Scope locked: Stages 09–11 skipped.)

---

## Core Technical Rules (Apply to Every Stage)

1. **Zero UI / Text / Boxes in Output:** No captions, step cards, progress bars, or HUD overlays on the rendered video. The tiny HTML time scrubber used during `npm run dev` is hidden completely when `?render=1` is present in the URL.
2. **100% Procedural Three.js:** No external `.glb` models, external textures, or network image downloads. All geometry, textures, foliage, shaders, and particles are generated deterministically in code.
3. **Deterministic Time (`window.render(t)`):** Expose `window.render(t)` where `t` is seconds (`0.0` to `36.0`). Use a **seeded PRNG** (`src/prng.js`) everywhere — never `Math.random()`. Disable `requestAnimationFrame` when `?render=1` is active.
4. **128MB Integrated GPU Guardrails:**
   - Default preview viewport: `540×960` (`pixelRatio` capped at `1`). Final export switches cleanly to `1080×1920` (`?scale=2` or `?w=1080&h=1920`).
   - Use `THREE.InstancedMesh` for trees, leaves, ferns, vines, boulders, and particles to keep draw calls low.
   - Outside the 0.7s wipe windows, render only the active stage directly (single pass).
5. **No Hard Cuts / Fixed Spatial Anchors:** Every upgrade stage shares the exact same world coordinates, anchor props, and continuous `CatmullRomCurve3` camera spline.

---

## Modular File Structure

- `index.html` — Minimal vertical viewport shell + dev-only time scrubber (hidden on `?render=1`).
- `src/prng.js` — Seeded PRNG (`mulberry32`) + deterministic 2D/3D value/fBm noise helpers.
- `src/camera.js` — Single continuous `CatmullRomCurve3` position + lookAt spline (`0.0s–46.0s`).
- `src/wipe.js` — Fullscreen WebGL diagonal wipe compositor pass (`~18°` clockwise from vertical, `0.7s` duration, bright-white core + soft warm-gold outer glow).
- `src/world/terrain.js` — Amphitheater cliffs (3 waterfall ledges), mossy boulders, stream bed, ground, hillside slopes.
- `src/world/cabin.js` — Stilted wooden cabin (left-midground), porch, railings/balusters, front stairs, 4-pane windows, pitched thatched roof, terracotta pot, hanging/post lanterns, curved wooden rope footbridge (foreground/mid-left-to-right over stream).
- `src/world/foliage.js` — Trees (cones in Stage 00 → fractal branching trees in Stage 02+), ground bushes/ferns/palms, hanging vines, foreground parallax leafy branch (`42.2–46.0s`).
- `src/world/water.js` — 3 waterfalls (narrow left, wide center, medium right), plunge pool, downstream river channel, planar reflection, flow map, foam.
- `src/world/atmosphere.js` — Lighting, shadows (hard → PCSS), post-processing (GTAO, bloom, ACES tone mapping), particles (mist + dust motes), volumetric morning haze + sun shafts.
- `src/main.js` — Stage feature flags (`STAGE_FLAGS`), transition table (`WIPE_TRANSITIONS`), scene builder/sync, `window.render(t)`, and dev scrubber.
- `capture.js` — Playwright script to capture verification PNGs (`renders/step_XX.png`).
- `render.js` — Playwright 1-second chunk renderer (`frames/sec_XX/frame_XXXX.png`) + FFmpeg stitch into `output_jungle_11steps.mp4`.

---

## Coordinate System & Fixed Spatial Anchors

World units are roughly meters (`+Y` up, stream flows toward `+Z`, camera generally looks toward `-Z`).

| Anchor | Approximate Position `(x, y, z)` | Notes |
| --- | --- | --- |
| Plunge Pool Center | `(0, 0.0, -5.5)` | Water surface at `y = 0.0`, extending downstream under bridge to `z ≈ +20` |
| Back Cliff Wall | `z ≈ -13.5` to `-18.5`, height `14–19` | Curved amphitheater enclosing the pool and feeding 3 waterfalls |
| Waterfall 1 (Left, Narrow) | `(-6.8, 0 → 10.6, -13.2)` | Width `~1.35m` |
| Waterfall 2 (Center, Wide) | `(0.0, 0 → 11.4, -14.0)` | Width `~3.8m` (focal hero waterfall) |
| Waterfall 3 (Right, Medium) | `(6.2, 0 → 10.2, -12.6)` | Width `~2.15m` |
| Stilted Cabin Center | `(-5.6, deck y=2.65, -0.5)` | Rotated `~+0.42 rad` (`+24°`) toward pool/stream/bridge; front porch faces `(+X, +Z)` |
| Cabin Porch Corner & Terracotta Pot | Front-right corner of porch near steps | Hero anchor visible in Steps 04–05 |
| Cabin Front Stairs | Descending from porch deck `(y=2.65)` to mossy bank `(y=0.95)` | Leading directly toward bridge landing |
| Curved Wooden Footbridge | Arching from `(-1.6, 1.05, 5.4)` to `(6.8, 1.15, 3.2)` | Mid-arch height `~2.15m`, crossing over the downstream river |
| Foreground Parallax Branch | Upper-right near camera at `t = 42.2–46.0s` | Hidden in Stage 00–10; revealed in Stage 11 final pullback |

---

## Continuous Spline Camera Timeline (`0.0s – 36.0s`)

No hard cuts anywhere; continuous `CatmullRomCurve3` position and lookAt paths.

- **0.0–5.5s (Baseline):** High wide establishing shot pushing slowly forward over the curved wooden footbridge toward the cabin (left-midground) and 3 waterfalls (background).
- **5.5–8.5s (Step 01):** Push tight onto the cliff rock wall, panning slightly right past the center waterfall.
- **8.5–11.6s (Step 02):** Pan left and tilt slightly down along the forested hillside toward the tree trunks.
- **11.6–15.2s (Step 03):** Glide low through the undergrowth/ferns, curving left toward the cabin corner.
- **15.2–19.0s (Step 04):** Track right-to-left along the cabin porch toward the front stairs (terracotta pot visible on porch corner).
- **19.0–22.0s (Step 05):** Tight framing on front steps and left porch railing, slow drift right.
- **22.0–25.9s (Step 06):** Track past porch posts, glide over ferns, pivot back toward the pool.
- **25.9–29.2s (Step 07):** Center and glide gently toward the middle waterfall and glassy mirror pool surface.
- **29.2–31.8s (Step 08):** Hold centered on the rushing middle waterfall & rippled pool.
- **31.8–36.0s (Final Hero Pull-Back):** Smooth pull-back and rise over the stream, cabin, and curved wooden footbridge ending on a wide hero establishing view matching the opening layout (all 8 upgrades live together).

---

## Glowing Diagonal Wipe Mechanic (`src/wipe.js`)

Transition timestamps (`0.7s` duration each, angled `~18°` clockwise from vertical, sweeping left-to-right):

`5.8, 8.5, 11.6, 15.2, 19.0, 22.0, 25.9, 29.2`

- During `[tStart, tStart + 0.7]`, render Stage `N-1` into `targetBefore` and Stage `N` into `targetAfter`, then composite with a custom fullscreen shader drawing a thin bright-white core seam with a soft warm-gold outer glow.
- Outside wipe windows, render only the active stage directly in a single pass.
- Note: `?stage=N` can optionally lock a specific stage for debugging, while normal playback maps `t` strictly across the timeline above.

---

## Stage-by-Stage Build Plan (Execute One Stage Per Approval)

### Stage 00 — Baseline + Camera + Wipe Harness
- Build the full jungle layout in deliberately crude low-poly form:
  - Flat-shaded faceted cliffs and boulders
  - Stacked green cone trees and pyramidal ground bushes
  - Solid light-blue waterfall strips and flat cyan pool/stream
  - Smooth untextured wooden cabin on stilts with porch, railings, stairs, terracotta pot, unlit cream lanterns, dark-blue glass windows, pitched roof
  - Curved wooden footbridge with posts/ropes/lanterns
  - One basic hard-shadow `DirectionalLight` (plus minimal flat fill/ambient so dark faces remain readable)
- Wire `src/camera.js`, `src/wipe.js`, `window.render(t)`, and `capture.js`.
- **Verify:** Capture `renders/step_00.png` at `t = 2.0`.

### Stage 01 — Displacement Mapping (`t = 5.8s`)
- Subdivide cliff and boulder geometry and apply procedural multi-octave vertex displacement (cracked stratified rock silhouettes, not just normal maps).
- **Verify:** Capture `renders/step_01.png` at `t = 6.5` (mid-wipe) and `t = 7.8` (completed).

### Stage 02 — Fractal Trees (`t = 8.5s`)
- Replace stacked cone trees with procedural recursive branching trunks, splitting limbs, and layered olive/bright-green canopy clusters (`InstancedMesh`). Keep trunks smooth brown for now.
- **Verify:** Capture `renders/step_02.png` at `t = 10.5`.

### Stage 03 — Alpha Masking (`t = 11.6s`)
- Generate procedural alpha-masked `CanvasTexture` leaf/frond/vine cards (`alphaTest: 0.5`).
- Replace pyramidal bushes with multi-frond tropical ferns/palms, drape hanging vines over cliffs, add leafy ground cover, and add ragged thatched overhang fringes to the cabin roof.
- **Verify:** Capture `renders/step_03.png` at `t = 14.0`.

### Stage 04 — Procedural Textures (`t = 15.2s`)
- Generate procedural `CanvasTexture` albedo + bump + roughness maps in code:
  - Wood plank grain, knots, and seams (cabin walls, stilts, balusters, deck, stairs, bridge)
  - Bark grooves (tree trunks)
  - Straw roof fibers
  - Mossy green soil with fallen brown leaves
- **Verify:** Capture `renders/step_04.png` at `t = 17.5`.

### Stage 05 — Soft Shadows / PCSS (`t = 19.0s`)
- Upgrade the `DirectionalLight` shadow shader to contact-hardening soft shadows (PCSS — sharp where posts, balusters, stairs, and terracotta pot meet wood, softening smoothly with distance) plus dappled canopy shadows across grass and eaves.
- **Verify:** Capture `renders/step_05.png` at `t = 20.8`.

### Stage 06 — Ambient Occlusion / GTAO (`t = 22.0s`)
- Add screen-space ambient occlusion (`GTAOPass` or lightweight WebGL SSAO) darkening 90° beam-to-post joints, under the porch floor, around window/door frames, under stair stringers, and where stilts meet ground.
- **Verify:** Capture `renders/step_06.png` at `t = 24.0`.

### Stage 07 — Planar Reflection (`t = 25.9s`)
- Upgrade the flat cyan pool to a real-time planar mirror (`Reflector` / mirrored reflection pass) with dark-tinted glassy Fresnel blending so cliffs, ferns, canopy, and waterfalls reflect upside down cleanly.
- **Verify:** Capture `renders/step_07.png` at `t = 28.0`.

### Stage 08 — Flow Map (`t = 29.2s`) — *Final Visual Stage*
- Animate a procedural UV flow-map shader on all 3 waterfalls and pool: streaky white rushing water revealing dark wet rock behind them, frothy plunge-pool foam rings hiding bottom mesh seams, subtle boulder shoreline foam, and outward directional ripples breaking the Stage 07 mirror reflection into shimmering streaks.
- Hold `29.2–31.8s`, then smoothly pull back (`31.8–36.0s`) to a wide hero establishing view matching the opening layout.
- **Verify:** Capture `renders/step_08_wipe.png` at `t = 29.55`, `renders/step_08.png` at `t = 31.0`, and `renders/step_08_final.png` at `t = 35.5`.

### Stages 09–11 — *Skipped by Scope Update*
- Particle system (Stage 09), volumetric lighting (Stage 10), and emissive/bloom/parallax branch (Stage 11) are excluded from this 36.0s cut.

### Stage 12 — Full 36s Video Export
- Run `render.js` in Playwright (`?render=1`, `30 fps` = `1,080 frames`) in resumable **1-second chunks** (`frames/sec_XX/frame_XXXX.png`).
- Verify first at `540×960`, then final at `1080×1920`.
- Stitch with FFmpeg (`-c:v libx264 -pix_fmt yuv420p -crf 18`) into `output_jungle_11steps.mp4`.
