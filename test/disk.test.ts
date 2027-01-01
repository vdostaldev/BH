import { describe, expect, test } from 'vitest';
import { CRITICAL_IMPACT, launch, type Vec3 } from '../src/physics/schwarzschild';
import {
  ISCO,
  orbitalSpeed,
  shiftFactor,
  temperatureProfile,
} from '../src/physics/disk';

const FAR = 1e9;

describe('orbits', () => {
  test('the disk starts at the innermost stable orbit, r = 3', () => {
    expect(ISCO).toBe(3);
  });

  test('inner gas goes round faster, by r to the power -3/2', () => {
    expect(orbitalSpeed(3) / orbitalSpeed(12)).toBeCloseTo(8, 10);
  });

  test('gas at r = 3 moves at half the speed of light past an observer at rest there', () => {
    expect((orbitalSpeed(3) * 3) / Math.sqrt(1 - 1 / 3)).toBeCloseTo(0.5, 10);
  });
});

describe('shift factor g', () => {
  test('seen from above only time dilation is left: sqrt(1 - 1.5/r)', () => {
    expect(shiftFactor(6, 0, FAR)).toBeCloseTo(Math.sqrt(1 - 1.5 / 6), 8);
  });

  test('light leaving forwards and backwards from r = 3 has g = √2 and √2/3', () => {
    // Impact parameter of a ray that starts along the orbit
    const b = 3 / Math.sqrt(1 - 1 / 3);
    expect(shiftFactor(3, -b, FAR)).toBeCloseTo(Math.SQRT2, 8);
    expect(shiftFactor(3, b, FAR)).toBeCloseTo(Math.SQRT2 / 3, 8);
  });

  test('gas that comes towards the camera is the brighter side', () => {
    // Camera on the +z axis. Gas turns around +y, from +z towards +x, so at x < 0
    // it comes closer. A ray to the left must therefore give g above that to the right.
    const camera: Vec3 = [0, 0, 20];
    const angularMomentum = (x: number) => {
      const v = launch(camera, [x, 0, -Math.sqrt(1 - x * x)]);
      return camera[2] * v[0];
    };
    expect(shiftFactor(6, angularMomentum(-0.2), 20)).toBeGreaterThan(1);
    expect(shiftFactor(6, angularMomentum(0.2), 20)).toBeLessThan(1);
  });

  test('a camera deep in the hole\'s gravity sees everything shifted to blue', () => {
    expect(shiftFactor(6, 0, 10) / shiftFactor(6, 0, FAR)).toBeCloseTo(1 / Math.sqrt(0.9), 8);
  });

  test('stays positive for every ray that can reach the disk', () => {
    for (let r = 3; r < 30; r += 0.5)
      for (const s of [-1, 1]) {
        const widest = Math.max(r / Math.sqrt(1 - 1 / r), CRITICAL_IMPACT);
        expect(shiftFactor(r, s * widest, FAR)).toBeGreaterThan(0);
      }
  });
});

describe('temperature', () => {
  test('is zero at the inner edge, peaks at 49/36 of it and then falls', () => {
    expect(temperatureProfile(3, 3)).toBe(0);
    expect(temperatureProfile((49 / 36) * 3, 3)).toBeCloseTo(1, 10);
    expect(temperatureProfile(3.9, 3)).toBeLessThan(1);
    expect(temperatureProfile(4.3, 3)).toBeLessThan(1);
  });

  test('far out it falls as r to the power -3/4', () => {
    expect(temperatureProfile(4e6, 3) / temperatureProfile(1e6, 3)).toBeCloseTo(4 ** -0.75, 3);
  });
});
