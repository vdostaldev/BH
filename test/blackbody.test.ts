import { expect, test } from 'vitest';
import { blackbodyChromaticity, blackbodyColour, blackbodyTable, TABLE_RANGE } from '../src/physics/blackbody';

test('2856 K gives the chromaticity of CIE illuminant A', () => {
  const [x, y] = blackbodyChromaticity(2856);
  expect(x).toBeCloseTo(0.4476, 2);
  expect(y).toBeCloseTo(0.4074, 2);
});

test('colours go from red through nearly white to blue, always with luminance 1', () => {
  const [r1, g1, b1] = blackbodyColour(2500);
  expect(r1).toBeGreaterThan(g1);
  expect(g1).toBeGreaterThan(b1);
  for (const channel of blackbodyColour(6500)) expect(Math.abs(channel - 1)).toBeLessThan(0.1);
  const [r2, g2, b2] = blackbodyColour(15000);
  expect(b2).toBeGreaterThan(g2);
  expect(g2).toBeGreaterThan(r2);
  for (const t of [1000, 2500, 6500, 15000, 40000]) {
    const [r, g, b] = blackbodyColour(t);
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeCloseTo(1, 6);
    expect(Math.min(r, g, b)).toBeGreaterThanOrEqual(0);
  }
});

test('the table covers its range in equal steps of log T', () => {
  const table = blackbodyTable(64);
  expect(table.length).toBe(64 * 4);
  const last = blackbodyColour(TABLE_RANGE[1]);
  expect(table[63 * 4]).toBeCloseTo(last[0], 5);
  const middle = blackbodyColour(TABLE_RANGE[0] * (TABLE_RANGE[1] / TABLE_RANGE[0]) ** (20 / 63));
  expect(table[20 * 4 + 2]).toBeCloseTo(middle[2], 5);
});
