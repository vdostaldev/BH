import { describe, expect, test } from 'vitest';
import { diskShift, halton, subpixel } from '../src/core/jitter';

describe('halton', () => {
  test('mirrors the digits of the index behind the point', () => {
    expect([1, 2, 3, 4, 5].map((i) => halton(i, 2))).toEqual([0.5, 0.25, 0.75, 0.125, 0.625]);
    expect(halton(5, 3)).toBeCloseTo(2 / 3 + 1 / 9);
  });
});

describe('subpixel', () => {
  test('stays inside the pixel and is never at its corner', () => {
    for (let i = 0; i < 5000; i++)
      for (const v of subpixel(i)) {
        expect(v).toBeGreaterThan(0);
        expect(v).toBeLessThan(1);
      }
  });

  test('any 72 samples in a row are centred on the pixel and fill it evenly', () => {
    for (const start of [0, 31, 4000]) {
      const points = Array.from({ length: 72 }, (_, i) => subpixel(start + i));
      for (const axis of [0, 1] as const)
        expect(points.reduce((sum, p) => sum + p[axis], 0) / 72).toBeCloseTo(0.5, 1);
      const ninths = new Set(points.map(([x, y]) => Math.floor(x * 3) + 3 * Math.floor(y * 3)));
      expect(ninths.size).toBe(9);
    }
  });
});

describe('diskShift', () => {
  test('spreads the first samples without leaving large gaps', () => {
    for (const count of [4, 8, 32]) {
      const sorted = Array.from({ length: count }, (_, i) => diskShift(i)).sort((a, b) => a - b);
      const gaps = sorted.map((v, i) => (i + 1 < count ? sorted[i + 1]! : sorted[0]! + 1) - v);
      expect(Math.max(...gaps)).toBeLessThan(2 / count);
    }
  });
});
