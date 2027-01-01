import { describe, expect, test } from 'vitest';
import { LOOP_FRAMES, RESOLUTION, benchView } from '../src/bench/plan';
import { BenchRunner, type Progress } from '../src/bench/runner';
import { LONGEST_SUBMIT_MS, MAX_TILES } from '../src/bench/tiles';
import { FakeBench, type FakeOptions } from './fakeBench';

function setup(options: FakeOptions = {}) {
  const fake = new FakeBench(options);
  const progress: Progress[] = [];
  const runner = new BenchRunner(fake, fake, (p) => progress.push(p));
  return { fake, runner, progress };
}

describe('quick run', () => {
  test('stops after the first stage above 16.7 ms and reports that stage', async () => {
    const { runner } = setup();
    const run = (await runner.run('quick'))!;
    const times = run.stages.map((s) => s.summary.gpuMs);
    expect(times.length).toBeGreaterThan(3);
    expect(times.length).toBeLessThan(10);
    expect(times.at(-1)).toBeGreaterThan(1000 / 60);
    for (const ms of times.slice(0, -1)) expect(ms).toBeLessThanOrEqual(1000 / 60);
    expect(run.summary).toEqual(run.stages.at(-1)!.summary);
    expect(run.limitReached).toBe(true);
    expect(run.ended).toBe('finished');
  });

  test('says so when even the last stage stays below the limit', async () => {
    const run = (await setup({ speed: () => 1e12 }).runner.run('quick'))!;
    expect(run.stages).toHaveLength(10);
    expect(run.limitReached).toBe(false);
  });

  test('the score is the speed of the GPU', async () => {
    const run = (await setup({ submitMs: 0 }).runner.run('quick'))!;
    expect(run.summary.megaStepsPerSecond).toBeCloseTo(20_000, -2);
  });

  test('frames follow the fixed path at the fixed resolution', async () => {
    const { fake, runner } = setup();
    await runner.run('quick');
    for (const f of fake.frames) expect([f.width, f.height]).toEqual([RESOLUTION.width, RESOLUTION.height]);
    const start = fake.frames.findIndex((f, i) => i > 3 && f.view.seed === 0);
    for (let i = 0; i < LOOP_FRAMES + 10; i++) expect(fake.frames[start + i]!.view).toEqual(benchView(i));
  });

  test('keeps the GPU busy without letting the queue grow', async () => {
    const { fake, runner } = setup();
    await runner.run('quick');
    expect(fake.mostInFlight).toBe(2);
  });

  test('hiding the page restarts the stage, so the result stays the same', async () => {
    const plain = (await setup().runner.run('quick'))!;
    const { fake, runner } = setup();
    fake.schedule(9_000, () => fake.hide());
    fake.schedule(40_000, () => fake.show());
    const run = (await runner.run('quick'))!;
    expect(run.pauses).toHaveLength(1);
    expect(run.pauses[0]!.length).toBeCloseTo(31, 0);
    expect(run.interrupted).toBe(false);
    expect(run.stages).toHaveLength(plain.stages.length);
    run.stages.forEach((s, i) => {
      expect(s.summary.fps).toBeCloseTo(plain.stages[i]!.summary.fps, 1);
      expect(s.summary.seconds).toBeCloseTo(5, 0);
    });
  });
});

describe('tiles', () => {
  test('no submit of a slow GPU takes too long, except before its speed is known', async () => {
    const { fake, runner } = setup({ speed: () => 2e9 });
    await runner.run('quick');
    expect(fake.frames[0]!.tiles).toBe(MAX_TILES);
    expect(Math.max(...fake.submits)).toBeLessThan(LONGEST_SUBMIT_MS);
  });

  test('a fast GPU gets whole frames', async () => {
    const { fake, runner } = setup();
    await runner.run('quick');
    expect(fake.frames.at(-1)!.tiles).toBe(1);
  });
});

describe('heat run', () => {
  const warmingUp = (now: number) => (now < 200_000 ? 2e10 : 1.5e10);

  test('measures 10 minutes and the throttling', async () => {
    const { runner } = setup({ speed: warmingUp });
    const run = (await runner.run('heat'))!;
    expect(run.summary.seconds).toBeCloseTo(600, 0);
    expect(run.throttling).toBeCloseTo(0.75, 2);
    expect(run.points.length).toBeGreaterThan(200);
    expect(run.points.at(-1)!.seconds).toBeGreaterThan(590);
  });

  test('a pause is taken out of the time and marks the run as interrupted', async () => {
    const { fake, runner } = setup();
    fake.schedule(100_000, () => fake.hide());
    fake.schedule(160_000, () => fake.show());
    const run = (await runner.run('heat'))!;
    expect(run.interrupted).toBe(true);
    expect(run.pauses).toHaveLength(1);
    expect(run.pauses[0]!.at).toBeCloseTo(98, 0);
    expect(run.pauses[0]!.length).toBeCloseTo(60, 0);
    expect(run.summary.seconds).toBeCloseTo(600, 0);
    // Nothing that touched the pause is in the results
    expect(run.summary.low).toBeGreaterThan(0.95 * run.summary.fps);
  });

  test('a pause that is over before the next frame is not missed', async () => {
    const { fake, runner, progress } = setup();
    fake.schedule(100_000, () => {
      fake.hide();
      fake.time += 30_000;
      fake.show();
    });
    const run = (await runner.run('heat'))!;
    expect(run.pauses).toHaveLength(1);
    expect(run.pauses[0]!.length).toBeCloseTo(30, 0);
    expect(run.summary.low).toBeGreaterThan(0.95 * run.summary.fps);
    const seconds = progress.map((p) => p.seconds);
    expect([...seconds].sort((a, b) => a - b)).toEqual(seconds);
  });

  test('stopping keeps what was measured', async () => {
    const { fake, runner } = setup();
    fake.schedule(200_000, () => runner.stop());
    const run = (await runner.run('heat'))!;
    expect(run.ended).toBe('stopped');
    expect(run.summary.seconds).toBeCloseTo(198, 0);
  });

  test('a lost device ends the run with a reason and keeps the results', async () => {
    const { fake, runner } = setup();
    fake.failAt = 150_000;
    const run = (await runner.run('heat'))!;
    expect(run.ended).toBe('failed');
    expect(run.reason).toMatch(/lost/);
    expect(fake.ended).toBe(1);
  });
});

describe('ending', () => {
  test('stopping right away gives no result and restores the renderer', async () => {
    const { fake, runner } = setup();
    fake.schedule(300, () => runner.stop());
    expect(await runner.run('heat')).toBeNull();
    expect([fake.began, fake.ended, fake.awake]).toEqual([1, 1, false]);
    expect(runner.running).toBeNull();
  });

  test('stop works while the page is hidden', async () => {
    const { fake, runner } = setup();
    fake.schedule(9_000, () => fake.hide());
    fake.schedule(12_000, () => runner.stop());
    const run = await runner.run('quick');
    expect(run!.ended).toBe('stopped');
    expect(run!.stages).toHaveLength(1);
  });

  test('a failure before anything was measured is thrown', async () => {
    const { fake, runner } = setup();
    fake.failAt = 0;
    await expect(runner.run('quick')).rejects.toThrow(/lost/);
    expect(fake.ended).toBe(1);
  });

  test('a second run cannot start during the first', async () => {
    const { runner } = setup();
    const first = runner.run('quick');
    await expect(runner.run('heat')).rejects.toThrow();
    await first;
  });

  test('can be used again', async () => {
    const { fake, runner } = setup();
    fake.schedule(8_000, () => runner.stop());
    await runner.run('quick');
    expect((await runner.run('quick'))!.ended).toBe('finished');
  });
});

describe('progress', () => {
  test('counts up to the planned length and shows live numbers', async () => {
    const { runner, progress } = setup();
    await runner.run('quick');
    expect(progress[0]!.phase).toBe('preparing');
    const seconds = progress.map((p) => p.seconds);
    expect([...seconds].sort((a, b) => a - b)).toEqual(seconds);
    expect(progress.every((p) => p.totalSeconds === 60)).toBe(true);
    expect(progress.at(-1)!.live!.gpuMs).toBeGreaterThan(16);
    // A few times per second, not once per frame
    expect(progress.length).toBeLessThan(60 * 6);
  });
});
