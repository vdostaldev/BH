import { describe, expect, test } from 'vitest';
import {
  FADE_RADII,
  fallAt,
  fallingIn,
  hovering,
  launchFrom,
  movingShadowAngle,
  properTimeLeft,
  radiusAfter,
  speedPastHovering,
} from '../src/physics/fall';
import {
  CRITICAL_IMPACT,
  DEFAULT_TRACE,
  launch,
  shadowAngle,
  traceRay,
  type Vec3,
} from '../src/physics/schwarzschild';

const degrees = (radians: number) => (radians * 180) / Math.PI;
/** Direction at `angle` from straight at the hole, for an observer on the x axis. */
const towards = (angle: number): Vec3 => [-Math.cos(angle), Math.sin(angle), 0];
const at = (r: number): Vec3 => [r, 0, 0];

describe('free fall from rest at infinity', () => {
  test('dr/dτ = -sqrt(1/r)', () => {
    for (const tau of [0, 10, 40, 59]) {
      const r = radiusAfter(20, tau);
      const slope = (radiusAfter(20, tau + 1e-5) - radiusAfter(20, tau - 1e-5)) / 2e-5;
      expect(slope).toBeCloseTo(-Math.sqrt(1 / r), 5);
    }
  });

  test('two thirds of rs/c are left at the horizon, and none at the centre', () => {
    expect(properTimeLeft(1)).toBeCloseTo(2 / 3, 12);
    expect(radiusAfter(20, properTimeLeft(20))).toBeCloseTo(0, 6);
    expect(radiusAfter(20, properTimeLeft(20) - properTimeLeft(1))).toBeCloseTo(1, 10);
  });

  test('passes an observer hovering at r = 4 at half the speed of light', () => {
    expect(speedPastHovering(fallingIn(4))).toBeCloseTo(0.5, 12);
    expect(speedPastHovering(hovering(4))).toBe(0);
  });
});

describe('light seen by a moving observer', () => {
  test('at rest it is the launch that the renderer used so far', () => {
    for (const r of [1.2, 3, 20])
      for (const angle of [0, 0.4, 1.9, 3]) {
        const { velocity, shift } = launchFrom(at(r), towards(angle), hovering(r));
        launch(at(r), towards(angle)).forEach((v, i) => expect(velocity[i]).toBeCloseTo(v, 12));
        expect(shift).toBeCloseTo(1 / Math.sqrt(1 - 1 / r), 12);
      }
  });

  test('agrees with the aberration and Doppler formulas of special relativity', () => {
    for (const r of [1.3, 2, 5, 20])
      for (const share of [0.3, 1])
        for (const angle of [0, 0.3, 1.2, 2.5, Math.PI]) {
          const motion = fallingIn(r, share);
          const b = speedPastHovering(motion);
          expect(b).toBeGreaterThan(0);
          // The same light as an observer at rest at the same place sees it
          const still = Math.acos((Math.cos(angle) - b) / (1 - b * Math.cos(angle)));
          const doppler = Math.sqrt(1 - b * b) / (1 - b * Math.cos(angle));
          const moving = launchFrom(at(r), towards(angle), motion);
          const rest = launchFrom(at(r), towards(still), hovering(r));
          moving.velocity.forEach((v, i) => expect(v).toBeCloseTo(rest.velocity[i]!, 9));
          expect(moving.shift).toBeCloseTo(rest.shift * doppler, 9);
        }
  });

  test('inside and outside, the ray is a light ray with energy 1 far away', () => {
    for (const r of [0.05, 0.4, 1, 1.5, 7])
      for (const angle of [1.7, 2.2, 3]) {
        const { velocity } = launchFrom(at(r), towards(angle), fallingIn(r));
        const impact = r * velocity[1];
        expect(velocity[0] ** 2 + ((1 - 1 / r) * impact ** 2) / r ** 2).toBeCloseTo(1, 9);
      }
  });

  test('at the horizon, light from straight behind arrives at half its frequency', () => {
    expect(launchFrom(at(1), towards(Math.PI), fallingIn(1)).shift).toBeCloseTo(0.5, 12);
  });

  test('inside the horizon nothing comes from straight ahead', () => {
    for (const r of [0.99, 0.5, 0.05]) {
      const { velocity, shift } = launchFrom(at(r), towards(0), fallingIn(r));
      expect(shift).toBe(0);
      expect(traceRay(at(r), velocity, DEFAULT_TRACE).fate).toBe('captured');
    }
  });

  test('inside the horizon, light from behind comes from the sky', () => {
    for (const r of [0.99, 0.5, 0.05]) {
      const { velocity } = launchFrom(at(r), towards(Math.PI), fallingIn(r));
      const traced = traceRay(at(r), velocity, DEFAULT_TRACE);
      expect(traced.fate).toBe('escaped');
      expect(traced.velocity[0]).toBeCloseTo(1, 6);
      expect(traced.velocity[1]).toBeCloseTo(0, 6);
    }
  });
});

describe('edge of the shadow for a falling observer', () => {
  test('is 42.1° from straight ahead at the horizon, where the impact parameter is tan(half the angle from behind)', () => {
    const edge = movingShadowAngle(1, fallingIn(1));
    expect(degrees(edge)).toBeCloseTo(42.1, 1);
    expect(edge).toBeCloseTo(Math.PI - 2 * Math.atan(CRITICAL_IMPACT), 12);
  });

  test('at rest it is the known angle, also inside the photon sphere', () => {
    for (const r of [1.6, 3, 20]) expect(movingShadowAngle(r, hovering(r))).toBeCloseTo(shadowAngle(r), 10);
    expect(movingShadowAngle(1.2, hovering(1.2))).toBeCloseTo(Math.PI - shadowAngle(1.2), 10);
  });

  test('outside, it is the angle at rest after aberration', () => {
    for (const r of [1.51, 2, 5, 20]) {
      const b = Math.sqrt(1 / r);
      const c = Math.cos(shadowAngle(r));
      expect(Math.cos(movingShadowAngle(r, fallingIn(r)))).toBeCloseTo((c + b) / (1 + b * c), 9);
    }
  });

  test('grows all the way and reaches half of the sky at the centre', () => {
    let last = 0;
    for (let r = 20; r > 0.001; r *= 0.97) {
      const angle = movingShadowAngle(r, fallingIn(r));
      expect(angle).toBeGreaterThan(last);
      last = angle;
    }
    expect(degrees(last)).toBeGreaterThan(87);
    expect(degrees(last)).toBeLessThan(90);
  });

  test.each([5, 1.5, 1.2, 1, 0.4, 0.1, 0.05])('at r = %f traced rays change their fate there', (r) => {
    const motion = fallingIn(r);
    const edge = movingShadowAngle(r, motion);
    const fate = (angle: number) =>
      traceRay(at(r), launchFrom(at(r), towards(angle), motion).velocity, DEFAULT_TRACE).fate;
    expect(fate(edge * 0.995)).toBe('captured');
    expect(fate(edge * 1.005)).toBe('escaped');
    for (let angle = 0; angle < edge * 0.995; angle += 0.05) expect(fate(angle)).toBe('captured');
    for (let angle = Math.PI; angle > edge * 1.005; angle -= 0.05) expect(fate(angle)).toBe('escaped');
  });
});

describe('the fall on screen', () => {
  const seconds = (from: number, to: number) => {
    let t = 0;
    while (fallAt(from, t).r > to) t += 0.01;
    return t;
  };

  test('starts at rest where the camera is', () => {
    const start = fallAt(20, 0);
    expect(start.r).toBe(20);
    expect(speedPastHovering(start.motion)).toBe(0);
    expect(start.brightness).toBe(1);
  });

  test('soon has the speed of free fall, and never more', () => {
    for (let t = 0; t < 2; t += 0.1) {
      const { r, motion } = fallAt(20, t);
      expect(motion.infall).toBeLessThanOrEqual(Math.sqrt(1 / r) + 1e-12);
    }
    const later = fallAt(20, 2);
    expect(later.motion.energy).toBe(1);
    expect(later.motion.infall).toBeCloseTo(Math.sqrt(1 / later.r), 12);
  });

  test('takes 15 to 25 seconds from r = 20, most of it close to the hole', () => {
    const whole = seconds(20, FADE_RADII[0]);
    expect(whole).toBeGreaterThan(15);
    expect(whole).toBeLessThan(25);
    expect(seconds(20, 3)).toBeLessThan(0.5 * whole);
  });

  test('radius, speed and passing time belong together', () => {
    for (const t of [0.3, 1, 5, 15]) {
      const h = 1e-4;
      const [before, now, after] = [fallAt(20, t - h), fallAt(20, t), fallAt(20, t + h)];
      const perSecond = (after.r - before.r) / (2 * h);
      expect(perSecond / (-now.motion.infall * now.rate)).toBeCloseTo(1, 5);
    }
  });

  test('fades to black before the centre and then stays there', () => {
    expect(fallAt(20, seconds(20, FADE_RADII[0]) - 0.1).brightness).toBe(1);
    const end = fallAt(20, 1000);
    expect(end.brightness).toBe(0);
    expect(end.r).toBe(FADE_RADII[1]);
    expect(end.ended).toBe(true);
    expect(end.rate).toBe(0);
  });

  test('can start close to the horizon', () => {
    for (let t = 0; t < 30; t += 0.05) {
      const { r, motion } = fallAt(1.1, t);
      expect(Number.isFinite(motion.energy)).toBe(true);
      expect(motion.energy ** 2 - motion.infall ** 2).toBeCloseTo(1 - 1 / r, 9);
    }
  });
});
