# How the parts fit together

Units everywhere: Schwarzschild radius rs = 1, c = 1. So M = 1/2, and a = spin / 2. The disk lies in the plane y = 0 and turns around the +y axis.

## Data flow per frame

`App` owns the device, the loop, `settings: Settings` (src/core/settings.ts), the camera pose and simulation time. Each frame it calls `renderer.draw(canvasView, frame, timer)`.

    noise.wgsl    once at the start: tiling 3D noise (128³, four channels, deviation 1) for the gas
    trace.wgsl    one ray per pixel, backwards, through gas.wgsl. Writes sky direction (rg32float, octahedral,
                  x > 2 means no sky), light met on the way (rgba16float, alpha = transparency) and the
                  anchor (rg32float): the point of the disk or the sky that gives most of the light
    sky.wgsl      looks the sky up with ray differentials, adds linear radiance (rgba16float)
    temporal.wgsl mixes in the earlier frames
    bloom.wgsl    light scattered in the lens, skipped at bloom 0
    display.wgsl  scaling to the canvas, exposure, tone curve (tone.wgsl, AgX), grain

Tracing happens at `renderScale` times the canvas size. The display pass scales to the canvas. The step view shows the traced numbers directly: one ray through each pixel centre, no temporal pass, bloom, tone curve or grain.

## Samples, history and tiles

- Every sample has one offset inside the pixel, the same for the whole picture, and its own shift of the samples inside the disk (src/core/jitter.ts). `samplesPerPixel` repeats trace and sky and adds up.
- The temporal pass looks for the anchor of a pixel among the anchors of the previous frame, after turning gas back along its orbit by `orbitalSpeed(r)` × elapsed time. This works for every image of the disk and for a moving camera, where a straight projection would be wrong. Anything new that glows needs an anchor, or it is treated as standing still and is only held in check by the range of colours around the pixel.
- src/core/motion.ts decides when the history is dropped: new size, a changed setting that alters the traced picture, a jump of the camera or of time. `renderer.resetHistory()` also restarts all sequences, so the same input gives the same pictures again.
- The trace is cut into tiles with a submit each, so that no command buffer runs for long. src/core/tiles.ts chooses the grid from the measured GPU time per unit of work. `renderer.fixTileGrid({ columns, rows })` holds it constant for measurements, `null` releases it.
- The GPU timer measures from the beginning of the first tile to the end of the last compute pass, and the display pass.

Physics that decides the picture exists twice: TypeScript in src/physics (tested with vitest) and WGSL in src/shaders, with the same names. The smoke test runs the WGSL on a list of inputs and compares it with the TypeScript.

## Rays

A ray is a position x and a velocity v in flat-looking coordinates, scaled so that |x × v| is the impact parameter (the photon energy at infinity is 1). Rays are traced backwards, so the real photon has the opposite angular momentum. The launch step turns a direction seen by the observer into v, and gives `observerShift`, the observed frequency divided by the frequency at infinity:

- at rest at r: radial part d_r, sideways part d_t / sqrt(1 - 1/r), shift 1 / sqrt(1 - 1/r)
- falling freely from rest at infinity, b = sqrt(1/r), E = 1 + b d_r: radial part (d_r + b) / E, sideways part d_t / E, shift 1 / E. This also holds inside the horizon.

## Controls

- `SettingsStore` owns the one `Settings` object, clamps and saves it. It is changed in place and never replaced, so the app reads it every frame.
- `App.camera` is a `PoseSource`. `OrbitControl` is the normal one: it follows `poseAt` from scene.ts until the user moves the camera, and passes on every field of the pose that it does not control. Another source can be swapped in while running.
- `Gestures` turns fingers, mouse and trackpad into camera movement. `onTap` gets taps on the picture, `routeDrag` sends one-finger drags elsewhere. Points are fractions of the picture from the top left corner.
- `Panel.mount('experiments' | 'benchmark', element)` fills the two sections kept free for later. They show once something is in them.
- The attribute `data-panel` on the page (`open`, `closed`, `hidden`) decides in style.css what is visible. While the panel is open, the canvas is moved aside by half the panel, so the hole stays in the middle of what can be seen. This changes neither its size nor the work.
- On a scale, the solid wedge is the value and the outlined one the value of the chosen preset, or the default for physics.

## Rules

- No 3D engine, no new runtime dependencies.
- Tests first. Unit tests in test/, browser checks in scripts/smoke.cjs.
- Safari is stricter than Chromium. Write bind group layouts out instead of using `layout: 'auto'`, and mark rg32float and r32float as `unfilterable-float`. Only request features that the adapter has, and keep a path without `shader-f16` and `timestamp-query`.
- Everything that can fail goes to `ErrorLog`, because the iPad has no dev tools.
- Changing a setting must not recompile a shader. Use uniforms.
- Interface: flat, B612 and B612 Mono, the colours in style.css. Touch targets at least 44 pt. No gradients, glow, glass, rounded cards, accent lines on box edges, rows of identical cards, emojis. Plain words. The bottom right corner belongs to the iPadOS window handle.
- Comments and interface text in English. No claims about how it looks or runs on the iPad.
