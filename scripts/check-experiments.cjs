// Browser checks for the gas cloud, photon mode and free fall. Same rules as smoke.cjs:
// software GPU, so nothing here says how it looks or how fast it is on the iPad.
// Needs a build: npx vite build && node --disable-warning=ExperimentalWarning scripts/check-experiments.cjs
const { runAll, check, picture, onGpu, press, settled, running, noErrors } = require('./smoke.cjs');

/** Starts the app with the clock of the experiments stopped. `forward` moves it on. */
async function openFrozen(open, size) {
  const page = await open(size);
  await running(page);
  await page.evaluate(() => {
    const { app } = window;
    const step = app.experiments.step.bind(app.experiments);
    let orbit;
    app.experiments.step = (input) => step({ ...input, orbit: (orbit ??= input.orbit), seconds: 0 });
    window.forward = (until) => {
      for (let i = 0; i < 20_000 && !until(app.experiments); i++)
        app.flowTime += step({ ...app.experiments.input, seconds: 0.005 }).gasTime;
    };
  });
  await settled(page);
  return page;
}

const forwardSeconds = (page, seconds) =>
  page.evaluate((count) => {
    let steps = 0;
    window.forward(() => steps++ >= count);
  }, Math.round(seconds * 200));

const status = async (page) => {
  await page.waitForTimeout(300);
  return page.locator('.experiments output').innerText();
};

/** Share of pixels that are brighter than black. */
const litShare = ({ data, width, height }) => {
  let lit = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] > 12) lit++;
  return lit / (width * height);
};

const scenarios = {
  /** WGSL against the tested TypeScript. */
  async formulas(open) {
    const { launchFrom, fallingIn, hovering } = await import('../src/physics/fall.ts');
    const { traceRay, DEFAULT_TRACE } = await import('../src/physics/schwarzschild.ts');
    const { parcelShift } = await import('../src/physics/cloud.ts');
    const page = await open({ path: 'empty' });

    const rays = [];
    for (const r of [0.06, 0.4, 0.97, 1.3, 1.6, 5, 20])
      for (const motion of r > 1 ? [hovering(r), fallingIn(r, 0.5), fallingIn(r)] : [fallingIn(r)])
        for (const angle of [0.1, 0.7, 1.35, 1.6, 2.4, 3.1]) {
          const direction = [-Math.cos(angle), Math.sin(angle) * 0.6, Math.sin(angle) * 0.8];
          rays.push({ r, motion, direction, input: [r, 0, 0, motion.energy, ...direction, motion.infall] });
        }
    const files = ['geodesic.wgsl', 'observer.wgsl'];
    const inputs = rays.map((ray) => ray.input);
    const launched = await onGpu(
      page,
      files,
      'let l = launchFrom(a.xyz, b.xyz, a.w, b.w); result = vec4f(l.velocity, l.shift);',
      inputs,
    );
    const { stepSize, maxSteps, escapeRadius } = DEFAULT_TRACE;
    const traced = await onGpu(
      page,
      files,
      `let l = launchFrom(a.xyz, b.xyz, a.w, b.w);
       let t = traceRay(a.xyz, l.velocity, ${stepSize}, ${maxSteps}u, f32(${escapeRadius}));
       result = vec4f(normalize(t.velocity), f32(t.fate));`,
      inputs,
    );
    const problems = [];
    let [worstLaunch, worstEnd] = [0, 0];
    rays.forEach(({ r, motion, direction }, i) => {
      const { velocity, shift } = launchFrom([r, 0, 0], direction, motion);
      const size = Math.hypot(...velocity, shift);
      const off = Math.hypot(...[...velocity, shift].map((v, k) => v - launched[i][k])) / size;
      worstLaunch = Math.max(worstLaunch, off);
      const cpu = traceRay([r, 0, 0], velocity, DEFAULT_TRACE);
      const fate = ['captured', 'escaped', 'undecided'][traced[i][3]];
      if (fate !== cpu.fate) problems.push(`r ${r}, ray ${i}: ${fate} on the GPU, ${cpu.fate} on the CPU`);
      if (cpu.fate !== 'escaped') return;
      const length = Math.hypot(...cpu.velocity);
      worstEnd = Math.max(worstEnd, Math.hypot(...cpu.velocity.map((v, k) => v / length - traced[i][k])));
    });
    check(
      `GPU launch of a moving observer matches the tested one on ${rays.length} rays (at most ${worstLaunch.toExponential(1)} off)`,
      worstLaunch < 2e-3,
    );
    check(
      `these rays end the same way on both, also from inside the horizon (at most ${worstEnd.toExponential(1)} rad apart)`,
      problems.length === 0 && worstEnd < 5e-3,
      problems.join('\n     '),
    );

    const parcels = [];
    for (const r of [1.1, 2, 3.5, 9])
      for (const radial of [-0.6, 0, 0.1])
        for (const rayMomentum of [-3, 0, 2])
          for (const spin of [0, 0.9]) {
            // Only rays that exist: dr/dλ of light in the plane of the equator. Followed
            // backwards, the real photon has the opposite angular momentum
            const [a, l] = [spin / 2, -rayMomentum];
            const squared = 1 + (a * a - l * l) / r ** 2 + (l - a) ** 2 / r ** 3;
            if (squared < 0) continue;
            for (const rayRadial of [-Math.sqrt(squared), Math.sqrt(squared)])
              parcels.push([r, radial, 1.8, rayRadial, rayMomentum, spin, 0, 0]);
          }
    const shifts = await onGpu(page, ['cloudCommon.wgsl'], 'result.x = parcelShift(a.x, a.y, a.z, a.w, b.x, b.y);', parcels);
    const worst = Math.max(...parcels.map((p, i) => Math.abs(shifts[i][0] / parcelShift(...p.slice(0, 6)) - 1)));
    check(`GPU shift of a parcel matches the tested one in ${parcels.length} cases (at most ${worst.toExponential(1)} off)`, worst < 1e-3);
  },

  /** In the step view, rays that come from nowhere are red. They must fill exactly the predicted circle. */
  async fallingShadow(open) {
    const { orbitCamera } = await import('../src/core/camera.ts');
    const { movingShadowAngle } = await import('../src/physics/fall.ts');
    const page = await openFrozen(open, { width: 360, height: 240 });
    await page.evaluate(() => {
      window.app.view.showSteps = true;
      window.app.experiments.startFall();
    });
    for (const r of [5, 1.5, 1, 0.4, 0.12]) {
      await page.evaluate((radius) => window.forward((e) => e.current.pose.distance <= radius), r);
      await settled(page);
      const { pose, motion } = await page.evaluate(() => window.app.experiments.current);
      const { width, height, at } = await picture(page);
      const { position, forward, right, up, tanHalf } = orbitCamera(pose, width / height);
      const edge = movingShadowAngle(pose.distance, motion);
      let worst = 0;
      let inside = 0;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const px = ((2 * (x + 0.5)) / width - 1) * tanHalf[0];
          const py = (1 - (2 * (y + 0.5)) / height) * tanHalf[1];
          const d = forward.map((v, i) => v + px * right[i] + py * up[i]);
          const size = Math.hypot(...d);
          const angle = Math.acos(d.reduce((sum, v, i) => sum - v * position[i], 0) / size / pose.distance);
          const [red, green] = at(x, y);
          if (angle < edge) inside++;
          // Angle covered by one pixel here, along its longer side
          if (red > 1.3 * green !== angle < edge) worst = Math.max(worst, Math.abs(angle - edge) / ((2 * tanHalf[0]) / width / size));
        }
      const share = inside / (width * height);
      check(
        `falling at r = ${pose.distance.toFixed(2)}: shadow ends at ${((edge * 180) / Math.PI).toFixed(1)}° as predicted (at most ${worst.toFixed(1)} px off, ${(share * 100).toFixed(0)}% of the picture)`,
        worst <= 2 && share > 0.02 && share < 0.9,
      );
    }
    await noErrors(page, 'no error during the fall');
  },

  async fallButtons(open) {
    const page = await openFrozen(open, { width: 420, height: 300 });
    await press(page, 'Open panel');
    await press(page, 'Free fall');
    await press(page, 'Close panel');
    await page.evaluate(() => window.forward((e) => e.current.pose.distance < 0.8));
    const text = await status(page);
    check('readout of the fall shows radius, time left and speed', /r +0\.80 rs, inside the horizon\nleft +0\.4\d rs\/c\nspeed +1\.1\d\d c/.test(text), text);
    await forwardSeconds(page, 30);
    await settled(page);
    check('the picture is black at the end', litShare(await picture(page)) === 0);
    const reset = page.locator('.experiments button');
    const box = await reset.boundingBox();
    check('a reset button of at least 44 pt is on the picture', box && box.height >= 44 && box.width >= 44, JSON.stringify(box));
    await reset.tap();
    await settled(page);
    check('after the reset the picture is back', litShare(await picture(page)) > 0.5);
    check('and the readout is gone', !(await page.locator('.experiments output').isVisible()));
    await noErrors(page, 'no error after the reset');
  },

  /** A cloud must show up under the finger, also where the disk is seen over the top of the hole. */
  async cloud(open) {
    const page = await openFrozen(open, { width: 480, height: 330 });
    for (const [name, x, y] of [
      ['beside the hole', 0.3, 0.6],
      ['behind the hole, over its top', 0.52, 0.11],
    ]) {
      const before = await picture(page);
      await page.touchscreen.tap(x * 480, y * 330);
      await settled(page);
      const after = await picture(page);
      let [sum, sumX, sumY] = [0, 0, 0];
      for (let i = 0; i < before.data.length; i += 4) {
        const change = Math.abs(after.data[i] - before.data[i]) + Math.abs(after.data[i + 1] - before.data[i + 1]);
        if (change < 30) continue;
        sum += change;
        sumX += change * ((i / 4) % before.width);
        sumY += change * Math.floor(i / 4 / before.width);
      }
      const off = Math.hypot(sumX / sum - x * before.width, sumY / sum - y * before.height);
      check(`a tap ${name} drops a cloud there (middle ${off.toFixed(0)} px from the finger)`, sum > 2000 && off < 25, `change ${sum}`);
    }
    const spread = () =>
      page.evaluate(() => {
        const { parcels } = window.app.experiments.clouds[0];
        const angles = [...parcels].filter((_, i) => i % 4 === 2).sort((a, b) => a - b);
        return angles[230] - angles[25];
      });
    const early = await spread();
    await forwardSeconds(page, 16);
    const late = await spread();
    check(`16 s later it is a stream (${((early * 180) / Math.PI).toFixed(0)}° long, now ${((late * 180) / Math.PI).toFixed(0)}°)`, late > 4 * early);
    await settled(page);
    await noErrors(page, 'no error with clouds');
  },

  async photons(open) {
    const page = await openFrozen(open, { width: 700, height: 480 });
    await press(page, 'Open panel');
    await press(page, 'Photon mode');
    await press(page, 'Close panel');
    await page.waitForTimeout(500); // The picture slides back to the middle
    const red = async () => {
      const { data } = await picture(page);
      let count = 0;
      for (let i = 0; i < data.length; i += 4)
        if (Math.hypot(data[i] - 0xb5, data[i + 1] - 0x32, data[i + 2] - 0x1b) < 12) count++;
      return count;
    };
    await page.mouse.move(60, 300);
    await page.mouse.down();
    await page.mouse.move(140, 275, { steps: 4 });
    await page.mouse.up();
    await settled(page);
    check('right after the shot there are no lines yet', (await red()) === 0);
    // `done` counts from the moment when the last ray has arrived
    await page.evaluate(() => window.forward((e) => e.fan.done > 0));
    await settled(page);
    const text = await status(page);
    const [, fell, escaped, bending] = (/^(\d+) fell in, (\d+) escaped, largest bending (\d+)°$/.exec(text) ?? []).map(Number);
    check(`counts are shown (${text})`, fell + escaped === 25 && fell > 5 && escaped > 5 && bending > 360, text);
    const lines = await red();
    check(`rays that fell in are drawn in the signal colour (${lines} pixels)`, lines > 500);
    await forwardSeconds(page, 8);
    await settled(page);
    check('the fan is gone in the end', (await red()) === 0);
    await noErrors(page, 'no error in photon mode');
  },
};

runAll(scenarios);
