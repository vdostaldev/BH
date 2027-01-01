import { expect, test } from 'vitest';
import type { Vec3 } from '../src/physics/schwarzschild';
import { shadowAngle } from '../src/physics/schwarzschild';
import { launch, traceRay } from '../src/physics/kerr';
import { EDGE_ENTRIES, aroundHole, shadowEdge } from '../src/physics/shadowEdge';

const eye: Vec3 = [20 * Math.cos(0.36) * Math.sin(0.35), 20 * Math.sin(0.36), 20 * Math.cos(0.36) * Math.cos(0.35)];
const options = { stepSize: 0.08, maxSteps: 2000, escapeRadius: 100 };

test('without spin the edge is a circle of the known size', () => {
  const edge = shadowEdge(eye, 0);
  expect(edge).toHaveLength(EDGE_ENTRIES);
  for (const angle of edge) expect(angle).toBeCloseTo(shadowAngle(20), 4);
});

test.each([0.5, 0.9, 0.998])('at spin %f rays just inside fall in and rays just outside escape', (spin) => {
  const edge = shadowEdge(eye, spin);
  for (let i = 0; i < EDGE_ENTRIES; i += 5) {
    const around = (i / EDGE_ENTRIES) * 2 * Math.PI;
    const fate = (angle: number) => traceRay(launch(eye, aroundHole(eye, angle, around), spin), options).fate;
    expect(fate(edge[i]! * 0.985)).toBe('captured');
    expect(fate(edge[i]! * 1.015)).toBe('escaped');
  }
});

test('the side where the gas comes closer is flattened', () => {
  const edge = shadowEdge(eye, 0.998);
  // Gas in front of the hole moves to the right, seen from above, so it comes closer on the left
  const right = edge[0]!;
  const left = edge[EDGE_ENTRIES / 2]!;
  expect(left).toBeLessThan(0.75 * right);
});
