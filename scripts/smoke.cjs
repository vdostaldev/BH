// Opens the built site in Chromium on a software GPU and checks that it starts,
// draws, and reports each kind of error on screen. It says nothing about Safari,
// about how the picture looks on the iPad, or about speed.
// Canvases are not presented correctly on the software GPU, so the app draws into
// a readable texture instead and the real pixels are checked.
// Needs Playwright to be installed: npm run smoke
// Pictures only, for judging by eye: npm run smoke -- <folder> [pixel ratio]
const { registerHooks } = require('node:module');
const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// The sources import each other without the file ending, which only the bundler understands
registerHooks({
  resolve(name, { parentURL, ...context }, next) {
    const bare = name.startsWith('.') && !name.endsWith('.ts') && parentURL?.endsWith('.ts');
    return next(bare ? `${name}.ts` : name, { parentURL, ...context });
  },
});

const DIST = path.join(__dirname, '..', 'dist');
const ONLY = process.env.ONLY; // name of a single scenario
const SHOTS = process.argv[2];
const PREFIX = '/BH/'; // same kind of sub-path as GitHub Pages
const TIMEOUT = 30_000;
/** The software GPU is the bottleneck, so more at once would only run into timeouts. */
const AT_ONCE = 3;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const SOFTWARE_GPU = ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan'];

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const name = url.pathname === PREFIX ? 'index.html' : url.pathname.replace(PREFIX, '');
  const file = path.join(DIST, name);
  if (!url.pathname.startsWith(PREFIX) || !file.startsWith(DIST) || !fs.existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  response.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
  response.end(fs.readFileSync(file));
});

let failures = 0;
function check(name, ok, info = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !info ? '' : `\n     ${info}`}`);
}

/** Runs in the page: replaces the canvas texture with one that can be read back. */
function readableCanvas() {
  let device, format, texture;
  const ready = async () => {
    while (!device) await new Promise(requestAnimationFrame);
  };
  const canvas = () => document.querySelector('#view');
  GPUCanvasContext.prototype.configure = function (options) {
    ({ device, format } = options);
    texture = undefined;
  };
  GPUCanvasContext.prototype.getCurrentTexture = function () {
    const { width, height } = canvas();
    drawn++;
    if (!texture || texture.width !== width || texture.height !== height)
      texture = device.createTexture({
        size: [width, height],
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
    return texture;
  };
  let drawn = 0;
  window.gpuIdle = () => device?.queue.onSubmittedWorkDone();
  window.nextFrames = async (count) => {
    await ready();
    const target = drawn + count;
    while (drawn < target) await new Promise(requestAnimationFrame);
    await device.queue.onSubmittedWorkDone();
  };
  window.readPixels = async () => {
    const { width, height } = texture;
    const stride = Math.ceil((width * 4) / 256) * 256;
    const buffer = device.createBuffer({ size: stride * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: stride }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const source = new Uint8Array(buffer.getMappedRange());
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) pixels.set(source.subarray(y * stride, y * stride + width * 4), y * width * 4);
    if (format.startsWith('bgra')) for (let i = 0; i < pixels.length; i += 4) [pixels[i], pixels[i + 2]] = [pixels[i + 2], pixels[i]];
    let text = '';
    for (let i = 0; i < pixels.length; i += 32768) text += String.fromCharCode(...pixels.subarray(i, i + 32768));
    return { width, height, base64: btoa(text) };
  };
}

/**
 * Runs in the page: frames come only when `advance` asks for them, and their time
 * is set there. With `app.renderer.resetHistory()` before it, pictures can be repeated exactly.
 */
function manualClock() {
  let time = 1000;
  let waiting = [];
  window.requestAnimationFrame = (callback) => waiting.push(callback);
  window.cancelAnimationFrame = () => (waiting = []);
  /** Before each frame `flow` is added to the simulation time, without moving the camera. */
  window.advance = async (frames, { ms = 0, flow = 0 } = {}) => {
    while (waiting.length === 0) await new Promise((done) => setTimeout(done, 20));
    for (let i = 0; i < frames; i++) {
      time += ms;
      window.app.flowTime += flow;
      const due = waiting;
      waiting = [];
      due.forEach((callback) => callback(time));
      await window.gpuIdle();
      await new Promise((done) => setTimeout(done));
    }
  };
}

async function picture(page) {
  const { width, height, base64 } = await page.evaluate(() => window.readPixels());
  const data = Buffer.from(base64, 'base64');
  return { width, height, data, at: (x, y) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)] };
}

function png({ width, height, data }) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    const content = Buffer.concat([Buffer.from(type), body]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(zlib.crc32(content));
    return Buffer.concat([head, content, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) data.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Screenshot of the interface with the rendered picture placed behind it, if there is one. */
async function shot(page, name, rendered = true) {
  if (!SHOTS) return;
  const url = rendered ? `data:image/png;base64,${png(await picture(page)).toString('base64')}` : '';
  await page.evaluate((value) => (document.querySelector('#view').style.background = `url(${value}) 0 0 / 100% 100%`), url);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await page.evaluate(() => (document.querySelector('#view').style.background = ''));
}
const sheet = (page) => page.locator('.errors');
const press = (page, name) => page.getByRole('button', { name, exact: true }).tap();
const flip = (page, name) => page.getByRole('switch', { name, exact: true }).tap();
const running = (page) =>
  page.waitForFunction(() => /\d fps.*GPU \d/.test(document.querySelector('.readout')?.textContent));
/** Waits until a frame that started after this call is complete. */
const settled = (page) => page.evaluate(() => window.nextFrames(3));
async function noErrors(page, name) {
  check(name, !(await sheet(page).isVisible()), await sheet(page).innerText());
}
async function setHidden(page, hidden) {
  await page.evaluate((value) => {
    if (value) Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

/**
 * In the step view, rays that fell in are red. Measures where red ends, in 12
 * directions from the middle of the hole, and compares it with theory.
 */
async function checkShadow(image, name) {
  const { shadowAngle } = await import('../src/physics/schwarzschild.ts');
  const { poseAt } = await import('../src/core/scene.ts');
  const { orbitCamera } = await import('../src/core/camera.ts');
  const { width, height, at } = image;
  const camera = orbitCamera(poseAt(0), width / height);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const distance = Math.hypot(...camera.position);
  const middle = camera.position.map((v) => -v / distance);
  const first = camera.right.map((v, i) => v - dot(camera.right, middle) * middle[i]);
  const a = first.map((v) => v / Math.hypot(...first));
  const b = [middle[1] * a[2] - middle[2] * a[1], middle[2] * a[0] - middle[0] * a[2], middle[0] * a[1] - middle[1] * a[0]];
  const pixel = (angle, around) => {
    const d = middle.map((m, i) => Math.cos(angle) * m + Math.sin(angle) * (Math.cos(around) * a[i] + Math.sin(around) * b[i]));
    const depth = dot(d, camera.forward);
    const x = dot(d, camera.right) / depth / camera.tanHalf[0];
    const y = dot(d, camera.up) / depth / camera.tanHalf[1];
    return [((x + 1) / 2) * width, ((1 - y) / 2) * height];
  };
  const red = ([r, g]) => r > 1.3 * g; // captured rays have r/g of at least 1.6, others 1.0
  const expected = shadowAngle(distance);
  const misses = Array.from({ length: 12 }, (_, i) => {
    const around = i * 0.52;
    let angle = 0;
    while (red(at(...pixel(angle, around).map(Math.floor)))) angle += expected / 800;
    const [found, theory] = [pixel(angle, around), pixel(expected, around)];
    return Math.hypot(found[0] - theory[0], found[1] - theory[1]);
  });
  const worst = Math.max(...misses);
  check(`${name}: shadow edge is where theory puts it (at most ${worst.toFixed(2)} px off)`, worst <= 1.5, misses.join(' '));
}

/** Runs `body` once per input (two vec4f, `a` and `b`) on the GPU. It must set `result`, a vec4f. */
async function onGpu(page, files, body, inputs) {
  const source = files.map((f) => fs.readFileSync(path.join(__dirname, '../src/shaders', f), 'utf8')).join('\n');
  const values = await page.evaluate(
    async ({ source, body, inputs }) => {
      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice();
      const problems = [];
      device.addEventListener('uncapturederror', (e) => problems.push(e.error.message));
      const module = device.createShaderModule({
        code: `${source}
          struct Input { a: vec4f, b: vec4f }
          @group(0) @binding(0) var<storage, read> inputs: array<Input>;
          @group(0) @binding(1) var<storage, read_write> results: array<vec4f>;
          @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
            let a = inputs[id.x].a;
            let b = inputs[id.x].b;
            var result = vec4f(0.0);
            ${body}
            results[id.x] = result;
          }`,
      });
      const data = new Float32Array(inputs.flat());
      const size = inputs.length * 16;
      const input = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(input, 0, data);
      const output = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const copy = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module } });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [input, output].map((buffer, binding) => ({ binding, resource: { buffer } })),
      }));
      pass.dispatchWorkgroups(inputs.length);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, copy, 0, size);
      device.queue.submit([encoder.finish()]);
      await copy.mapAsync(GPUMapMode.READ);
      if (problems.length) throw new Error(problems.join('\n'));
      return [...new Float32Array(copy.getMappedRange())];
    },
    { source, body, inputs },
  );
  return inputs.map((_, i) => values.slice(i * 4, i * 4 + 4));
}

/** The WGSL integrator has to agree with the tested TypeScript one. */
async function checkIntegrator(page) {
  const { traceRay, launch, shadowAngle, DEFAULT_TRACE } = await import('../src/physics/schwarzschild.ts');
  const rays = [];
  for (const r of [3, 8, 14, 40])
    for (const k of [0, 0.5, 0.95, 0.99, 1.01, 1.05, 1.5, 2.5]) {
      const angle = Math.min(shadowAngle(r) * k, 3);
      // Tilted out of the plane, so all three coordinates are used
      rays.push([r, 0, 0, 0, -Math.cos(angle), Math.sin(angle) * 0.6, Math.sin(angle) * 0.8, 0]);
    }
  const { stepSize, maxSteps, escapeRadius } = DEFAULT_TRACE;
  const output = await onGpu(
    page,
    ['geodesic.wgsl'],
    `let t = traceRay(a.xyz, launch(a.xyz, b.xyz), ${stepSize}, ${maxSteps}u, f32(${escapeRadius}));
     result = vec4f(t.velocity, f32(t.fate) * 1000.0 + f32(t.steps));`,
    rays,
  );
  const fates = ['captured', 'escaped', 'undecided'];
  const problems = [];
  let worst = 0;
  rays.forEach((ray, i) => {
    const position = ray.slice(0, 3);
    const cpu = traceRay(position, launch(position, ray.slice(4, 7)), DEFAULT_TRACE);
    const gpu = output[i].slice(0, 3);
    const fate = fates[Math.floor(output[i][3] / 1000)];
    if (fate !== cpu.fate) problems.push(`ray ${i}: ${fate} on the GPU, ${cpu.fate} on the CPU`);
    if (cpu.fate !== 'escaped') return;
    const [p, q] = [Math.hypot(...gpu), Math.hypot(...cpu.velocity)];
    const apart = Math.hypot(...gpu.map((v, k) => v / p - cpu.velocity[k] / q));
    worst = Math.max(worst, apart);
    if (!(apart < 1e-3)) problems.push(`ray ${i}: directions ${apart} rad apart`);
  });
  check(`GPU integrator matches the tested one on ${rays.length} rays (at most ${worst.toExponential(1)} rad apart)`, problems.length === 0, problems.join('\n     '));
}

/** So do the formulas for the gas. */
async function checkDiskFormulas(page) {
  const disk = await import('../src/physics/disk.ts');
  const inputs = [];
  for (const r of [3.01, 4, 6, 11.5, 29]) for (const h of [-4, -1, 0, 2, 5]) inputs.push([r, h, 0, 0, 0, 0, 0, 0]);
  const output = await onGpu(
    page,
    ['disk.wgsl'],
    'result = vec4f(orbitalSpeed(a.x, 0.0), farShift(a.x, a.y, 0.0), temperatureProfile(a.x, 3.0), 0.0);',
    inputs,
  );
  const worst = Math.max(
    ...inputs.flatMap(([r, h], i) => {
      const expected = [disk.orbitalSpeed(r), disk.shiftFactor(r, h, 1e12), disk.temperatureProfile(r, 3)];
      return expected.map((value, k) => Math.abs(output[i][k] / value - 1));
    }),
  );
  check(`GPU gas formulas match the tested ones (at most ${worst.toExponential(1)} off)`, worst < 2e-3);
}

/** Black stays black, grey stays grey, more light is never darker, and hues keep their order. */
async function checkToneCurve(page) {
  const levels = Array.from({ length: 60 }, (_, i) => 2 ** (i / 3 - 14));
  const colours = [[1, 1, 1], [1.35, 0.95, 0.5], [0.85, 1, 1.35]]; // grey, amber, blue-white
  const inputs = [[0, 0, 0], ...colours.flatMap((c) => levels.map((v) => c.map((x) => x * v)))].map((c) => [...c, 0, 0, 0, 0, 0]);
  const output = await onGpu(page, ['tone.wgsl'], 'result = vec4f(toneCurve(a.xyz), 0.0);', inputs);
  const problems = [];
  const half = 0.5 / 255; // of an 8-bit step, which nobody can see
  if (Math.max(...output[0]) > 1e-4) problems.push(`black becomes ${output[0]}`);
  output.slice(1).forEach(([r, g, b], i) => {
    const colour = Math.floor(i / levels.length);
    const before = i % levels.length ? output[i] : [0, 0, 0];
    if (g < before[1] - half) problems.push(`darker than a dimmer light: ${inputs[i + 1]}`);
    const ordered = [Math.max(r, g, b) - Math.min(r, g, b) < half, r > g - half && g > b - half, b > g - half && g > r - half][colour];
    if (!ordered) problems.push(`hue changed: ${inputs[i + 1].slice(0, 3)} to ${[r, g, b]}`);
  });
  check('tone curve keeps black, greys and the order of the colours', problems.length === 0, problems.slice(0, 5).join('\n     '));
}

/** The gas relies on noise with deviation 1 that changes equally fast in all directions. */
async function checkNoise(page) {
  const source = fs.readFileSync(path.join(__dirname, '../src/shaders/noise.wgsl'), 'utf8');
  const { deviation, mean, roughness } = await page.evaluate(async (code) => {
    const size = 128;
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter.requestDevice();
    const texture = device.createTexture({
      dimension: '3d',
      size: [size, size, size],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    const floats = device.createBuffer({ size: size ** 3 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const copy = device.createBuffer({ size: size ** 3 * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const pipeline = (text) =>
      device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: text }) } });
    const [fill, read] = await Promise.all([
      pipeline(code),
      pipeline(`@group(0) @binding(0) var field: texture_3d<f32>;
        @group(0) @binding(1) var<storage, read_write> values: array<f32>;
        @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
          values[id.x + ${size}u * (id.y + ${size}u * id.z)] = textureLoad(field, id, 0).x;
        }`),
    ]);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    for (const [p, resources] of [[fill, [texture.createView()]], [read, [texture.createView(), { buffer: floats }]]]) {
      pass.setPipeline(p);
      pass.setBindGroup(0, device.createBindGroup({
        layout: p.getBindGroupLayout(0),
        entries: resources.map((resource, binding) => ({ binding, resource })),
      }));
      pass.dispatchWorkgroups(size / 4, size / 4, size / 4);
    }
    pass.end();
    encoder.copyBufferToBuffer(floats, 0, copy, 0, size ** 3 * 4);
    device.queue.submit([encoder.finish()]);
    await copy.mapAsync(GPUMapMode.READ);
    const v = new Float32Array(copy.getMappedRange());
    const average = (f) => { let sum = 0; for (let i = 0; i < v.length; i++) sum += f(v[i], i); return sum / v.length; };
    const mean = average((x) => x);
    // Mean square change between neighbours along each axis, with wrap-around
    const coordinate = (i, axis) => Math.floor(i / size ** axis) % size;
    const roughness = [0, 1, 2].map((axis) => {
      const stride = size ** axis;
      return average((x, i) => (x - v[i + (coordinate(i, axis) === size - 1 ? stride - size * stride : stride)]) ** 2);
    });
    return { mean, deviation: Math.sqrt(average((x) => (x - mean) ** 2)), roughness };
  }, source);
  const info = `deviation ${deviation.toFixed(3)}, mean ${mean.toFixed(3)}, change per texel ${roughness.map((r) => r.toFixed(4)).join(' ')}`;
  const even = Math.max(...roughness) / Math.min(...roughness) < 1.15;
  check(`noise is even in all directions (${info})`, even && Math.abs(deviation - 1) < 0.1 && Math.abs(mean) < 0.05, info);
}

/** A page with its own clock and without grain, so that two pictures differ only in what is tested. */
async function openSteady(open, settings) {
  const page = await open({ width: 240, height: 160, setup: (p) => p.addInitScript(manualClock) });
  await page.evaluate(async (values) => {
    while (!window.app?.renderer) await new Promise((done) => setTimeout(done, 20));
    Object.assign(window.app.settings, { renderScale: 1, bloom: 0, ...values });
    window.app.renderer.grain = 0;
    await window.advance(1); // The first frame has no time step
  }, settings);
  return page;
}
const advance = (page, frames, motion) => page.evaluate(([n, m]) => window.advance(n, m), [frames, motion]);
/** Starts from the same point every time. */
const restart = (page, settings = {}) =>
  page.evaluate((values) => {
    Object.assign(window.app.settings, values);
    window.app.flowTime = 1;
    window.app.camera.sceneSeconds = 0;
    window.app.renderer.resetHistory();
  }, settings);

const luminances = ({ data }) => Float32Array.from({ length: data.length / 4 }, (_, i) => 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]);
const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;
/** Root mean square, in display values 0..255. */
const apart = (a, b) => {
  const [p, q] = [luminances(a), luminances(b)];
  return Math.sqrt(average(p.map((v, i) => (v - q[i]) ** 2)));
};
/** How much pixels differ from the mean of the 5 × 5 around them. */
function localContrast(image) {
  const { width, height } = image;
  const values = luminances(image);
  let sum = 0;
  for (let y = 2; y < height - 2; y++)
    for (let x = 2; x < width - 2; x++) {
      let mean = 0;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) mean += values[(y + j) * width + x + i] / 25;
      sum += (values[y * width + x] - mean) ** 2;
    }
  return Math.sqrt(sum / ((width - 4) * (height - 4)));
}

/** Independent of each other, so they run at the same time. */
const scenarios = {
  async benchmark(open) {
    // With a manual clock the normal loop draws only when asked
    const page = await openSteady(open);
    const [width, height] = [160, 96];
    const stepSize = 0.1;
    const settings = { diskDensity: 0, stepSize, maxSteps: 450, samplesPerPixel: 1 };
    const pose = { azimuth: 0.35, elevation: 0.2, distance: 14, fieldOfView: 0.84, lookRight: 0, lookUp: 0, roll: 0.1 };
    const counts = await page.evaluate(
      async ({ width, height, settings, pose }) => {
        const { app } = window;
        await app.lend({ width, height });
        const frame = { pose, settings: { ...app.settings, ...settings }, flowTime: 1, showSteps: false, markShadow: false };
        const results = [];
        for (const rows of [1, 5]) {
          app.renderer.resetHistory();
          const drawn = app.drawLent(frame, { columns: 1, rows });
          results.push({ steps: await drawn.steps, reading: await drawn.timing, submits: drawn.submits });
        }
        const size = [app.canvas.width, app.canvas.height].join();
        app.takeBack();
        return { results, size };
      },
      { width, height, settings, pose },
    );
    const { launch, traceRay } = await import('../src/physics/schwarzschild.ts');
    const { orbitCamera } = await import('../src/core/camera.ts');
    const { subpixel } = await import('../src/core/jitter.ts');
    const camera = orbitCamera(pose, width / height);
    const [dx, dy] = subpixel(0);
    let expected = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const a = (((x + dx) / width) * 2 - 1) * camera.tanHalf[0];
        const b = (1 - ((y + dy) / height) * 2) * camera.tanHalf[1];
        const d = [0, 1, 2].map((i) => camera.forward[i] + a * camera.right[i] + b * camera.up[i]);
        const length = Math.hypot(...d);
        const velocity = launch(camera.position, d.map((v) => v / length));
        expected += traceRay(camera.position, velocity, { stepSize, maxSteps: 450, escapeRadius: 100 }).steps;
      }
    const [whole, tiled] = counts.results;
    check(
      `the renderer counts the steps it takes (${whole.steps}, by the tested integrator ${expected})`,
      Math.abs(whole.steps / expected - 1) < 1e-3 && whole.steps === tiled.steps,
      JSON.stringify(counts),
    );
    check('the picture is cut into the tiles the benchmark asks for', whole.submits === 1 && tiled.submits === 6, JSON.stringify(counts));
    check('a test has its own picture size, whatever the window', counts.size === `${width},${height}`, counts.size);
    await advance(page, 1);
    const after = await page.evaluate(() => [window.app.canvas.width, window.app.canvas.height].join());
    check('the normal picture is back after a test', after === '240,160', after);
    await noErrors(page, 'no error from the benchmark renderer');
    await page.close();
  },

  async doppler(open) {
    const page = await open({ width: 420, height: 290 });
    // The hole is right of the middle, so both strips lie on the disk beside it
    const sides = async () => {
      const { at } = await picture(page);
      const mean = (x0, x1) => {
        let sum = 0;
        for (let y = 120; y < 160; y++) for (let x = x0; x < x1; x++) sum += at(x, y)[1];
        return sum / (40 * (x1 - x0));
      };
      return mean(110, 170) / mean(315, 375);
    };
    await settled(page);
    const moving = await sides();
    await press(page, 'Open panel');
    await flip(page, 'Doppler beaming and redshift');
    await press(page, 'Close panel');
    await settled(page);
    const still = await sides();
    const info = `left over right: ${moving.toFixed(2)} with it, ${still.toFixed(2)} without`;
    check(`approaching gas is brighter only with the Doppler effect (${info})`, moving > 1.4 * still && still > 0.6 && still < 1.6, info);
    await page.close();
  },

  async integrator(open) {
    const page = await open({ path: 'empty' });
    await checkIntegrator(page);
    await checkDiskFormulas(page);
    await checkToneCurve(page);
    await checkNoise(page);
  },

  async still(open) {
    const page = await openSteady(open);
    await restart(page);
    const frames = [];
    for (const count of [1, 1, 21, 1]) {
      await advance(page, count);
      frames.push(await picture(page));
    }
    const [early, late] = [apart(frames[0], frames[1]), apart(frames[2], frames[3])];
    const settling = `${early.toFixed(2)} at first, ${late.toFixed(2)} after 23 frames`;
    check(`a still picture settles (change per frame ${settling} of 255)`, late < 0.3 * early && late < 0.9, settling);

    await restart(page, { samplesPerPixel: 8 });
    await advance(page, 1);
    const many = await picture(page);
    const [one, eight] = [frames[0], many].map((image) => apart(image, frames[3]));
    const light = average(luminances(many)) / average(luminances(frames[3]));
    const info = `error ${one.toFixed(2)} with 1, ${eight.toFixed(2)} with 8; brightness ${light.toFixed(3)}`;
    check(`8 samples per pixel are closer to the settled picture than 1 (${info})`, eight < 0.5 * one && Math.abs(light - 1) < 0.01, info);
    await noErrors(page, 'no error with several samples');
    await page.close();
  },

  async movingGas(open) {
    const page = await openSteady(open);
    // A part of the picture with as many pixels as on a tablet, so the gas moves as far per frame as there
    await page.evaluate(() => {
      const { renderer } = window.app;
      const draw = renderer.draw.bind(renderer);
      renderer.draw = (view, width, frame, timer) =>
        draw(view, width, { ...frame, pose: { ...frame.pose, fieldOfView: 0.17, lookRight: -0.25, lookUp: -0.05 } }, timer);
    });
    await restart(page);
    await advance(page, 12, { ms: 1000 / 60 }); // moves the camera and the gas
    const moving = await picture(page);
    await page.evaluate(() => window.app.renderer.resetHistory());
    await advance(page, 1);
    const single = await picture(page);
    await advance(page, 23);
    const exact = await picture(page);
    const [contrast, noisy] = [moving, single].map((image) => localContrast(image) / localContrast(exact));
    const [error, noise] = [moving, single].map((image) => apart(image, exact));
    const info = `contrast ${contrast.toFixed(2)}, error ${error.toFixed(2)}; single frame ${noisy.toFixed(2)} and ${noise.toFixed(2)}`;
    check(`moving gas is as sharp as standing gas, with less noise than one frame (${info})`, contrast > 0.9 && contrast < 1.1 && error < 0.85 * noise, info);
    await page.close();
  },

  async bloomAndTiles(open) {
    const page = await openSteady(open);
    const render = async (settings, grid, frames = 1) => {
      await page.evaluate((g) => window.app.renderer.fixTileGrid(g), grid);
      await restart(page, settings);
      await advance(page, frames, { ms: 20 });
      return picture(page);
    };
    const whole = await render({ bloom: 1, samplesPerPixel: 2 }, { columns: 1, rows: 1 }, 3);
    const tiled = await render({}, { columns: 5, rows: 3 }, 3);
    const grid = await page.evaluate(() => window.app.renderer.tileGrid);
    check('a picture made of 15 tiles is the same as one made at once', tiled.data.equals(whole.data) && grid.columns === 5, `${apart(whole, tiled)}`);

    const [without, full] = [await render({ bloom: 0, samplesPerPixel: 1 }, null), await render({ bloom: 1 }, null)];
    // Inside the shadow, beside the bright part of the disk
    const beside = ({ at }) => average(Array.from({ length: 64 }, (_, i) => at(117 + (i % 8), 64 + Math.floor(i / 8))[2]));
    const [dark, lit] = [beside(without), beside(full)];
    // Display values are roughly the root of the light that leaves the screen
    const emitted = (image) => average(luminances(image).map((v) => (v / 255) ** 2.2));
    const total = emitted(full) / emitted(without);
    const info = `beside the disk ${dark.toFixed(1)} without, ${lit.toFixed(1)} with it; whole picture × ${total.toFixed(3)}`;
    check(`bloom spreads light without adding any (${info})`, lit > dark + 1 && lit < 30 && Math.abs(total - 1) < 0.03, info);
    await noErrors(page, 'no error with tiles and bloom');
    await page.close();
  },

  /** The gas and the shadow of a spinning hole, each against something known. */
  async spinning(open) {
    const { shadowEdge } = await import('../src/physics/shadowEdge.ts');
    const { orbitCamera } = await import('../src/core/camera.ts');
    const page = await openSteady(open);
    const render = async (spin) => {
      await restart(page, { spin });
      await advance(page, 4, { ms: 20 });
      return picture(page);
    };
    const [still, slow, fast] = [await render(0), await render(0.002), await render(0.9)];
    const [same, different] = [apart(still, slow), apart(still, fast)];
    check(
      `with next to no spin the picture is that of the other equation (${same.toFixed(2)} of 255 apart, with spin 0.9 ${different.toFixed(0)})`,
      same < 2.5 && different > 10,
    );

    for (const spin of [0.5, 0.998]) {
      await page.evaluate(() => Object.assign(window.app.view, { showSteps: true, markShadow: false }));
      const { width, height, at } = await render(spin);
      const pose = await page.evaluate(() => window.app.experiments.current.pose);
      const { position, forward, right, up, tanHalf } = orbitCamera(pose, width / height);
      const edge = shadowEdge(position, spin);
      const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
      const middle = position.map((v) => -v / Math.hypot(...position));
      const level = Math.hypot(middle[0], middle[2]);
      const side = [-middle[2] / level, 0, middle[0] / level];
      const above = [-side[2] * middle[1], side[2] * middle[0] - side[0] * middle[2], side[0] * middle[1]];
      /** Pixels from the predicted edge, negative inside. */
      const beyond = (x, y) => {
        const [px, py] = [((2 * (x + 0.5)) / width - 1) * tanHalf[0], (1 - (2 * (y + 0.5)) / height) * tanHalf[1]];
        const d = forward.map((v, i) => v + px * right[i] + py * up[i]);
        const size = Math.hypot(...d);
        const around = ((Math.atan2(dot(d, above), dot(d, side)) / (2 * Math.PI) + 1) % 1) * edge.length;
        const [i, share] = [Math.floor(around), around % 1];
        const limit = edge[i] * (1 - share) + edge[(i + 1) % edge.length] * share;
        return (Math.acos(dot(d, middle) / size) - limit) / ((2 * tanHalf[0]) / width / size);
      };
      const every = (image, test) => {
        let worst = 0;
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) if (test(image.at(x, y), beyond(x, y))) worst = Math.max(worst, Math.abs(beyond(x, y)));
        return worst;
      };
      let inside = 0;
      const worst = every({ at }, ([r, g], out) => {
        inside += out < 0;
        return r > 1.3 * g !== out < 0;
      });
      check(
        `spin ${spin}: of ${width * height} pixels, exactly the ${inside} inside the predicted edge are in the shadow (at most ${worst.toFixed(1)} px off)`,
        worst <= 1.5 && inside > 500,
      );

      await page.evaluate(() => (window.app.view.markShadow = true));
      await advance(page, 1);
      let marked = 0;
      const off = every(await picture(page), ([r, g, b]) => {
        const isMark = Math.hypot(r - 216, g - 68, b - 43) < 12;
        marked += isMark;
        return isMark;
      });
      check(`spin ${spin}: the dashes lie on that edge (${marked} pixels, at most ${off.toFixed(1)} px off)`, marked > 20 && off < 2);
    }
    await noErrors(page, 'no error with spin');
    await page.close();
  },

  async drawing(open) {
    const page = await open({ width: 480, height: 330, scale: 2 });
    await running(page);
    await noErrors(page, 'starts without an error');
    const { width, height } = await picture(page);
    check('canvas has one pixel per device pixel', width === 960 && height === 660, `${width} × ${height}`);
    const readout = await page.locator('.readout').innerText();
    check('readout shows the traced resolution', readout.includes('720 × 495'), readout);
    await press(page, 'Open panel');
    await press(page, 'Steps per ray');
    await settled(page);
    await checkShadow(await picture(page), 'landscape');
    await page.setViewportSize({ width: 330, height: 480 });
    await page.waitForFunction(() => document.querySelector('.readout').textContent.includes('495 × 720'));
    await settled(page);
    await checkShadow(await picture(page), 'portrait');
    await noErrors(page, 'no error after the rotation');
  },

  async pausing(open) {
    const page = await open({ width: 360, height: 240 });
    await running(page);
    const a = await picture(page);
    await page.waitForTimeout(600);
    check('picture moves', !a.data.equals((await picture(page)).data));
    await setHidden(page, true);
    await page.waitForTimeout(600);
    const b = await picture(page);
    await page.waitForTimeout(600);
    check('picture stops while the tab is hidden', b.data.equals((await picture(page)).data));
    await setHidden(page, false);
    await page.waitForTimeout(600);
    check('picture continues afterwards', !b.data.equals((await picture(page)).data));
  },

  async errors(open) {
    const page = await open({ width: 700, height: 480 });
    await running(page);
    await press(page, 'Open panel');
    const small = await page.evaluate(() =>
      [...document.querySelectorAll('button')]
        .filter((b) => b.offsetParent && (b.offsetHeight < 44 || b.offsetWidth < 44))
        .map((b) => b.textContent),
    );
    check('touch targets are at least 44 pt', small.length === 0, small.join(', '));

    await press(page, 'Break a shader');
    await sheet(page).waitFor();
    let text = await sheet(page).innerText();
    check('shader error shows the line', /3:\d+ .*horizon/.test(text), text);
    await shot(page, 'error-shader');
    await press(page, 'Copy');
    await page.getByText('Copied').waitFor();
    text = await page.evaluate(() => navigator.clipboard.readText());
    check('copied text has the error and the system report', /horizon/.test(text) && /Build:/.test(text), text);
    await press(page, 'Dismiss');
    await sheet(page).waitFor({ state: 'hidden' });

    await press(page, 'Throw in JavaScript');
    await sheet(page).waitFor();
    text = await sheet(page).innerText();
    check('JavaScript error is shown', /Deliberate error/.test(text), text);
    check('renderer keeps running after it', !/Restart renderer/.test(text), text);
    await press(page, 'Dismiss');
    await sheet(page).waitFor({ state: 'hidden' });

    await press(page, 'Drop the GPU device');
    await sheet(page).waitFor();
    text = await sheet(page).innerText();
    check('lost device is shown', /device lost/i.test(text), text);
    check('a dead renderer cannot be dismissed without a restart', !/Dismiss/.test(text), text);
    await shot(page, 'error-lost', false);
    await press(page, 'Restart renderer');
    await running(page);
    await page.waitForTimeout(500);
    await noErrors(page, 'renderer restarts without an error');
  },

  async withoutOptionalFeatures(open) {
    const page = await open({
      width: 360,
      height: 240,
      setup: (p) =>
        p.addInitScript(() => {
          const get = Object.getOwnPropertyDescriptor(GPUAdapter.prototype, 'features').get;
          Object.defineProperty(GPUAdapter.prototype, 'features', {
            get() {
              return new Set([...get.call(this)].filter((f) => f !== 'timestamp-query' && f !== 'shader-f16'));
            },
          });
        }),
    });
    await running(page);
    const readout = await page.locator('.readout').innerText();
    check('GPU time without timestamp-query is labelled estimated', /estimated/.test(readout), readout);
    await noErrors(page, 'runs without the optional features');
  },

  async withoutWebGpu(open) {
    const page = await open({
      setup: (p) =>
        p.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined })),
    });
    await sheet(page).waitFor();
    const text = await sheet(page).innerText();
    check('missing WebGPU is explained', /no WebGPU/.test(text), text);
  },

  async withoutBundle(open) {
    const page = await open({ setup: (p) => p.route('**/*.js', (route) => route.abort()) });
    await page.locator('#boot').waitFor();
    const text = await page.locator('#boot').innerText();
    check('a bundle that fails to load is reported', /Could not load/.test(text), text);
  },
};

/** Only with a folder for the pictures, because full resolution is slow in software. */
const pictures = {
  async scene(open) {
    const page = await open({ scale: Number(process.argv[3] ?? 1) });
    await page.evaluate(() => window.nextFrames(1));
    await shot(page, 'scene');
  },
  async panel(open) {
    const page = await open({ width: 834, height: 700 });
    await press(page, 'Open panel');
    await flip(page, 'Doppler beaming and redshift');
    await settled(page);
    await shot(page, 'without-doppler');
  },

  // Last, because it needs most of the computer
  async benchmarkButtons(open) {
    const page = await open({ width: 834, height: 700 });
    // Frames in 1080p take seconds here, and a stop waits for those on their way
    page.setDefaultTimeout(110_000);
    await settled(page);
    await press(page, 'Open panel');
    await press(page, 'Start quick run');
    await press(page, 'Close panel');
    await page.waitForFunction(() => window.app.canvas.width === 1920);
    const stop = page.getByRole('button', { name: 'Stop', exact: true });
    check('stop button is on screen while the panel is closed', await stop.isVisible());
    await page.waitForFunction(() => /warming up|measuring/i.test(document.querySelector('.bench-bar').textContent));
    await stop.tap();
    await page.waitForFunction(() => window.app.canvas.width !== 1920);
    await settled(page);
    check('the picture goes on after stopping a test', true);
    await noErrors(page, 'no error from a stopped test');
    await page.close();
  },
};

/** Runs each function with `open`, which gives it a fresh page. Ends the process. */
async function main(list) {
  await new Promise((done) => server.listen(0, done));
  const address = `http://localhost:${server.address().port}${PREFIX}`;
  const browser = await chromium.launch({ args: SOFTWARE_GPU });

  async function open({ width = 1210, height = 834, scale = 1, path: page_ = '', setup } = {}) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: scale,
      hasTouch: true,
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    context.setDefaultTimeout(SHOTS ? 50_000 : TIMEOUT);
    const page = await context.newPage();
    await page.addInitScript(readableCanvas);
    if (setup) await setup(page);
    await page.goto(address + page_);
    return page;
  }

  const queue = Object.entries(list).filter(([name]) => !ONLY || name === ONLY);
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, run] = next;
      await run(open).catch((error) => check(`${name} ran to the end`, false, error.message));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  await browser.close();
}

const runAll = (list) =>
  main(list)
    .catch((error) => {
      failures++;
      console.error(error);
    })
    .finally(() => {
      server.close();
      console.log(failures ? `${failures} failed` : 'all passed');
      process.exit(failures ? 1 : 0);
    });

// Other check scripts use the same browser, server and helpers
module.exports = { runAll, check, picture, onGpu, press, settled, running, noErrors };
if (require.main === module) runAll(SHOTS ? pictures : scenarios);
