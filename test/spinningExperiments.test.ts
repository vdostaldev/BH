import { describe, expect, test } from 'vitest';
import type { Pose } from '../src/core/camera';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { Experiments } from '../src/experiments';
import { STRIDE, advanceCloud, dropCloud, parcelEnergy, parcelShift, pick } from '../src/physics/cloud';
import { criticalImpact, horizonRadius, iscoRadius, orbitalSpeed, shiftFactor } from '../src/physics/kerr';
import { launchFan, type Photon } from '../src/physics/photons';
import type { Vec3 } from '../src/physics/schwarzschild';

const SPIN = 0.9;
const single = (r: number, spin = SPIN) =>
  dropCloud(r, 0.3, { parcels: 1, size: 0, dragTime: Infinity, spin });

describe('a parcel around a spinning hole', () => {
  test.each([1.3, 3, 8])('on the circular orbit at r = %f stays there', (r) => {
    const cloud = single(r);
    for (let i = 0; i < 1200; i++) advanceCloud(cloud, 0.1, SPIN);
    expect(cloud.parcels[0]).toBeCloseTo(r, 4);
    expect((cloud.parcels[2]! - 0.3) / (orbitalSpeed(r, SPIN) * 120)).toBeCloseTo(1, 4);
  });

  test('keeps its energy on a stretched orbit', () => {
    const cloud = single(6);
    cloud.parcels[1] = 0.05;
    const energy = parcelEnergy(cloud.parcels, 0, SPIN);
    let [low, high] = [6, 6];
    for (let i = 0; i < 2000; i++) {
      advanceCloud(cloud, 0.25, SPIN);
      low = Math.min(low, cloud.parcels[0]!);
      high = Math.max(high, cloud.parcels[0]!);
    }
    expect(high - low).toBeGreaterThan(1);
    expect(parcelEnergy(cloud.parcels, 0, SPIN)).toBeCloseTo(energy, 6);
  });

  test('a small push is enough to fall in only inside the innermost stable orbit', () => {
    const left = (r: number) => {
      const cloud = single(iscoRadius(SPIN) + 0.02);
      const other = single(r);
      cloud.parcels.set(other.parcels);
      cloud.parcels[1] = -0.003;
      for (let i = 0; i < 2000; i++) advanceCloud(cloud, 0.1, SPIN);
      return cloud.left;
    };
    expect(left(iscoRadius(SPIN) * 1.25)).toBe(1);
    // Dropped there it would start further out, so this orbit is made by hand
    const inside = single(iscoRadius(SPIN) + 0.011);
    inside.parcels[1] = -0.03;
    for (let i = 0; i < 2000; i++) advanceCloud(inside, 0.1, SPIN);
    expect(inside.left).toBe(0);
  });

  test('has the light of the disk on a circular orbit', () => {
    for (const r of [1.3, 3, 8]) {
      const momentum = single(r).parcels[3]!;
      for (const h of [-4, 0, 3])
        expect(parcelShift(r, 0, momentum, 0.4, h, SPIN)).toBeCloseTo(shiftFactor(r, h, SPIN, 1), 6);
    }
  });

  test('a whole cloud sinks in, and every number stays finite', () => {
    const cloud = dropCloud(4, 0, { spin: 0.998 });
    for (let i = 0; i < 3000 && cloud.left; i++) {
      advanceCloud(cloud, 0.25, 0.998);
      expect(cloud.parcels.every(Number.isFinite)).toBe(true);
      for (let k = 0; k < cloud.parcels.length; k += STRIDE)
        if (cloud.parcels[k]) expect(cloud.parcels[k]).toBeGreaterThan(horizonRadius(0.998));
    }
    expect(cloud.left).toBe(0);
  });
});

const pose: Pose = { azimuth: 0.4, elevation: 0.35, distance: 20, fieldOfView: 0.8, lookRight: 0, lookUp: 0, roll: 0 };

describe('a tap next to a spinning hole', () => {
  test('hits the disk where it does without spin, far from the hole', () => {
    const [still, spinning] = [0, 0.9].map((spin) => pick(pose, 1.4, -0.6, -0.1, 12, undefined, spin)!);
    expect(Math.hypot(...still!)).toBeGreaterThan(5);
    still!.forEach((v, i) => expect(Math.abs(v - spinning![i]!)).toBeLessThan(0.35));
  });

  test('reaches gas inside r = 3, which is only there with spin', () => {
    const inner = (spin: number) => {
      let least = Infinity;
      for (let x = -0.4; x <= 0.4; x += 0.02) {
        const hit = pick(pose, 1.4, x, -0.05, 12, undefined, spin);
        if (hit) least = Math.min(least, Math.hypot(...hit));
      }
      return least;
    };
    expect(inner(0)).toBeGreaterThan(3);
    expect(inner(0.998)).toBeLessThan(2.5);
  });
});

const UP: Vec3 = [0, 1, 0];
const last = ({ path }: Photon) => [...path.slice(-4)];

describe('rays around a spinning hole', () => {
  test('with next to no spin they are those without', () => {
    const [still, spinning] = [0, 1e-7].map((spin) => launchFan([-10, 1, 6], [1, 0, -0.1], UP, 1, spin)[0]!);
    expect(spinning!.fate).toBe(still!.fate);
    expect(spinning!.bending).toBeCloseTo(still!.bending, 2);
    // Both lines end at about the same distance, after about the same time
    expect(last(spinning!)[3]! / last(still!)[3]!).toBeCloseTo(1, 1);
  });

  test('a ray that runs with the hole gets by where one against it falls in', () => {
    // The gas turns from +z towards +x, so a ray along +x at positive z runs with it
    const from = (z: number) => launchFan([-1e4, 0, z], [1, 0, 0], UP, 1, SPIN)[0]!.fate;
    const withIt = criticalImpact(SPIN, 'prograde');
    const against = criticalImpact(SPIN, 'retrograde');
    expect(from(withIt * 1.01)).toBe('escaped');
    expect(from(withIt * 0.99)).toBe('captured');
    expect(from(-against * 1.01)).toBe('escaped');
    expect(from(-against * 0.99)).toBe('captured');
  });

  test('nothing starts where nobody can stand still', () => {
    expect(launchFan([0.9, 0, 0], [1, 0, 0], UP, 25, SPIN)).toEqual([]);
    expect(launchFan([1.5, 0, 0], [1, 0, 0], UP, 25, SPIN)).toHaveLength(25);
  });
});

describe('free fall', () => {
  const settings = { ...DEFAULT_SETTINGS, spin: SPIN };
  const input = { seconds: 0.1, orbit: pose, width: 600, height: 400, settings };

  test('does not start with spin and says why', () => {
    const experiments = new Experiments();
    experiments.step(input);
    experiments.startFall();
    expect(experiments.falling).toBe(false);
    expect(experiments.status()?.join()).toMatch(/spin/i);
    for (let i = 0; i < 100; i++) experiments.step(input);
    expect(experiments.status()).toBeNull();
  });

  test('ends when the hole starts to spin', () => {
    const experiments = new Experiments();
    experiments.step({ ...input, settings: DEFAULT_SETTINGS });
    experiments.startFall();
    expect(experiments.falling).toBe(true);
    const frame = experiments.step(input);
    expect(experiments.falling).toBe(false);
    expect(frame.pose).toEqual(pose);
  });
});
