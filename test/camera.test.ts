import { expect, test } from 'vitest';
import { orbitCamera } from '../src/core/camera';

const dot = (a: readonly number[], b: readonly number[]) => a.reduce((s, v, i) => s + v * b[i]!, 0);
const pose = { azimuth: 0.7, elevation: 0.2, distance: 14, fieldOfView: 0.9 };

test('looks at the hole with an orthonormal basis', () => {
  const c = orbitCamera(pose, 1.5);
  expect(Math.hypot(...c.position)).toBeCloseTo(14, 10);
  expect(dot(c.forward, c.position)).toBeCloseTo(-14, 10);
  for (const [a, b] of [[c.right, c.up], [c.right, c.forward], [c.up, c.forward]] as const)
    expect(dot(a, b)).toBeCloseTo(0, 10);
  for (const a of [c.right, c.up, c.forward]) expect(dot(a, a)).toBeCloseTo(1, 10);
  expect(c.up[1]).toBeGreaterThan(0.9);
});

test('keeps the field of view on the shorter side, so rotating the iPad keeps the size', () => {
  const landscape = orbitCamera(pose, 1.5).tanHalf;
  const portrait = orbitCamera(pose, 1 / 1.5).tanHalf;
  expect(landscape[1]).toBeCloseTo(Math.tan(0.45), 10);
  expect(portrait[0]).toBeCloseTo(Math.tan(0.45), 10);
  expect(landscape[0]).toBeCloseTo(1.5 * landscape[1], 10);
});
