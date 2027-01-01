# How the parts fit together

Units everywhere: Schwarzschild radius rs = 1, c = 1. So M = 1/2, and a = spin / 2. The disk lies in the plane y = 0 and turns around the +y axis.

## Data flow per frame

`App` owns the device, the loop, `settings: Settings` (src/core/settings.ts), the camera pose and simulation time. Each frame it calls `renderer.draw(canvasView, frame, timer)`.

    noise.wgsl    once at the start: tiling 3D noise (128³, four channels, deviation 1) for the gas
    trace.wgsl    one ray per pixel, backwards, through gas.wgsl. Writes sky direction (rg32float, octahedral,
                  x > 2 means no sky) and light met on the way (rgba16float, alpha = transparency)
    sky.wgsl      looks the sky up with ray differentials, writes linear radiance (rgba16float)
    (milestone 4) temporal anti-aliasing, bloom
    display.wgsl  exposure, tone curve, grain, sRGB

Tracing happens at `renderScale` times the canvas size. The display pass scales to the canvas.

Physics that decides the picture exists twice: TypeScript in src/physics (tested with vitest) and WGSL in src/shaders, with the same names. The smoke test runs the WGSL on a list of inputs and compares it with the TypeScript.

## Rays

A ray is a position x and a velocity v in flat-looking coordinates, scaled so that |x × v| is the impact parameter (the photon energy at infinity is 1). Rays are traced backwards, so the real photon has the opposite angular momentum. The launch step turns a direction seen by the observer into v, and gives `observerShift`, the observed frequency divided by the frequency at infinity:

- at rest at r: radial part d_r, sideways part d_t / sqrt(1 - 1/r), shift 1 / sqrt(1 - 1/r)
- falling freely from rest at infinity, b = sqrt(1/r), E = 1 + b d_r: radial part (d_r + b) / E, sideways part d_t / E, shift 1 / E. This also holds inside the horizon.

## Rules

- No 3D engine, no new runtime dependencies.
- Tests first. Unit tests in test/, browser checks in scripts/smoke.cjs.
- Safari is stricter than Chromium. Write bind group layouts out instead of using `layout: 'auto'`, and mark rg32float and r32float as `unfilterable-float`. Only request features that the adapter has, and keep a path without `shader-f16` and `timestamp-query`.
- Everything that can fail goes to `ErrorLog`, because the iPad has no dev tools.
- Changing a setting must not recompile a shader. Use uniforms.
- Interface: flat, B612 and B612 Mono, the colours in style.css. Touch targets at least 44 pt. No gradients, glow, glass, rounded cards, accent lines on box edges, rows of identical cards, emojis. Plain words. The bottom right corner belongs to the iPadOS window handle.
- Comments and interface text in English. No claims about how it looks or runs on the iPad.
