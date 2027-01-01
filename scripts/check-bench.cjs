// Checks the benchmark in Chromium: the GPU timer and the step counter on a
// software GPU, and the interface with a simulated renderer and clock.
// Needs Playwright: node scripts/check-bench.cjs [folder for pictures]
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SHOTS = process.argv[2];
const SOFTWARE_GPU = ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan'];

let failures = 0;
function check(name, ok, info = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !info ? '' : `\n     ${info}`}`);
}

const press = (page, name) => page.getByRole('button', { name, exact: true }).first().tap();
const text = (page, selector) => page.locator(selector).innerText();
const finished = (page) => page.locator('.bench .score').waitFor();

async function shot(page, name, full = false) {
  if (!SHOTS) return;
  const style = full && await page.addStyleTag({ content: '.panel { height: auto !important; max-height: none !important; bottom: auto !important; top: 0 !important } html, body { height: 2400px !important }' });
  const target = full ? page.locator('.panel') : page;
  await target.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  if (style) await style.evaluate((node) => node.remove());
}

/** Things that are cut off or too small to hit. */
function layoutProblems() {
  const problems = [];
  const visible = (e) => e.getClientRects().length > 0;
  const scroll = document.querySelector('.scroll');
  if (scroll.scrollWidth > scroll.clientWidth) problems.push(`scrolls sideways by ${scroll.scrollWidth - scroll.clientWidth} px`);
  for (const b of document.querySelectorAll('button'))
    if (visible(b) && (b.offsetHeight < 44 || b.offsetWidth < 44)) problems.push(`"${b.textContent}" is ${b.offsetWidth} × ${b.offsetHeight}`);
  for (const svg of document.querySelectorAll('svg')) {
    if (!visible(svg)) continue;
    const box = svg.getBoundingClientRect();
    const labels = [...svg.querySelectorAll('text')].map((t) => ({ text: t.textContent, box: t.getBoundingClientRect() }));
    for (const { text, box: l } of labels)
      if (l.left < box.left - 0.5 || l.right > box.right + 0.5 || l.top < box.top - 0.5 || l.bottom > box.bottom + 0.5) problems.push(`label "${text}" is cut off`);
    labels.forEach((a, i) =>
      labels.slice(i + 1).forEach((b) => {
        if (a.box.left < b.box.right && b.box.left < a.box.right && a.box.top + 3 < b.box.bottom && b.box.top + 3 < a.box.bottom)
          problems.push(`labels "${a.text}" and "${b.text}" overlap`);
      }),
    );
  }
  return problems;
}
async function checkLayout(page, name) {
  const problems = await page.evaluate(layoutProblems);
  check(`${name}: nothing is cut off, overlapping or too small to hit`, problems.length === 0, problems.join('\n     '));
}

const scenarios = {
  async timer(open) {
    const page = await open();
    const run = (change) => page.evaluate((c) => window.calibrate(c), change);
    for (const [change, label] of [
      ['none', 'timestamp-query'],
      ['ticks', 'timestamp-query, ticks converted'],
      ['broken', 'estimated'],
      ['off', 'estimated'],
    ]) {
      const r = await run(change);
      check(`timestamps "${change}" are used as "${label}"`, r.label === label, r.diagnostics);
      console.log(`     ${r.took.toFixed(0)} ms, longest submit ${r.longest.toFixed(0)} ms. ${r.diagnostics}`);
      check(`calibration "${change}" raises no GPU error`, r.problems.length === 0, r.problems.join('\n     '));
    }
  },

  async counter(open) {
    const page = await open();
    const { counted, expected, large, problems } = await page.evaluate(() => window.countSteps());
    check(`step counter matches the sum over all pixels (${expected})`, expected > 50_000 && counted.every((c) => c === expected), counted.join(', '));
    check('step counter goes beyond 32 bits', large === 5 * 2 ** 31, String(large));
    check('step counter raises no GPU error', problems.length === 0, problems.join('\n     '));
  },

  async realFrames(open) {
    const page = await open();
    const { run, tiles, expected, problems } = await page.evaluate(() => window.realRun());
    const s = run.summary;
    console.log(`     ${s.frames} frames, ${s.gpuMs.toFixed(0)} ms each in ${run.stages[0].tiles} tiles, busy ${s.busy.toFixed(2)}, ${s.megaStepsPerSecond.toFixed(1)} M steps/s, ${run.displayHz} Hz`);
    check('a real quick run ends after the first stage on this slow GPU', run.ended === 'finished' && run.limitReached && run.stages.length === 1);
    const apart = Math.abs(s.stepsPerFrame / expected - 1);
    check(`steps per frame match the CPU within 1 % (${(expected / 1e6).toFixed(1)} M)`, apart < 0.01, `${s.stepsPerFrame / 1e6} M`);
    check('GPU time fits into the time of the run', s.busy > 0.8 && s.gpuMs * s.frames < 1050 * s.seconds, JSON.stringify(s));
    check('the first frame was split as far as possible', tiles[0] === 32, tiles.join());
    check('the hidden page was noticed', run.pauses.length === 1 && run.pauses[0].length > 0.5 && run.pauses[0].length < 5, JSON.stringify(run.pauses));
    check('real run raises no GPU error', problems.length === 0, problems.join('\n     '));
  },

  async stopping(open) {
    const page = await open({ query: '?slow', width: 375, height: 812 });
    await press(page, 'Start heat run');
    await page.waitForFunction(() => window.fake.time > 20_000, null, { timeout: 40_000 });
    await checkLayout(page, 'during a test');
    await shot(page, 'running');
    await press(page, 'Close panel');
    const stop = page.locator('.bench-bar button');
    check('stop button stays on screen when the panel is closed', await stop.isVisible());
    const box = await stop.boundingBox();
    const other = await page.locator('.toggle').boundingBox();
    check('stop bar does not cover the panel toggle', box.y >= other.y + other.height || box.x + box.width <= other.x);
    check('stop button is at least 44 pt', box.width >= 44 && box.height >= 44, JSON.stringify(box));
    await stop.tap();
    await page.locator('.bench-bar').waitFor({ state: 'hidden' });
    await press(page, 'Close panel');
    await finished(page);
    check('a stopped heat run still gives a result', /Stopped before the end/.test(await text(page, '.result')));
  },

  async results(open) {
    const page = await open({ query: '?speed=1.02' });
    await checkLayout(page, 'before a test');
    await shot(page, 'idle');
    await press(page, 'Start quick run');
    await finished(page);
    let result = await text(page, '.result');
    check('quick run says where the limit was passed', /Passed 16\.7 ms at stage \d+ of 10/.test(result), result);
    check('result has score, fps, 1 % low, GPU time and display rate', ['million ray steps per second', 'Average fps', '1 % low', 'GPU time', '120 Hz'].every((t) => result.includes(t)), result);
    await checkLayout(page, 'quick result');

    await press(page, 'Start heat run');
    await page.waitForFunction(() => /Heat run/.test(document.querySelector('.result h3')?.textContent), null, { timeout: 40_000 });
    result = await text(page, '.result');
    check('heat run reports throttling', /last minute was \d+ % slower/.test(result), result);
    await press(page, 'Show every minute');
    check('heat run has a table with every minute', (await page.locator('.result tbody tr').count()) === 10);
    await checkLayout(page, 'heat result');
    const plot = page.locator('.result svg');
    await plot.scrollIntoViewIfNeeded();
    const box = await plot.boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + 60);
    await plot.focus();
    await page.keyboard.press('ArrowRight');
    check('values can be read from the plot', /[\d,]+ at 0:0\d min/.test(await text(page, '.result figcaption output')), await text(page, '.result figcaption'));

    await page.goto(page.url().replace('speed=1.02', 'speed=1.1'));
    check('runs are still there after a reload', (await page.locator('.past li').count()) === 2);
    await press(page, 'Start heat run');
    await finished(page);
    await page.locator('.past li', { hasText: 'Heat' }).nth(0).locator('.pick').tap();
    await page.locator('.past li', { hasText: 'Heat' }).nth(1).locator('.pick').tap();
    result = await text(page, '.result');
    check('two runs are compared', /Two runs compared/.test(result) && /\+7\.\d %\s+better|\+8\.\d %\s+better/.test(result), result);
    await checkLayout(page, 'comparison');

    const [download] = await Promise.all([page.waitForEvent('download'), press(page, 'Export JSON')]);
    const data = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    check('export holds both runs as JSON', data.runs.length === 2 && data.runs[0].points.length > 200, Object.keys(data).join());

    await page.locator('.past li button').first().tap();
    await press(page, 'Delete');
    await press(page, 'Delete for good?');
    check('a run can be deleted', (await page.locator('.past li').count()) === 2);
  },

  async portrait(open) {
    for (const [name, width, height] of [['portrait', 834, 1210], ['narrow portrait', 375, 812]]) {
      const page = await open({ width, height });
      await press(page, 'Start quick run');
      await finished(page);
      await checkLayout(page, name);
      const top = await page.evaluate(() => document.querySelector('.result').getBoundingClientRect().top - document.querySelector('.scroll').getBoundingClientRect().top);
      check(`${name}: the result is scrolled into view`, top >= -1 && top < 200, String(top));
      await shot(page, name.replace(' ', '-'));
    }
  },

  async failure(open) {
    const page = await open();
    await page.evaluate(() => (window.fake.failAt = 2000));
    await press(page, 'Start quick run');
    await page.locator('.bench .message').waitFor();
    const message = await text(page, '.bench .message');
    check('a failure is shown and the test can be started again', /failed.*lost/.test(message) && (await page.getByRole('button', { name: 'Start quick run' }).isVisible()), message);
  },

  async pictures(open) {
    if (!SHOTS) return;
    const page = await open({ query: '?speed=0.97' });
    await press(page, 'Start quick run');
    await finished(page);
    await press(page, 'Start heat run');
    await page.waitForFunction(() => /Heat run/.test(document.querySelector('.result h3')?.textContent), null, { timeout: 40_000 });
    await shot(page, 'panel');
    await page.goto(page.url().replace('0.97', '1.08'));
    await press(page, 'Start heat run');
    await finished(page);
    await shot(page, 'heat', true);
    for (const i of [0, 1]) await page.locator('.past li', { hasText: 'Heat' }).nth(i).locator('.pick').tap();
    await shot(page, 'comparison', true);
    await page.locator('.past li', { hasText: 'Quick' }).first().locator('button').first().tap();
    await shot(page, 'quick', true);
  },
};

async function main() {
  const { createServer } = await import('vite');
  const server = await createServer({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  const address = `http://127.0.0.1:${server.httpServer.address().port}/test/pages/bench.html`;
  const browser = await chromium.launch({ args: SOFTWARE_GPU });
  async function open({ width = 1210, height = 834, query = '' } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: SHOTS ? 2 : 1, hasTouch: true });
    context.setDefaultTimeout(20_000);
    const page = await context.newPage();
    page.on('pageerror', (error) => check('no JavaScript error', false, error.stack));
    await page.goto(address + query);
    await page.locator('.bench').waitFor();
    return page;
  }
  // The timer runs first and alone, because other work on the GPU disturbs it
  const wanted = process.env.ONLY?.split(',') ?? Object.keys(scenarios);
  for (const name of wanted)
    await scenarios[name](open).catch((error) => check(`${name} ran to the end`, false, error.message));
  await browser.close();
  await server.close();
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
