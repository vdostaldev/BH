# How the parts fit together

Units everywhere: Schwarzschild radius rs = 1, c = 1. So M = 1/2, and a = spin / 2. The disk lies in the plane y = 0 and turns around the +y axis.

## Data flow per frame

`App` owns the device, the loop, `settings: Settings` (src/core/settings.ts), the camera pose and simulation time. Each frame it calls `renderer.draw(canvasView, frame, timer)`.

    noise.wgsl    once at the start: tiling 3D noise (128³, four channels, deviation 1) for the gas
    cloudMap.wgsl gas clouds into a map of the disk plane (rgba16float, 512 × 256), only if there are any
    trace.wgsl    one ray per pixel, backwards, through gas.wgsl. Writes sky direction (rg32float, octahedral,
                  x > 2 means no sky), light met on the way (rgba16float, alpha = transparency) and the
                  anchor (rg32float): the point of the disk or the sky that gives most of the light
    sky.wgsl      looks the sky up with ray differentials, adds linear radiance (rgba16float)
    temporal.wgsl mixes in the earlier frames
    bloom.wgsl    light scattered in the lens, skipped at bloom 0
    display.wgsl  scaling to the canvas, exposure, tone curve (tone.wgsl, AgX), grain
    photonLines.wgsl  rays of photon mode, straight onto the canvas, only if there are any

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

Both are the same formula for an observer with the conserved energy e and the infall speed s = -dr/dτ, where e² - s² = 1 - 1/r: E = e + s d_r, radial part (s + e d_r) / E, sideways part d_t / E, shift 1 / E. At rest s = 0, in free fall e = 1. `launchFrom` (fall.ts, observer.wgsl) uses this form for every camera, so the shift depends on the direction. Gas and sky both get it, in colour and with the fourth power in brightness.

A ray may start anywhere, also inside the horizon. It is captured only when it moves inwards at r < 1.5.

## Spin

Spin 0 uses the equation above, and any other spin the equations of kerr.ts (kerr.wgsl). The trace shader is built in variants for this, so nothing is compiled when the slider moves. At spin 0.002 both give the same picture, which `npm run smoke` checks.

- Steps around a spinning hole are long. Near the plane of the disk they are kept short, so that the gas is met at the right place.
- disk.wgsl has one set of formulas for all spins. The disk starts at the innermost stable orbit, from r = 3 without spin to 0.62 at 0.998.
- The supply of gas stays the same when the spin changes. The temperature slider is that of the hottest gas without spin. With spin the gas gets further in and hotter, up to 3.3 times, and the exposure makes up for part of the extra light.
- The predicted edge of the shadow is no circle any more. shadowEdge.ts gives it in 64 directions, and display.wgsl draws it.

## Experiments

`Experiments` (src/experiments.ts) decides what taps, drags and the fall do. It knows neither the page nor the GPU. `App` calls `step` once per frame and hands the result to the renderer as `frame.experiments`. `ExperimentsInput` passes gestures on to `onTap(x, y)` and `onDrag(start, end, phase)`, in CSS pixels from the corner of the canvas, and takes the drags from the camera only while an experiment needs them.

- Gas cloud: 256 parcels on orbits of massive particles, with a drag that takes away angular momentum (cloud.ts). Each frame they are drawn as soft spots into a map over angle and log r, which holds optical depth, temperature, dr/dτ and angular momentum. cloud.wgsl reads the map along each ray, so clouds are lensed and shifted like the disk. The disk is thinner than a cloud, so a cloud is added in two parts, in front of the plane and behind it. The trace pipeline comes in variants, and without a cloud the one that has no code for clouds runs.
- Photon mode: a fan of rays in the plane through the hole that faces the camera, traced in TypeScript (photons.ts) in the time of a distant observer, and drawn by straight projection. It is a diagram: the lines are not lensed.
- Free fall: `fallAt` gives radius and motion for a time on screen. Every second the same share of the remaining proper time passes, so r falls by a factor e in 3.4 s. The gas runs on the clock of the camera meanwhile. fallCamera.ts turns the view so that the edge of the shadow stays in the picture, and stops the exposure down.

Clouds and photon mode also work with spin. Free fall does not: coordinates in which light can be followed backwards out of a spinning hole are not built. `npm run check-experiments` checks them in the browser.

## Controls

- `SettingsStore` owns the one `Settings` object, clamps and saves it. It is changed in place and never replaced, so the app reads it every frame.
- `App.camera` is a `PoseSource`. `OrbitControl` is the normal one: it follows `poseAt` from scene.ts until the user moves the camera, and passes on every field of the pose that it does not control. Another source can be swapped in while running.
- `Gestures` turns fingers, mouse and trackpad into camera movement. `onTap` gets taps on the picture, `routeDrag` sends one-finger drags elsewhere. Points are fractions of the picture from the top left corner.
- `Panel.mount('experiments' | 'benchmark', element)` fills the two sections kept free for later. They show once something is in them.
- The attribute `data-panel` on the page (`open`, `closed`, `hidden`) decides in style.css what is visible. While the panel is open, the canvas is moved aside by half the panel, so the hole stays in the middle of what can be seen. This changes neither its size nor the work.
- On a scale, the solid wedge is the value and the outlined one the value of the chosen preset, or the default for physics.

## GPU time

`GpuTimer` gives every pass a begin and an end timestamp, and every submit in flight its own queries. At start it measures loads of about 16 and 64 ms both with timestamps and by the clock. Timestamps are used only if the difference between the two loads is the same both ways. The one correction allowed is 125 / 3, for a browser that hands out ticks of Apple's 24 MHz counter instead of nanoseconds, and the label then says "ticks converted". If only the compute passes agree with the clock, only they are measured. Otherwise GPU time is the time until the queue reports completion, labelled "estimated". Real frames are checked as well, more coarsely, and can withdraw the trust. `timer.diagnostics` has the raw values and ratios for the device report.

Timestamps rounded to 1 ms are fine, so a reading of 0 ms is kept. Dropping it would make the mean too long.

## Benchmark

`BenchRunner` (src/bench) drives the renderer through `BenchHost` and knows nothing about WebGPU. test/pages/traceHost.ts is the smallest real host.

- Frames are rendered back to back with two in flight, not in step with `requestAnimationFrame`. The display rate is measured before the test and only reported.
- Fixed: 1920 × 1080, settings, and a camera path that repeats after 240 frames with a time step of 1/60 s. Raise `BENCH_VERSION` whenever the work of a frame changes.
- Only the step size changes between the stages of the quick run, by a factor of 1.45. The run ends after the first stage with a mean GPU time above 16.7 ms, and its numbers are those of that stage.
- Score: steps that were executed (count.wgsl) over GPU time. 1 % low: frame rate over the slowest 1 % of the frames, at least one. Throttling: score of the last minute over the first.
- Tracing is split into tiles with a submit each. A test starts with 32 and settles during the warm-up, so that no submit takes longer than 100 ms.
- Hiding the page discards the frames in flight. A stage of the quick run then starts again. A heat run goes on, but is marked as interrupted because the device could cool down.

## Rules

- No 3D engine, no new runtime dependencies.
- Tests first. Unit tests in test/, browser checks in scripts/smoke.cjs.
- Safari is stricter than Chromium. Write bind group layouts out instead of using `layout: 'auto'`, and mark rg32float and r32float as `unfilterable-float`. Only request features that the adapter has, and keep a path without `shader-f16` and `timestamp-query`.
- Everything that can fail goes to `ErrorLog`, because the iPad has no dev tools.
- Changing a setting must not recompile a shader. Use uniforms.
- Interface: flat, B612 and B612 Mono, the colours in style.css. Touch targets at least 44 pt. No gradients, glow, glass, rounded cards, accent lines on box edges, rows of identical cards, emojis. Plain words. The bottom right corner belongs to the iPadOS window handle.
- Comments and interface text in English. No claims about how it looks or runs on the iPad.
