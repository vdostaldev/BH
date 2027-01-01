// Opens the built site with touch emulation and checks the interface: layout in
// every window size, sliders, presets, saving, hiding, and orbiting with fingers.
// It says nothing about Safari. Needs Playwright: npm run check-ui
// To judge by eye: npm run check-ui -- <folder for pictures> [picture to put behind]
const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const DIST = path.join(__dirname, '..', 'dist');
const [SHOTS, BEHIND] = process.argv.slice(2);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const SOFTWARE_GPU = ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan'];
const SIZES = {
  landscape: [1210, 834],
  portrait: [834, 1210],
  window: [890, 702],
  split: [507, 834],
};

const server = http.createServer((request, response) => {
  const name = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html';
  const file = path.join(DIST, name);
  if (!file.startsWith(DIST) || !fs.existsSync(file)) return void response.writeHead(404).end();
  response.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
  response.end(fs.readFileSync(file));
});

let failures = 0;
function check(name, ok, info = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || info === '' ? '' : `\n     ${info}`}`);
}

/** The app waits for a GPU forever. Most checks need no picture, and it is slow in software. */
function withoutGpu() {
  GPU.prototype.requestAdapter = () => new Promise(() => {});
}

/** For pictures: a real GPU report, but the app believes its tab is hidden and draws nothing. */
function withoutFrames() {
  Object.defineProperty(document, 'hidden', { value: true });
}

/**
 * Keeps the camera position that was sent to the GPU last. It comes first in `struct View`.
 * The picture goes into a plain texture, because showing it does not work on the software GPU.
 */
function watchCamera() {
  let options, texture;
  GPUCanvasContext.prototype.configure = (value) => void (options = value);
  GPUCanvasContext.prototype.getCurrentTexture = function () {
    const { width, height } = this.canvas;
    if (texture?.width !== width || texture.height !== height)
      texture = options.device.createTexture({ size: [width, height], format: options.format, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    return texture;
  };
  const write = GPUQueue.prototype.writeBuffer;
  GPUQueue.prototype.writeBuffer = function (buffer, offset, data, ...rest) {
    if (buffer.usage & GPUBufferUsage.UNIFORM && data.length >= 16) {
      const [x, y, z] = data;
      const distance = Math.hypot(x, y, z);
      window.eye = { distance, azimuth: Math.atan2(x, z), elevation: Math.asin(y / distance) };
      window.framesSent = (window.framesSent ?? 0) + 1;
    }
    return write.call(this, buffer, offset, data, ...rest);
  };
}

const press = (page, name) => page.getByRole('button', { name, exact: true }).tap();
const slider = (page, name) => page.getByRole('slider', { name, exact: true });
const valueOf = (page, name) => slider(page, name).getAttribute('aria-valuetext');
const title = (page) => page.locator('h1').innerText();
const panel = (page) => page.locator('.panel');

/** Fingers that move along straight lines. `during` runs before they are lifted. */
async function fingers(page, paths, { steps = 8, stepMs = 12, during } = {}) {
  const cdp = await page.context().newCDPSession(page);
  const at = (t) => paths.map(([x0, y0, x1 = x0, y1 = y0], id) => ({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, id }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / steps) });
    await page.waitForTimeout(stepMs);
  }
  const result = await during?.();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  return result;
}
/** Long enough for the last movement to arrive, and for the finger to have come to a stop. */
const rest = (page) => page.waitForTimeout(200);
const twoFingerTap = (page, x = 150, y = 200) => fingers(page, [[x, y], [x + 80, y]], { steps: 0 });

async function middleOf(locator) {
  await locator.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await locator.boundingBox();
  return [x + width / 2, y + height / 2];
}

/** Looks for anything too small, outside the window or on top of something else. */
function layoutProblems() {
  const problems = [];
  const visible = (node) => node.checkVisibility({ visibilityProperty: true }) && node.getBoundingClientRect().width > 0;
  const all = (selector, root = document) => [...root.querySelectorAll(selector)].filter(visible);
  const name = (node) => node.getAttribute('aria-label') || node.textContent.trim().slice(0, 40) || node.className;
  const overlap = (a, b) => {
    const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
    return Math.min(p.right, q.right) - Math.max(p.left, q.left) > 0.5 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 0.5;
  };
  const apart = (nodes, what) =>
    nodes.forEach((a, i) =>
      nodes.slice(i + 1).forEach((b) => {
        if (!a.contains(b) && !b.contains(a) && overlap(a, b)) problems.push(`${what} overlap: ${name(a)} / ${name(b)}`);
      }),
    );

  const controls = all('button, [role=slider]');
  for (const node of controls) {
    const { width, height, left, right } = node.getBoundingClientRect();
    if (width < 44 || height < 44) problems.push(`${name(node)} is ${width.toFixed(0)} x ${height.toFixed(0)}`);
    if (left < 0 || right > innerWidth + 0.5) problems.push(`${name(node)} leaves the window`);
  }
  apart(all('.scroll button, .scroll [role=slider]'), 'controls');
  apart(all('.open, .readout, .hint, .panel'), 'parts');
  apart(all('.panel header button'), 'header buttons');
  for (const heading of all('.heading')) {
    apart(all('.name, .back, .value', heading), 'texts');
    if (heading.scrollWidth > heading.clientWidth) problems.push(`${name(heading)} does not fit`);
  }
  for (const track of all('.track')) apart(all('.number', track), 'numbers');
  apart(all('.state > *'), 'preset texts');
  for (const node of all('.scroll .number, .scroll p, .scroll h1, .scroll h2, .scroll .stop')) {
    const box = node.closest('.scroll').getBoundingClientRect();
    const { left, right } = node.getBoundingClientRect();
    if (left < box.left || right > box.right) problems.push(`${name(node)} is cut off`);
    if (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline') problems.push(`${name(node)} is wider than its place`);
  }
  for (const node of [document.documentElement, ...all('.scroll')])
    if (node.scrollWidth > node.clientWidth) problems.push(`${node.className || 'page'} scrolls sideways`);
  return problems;
}

const LONGEST_READOUT = ['120 fps', 'GPU 1234.56 ms estimated', '2420 × 1668'];

const scenarios = {
  async layout(open) {
    for (const [name, [width, height]] of Object.entries(SIZES)) {
      const page = await open({ width, height });
      const problems = async (state) => {
        const found = await page.evaluate(layoutProblems);
        check(`${name} ${width} x ${height}: ${state}`, found.length === 0, found.join('\n     '));
      };
      await page.evaluate((text) => {
        [...document.querySelector('.readout').children].forEach((part, i) => {
          part.textContent = text[i];
          Object.defineProperty(part, 'textContent', { set() {} });
        });
      }, LONGEST_READOUT);
      await problems('closed, nothing overlaps');
      await shot(page, `${name}-closed`);
      await press(page, 'Open panel');
      await problems('open, nothing overlaps or is too small');
      await shot(page, `${name}-open`);
      // Every value at its end, so the longest texts show
      for (const handle of await page.getByRole('slider').all()) await handle.press('End');
      await problems('everything changed');
      await page.evaluate(() => {
        document.activeElement.blur();
        document.querySelector('.scroll').scrollTop = 0;
      });
      await shot(page, `${name}-changed`);
      for (const part of ['Physics', 'Camera', 'This device']) {
        await page.getByRole('heading', { name: part }).evaluate((node) => node.scrollIntoView({ block: 'start' }));
        await shot(page, `${name}-${part.toLowerCase().replaceAll(' ', '-')}`);
      }
      await page.setViewportSize({ width: height, height: width });
      await problems('still fine after a rotation with the panel open');
      await page.context().close();
    }
  },

  async sliders(open) {
    const page = await open();
    await press(page, 'Open panel');
    const steps = slider(page, 'Max steps per ray');
    const [x, y] = await middleOf(steps);

    const place = async () => (await steps.boundingBox()).y;
    const placeBefore = await place();
    const during = await fingers(page, [[x, y, x + 60, y + 4]], { during: () => rest(page).then(() => valueOf(page, 'Max steps per ray')) });
    check('nothing moves under the finger', (await place()) === placeBefore, `${placeBefore} ${await place()}`);
    check('a slider changes while it is being dragged', Number(during) > 400, during);
    check('and keeps the value', (await valueOf(page, 'Max steps per ray')) === during);
    check('the preset becomes Custom', (await title(page)) === 'Custom', await title(page));
    await page.getByRole('button', { name: 'Max steps per ray: back to 300' }).tap();
    check('a changed value goes back with one tap', (await valueOf(page, 'Max steps per ray')) === '300');
    check('which makes it Balanced again', (await title(page)) === 'Balanced');

    const scrolled = () => page.locator('.scroll').evaluate((node) => node.scrollTop);
    const saved = async () => JSON.stringify(await page.getByRole('slider').evaluateAll((all) => all.map((s) => s.ariaValueNow)));
    const before = await saved();
    const top = await scrolled();
    await fingers(page, [[x, y, x + 6, y - 200]], { steps: 15 });
    await page.waitForTimeout(300);
    check('moving up over a slider scrolls the panel', (await scrolled()) > top + 50, `${top} to ${await scrolled()}`);
    check('and changes nothing', (await saved()) === before, await saved());

    const spin = slider(page, 'Spin');
    await spin.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const box = await spin.boundingBox();
    await page.touchscreen.tap(box.x + box.width * 0.75, box.y + 20);
    const spun = Number(await valueOf(page, 'Spin'));
    check('a tap on the scale puts the pointer there', Math.abs(spun - 0.77) < 0.03, spun);
    check('physics does not change the preset', (await title(page)) === 'Balanced');
  },

  async presetsAndSaving(open) {
    const page = await open();
    await press(page, 'Open panel');
    for (const [name, scale] of [['Battery', '50%'], ['Ultra', '100%'], ['Melt', '150%']]) {
      await page.getByRole('radio', { name }).tap();
      const text = await title(page);
      check(`${name} is set and shown`, text === name && (await valueOf(page, 'Render scale')) === scale, text);
    }
    await page.getByRole('switch').tap();
    await slider(page, 'Exposure').press('ArrowLeft');
    check('the switch turns beaming off', (await page.getByRole('switch').getAttribute('aria-checked')) === 'false');
    await page.reload();
    await press(page, 'Open panel');
    const restored = [await title(page), await valueOf(page, 'Exposure'), await page.getByRole('switch').getAttribute('aria-checked')];
    check('a reload right after a change restores everything', restored.join() === 'Melt,\u22120.1\u00a0EV,false', restored.join());

    await press(page, 'Reset all');
    const reset = async () => [await title(page), await valueOf(page, 'Exposure'), await valueOf(page, 'Render scale')].join();
    check('reset goes back to Balanced and the default physics', (await reset()) === 'Balanced,0.0\u00a0EV,75%', await reset());
    await press(page, 'Undo reset');
    check('a reset can be taken back', (await reset()) === 'Melt,\u22120.1\u00a0EV,150%', await reset());
    await press(page, 'Reset all');
    await page.waitForTimeout(600);
    await page.reload();
    await press(page, 'Open panel');
    check('the reset is saved too', (await reset()) === 'Balanced,0.0\u00a0EV,75%', await reset());

    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) localStorage.setItem(key, '{"version":1,"settings":{"spin":"x","maxSteps":1e9}}');
    });
    await page.reload();
    await press(page, 'Open panel');
    check('broken saved settings are repaired', (await valueOf(page, 'Max steps per ray')) === '1000' && (await valueOf(page, 'Spin')) === '0.000');
  },

  async withoutStorage(open) {
    const page = await open({
      setup: (p) => p.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('no', 'SecurityError'); } })),
    });
    await press(page, 'Open panel');
    check('a browser without storage is explained', await page.getByText('does not let the page save settings').isVisible());
    await page.getByRole('radio', { name: 'Ultra' }).tap();
    check('and the settings still work', (await title(page)) === 'Ultra');
  },

  async hiding(open) {
    const page = await open();
    const parts = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('#interface > *')].filter((n) => n.checkVisibility({ visibilityProperty: true })).map((n) => n.className.split(' ')[0]).join(),
      );
    await press(page, 'Open panel');
    await press(page, 'Hide everything');
    check('hiding leaves only the picture and, the first time, a message', (await parts()) === 'hint', await parts());
    await shot(page, 'hidden-first-time');
    await twoFingerTap(page);
    check('two fingers bring back what was there', (await parts()) === 'readout,panel', await parts());
    await press(page, 'Close panel');
    await twoFingerTap(page);
    check('two fingers also hide, and the second time without a message', (await parts()) === '', await parts());
    await page.touchscreen.tap(300, 300);
    check('a lone tap says how to get back', (await parts()) === 'hint', await parts());
    await twoFingerTap(page);
    check('then only readout and button are back', (await parts()) === 'readout,open', await parts());
    await page.keyboard.press('h');
    check('H hides too', (await parts()) === '', await parts());
    await page.mouse.click(300, 300, { button: 'right' });
    check('a two-finger click on a trackpad shows', (await parts()) === 'readout,open', await parts());
    await twoFingerTap(page);
    await page.reload();
    await page.locator('.readout').waitFor();
    check('a reload always shows the interface', (await parts()) === 'readout,open', await parts());
    await twoFingerTap(page);
    await page.evaluate(() => void Promise.reject(new Error('hidden trouble')));
    await page.locator('.errors').waitFor();
    check('errors show even then', (await parts()) === 'errors', await parts());
  },

  async orbiting(open) {
    const page = await open({ width: 320, height: 240, frames: true });
    await page.waitForFunction(() => window.eye);
    const eye = () => page.evaluate(() => window.eye);
    const frames = (n) => page.evaluate(async (count) => {
      const target = window.framesSent + count;
      while (window.framesSent < target) await new Promise(requestAnimationFrame);
      return window.eye;
    }, n);
    const a = await eye();
    const b = await frames(4);
    check('the camera drifts by itself', b.azimuth > a.azimuth, `${a.azimuth} ${b.azimuth}`);

    await fingers(page, [[100, 100, 180, 130]], { during: () => rest(page) });
    const c = await frames(3);
    check('dragging right turns the picture right', c.azimuth < b.azimuth - 0.5, `${b.azimuth} ${c.azimuth}`);
    check('dragging down looks from higher up', c.elevation > b.elevation + 0.15, `${b.elevation} ${c.elevation}`);
    check('a rested finger leaves the camera still', (await frames(4)).azimuth === c.azimuth);

    await fingers(page, [[100, 100, 160, 100]], { steps: 6, stepMs: 8 });
    const d = await frames(2);
    const e = await frames(6);
    check('a flick goes on turning', e.azimuth < d.azimuth - 0.01, `${d.azimuth} ${e.azimuth}`);

    const before = (await frames(1)).distance;
    await fingers(page, [[140, 120, 90, 120], [180, 120, 230, 120]], { during: () => rest(page) });
    const after = (await frames(3)).distance;
    check('spreading two fingers comes closer', after < before * 0.6, `${before} ${after}`);
    await page.mouse.move(160, 120);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(800);
    check('the wheel goes away again', (await frames(1)).distance > after * 1.1, (await eye()).distance);
    const zoom = await page.evaluate(() => [visualViewport.scale, scrollX, scrollY].join());
    check('the page itself never zooms or scrolls', zoom === '1,0,0', zoom);

    await press(page, 'Open panel');
    await press(page, 'Reset view');
    await page.waitForTimeout(1800);
    const f = await frames(2);
    check('reset brings the camera back', Math.abs(f.distance - b.distance) < 0.01, `${b.distance} ${f.distance}`);
    check('no errors so far', !(await page.locator('.errors').isVisible()), await page.locator('.errors').innerText());
  },
};

async function shot(page, name) {
  if (!SHOTS) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function main() {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const behind = BEHIND ? `data:image/png;base64,${fs.readFileSync(BEHIND).toString('base64')}` : '';
  await new Promise((done) => server.listen(0, done));
  const address = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch({ args: SOFTWARE_GPU });

  async function open({ width = 890, height = 702, frames = false, setup } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: SHOTS ? 2 : 1, hasTouch: true });
    context.setDefaultTimeout(15_000);
    const page = await context.newPage();
    await page.addInitScript(frames ? watchCamera : SHOTS ? withoutFrames : withoutGpu);
    if (setup) await setup(page);
    await page.goto(address);
    await page.evaluate(() => document.fonts.ready);
    if (behind)
      await page.evaluate((url) => (document.querySelector('#view').style.background = `url(${url}) center / cover`), behind);
    return page;
  }

  const names = process.env.ONLY?.split(',') ?? (SHOTS ? ['layout', 'hiding'] : Object.keys(scenarios));
  await Promise.all(
    names.map((name) => scenarios[name](open).catch((error) => check(`${name} ran to the end`, false, error.stack))),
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
