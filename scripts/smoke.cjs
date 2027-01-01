// Opens the built site in Chromium on a software GPU and checks that it starts,
// draws, and reports each kind of error on screen. It says nothing about Safari,
// about how the picture looks on the iPad, or about speed.
// Canvases are not presented correctly on the software GPU, so the app draws into
// a readable texture instead and the real pixels are checked.
// Needs Playwright to be installed: node scripts/smoke.cjs [folder for screenshots]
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
  const canvas = () => document.querySelector('#view');
  GPUCanvasContext.prototype.configure = function (options) {
    ({ device, format } = options);
    texture = undefined;
  };
  GPUCanvasContext.prototype.getCurrentTexture = function () {
    const { width, height } = canvas();
    if (!texture || texture.width !== width || texture.height !== height)
      texture = device.createTexture({
        size: [width, height],
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
    return texture;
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

/** The dial must be round and centred, and the line pairs must alternate every pixel. */
function checkPlate(image, name) {
  const { width, height, at } = image;
  const unit = Math.min(width, height);
  const dial = 0.42 * unit;
  const bright = (x, y) => at(Math.round(x), Math.round(y))[0] > 120;
  const onCircle = [0.7, 2.2, 3.9, 5.6].filter((t) => bright(width / 2 + dial * Math.cos(t) - 0.5, height / 2 + dial * Math.sin(t) - 0.5));
  check(`${name}: dial is round and centred`, onCircle.length === 4, `${onCircle.length} of 4 points hit`);
  const y = Math.round(height / 2 + 0.02 * unit);
  const x = Math.round(width / 2 - 0.13 * unit);
  const row = Array.from({ length: 40 }, (_, i) => at(x + i, y)[0]);
  const alternating = row.every((v, i) => v === (row[0] ? (i % 2 ? 0 : 255) : i % 2 ? 255 : 0));
  check(`${name}: line pairs alternate every pixel`, alternating, row.join(' '));
}

/** Independent of each other, so they run at the same time. */
const scenarios = {
  async drawing(open) {
    const page = await open({ scale: 2 });
    await running(page);
    await noErrors(page, 'starts without an error');
    const readout = await page.locator('.readout').innerText();
    check('canvas has one pixel per device pixel', readout.includes('2420 × 1668'), readout);
    await checkPlate(await picture(page), 'landscape');
    await shot(page, 'landscape');
    await page.setViewportSize({ width: 834, height: 1210 });
    await page.waitForFunction(() => document.querySelector('.readout').textContent.includes('1668 × 2420'));
    await page.waitForTimeout(300);
    await checkPlate(await picture(page), 'portrait');
    await press(page, 'Open panel');
    await page.waitForTimeout(400);
    await shot(page, 'portrait-panel');
    await noErrors(page, 'no error after the rotation');
  },

  async pausing(open) {
    const page = await open();
    await running(page);
    const a = await picture(page);
    await page.waitForTimeout(600);
    check('picture moves', !a.data.equals((await picture(page)).data));
    await setHidden(page, true);
    await page.waitForTimeout(300);
    const b = await picture(page);
    await page.waitForTimeout(600);
    check('picture stops while the tab is hidden', b.data.equals((await picture(page)).data));
    await setHidden(page, false);
    await page.waitForTimeout(600);
    check('picture continues afterwards', !b.data.equals((await picture(page)).data));
  },

  async errors(open) {
    const page = await open();
    await running(page);
    await press(page, 'Open panel');
    await page.waitForTimeout(1200);
    await shot(page, 'landscape-panel');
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

async function main() {
  await new Promise((done) => server.listen(0, done));
  const address = `http://localhost:${server.address().port}${PREFIX}`;
  const browser = await chromium.launch({ args: SOFTWARE_GPU });

  async function open({ width = 1210, height = 834, scale = 1, setup } = {}) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: scale,
      hasTouch: true,
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    context.setDefaultTimeout(TIMEOUT);
    const page = await context.newPage();
    await page.addInitScript(readableCanvas);
    if (setup) await setup(page);
    await page.goto(address);
    return page;
  }

  await Promise.all(
    Object.entries(scenarios).map(([name, run]) =>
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
