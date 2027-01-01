# Event Horizon Bench

A black hole ray-traced in real time with WebGPU, which doubles as a GPU benchmark for the iPad Pro (M5) in Safari on iPadOS 26 or later.

Site: https://vdostaldev.github.io/BH/

## Progress

1. WebGPU running, errors on screen, deployed: runs on the iPad in Safari 27.2
2. Lensed stars and correct shadow: runs on the iPad, the shadow matches the predicted edge
3. Disk, flow, Doppler and redshift: built, waiting for a check on the iPad
4. HDR look and anti-aliasing: built, waiting for a check on the iPad
5. Touch controls and sliders: built, waiting for a check on the iPad
6. Benchmark: built, waiting for a check on the iPad
7. Gas cloud, photon mode, free fall: built, waiting for a check on the iPad
8. Spinning black hole: built, waiting for a check on the iPad

## Running it

    npm install
    npm run dev      # local server
    npm test         # logic, on the CPU
    npm run build    # type check and static site in dist/
    npm run smoke    # opens dist/ in Chromium on a software GPU, needs Playwright
    npm run smoke -- <folder>    # saves pictures instead, to judge by eye
    ONLY=doppler npm run smoke   # a single scenario
    npm run check-ui             # touch, layout and settings in Chromium, same options
    npm run check-bench          # GPU timer, step counter and benchmark interface, needs Playwright
    npm run check-kerr           # light around a spinning hole, GPU against the tested TypeScript
    npm run check-experiments    # gas clouds, photon mode and free fall in the browser

WebGPU only works over HTTPS or on localhost. Opening the dev server from the iPad by IP address will therefore show an error; use the deployed site.

The smoke test checks that shaders compile, that the integrator gives the same answers on the GPU as in the tests, that the shadow has the predicted size and that errors appear on screen. It cannot say anything about Safari or about speed.

## Layout

- `src/core` logic without GPU or page, covered by `test/`
- `src/physics` light, gas and particles around the hole in TypeScript, the tested reference for the shaders
- `src/gpu` device, shader compilation with readable errors, GPU timing, passes
- `src/shaders` WGSL
- `src/bench` the benchmark without GPU or page: plans, statistics, runner, storage
- `src/ui` panel, readout, error sheet

Typeface: B612, drawn for aircraft cockpit displays (SIL Open Font License).
