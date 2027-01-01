import { describe, expect, test } from 'vitest';
import { minuteRows } from '../src/ui/benchTables';
import { nearestIndex, ticks } from '../src/ui/plotScale';

describe('ticks', () => {
  test('are round numbers from zero to at least the largest value', () => {
    expect(ticks(18.3, 4)).toEqual([0, 5, 10, 15, 20]);
    expect(ticks(21_400, 4)).toEqual([0, 10_000, 20_000, 30_000]);
    expect(ticks(600, 5)).toEqual([0, 200, 400, 600]);
  });

  test('cope with small and empty ranges', () => {
    expect(ticks(0.37, 4)).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
    expect(ticks(0, 4)).toEqual([0, 1]);
  });
});

describe('nearestIndex', () => {
  const points = [{ x: 1 }, { x: 3 }, { x: 10 }];
  test('finds the closest point', () => {
    expect(nearestIndex(points, 0)).toBe(0);
    expect(nearestIndex(points, 2.1)).toBe(1);
    expect(nearestIndex(points, 99)).toBe(2);
    expect(nearestIndex([], 1)).toBe(-1);
  });
});

describe('minuteRows', () => {
  test('averages the points of each minute', () => {
    const point = (seconds: number, megaStepsPerSecond: number) => ({ seconds, fps: 30, gpuMs: 33, megaStepsPerSecond });
    expect(minuteRows([point(2, 100), point(60, 200), point(62, 300)])).toEqual([
      { minute: 1, megaStepsPerSecond: 150, gpuMs: 33, fps: 30 },
      { minute: 2, megaStepsPerSecond: 300, gpuMs: 33, fps: 30 },
    ]);
  });
});
