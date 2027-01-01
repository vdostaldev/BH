# Event Horizon Bench

A black hole ray-traced in real time with WebGPU, which doubles as a GPU benchmark for the iPad Pro (M5) in Safari on iPadOS 26 or later.

Site: https://vdostaldev.github.io/BH/

## Progress

1. WebGPU running, errors on screen, deployed: in progress, waiting for a check on the iPad
2. Lensed stars and correct shadow
3. Disk, flow, Doppler and redshift
4. HDR look and anti-aliasing
5. Touch controls and sliders
6. Benchmark
7. Gas cloud, photon mode, free fall
8. Spinning black hole

## Running it

    npm install
    npm run dev      # local server
    npm test         # logic, on the CPU
    npm run build    # type check and static site in dist/
    npm run smoke    # opens dist/ in Chromium on a software GPU, needs Playwright

WebGPU only works over HTTPS or on localhost. Opening the dev server from the iPad by IP address will therefore show an error; use the deployed site.

The smoke test checks that shaders compile, that pixels are right and that errors appear on screen. It cannot say anything about Safari or about speed.

## Layout

- `src/core` logic without GPU or page, covered by `test/`
- `src/gpu` device, shader compilation with readable errors, GPU timing, passes
- `src/shaders` WGSL
- `src/ui` panel, readout, error sheet

Typeface: B612, drawn for aircraft cockpit displays (SIL Open Font License).
