import { describe, expect, test } from 'vitest';
import {
  CRITICAL_IMPACT,
  DEFAULT_TRACE,
  launch,
  rk4Step,
  shadowAngle,
  stepLength,
  traceRay,
  type Vec3,
} from '../src/physics/schwarzschild';

const length = (a: Vec3) => Math.hypot(...a);

/** A ray that comes from far away, parallel to the x axis, with impact parameter b. */
function incoming(b: number, distance: number) {
  const position: Vec3 = [-Math.sqrt(distance * distance - b * b), b, 0];
  return { position, velocity: [1, 0, 0] as Vec3 };
}

function traceIncoming(b: number, distance = DEFAULT_TRACE.escapeRadius) {
  const { position, velocity } = incoming(b, distance);
  return traceRay(position, velocity, { ...DEFAULT_TRACE, escapeRadius: distance });
}

describe('fate of a ray, with the step settings of the renderer', () => {
  test('the critical impact parameter is 2.598', () => {
    expect(CRITICAL_IMPACT).toBeCloseTo(2.598, 3);
  });

  test.each([0, 1, 2, 2.5, 2.59, 2.597])('impact parameter %f is captured', (b) => {
    expect(traceIncoming(b).fate).toBe('captured');
  });

  test.each([2.599, 2.61, 2.7, 3, 5, 20])('impact parameter %f escapes', (b) => {
    expect(traceIncoming(b).fate).toBe('escaped');
  });
});

describe('deflection', () => {
  const deflection = (b: number, distance: number) => {
    const { velocity } = traceIncoming(b, distance);
    return Math.atan2(-velocity[1], velocity[0]);
  };

  test('at impact parameter 100 it is within 2% of 2/b', () => {
    expect(Math.abs(deflection(100, 1e4) / (2 / 100) - 1)).toBeLessThan(0.02);
  });

  test('at impact parameter 100 it also has the second-order term 15π/16b²', () => {
    const expected = 2 / 100 + (15 * Math.PI) / 16 / 100 ** 2;
    expect(Math.abs(deflection(100, 1e4) / expected - 1)).toBeLessThan(0.001);
  });
});

test('a photon at r = 1.5 moving tangentially stays on the orbit for one revolution', () => {
  let position: Vec3 = [1.5, 0, 0];
  let velocity: Vec3 = [0, 1, 0];
  const h2 = 1.5 ** 2;
  let turned = 0;
  let worst = 0;
  while (turned < 2 * Math.PI) {
    const before = Math.atan2(position[1], position[0]);
    [position, velocity] = rk4Step(position, velocity, h2, stepLength(1.5, DEFAULT_TRACE.stepSize));
    const after = Math.atan2(position[1], position[0]);
    turned += (after - before + 2 * Math.PI) % (2 * Math.PI);
    worst = Math.max(worst, Math.abs(length(position) - 1.5));
  }
  expect(worst).toBeLessThan(0.01);
});

test('steps are shorter near the photon sphere than on either side of it', () => {
  expect(stepLength(1.5, 0.2)).toBeLessThan(stepLength(1.1, 0.2));
  expect(stepLength(1.5, 0.2) / 1.5).toBeLessThan(stepLength(6, 0.2) / 6 / 2);
});

describe('a camera at rest close to the hole', () => {
  const at = (r: number, angle: number) => {
    const position: Vec3 = [r, 0, 0];
    return traceRay(
      position,
      launch(position, [-Math.cos(angle), Math.sin(angle), 0]),
      DEFAULT_TRACE,
    );
  };

  test('a launched ray has the impact parameter r sin(angle) / sqrt(1 - 1/r)', () => {
    const v = launch([8, 0, 0], [-Math.cos(0.3), Math.sin(0.3), 0]);
    expect(8 * v[1]).toBeCloseTo((8 * Math.sin(0.3)) / Math.sqrt(1 - 1 / 8), 10);
  });

  test.each([4, 8, 14, 40])('at r = %f the shadow ends at the predicted angle', (r) => {
    const edge = shadowAngle(r);
    expect(at(r, edge * 0.998).fate).toBe('captured');
    expect(at(r, edge * 1.002).fate).toBe('escaped');
  });
});

describe('rays that start inside the photon sphere', () => {
  const trace = (r: number, velocity: Vec3) => traceRay([r, 0, 0], velocity, DEFAULT_TRACE);

  test.each([1.4, 1, 0.5, 0.05])('straight outwards from r = %f they escape', (r) => {
    expect(trace(r, [1, 0, 0]).fate).toBe('escaped');
  });

  test.each([1.4, 1, 0.5])('inwards from r = %f they are lost at once', (r) => {
    expect(trace(r, [-1, 0.2, 0])).toMatchObject({ fate: 'captured', steps: 0 });
  });

  test('outwards, but with a larger impact parameter than the critical one, they fall back', () => {
    expect(trace(1, [1, CRITICAL_IMPACT * 1.02, 0]).fate).toBe('captured');
    expect(trace(1, [1, CRITICAL_IMPACT * 0.98, 0]).fate).toBe('escaped');
  });

  test('a very fast start does not jump over anything', () => {
    // Close to the direction from which no light comes, the velocity grows without limit
    expect(trace(0.5, [Math.hypot(1, 300), 300, 0]).fate).toBe('captured');
  });
});
