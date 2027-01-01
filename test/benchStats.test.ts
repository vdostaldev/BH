import { describe, expect, test } from 'vitest';
import {
  Timeline,
  cappedAt,
  onePercentLow,
  summarise,
  throttling,
  type FrameRecord,
} from '../src/bench/stats';

/** Frames of equal length with a given rate of steps. */
function frames(count: number, ms: number, steps = 1e8, from = 0): FrameRecord[] {
  return Array.from({ length: count }, (_, i) => ({
    at: from + (i + 1) * ms,
    interval: ms,
    gpuMs: ms * 0.9,
    steps,
    estimated: false,
  }));
}

describe('onePercentLow', () => {
  test('is the frame rate over the slowest 1 % of the frames', () => {
    const intervals = [...Array<number>(198).fill(10), 40, 60];
    expect(onePercentLow(intervals)).toBeCloseTo(1000 / 50, 6);
  });

  test('uses at least one frame', () => {
    expect(onePercentLow([10, 20])).toBeCloseTo(50, 6);
  });
});

describe('summarise', () => {
  test('average fps is frames over time, not the mean of rates', () => {
    const mixed = [...frames(1, 10), ...frames(1, 30)];
    expect(summarise(mixed)!.fps).toBeCloseTo(50, 6);
  });

  test('the score is steps over GPU time', () => {
    const s = summarise(frames(100, 10, 2e8))!;
    expect(s.gpuMs).toBeCloseTo(9, 6);
    expect(s.stepsPerFrame).toBe(2e8);
    // 2e8 steps in 9 ms
    expect(s.megaStepsPerSecond).toBeCloseTo(2e8 / 9e-3 / 1e6, 3);
    expect(s.busy).toBeCloseTo(0.9, 6);
  });

  test('nothing measured gives no summary', () => {
    expect(summarise([])).toBeNull();
  });

  test('is estimated as soon as more than a few frames are', () => {
    const list = frames(200, 10);
    list[0]!.estimated = true;
    expect(summarise(list)!.estimated).toBe(false);
    for (const f of list.slice(0, 20)) f.estimated = true;
    expect(summarise(list)!.estimated).toBe(true);
  });
});

describe('cappedAt', () => {
  test('recognises a frame rate that is held by the display loop', () => {
    expect(cappedAt({ fps: 119.2, gpuMs: 3 }, 120)).toBe(120);
    expect(cappedAt({ fps: 59.9, gpuMs: 6 }, 60)).toBe(60);
  });

  test('a GPU that is busy all the time is not capped, whatever the number', () => {
    expect(cappedAt({ fps: 60.5, gpuMs: 16.4 }, 60)).toBeNull();
  });

  test('frames that are not tied to the display are not capped', () => {
    expect(cappedAt({ fps: 240, gpuMs: 3 }, 120)).toBeNull();
    expect(cappedAt({ fps: 240, gpuMs: 3 }, null)).toBeNull();
  });
});

describe('Timeline', () => {
  test('collects frames into points of equal length', () => {
    const timeline = new Timeline(1000);
    for (const f of frames(250, 10, 1e8)) timeline.add(f);
    const points = timeline.points();
    expect(points).toHaveLength(2);
    expect(points[0]).toMatchObject({ seconds: 1, fps: 100, gpuMs: 9 });
    expect(points[0]!.megaStepsPerSecond).toBeCloseTo(1e8 / 9e-3 / 1e6, 0);
  });

  test('frames longer than a point still give points', () => {
    const timeline = new Timeline(1000);
    for (const f of frames(4, 1500)) timeline.add(f);
    expect(timeline.points().map((p) => p.seconds)).toEqual([1.5, 3, 4.5, 6]);
  });
});

describe('throttling', () => {
  test('is the last minute over the first minute', () => {
    const list = [
      ...frames(6000, 10, 1e8),
      ...frames(6000, 10, 0.9e8, 60_000),
      ...frames(6000, 10, 0.7e8, 120_000),
    ];
    expect(throttling(list)).toBeCloseTo(0.7, 3);
  });

  test('needs two whole minutes', () => {
    expect(throttling(frames(11000, 10))).toBeNull();
  });
});
