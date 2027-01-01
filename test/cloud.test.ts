import { describe, expect, test } from 'vitest';
import type { Pose } from '../src/core/camera';
import {
  PARCELS,
  STRIDE,
  advanceCloud,
  cloudTemperature,
  dropCloud,
  parcelEnergy,
  parcelShape,
  parcelShift,
  pick,
  type Cloud,
} from '../src/physics/cloud';
import { ISCO, orbitalSpeed, shiftFactor, temperatureProfile } from '../src/physics/disk';

/** One of the numbers of all parcels that are still there. */
const column = (cloud: Cloud, offset: number) =>
  Array.from({ length: cloud.parcels.length / STRIDE }, (_, i) => i * STRIDE)
    .filter((i) => cloud.parcels[i]! > 0)
    .map((i) => cloud.parcels[i + offset]!);
const radii = (cloud: Cloud) => column(cloud, 0);
const angles = (cloud: Cloud) => column(cloud, 2);
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const spread = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (share: number) => sorted[Math.floor(share * (sorted.length - 1))]!;
  return at(0.9) - at(0.1);
};
function run(cloud: Cloud, time: number, step = 0.25) {
  for (let t = 0; t < time - 1e-9; t += step) advanceCloud(cloud, step);
  return cloud;
}
const single = (r: number, dragTime = Infinity) => dropCloud(r, 0.3, { parcels: 1, size: 0, dragTime });

describe('a parcel without drag', () => {
  test.each([3.5, 6, 12])('on the circular orbit at r = %f stays there for 1000 rs/c', (r) => {
    const cloud = run(single(r), 1000);
    expect(radii(cloud)[0]).toBeCloseTo(r, 6);
    expect(angles(cloud)[0]! - 0.3).toBeCloseTo(orbitalSpeed(r) * 1000, 4);
  });

  test('keeps energy and angular momentum on a stretched orbit', () => {
    const cloud = single(8);
    cloud.parcels[1] = 0.05;
    const energy = parcelEnergy(cloud.parcels, 0);
    const momentum = cloud.parcels[3]!;
    let [low, high] = [8, 8];
    for (let i = 0; i < 4000; i++) {
      advanceCloud(cloud, 0.25);
      low = Math.min(low, radii(cloud)[0]!);
      high = Math.max(high, radii(cloud)[0]!);
    }
    expect(high - low).toBeGreaterThan(2);
    expect(parcelEnergy(cloud.parcels, 0)).toBeCloseTo(energy, 7);
    expect(cloud.parcels[3]).toBe(momentum);
  });

  test('just inside r = 3 a small push is enough to fall in, outside it is not', () => {
    const pushed = (r: number) => {
      const cloud = single(r);
      cloud.parcels[1] = -0.005;
      return run(cloud, 400);
    };
    expect(radii(pushed(2.9))).toHaveLength(0);
    expect(radii(pushed(3.4))[0]).toBeGreaterThan(3);
  });
});

describe('a cloud with drag', () => {
  test('starts as a round blob where it was dropped', () => {
    const cloud = dropCloud(8, 2);
    expect(radii(cloud)).toHaveLength(PARCELS);
    expect(mean(radii(cloud))).toBeCloseTo(8, 1);
    expect(mean(angles(cloud))).toBeCloseTo(2, 1);
    expect(spread(angles(cloud)) * 8).toBeCloseTo(spread(radii(cloud)), 0);
  });

  test('sinks steadily', () => {
    const cloud = dropCloud(8, 0);
    let last = mean(radii(cloud));
    for (let i = 0; i < 9; i++) {
      run(cloud, 10);
      const now = mean(radii(cloud));
      expect(now).toBeLessThan(last);
      last = now;
    }
  });

  test('is pulled into a stream: it grows longer, and its inner end runs ahead', () => {
    const cloud = dropCloud(8, 0);
    const length = () => Math.hypot(spread(radii(cloud)), spread(angles(cloud)) * mean(radii(cloud)));
    const start = length();
    run(cloud, 32); // 8 seconds at the default flow speed
    expect(length()).toBeGreaterThan(1.4 * start);
    run(cloud, 48);
    expect(length()).toBeGreaterThan(5 * start);
    const [r, a] = [radii(cloud), angles(cloud)];
    const [mr, ma] = [mean(r), mean(a)];
    const together = mean(r.map((v, i) => (v - mr) * (a[i]! - ma)));
    expect(together / Math.sqrt(mean(r.map((v) => (v - mr) ** 2)) * mean(a.map((v) => (v - ma) ** 2)))).toBeLessThan(-0.8);
  });

  test.each([5, 6, 8, 11])('dropped at r = %f nearly all of it is gone after 20 to 40 s at 4 rs/c per second', (r) => {
    const cloud = dropCloud(r, 0);
    let time = 0;
    while (radii(cloud).length > 0.1 * PARCELS && time < 400) {
      advanceCloud(cloud, 0.25);
      time += 0.25;
    }
    expect(time / 4).toBeGreaterThan(20);
    expect(time / 4).toBeLessThan(40);
  });

  test('dropped at the inner edge it falls in, without numbers that are not finite', () => {
    const cloud = dropCloud(3.02, 0);
    for (let t = 0; t < 200; t++) {
      advanceCloud(cloud, 1);
      expect(cloud.parcels.every(Number.isFinite)).toBe(true);
    }
    expect(radii(cloud).length).toBeLessThan(0.1 * PARCELS);
    expect(cloud.left).toBe(radii(cloud).length);
  });

  test('a long pause between two frames gives the same result as short steps', () => {
    const [a, b] = [dropCloud(6, 0), dropCloud(6, 0)];
    advanceCloud(a, 12);
    run(b, 12, 0.05);
    expect(mean(radii(a))).toBeCloseTo(mean(radii(b)), 4);
  });
});

describe('shape of a parcel', () => {
  // On the map with the angle across and log r down
  const shapes = (cloud: Cloud) =>
    Array.from({ length: PARCELS }, (_, i) => i)
      .filter((i) => cloud.parcels[i * STRIDE]! > 0)
      .map((i) => parcelShape(cloud, i));
  const area = ([a, , c]: [number, number, number]) => a * c;

  test('at first all are round and overlap with their neighbours', () => {
    const fresh = shapes(dropCloud(8, 1));
    for (const [a, , c] of fresh) {
      expect(a / c).toBeGreaterThan(0.5);
      expect(a / c).toBeLessThan(2);
    }
    expect(Math.abs(mean(fresh.map(([a, b]) => b / a)))).toBeLessThan(0.05);
  });

  test('they stretch with the stream, along it', () => {
    const cloud = dropCloud(8, 1);
    const before = mean(shapes(cloud).map(area));
    run(cloud, 80);
    const after = shapes(cloud);
    expect(mean(after.map(area))).toBeGreaterThan(1.5 * before);
    // Further ahead is further in: the angle goes up while log r goes down
    expect(mean(after.map(([a, b]) => b / a))).toBeLessThan(-0.1);
  });

  test('stay finite and limited, also when a neighbour is gone or far ahead', () => {
    const cloud = dropCloud(5, 1);
    for (let t = 0; t < 30; t++) {
      run(cloud, 5);
      for (const shape of shapes(cloud))
        for (const value of shape) {
          expect(Number.isFinite(value)).toBe(true);
          expect(Math.abs(value)).toBeLessThan(0.5);
        }
    }
  });
});

describe('temperature of the cloud', () => {
  test('rises on the way in and with the time since the drop', () => {
    for (let r = 12; r > 1.2; r -= 0.1)
      expect(cloudTemperature(r - 0.1, 50)).toBeGreaterThan(cloudTemperature(r, 50));
    expect(cloudTemperature(8, 30)).toBeGreaterThan(cloudTemperature(8, 0));
  });

  test('a fresh cloud is cooler than the disk around it, a heated one is hotter', () => {
    expect(cloudTemperature(8, 0)).toBeLessThan(0.6 * temperatureProfile(8, ISCO));
    expect(cloudTemperature(4, 80)).toBeGreaterThan(1.2 * temperatureProfile(4, ISCO));
  });

  test('far out, a heated cloud has the temperature of the disk', () => {
    expect(cloudTemperature(3e4, 1e4) / temperatureProfile(3e4, ISCO)).toBeCloseTo(1, 2);
  });
});

describe('shift of light from a parcel', () => {
  test('on a circular orbit it is that of the disk', () => {
    for (const r of [3.2, 6, 20])
      for (const h of [-4, 0, 2.5]) {
        const [, , , momentum] = single(r).parcels;
        // A circular orbit has no radial part, so that of the ray does not matter
        for (const radial of [-0.7, 0, 0.9])
          expect(parcelShift(r, 0, momentum!, radial, h)).toBeCloseTo(shiftFactor(r, h, 1e12), 9);
      }
  });

  test('from gas that falls straight in, light sent straight out has 1 - sqrt(1/r)', () => {
    // The ray is traced backwards, so it runs inwards
    for (const r of [1.1, 2, 8]) expect(parcelShift(r, -Math.sqrt(1 / r), 0, -1, 0)).toBeCloseTo(1 - Math.sqrt(1 / r), 9);
  });

  test('vanishes at the horizon', () => {
    expect(parcelShift(1.02, -0.9, 1.7, -1, 0)).toBeLessThan(0.02);
  });
});

describe('which gas is under a finger', () => {
  const pose = (change: Partial<Pose>): Pose => ({
    azimuth: 0,
    elevation: Math.PI / 2,
    distance: 200,
    fieldOfView: 0.16,
    lookRight: 0,
    lookUp: 0,
    roll: 0,
    ...change,
  });
  const edge = Math.tan(0.08);

  test.each([4, 8, 11.5])('from straight above, light from r = %f is seen at r sqrt(1 + 1/r)', (r) => {
    // Beloborodov's approximation, good to one percent here
    const apparent = r * Math.sqrt(1 + 1 / r);
    const ndc = Math.tan(Math.asin((apparent * Math.sqrt(1 - 1 / 200)) / 200)) / edge;
    const right = pick(pose({}), 1, ndc, 0, 12)!;
    expect(Math.hypot(right[0], right[2]) / r).toBeCloseTo(1, 1);
    expect(Math.abs(Math.hypot(right[0], right[2]) / r - 1)).toBeLessThan(0.01);
    // The picture's right is +x and its top is -z for this camera
    expect(right[0]).toBeGreaterThan(0.99 * r);
    expect(right[1]).toBe(0);
    const top = pick(pose({}), 1, 0, ndc, 12)!;
    expect(top[2]).toBeLessThan(-0.98 * r);
  });

  test('nothing in the middle of the hole or outside the disk', () => {
    expect(pick(pose({}), 1, 0, 0, 12)).toBeNull();
    expect(pick(pose({}), 1, 0.95, 0, 12)).toBeNull();
    expect(pick(pose({}), 1, 0.95, 0, 20)).not.toBeNull();
  });

  test('above the hole it finds the far side, although a straight line would miss the disk', () => {
    const low = pose({ elevation: 0.1, distance: 20, fieldOfView: 0.7 });
    // 0.2 rad above the centre is 0.1 rad above the plane of the disk
    const hit = pick(low, 1, 0, Math.tan(0.2) / Math.tan(0.35), 12)!;
    expect(hit[2]).toBeLessThan(-ISCO);
    expect(Math.abs(hit[0])).toBeLessThan(1e-6);
  });

  test('takes the first point on the way, not one behind it', () => {
    const low = pose({ elevation: 0.3, distance: 20, fieldOfView: 0.9 });
    const hit = pick(low, 1, 0, -Math.tan(0.15) / Math.tan(0.45), 12)!;
    expect(hit[2]).toBeGreaterThan(ISCO);
  });
});
