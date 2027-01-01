import { expect, test } from 'vitest';
import { fallExposure } from '../src/core/fallCamera';
import { fallAt, hovering, launchFrom, movingShadowAngle } from '../src/physics/fall';

/** Observed over emitted bolometric intensity at the edge of the shadow. */
const gain = (r: number, state: ReturnType<typeof fallAt>) => {
  const edge = movingShadowAngle(r, state.motion);
  return launchFrom([r, 0, 0], [-Math.cos(edge), Math.sin(edge), 0], state.motion).shift ** 4;
};

test('the exposure starts at 1 and follows the light without a jump', () => {
  let last = fallExposure(20, fallAt(20, 0), true);
  expect(last).toBeCloseTo(1, 12);
  for (let t = 0.05; t < 18; t += 0.05) {
    const now = fallExposure(20, fallAt(20, t), true);
    expect(now / last).toBeGreaterThan(0.9);
    expect(now).toBeLessThanOrEqual(last * 1.0001);
    last = now;
  }
});

test('light at the edge of the shadow still gets brighter, but stays within reach of the tone curve', () => {
  const start = gain(20, { ...fallAt(20, 0), motion: hovering(20) });
  for (const seconds of [5, 10, 15]) {
    const state = fallAt(20, seconds);
    const seen = (gain(state.r, state) * fallExposure(20, state, true)) / start;
    expect(seen).toBeGreaterThan(1);
    expect(seen).toBeLessThan(12);
  }
});

test('without the Doppler effect nothing gets brighter, so nothing is stopped down', () => {
  expect(fallExposure(20, fallAt(20, 12), false)).toBe(1);
});

test('at the end it goes to zero', () => {
  expect(fallExposure(20, fallAt(20, 100), true)).toBe(0);
  expect(fallExposure(20, fallAt(20, 100), false)).toBe(0);
});
