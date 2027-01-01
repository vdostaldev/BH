import { describe, expect, test } from 'vitest';
import { FRAME_LIMIT_MS, LOOP_FRAMES, RESOLUTION, TIMESTEP, benchView, heatPlan, quickPlan, type BenchPlan } from '../src/bench/plan';
import { MAX_TILES, nextTiles, splitRows } from '../src/bench/tiles';
import { launch, traceRay } from '../src/physics/schwarzschild';

const seconds = (plan: BenchPlan) =>
  plan.stages.reduce((sum, s) => sum + s.warmUpMs + s.measureMs, 0) / 1000;

describe('run plans', () => {
  test('the quick run takes at most 60 s', () => {
    expect(seconds(quickPlan())).toBe(60);
  });

  test('the heat run measures 10 minutes of the same load', () => {
    const plan = heatPlan();
    expect(plan.stages).toHaveLength(1);
    expect(plan.stages[0]!.measureMs).toBe(600_000);
    expect(plan.stopAboveMs).toBeNull();
  });

  test('the quick run stops once a frame takes longer than at 60 fps', () => {
    expect(quickPlan().stopAboveMs).toBe(FRAME_LIMIT_MS);
    expect(FRAME_LIMIT_MS).toBeCloseTo(16.7, 1);
  });

  test('every stage takes about 1.45 times as many steps as the one before', () => {
    const steps = quickPlan().stages.map(({ settings }) => {
      let sum = 0;
      for (let i = 0; i < 40; i++) {
        const angle = 0.02 * (i + 1);
        const direction: [number, number, number] = [-Math.cos(angle), 0, Math.sin(angle)];
        const ray = traceRay([14, 0, 0], launch([14, 0, 0], direction), { ...settings, escapeRadius: 100 });
        expect(ray.fate).not.toBe('undecided');
        sum += ray.steps;
      }
      return sum;
    });
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i]! / steps[i - 1]!).toBeGreaterThan(1.38);
      expect(steps[i]! / steps[i - 1]!).toBeLessThan(1.52);
    }
  });

  test('only the step size differs between stages', () => {
    const rest = quickPlan().stages.map(({ settings: { stepSize, maxSteps, ...others } }) => {
      expect(stepSize * maxSteps).toBeCloseTo(45, 0);
      return others;
    });
    for (const settings of rest) expect(settings).toEqual(rest[0]);
  });
});

describe('camera path', () => {
  test('depends only on the frame number', () => {
    expect(benchView(17)).toEqual(benchView(17));
    expect(benchView(17)).not.toEqual(benchView(18));
  });

  test('repeats, so fast and slow devices do the same work', () => {
    expect(benchView(LOOP_FRAMES + 5)).toEqual(benchView(5));
  });

  test('time advances by a fixed step', () => {
    expect(benchView(8).seconds - benchView(7).seconds).toBeCloseTo(TIMESTEP, 10);
  });

  test('has no jump where it repeats', () => {
    const [last, first, second] = [LOOP_FRAMES - 1, 0, 1].map((i) => benchView(i).pose);
    expect(Math.abs(last!.azimuth - first!.azimuth)).toBeLessThan(2 * Math.abs(second!.azimuth - first!.azimuth) + 1e-9);
  });
});

describe('tiles', () => {
  test('cover every row once, in whole workgroups', () => {
    for (const tiles of [1, 2, 3, 7, 32]) {
      const rows = splitRows(RESOLUTION.height, tiles);
      expect(rows).toHaveLength(tiles);
      let y = 0;
      for (const row of rows) {
        expect(row.y).toBe(y);
        expect(row.y % 8).toBe(0);
        y += row.height;
      }
      expect(y).toBe(RESOLUTION.height);
    }
  });

  test('never more tiles than rows of workgroups', () => {
    expect(splitRows(20, 32)).toEqual([
      { y: 0, height: 8 },
      { y: 8, height: 8 },
      { y: 16, height: 4 },
    ]);
  });

  test('a slow submit is split further, even while measuring', () => {
    expect(nextTiles(2, 180, true)).toBeGreaterThanOrEqual(8);
    expect(nextTiles(32, 5000, true)).toBe(MAX_TILES);
  });

  test('the number is settled before measuring and then left alone', () => {
    expect(nextTiles(32, 1, false)).toBe(1);
    expect(nextTiles(4, 20, false)).toBe(2);
    expect(nextTiles(4, 20, true)).toBe(4);
  });
});
