import { expect, test } from 'vitest';
import { orbitCamera } from '../src/core/camera';

const dot = (a: readonly number[], b: readonly number[]) => a.reduce((s, v, i) => s + v * b[i]!, 0);
const pose = { azimuth: 0.7, elevation: 0.2, distance: 14, fieldOfView: 0.9, lookRight: 0, lookUp: 0, roll: 0 };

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

test('turning the view moves the hole the other way, and the basis stays orthonormal', () => {
  const c = orbitCamera({ ...pose, lookRight: 0.1, lookUp: 0.05, roll: 0 }, 1.5);
  const hole = c.position.map((v) => -v / 14);
  const depth = dot(hole, c.forward);
  expect(Math.atan(dot(hole, c.right) / depth)).toBeCloseTo(-0.1, 2);
  expect(Math.atan(dot(hole, c.up) / depth)).toBeCloseTo(-0.05, 2);
  for (const [a, b] of [[c.right, c.up], [c.right, c.forward], [c.up, c.forward]] as const)
    expect(dot(a, b)).toBeCloseTo(0, 10);
  for (const a of [c.right, c.up, c.forward]) expect(dot(a, a)).toBeCloseTo(1, 10);
});

test('a clockwise roll of the camera turns its up direction to the right', () => {
  const level = orbitCamera(pose, 1.5);
  const rolled = orbitCamera({ ...pose, roll: 0.3 }, 1.5);
  expect(dot(rolled.up, level.right)).toBeCloseTo(Math.sin(0.3), 10);
  expect(dot(rolled.forward, level.forward)).toBeCloseTo(1, 10);
});
