import { describe, expect, test } from 'vitest';
import { fanSpread, launchFan, pointAt, summarise, type Photon } from '../src/physics/photons';
import { CRITICAL_IMPACT, type Vec3 } from '../src/physics/schwarzschild';

const UP: Vec3 = [0, 1, 0];
const points = (photon: Photon) =>
  Array.from({ length: photon.path.length / 4 }, (_, i) => [...photon.path.subarray(i * 4, i * 4 + 4)]);

/** One ray that comes from far away along +x with impact parameter b. */
const incoming = (b: number) => launchFan([-1e4, 0, b], [1, 0, 0], UP, 1)[0]!;

describe('a single ray', () => {
  test.each([0, 1, 2.5, 2.59])('with impact parameter %f falls in', (b) => {
    const photon = incoming(b);
    expect(photon.fate).toBe('captured');
    const [x, , z] = points(photon).at(-1)!;
    expect(Math.hypot(x!, z!)).toBeLessThan(1.05);
  });

  test.each([2.61, 3, 10])('with impact parameter %f escapes', (b) => {
    expect(incoming(b).fate).toBe('escaped');
  });

  test('is bent by 2/b when it passes far out', () => {
    for (const b of [100, 300]) {
      const expected = 2 / b + (15 * Math.PI) / 16 / b ** 2;
      expect(incoming(b).bending / expected).toBeCloseTo(1, 2);
    }
  });

  test('just outside the critical impact parameter it goes round and counts every turn', () => {
    // Strong deflection limit (Bozza 2002)
    const excess = 1e-5;
    const expected = -Math.log(excess) + Math.log(216 * (7 - 4 * Math.sqrt(3))) - Math.PI;
    expect(expected).toBeGreaterThan(3.5 * Math.PI);
    const b = CRITICAL_IMPACT * (1 + excess);
    // 1e4 away the launch has to correct for the slower clock there
    expect(incoming(b * Math.sqrt(1 - 1e-4)).bending / expected).toBeCloseTo(1, 1);
  });

  test('moves at the speed of light far away, and time only goes forwards', () => {
    const path = points(launchFan([-50, 0, 20], [1, 0, 0], UP, 1)[0]!);
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1]!, path[i]!];
      const speed = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!) / (b[3]! - a[3]!);
      // Coordinate speed of light between 1 - 1/r and 1
      expect(speed).toBeLessThan(1.001);
      expect(speed).toBeGreaterThan(0.93);
    }
  });

  test('the front of the ray at a given time lies on the path', () => {
    const photon = launchFan([-10, 0, 5], [1, 0, 0], UP, 1)[0]!;
    const path = points(photon);
    expect(pointAt(photon, 0)).toEqual(path[0]!.slice(0, 3));
    const [a, b] = [path[7]!, path[8]!];
    const middle = pointAt(photon, (a[3]! + b[3]!) / 2);
    middle.forEach((v, i) => expect(v).toBeCloseTo((a[i]! + b[i]!) / 2, 10));
    expect(pointAt(photon, 1e9)).toEqual(path.at(-1)!.slice(0, 3));
  });
});

describe('a fan', () => {
  const fan = launchFan([-8, 0, 0], [1, 0, 0], UP, 25);

  test('aimed at the hole it has mirrored paths', () => {
    expect(fan).toHaveLength(25);
    fan.forEach((photon, i) => {
      const other = fan[24 - i]!;
      expect(other.fate).toBe(photon.fate);
      expect(other.path).toHaveLength(photon.path.length);
      points(photon).forEach(([x, y, z, t], k) => {
        const mirrored = points(other)[k]!;
        expect(mirrored[0]).toBeCloseTo(x!, 6);
        expect(mirrored[1]).toBeCloseTo(y!, 6);
        expect(mirrored[2]).toBeCloseTo(-z!, 6);
        expect(mirrored[3]).toBeCloseTo(t!, 6);
      });
    });
  });

  test('stays in the plane it was fired in', () => {
    const normal: Vec3 = [0.6, 0, 0.8];
    const tilted = launchFan([-8, 1, 6], [0.8, 0, -0.6], normal, 5);
    for (const photon of tilted)
      for (const [x, , z] of points(photon)) expect(0.6 * x! + 0.8 * z!).toBeCloseTo(0, 5);
  });

  test('has rays that fall in, rays that escape, and some that go round first', () => {
    const { captured, escaped, largestBending } = summarise(fan);
    expect(captured).toBeGreaterThan(5);
    expect(escaped).toBeGreaterThan(5);
    expect(captured + escaped).toBe(25);
    expect(largestBending).toBeGreaterThan(2 * Math.PI);
  });

  test('also when it starts near the hole or is aimed past it', () => {
    for (const r of [1.3, 1.5, 1.7, 3, 15]) {
      const near = summarise(launchFan([-r, 0, 0], [1, 0, 0], UP, 25));
      expect(near.captured).toBeGreaterThan(3);
      expect(near.captured + near.escaped).toBe(25);
    }
    const past = summarise(launchFan([-8, 0, 0], [1, 0, 0.3], UP, 25));
    expect(past.largestBending).toBeGreaterThan(Math.PI);
    const away = summarise(launchFan([-8, 0, 0], [-1, 0, 0], UP, 25));
    expect(away).toMatchObject({ captured: 0, escaped: 25 });
  });

  test('is wide enough for the critical impact parameter on both sides', () => {
    for (const r of [3, 8, 20, 50])
      expect(r * Math.sin(Math.min(fanSpread(r), Math.PI / 2))).toBeGreaterThan(1.2 * CRITICAL_IMPACT * Math.sqrt(1 - 1 / r));
  });

  test('cannot start where nobody can hold still', () => {
    expect(launchFan([0.9, 0, 0], [1, 0, 0], UP, 25)).toEqual([]);
  });
});
