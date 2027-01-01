// Runs src/shaders/kerr.wgsl on Chromium's software GPU and compares it with the
// tested src/physics/kerr.ts. The GPU counts with 32-bit numbers, so this is also
// the test that those are enough. It says nothing about Safari.
// Needs Playwright to be installed:
// node --disable-warning=ExperimentalWarning scripts/check-kerr.cjs
const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const SOFTWARE_GPU = ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan'];
const SPINS = [0, 0.5, 0.9, 0.998];
const FATES = ['captured', 'escaped', 'undecided'];
/** Steps after which the state on the way is compared. */
const HALFWAY = 5;
const GAS_RADIUS = 6;
const VALUES = 20;

let failures = 0;
function check(name, problems) {
  if (problems.length) failures++;
  console.log([`${problems.length ? 'FAIL' : 'ok  '} ${name}`, ...problems.slice(0, 12)].join('\n     '));
}

const SHADER = (options) => `
  struct Input { position: vec3f, spin: f32, direction: vec3f, pad: f32 }
  @group(0) @binding(0) var<storage, read> rays: array<Input>;
  @group(0) @binding(1) var<storage, read_write> results: array<vec4f>;
  @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
    let input = rays[id.x];
    let ray = kerrLaunch(input.position, input.direction, input.spin);
    let traced = kerrTraceRay(ray, ${options.stepSize}, ${options.maxSteps}u, f32(${options.escapeRadius}));
    var state = ray.state;
    var travelled = 0.0;
    for (var i = 0u; i < ${HALFWAY}u; i++) {
      let dt = kerrStepLength(state, ray.constants, ${options.stepSize});
      let next = kerrAdvance(state, ray.constants, dt);
      travelled += kerrAffineLength(state, next, ray.constants, dt);
      state = next;
    }
    let l = ray.constants.angularMomentum;
    let first = id.x * ${VALUES / 4}u;
    results[first] = vec4f(traced.velocity, f32(traced.fate) * 1000.0 + f32(traced.steps));
    results[first + 1u] = vec4f(kerrPosition(state, ray.constants), travelled);
    results[first + 2u] = vec4f(kerrVelocity(state, ray.constants), ray.observerShift);
    results[first + 3u] = vec4f(
      l,
      ray.observerShift * farShift(${GAS_RADIUS}.0, l, input.spin),
      kerrRadiusAt(input.position, input.spin),
      orbitalSpeed(${GAS_RADIUS}.0, input.spin),
    );
    results[first + 4u] = vec4f(
      kerrHorizonRadius(input.spin),
      kerrPhotonOrbitRadius(input.spin),
      kerrIscoRadius(input.spin),
      temperatureProfile(${GAS_RADIUS}.0, kerrIscoRadius(input.spin)),
    );
  }`;

/** Runs in the page. */
async function compute({ code, input, size, count }) {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const module = device.createShaderModule({ code });
  const errors = (await module.getCompilationInfo()).messages.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`);
  if (errors.length) return { errors };
  const inBuffer = device.createBuffer({ size: input.length * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(inBuffer, 0, new Float32Array(input));
  const outBuffer = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const copy = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module } });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [inBuffer, outBuffer].map((buffer, binding) => ({ binding, resource: { buffer } })),
  }));
  pass.dispatchWorkgroups(count);
  pass.end();
  encoder.copyBufferToBuffer(outBuffer, 0, copy, 0, size);
  device.queue.submit([encoder.finish()]);
  await copy.mapAsync(GPUMapMode.READ);
  return { errors, output: [...new Float32Array(copy.getMappedRange())] };
}

/** Rays on both sides of the shadow edge, from cameras near, far, low and above the pole. */
function listRays(kerr) {
  const cameras = [[0, 0.1, 3], [5, -4, 6], [-13, 2, 3], [20, 30, 15], [0, 9, 0], [0.001, -7, 0]];
  const rays = [];
  for (const spin of SPINS)
    for (const camera of cameras) {
      const outline = kerr.shadowOutline(camera, spin, 9);
      const middle = [0, 1, 2].map((k) => outline.reduce((sum, d) => sum + d[k], 0) / 9);
      [0, 0.5, 0.9, 0.99, 1.01, 1.1, 1.5, 3].forEach((factor, i) => {
        const direction = middle.map((m, k) => m + factor * (outline[i][k] - m));
        const length = Math.hypot(...direction);
        // Both sides get the same 32-bit numbers
        rays.push({
          spin: Math.fround(spin),
          position: camera.map(Math.fround),
          direction: direction.map((d) => Math.fround(d / length)),
        });
      });
    }
  return rays;
}

function compare(kerr, rays, output, options) {
  const fates = [];
  const directions = [];
  const way = [];
  const gas = [];
  const radii = [];
  let [worstDirection, worstWay, worstLight, worstRadius] = [0, 0, 0, 0];
  const gap = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]));
  const relative = (a, b) => Math.max(...a.map((v, k) => Math.abs(v - b[k]) / Math.max(Math.abs(b[k]), 1)));
  rays.forEach((input, i) => {
    const name = `ray ${i} (spin ${input.spin.toFixed(3)}, from ${input.position.map((v) => v.toFixed(1))})`;
    const gpu = output.slice(i * VALUES, (i + 1) * VALUES);
    const ray = kerr.launch(input.position, input.direction, input.spin);
    const traced = kerr.traceRay(ray, options);
    const fate = FATES[Math.floor(gpu[3] / 1000)];
    if (fate !== traced.fate) fates.push(`${name}: ${fate} on the GPU, ${traced.fate} on the CPU`);
    else if (Math.abs((gpu[3] % 1000) - traced.steps) > 1) fates.push(`${name}: ${gpu[3] % 1000} steps, not ${traced.steps}`);
    if (traced.fate === 'escaped') {
      const unit = (v) => v.map((x) => x / Math.hypot(...v));
      const apart = gap(unit(gpu.slice(0, 3)), unit(traced.velocity));
      worstDirection = Math.max(worstDirection, apart);
      if (!(apart < 1e-3)) directions.push(`${name}: ${apart} rad apart`);
    }

    let { state } = ray;
    let travelled = 0;
    for (let k = 0; k < HALFWAY; k++) {
      const dt = kerr.stepLength(state, ray.constants, options.stepSize);
      const next = kerr.advance(state, ray.constants, dt);
      travelled += kerr.affineLength(state, next, ray.constants, dt);
      state = next;
    }
    // Rays that are past the horizon after these steps have no position worth comparing
    if (state.u < 1 / kerr.horizonRadius(input.spin)) {
      const cpu = [...kerr.position(state, ray.constants), travelled, ...kerr.velocity(state, ray.constants), ray.observerShift];
      const off = relative(gpu.slice(4, 12), cpu);
      worstWay = Math.max(worstWay, off);
      if (!(off < 1e-3)) way.push(`${name}: ${gpu.slice(4, 12)} instead of ${cpu}`);
    }

    const l = ray.constants.angularMomentum;
    const light = [l, kerr.shiftFactor(GAS_RADIUS, l, input.spin, ray.observerShift), kerr.radiusAt(input.position, input.spin), kerr.orbitalSpeed(GAS_RADIUS, input.spin)];
    const inner = kerr.iscoRadius(input.spin);
    const special = [kerr.horizonRadius(input.spin), kerr.photonOrbitRadius(input.spin, 'prograde'), inner, kerr.temperatureProfile(GAS_RADIUS, inner)];
    const [offLight, offRadius] = [relative(gpu.slice(12, 16), light), relative(gpu.slice(16, 20), special)];
    worstLight = Math.max(worstLight, offLight);
    worstRadius = Math.max(worstRadius, offRadius);
    if (!(offLight < 1e-4)) gas.push(`${name}: ${gpu.slice(12, 16)} instead of ${light}`);
    if (!(offRadius < 1e-3)) radii.push(`${name}: ${gpu.slice(16, 20)} instead of ${special}`);
  });
  const e = (x) => x.toExponential(1);
  check(`same fate and steps on ${rays.length} rays`, fates);
  check(`final directions agree (at most ${e(worstDirection)} rad apart)`, directions);
  check(`position, velocity and length after ${HALFWAY} steps agree (at most ${e(worstWay)} off)`, way);
  check(`angular momentum, gas shift and orbital speed agree (at most ${e(worstLight)} off)`, gas);
  check(`special radii and temperature agree (at most ${e(worstRadius)} off)`, radii);
}

async function main() {
  const kerr = await import('../src/physics/kerr.ts');
  const { DEFAULT_TRACE } = await import('../src/physics/schwarzschild.ts');
  const read = (name) => fs.readFileSync(path.join(__dirname, '../src/shaders', name), 'utf8');
  const rays = listRays(kerr);

  // WebGPU needs a page from localhost
  const server = http.createServer((_, response) => response.end('<!doctype html>'));
  await new Promise((done) => server.listen(0, done));
  const browser = await chromium.launch({ args: SOFTWARE_GPU });
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    const { errors, output } = await page.evaluate(compute, {
      // Together with geodesic.wgsl, so that a clash of names is an error
      code: read('geodesic.wgsl') + read('disk.wgsl') + read('kerr.wgsl') + SHADER(DEFAULT_TRACE),
      input: rays.flatMap((r) => [...r.position, r.spin, ...r.direction, 0]),
      size: rays.length * VALUES * 4,
      count: rays.length,
    });
    check('kerr.wgsl compiles next to geodesic.wgsl without messages', errors);
    if (output) compare(kerr, rays, output, DEFAULT_TRACE);
  } finally {
    await browser.close();
    server.close();
  }
}

main()
  .catch((error) => {
    failures++;
    console.error(error);
  })
  .finally(() => {
    console.log(failures ? `${failures} failed` : 'all passed');
    process.exit(failures ? 1 : 0);
  });
