// Opens the built site in Chromium on a software GPU and checks that it starts,
// draws, and reports each kind of error on screen. It says nothing about Safari,
// about how the picture looks on the iPad, or about speed.
// Canvases are not presented correctly on the software GPU, so the app draws into
// a readable texture instead and the real pixels are checked.
// Needs Playwright to be installed: npm run smoke
// Pictures only, for judging by eye: npm run smoke -- <folder>
const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const DIST = path.join(__dirname, '..', 'dist');
const SHOTS = process.argv[2];
const PREFIX = '/BH/'; // same kind of sub-path as GitHub Pages
const TIMEOUT = 12_000;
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
 * directions from the middle, and compares it with the angle from theory.
 */
async function checkShadow(image, name) {
  const { shadowAngle } = await import('../src/physics/schwarzschild.ts');
  const { poseAt } = await import('../src/core/scene.ts');
  const { distance, fieldOfView } = poseAt(0);
  const { width, height, at } = image;
  const pixelsPerUnit = Math.min(width, height) / 2 / Math.tan(fieldOfView / 2);
  const expected = pixelsPerUnit * Math.tan(shadowAngle(distance));
  const red = ([r, g]) => r > 1.3 * g; // captured rays have r/g of at least 1.6, others 1.0
  const radii = Array.from({ length: 12 }, (_, i) => {
    const [dx, dy] = [Math.cos(i * 0.52), Math.sin(i * 0.52)];
    let radius = 0;
    while (red(at(Math.floor(width / 2 + radius * dx), Math.floor(height / 2 + radius * dy)))) radius += 0.25;
    return radius;
  });
  const worst = Math.max(...radii.map((r) => Math.abs(r - expected)));
  check(`${name}: shadow edge is within 1.5 px of theory (${expected.toFixed(1)} px)`, worst <= 1.5, radii.join(' '));
}

/** Runs the WGSL integrator on a list of rays and compares it with the tested TypeScript one. */
async function checkIntegrator(page) {
  const { traceRay, launch, shadowAngle, DEFAULT_TRACE } = await import('../src/physics/schwarzschild.ts');
  const rays = [];
  for (const r of [3, 8, 14, 40])
    for (const k of [0, 0.5, 0.95, 0.99, 1.01, 1.05, 1.5, 2.5]) {
      const angle = Math.min(shadowAngle(r) * k, 3);
      // Tilted out of the plane, so all three coordinates are used
      const direction = [-Math.cos(angle), Math.sin(angle) * 0.6, Math.sin(angle) * 0.8];
      rays.push({ position: [r, 0, 0], direction });
    }
  const fates = ['captured', 'escaped', 'undecided'];
  const source = fs.readFileSync(path.join(__dirname, '../src/shaders/geodesic.wgsl'), 'utf8');
  const output = await page.evaluate(
    async ({ source, rays, options }) => {
      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice();
      const module = device.createShaderModule({
        code: `${source}
          struct Input { position: vec4f, direction: vec4f }
          @group(0) @binding(0) var<storage, read> rays: array<Input>;
          @group(0) @binding(1) var<storage, read_write> results: array<vec4f>;
          @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
            let ray = rays[id.x];
            let x = ray.position.xyz;
            let t = traceRay(x, launch(x, ray.direction.xyz), ${options.stepSize}, ${options.maxSteps}u, f32(${options.escapeRadius}));
            results[id.x] = vec4f(t.velocity, f32(t.fate) * 1000.0 + f32(t.steps));
          }`,
      });
      const input = new Float32Array(rays.flatMap((r) => [...r.position, 0, ...r.direction, 0]));
      const size = rays.length * 16;
      const inBuffer = device.createBuffer({ size: input.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(inBuffer, 0, input);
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
      pass.dispatchWorkgroups(rays.length);
      pass.end();
      encoder.copyBufferToBuffer(outBuffer, 0, copy, 0, size);
      device.queue.submit([encoder.finish()]);
      await copy.mapAsync(GPUMapMode.READ);
      return [...new Float32Array(copy.getMappedRange())];
    },
    { source, rays, options: DEFAULT_TRACE },
  );
  const problems = [];
  let worst = 0;
  rays.forEach((ray, i) => {
    const [x, y, z, code] = output.slice(i * 4, i * 4 + 4);
    const cpu = traceRay(ray.position, launch(ray.position, ray.direction), DEFAULT_TRACE);
    const fate = fates[Math.floor(code / 1000)];
    if (fate !== cpu.fate) problems.push(`ray ${i}: ${fate} on the GPU, ${cpu.fate} on the CPU`);
    if (cpu.fate !== 'escaped') return;
    const [a, b] = [Math.hypot(x, y, z), Math.hypot(...cpu.velocity)];
    const apart = Math.hypot(...[x, y, z].map((v, k) => v / a - cpu.velocity[k] / b));
    worst = Math.max(worst, apart);
    if (!(apart < 1e-3)) problems.push(`ray ${i}: directions ${apart} rad apart`);
  });
  check(`GPU integrator matches the tested one on ${rays.length} rays (at most ${worst.toExponential(1)} rad apart)`, problems.length === 0, problems.join('\n     '));
}

/** Independent of each other, so they run at the same time. */
const scenarios = {
  async integrator(open) {
    await checkIntegrator(await open({ path: 'empty' }));
  },

  async drawing(open) {
    const page = await open({ width: 480, height: 330, scale: 2 });
    await running(page);
    await noErrors(page, 'starts without an error');
    const readout = await page.locator('.readout').innerText();
    check('canvas has one pixel per device pixel', readout.includes('960 × 660'), readout);
    await press(page, 'Open panel');
    await press(page, 'Steps per ray');
    await settled(page);
    await checkShadow(await picture(page), 'landscape');
    await page.setViewportSize({ width: 330, height: 480 });
    await page.waitForFunction(() => document.querySelector('.readout').textContent.includes('660 × 960'));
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
  async fullResolution(open) {
    const page = await open({ scale: 2 });
    await page.evaluate(() => window.nextFrames(1));
    await shot(page, 'sky');
  },
  async panel(open) {
    const page = await open({ width: 834, height: 700 });
    await press(page, 'Open panel');
    await press(page, 'Predicted edge');
    await settled(page);
    await shot(page, 'panel');
  },
};

async function main() {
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

  await Promise.all(
    Object.entries(SHOTS ? pictures : scenarios).map(([name, run]) =>
      run(open).catch((error) => check(`${name} ran to the end`, false, error.message)),
    ),
  );
  await browser.close();
}

main()
  .catch((error) => {
    failures++;
    console.error(error);
  })
  .finally(() => {
    server.close();
    console.log(failures ? `${failures} failed` : 'all passed');
    process.exit(failures ? 1 : 0);
  });
