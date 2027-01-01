import { describe, expect, test } from 'vitest';
import * as still from '../src/physics/schwarzschild';
import * as stillDisk from '../src/physics/disk';
import { DEFAULT_TRACE, type Vec3 } from '../src/physics/schwarzschild';
import {
  advance,
  affineLength,
  criticalImpact,
  fateOf,
  horizonRadius,
  iscoRadius,
  launch,
  orbitalSpeed,
  photonOrbitRadius,
  position,
  radiusAt,
  shadowOutline,
  shiftFactor,
  stepLength,
  temperatureProfile,
  traceRay,
  velocity,
  type Ray,
} from '../src/physics/kerr';

const SPINS = [0, 0.5, 0.9, 0.998];
const FINE = { stepSize: 0.01, maxSteps: 20000, escapeRadius: 1e6 };

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, s: number, b: Vec3): Vec3 => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];
const unit = (a: Vec3): Vec3 => add([0, 0, 0], 1 / Math.hypot(...a), a);
const apart = (a: Vec3, b: Vec3) => Math.hypot(...add(unit(a), -1, unit(b)));
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** Direction at `angle` from the centre of the picture, turned by `around` (0 = right, 90° = up). */
function look(from: Vec3, angle: number, around: number): Vec3 {
  const forward = unit([-from[0], -from[1], -from[2]]);
  const right = unit(cross(forward, Math.abs(forward[1]) > 0.999 ? [0, 0, -1] : [0, 1, 0]));
  const up = cross(right, forward);
  const side = add(add([0, 0, 0], Math.cos(around), right), Math.sin(around), up);
  return add(add([0, 0, 0], Math.cos(angle), forward), Math.sin(angle), side);
}

/**
 * Second opinion that shares no code and no equations with kerr.ts: the metric
 * in Kerr-Schild form, g = flat + f l l, and Hamilton's equations with numerical
 * derivatives. `spin` is that of the metric. A ray traced backwards around a
 * hole with spin s is a ray traced forwards around a hole with spin -s.
 */
const reference = {
  metric(x: Vec3, spin: number) {
    const a = spin / 2;
    const s = dot(x, x) - a * a;
    const r = Math.sqrt((s + Math.sqrt(s * s + 4 * a * a * x[1] * x[1])) / 2);
    const k = r * r + a * a;
    const l: Vec3 = [(r * x[0] - a * x[2]) / k, x[1] / r, (r * x[2] + a * x[0]) / k];
    // 2 M r³ / (r⁴ + a² y²) with 2 M = 1, and l lengthened by a time part of 1
    return { r, l, f: r ** 3 / (r ** 4 + (a * x[1]) ** 2) };
  },
  energy(x: Vec3, p: Vec3, spin: number) {
    const { l, f } = reference.metric(x, spin);
    return (dot(p, p) - 1 - f * (1 + dot(l, p)) ** 2) / 2;
  },
  velocity(x: Vec3, p: Vec3, spin: number) {
    const { l, f } = reference.metric(x, spin);
    return add(p, -f * (1 + dot(l, p)), l);
  },
  momentum(x: Vec3, v: Vec3, spin: number) {
    const { l, f } = reference.metric(x, spin);
    return add(v, (f * (1 + dot(l, v))) / (1 - f), l);
  },
  /** Q = p_θ² + cos²θ (L² / sin²θ - a²) */
  carter(x: Vec3, p: Vec3, spin: number) {
    const { r } = reference.metric(x, spin);
    const cos = x[1] / r;
    const sin = Math.sqrt(1 - cos * cos);
    const wide = Math.hypot(x[0], x[2]);
    const slope = ((p[0] * x[0] + p[2] * x[2]) / wide) * Math.hypot(r, spin / 2) * cos - p[1] * r * sin;
    const l = x[2] * p[0] - x[0] * p[2];
    return slope ** 2 + cos ** 2 * ((l / sin) ** 2 - (spin / 2) ** 2);
  },
  step(x: Vec3, p: Vec3, spin: number, h: number): [Vec3, Vec3] {
    const force = (x: Vec3, p: Vec3) => {
      const e = 1e-5;
      const slope = (d: Vec3) =>
        (reference.energy(add(x, -e, d), p, spin) - reference.energy(add(x, e, d), p, spin)) / (2 * e);
      return [slope([1, 0, 0]), slope([0, 1, 0]), slope([0, 0, 1])] as Vec3;
    };
    const rate = (x: Vec3, p: Vec3) => [reference.velocity(x, p, spin), force(x, p)] as const;
    const k1 = rate(x, p);
    const k2 = rate(add(x, h / 2, k1[0]), add(p, h / 2, k1[1]));
    const k3 = rate(add(x, h / 2, k2[0]), add(p, h / 2, k2[1]));
    const k4 = rate(add(x, h, k3[0]), add(p, h, k3[1]));
    const sum = (i: 0 | 1) => add(add(add(k1[i], 2, k2[i]), 2, k3[i]), 1, k4[i]);
    return [add(x, h / 6, sum(0)), add(p, h / 6, sum(1))];
  },
};

const at = (distance: number, elevation: number, azimuth = 0.4): Vec3 => [
  distance * Math.cos(elevation) * Math.sin(azimuth),
  distance * Math.sin(elevation),
  distance * Math.cos(elevation) * Math.cos(azimuth),
];

/** All states of a ray until it ends, with the step lengths between them. */
function path(ray: Ray, stepSize: number, escapeRadius = 100) {
  const states = [ray.state];
  const steps: number[] = [];
  while (fateOf(states.at(-1)!, ray.constants, escapeRadius) === 'undecided' && steps.length < 5000) {
    steps.push(stepLength(states.at(-1)!, ray.constants, stepSize));
    states.push(advance(states.at(-1)!, ray.constants, steps.at(-1)!));
  }
  return { states, steps };
}

describe('special radii', () => {
  test('the horizon shrinks from 1 to 0.5316 at spin 0.998', () => {
    expect(horizonRadius(0)).toBe(1);
    expect(horizonRadius(0.998)).toBeCloseTo(0.5316, 4);
  });

  // Bardeen, Press and Teukolsky 1972, in units of M: 6, 4.2330, 2.3209, 1.2370
  test.each([
    [0, 3],
    [0.5, 2.1165],
    [0.9, 1.16044],
    [0.998, 0.618485],
  ])('at spin %f the innermost stable orbit is at %f', (spin, r) => {
    expect(iscoRadius(spin)).toBeCloseTo(r, 5);
  });

  test('photon orbits: 1.5 without spin, 0.5 and 2 at the limit', () => {
    expect(photonOrbitRadius(0, 'prograde')).toBeCloseTo(1.5, 10);
    expect(photonOrbitRadius(0, 'retrograde')).toBeCloseTo(1.5, 10);
    expect(photonOrbitRadius(1, 'prograde')).toBeCloseTo(0.5, 6);
    expect(photonOrbitRadius(1, 'retrograde')).toBeCloseTo(2, 10);
  });

  test('critical impact parameters: 3√3/2 without spin, 1 and 3.5 at the limit', () => {
    expect(criticalImpact(0, 'prograde')).toBeCloseTo(still.CRITICAL_IMPACT, 10);
    expect(criticalImpact(0, 'retrograde')).toBeCloseTo(still.CRITICAL_IMPACT, 10);
    expect(criticalImpact(1, 'prograde')).toBeCloseTo(1, 6);
    expect(criticalImpact(1, 'retrograde')).toBeCloseTo(3.5, 10);
  });
});

describe('without spin everything is as in schwarzschild.ts', () => {
  const cameras = [at(3, 0.3), at(8, -0.2), at(14, 0), at(14, 1.2), at(40, 0.5)];
  const factors = [0, 0.3, 0.8, 0.97, 0.99, 1.01, 1.03, 1.2, 1.7, 3];
  const rays = cameras.flatMap((from) =>
    factors.flatMap((k) =>
      [0.1, 1.3, 2.5, 4].map((around) => ({
        from,
        k,
        direction: look(from, Math.min(still.shadowAngle(Math.hypot(...from)) * k, 3), around),
      })),
    ),
  );

  test(`same fate and same final direction within 1e-3 for ${rays.length} rays`, () => {
    let worst = 0;
    for (const { from, direction } of rays) {
      const a = traceRay(launch(from, direction, 0), DEFAULT_TRACE);
      const b = still.traceRay(from, still.launch(from, direction), DEFAULT_TRACE);
      expect(a.fate).toBe(b.fate);
      // The old mode is compared at a finer step, so that only errors of the new one count
      const exact = still.traceRay(from, still.launch(from, direction), { ...FINE, stepSize: 0.02 });
      if (b.fate === 'escaped') worst = Math.max(worst, apart(a.velocity, exact.velocity));
    }
    expect(worst).toBeLessThan(1e-3);
  });

  test('a launched ray starts with the same position, velocity and frequency shift', () => {
    for (const { from, direction } of rays) {
      const { state, constants, observerShift } = launch(from, direction, 0);
      const v = still.launch(from, direction);
      expect(Math.hypot(...add(position(state, constants), -1, from))).toBeLessThan(1e-12);
      expect(observerShift).toBeCloseTo(1 / Math.sqrt(1 - 1 / Math.hypot(...from)), 12);
      expect(Math.hypot(...add(velocity(state, constants), -1, v))).toBeLessThan(1e-12);
    }
  });
});

describe('critical rays in the plane of the equator', () => {
  /** Largest angular momentum that is still captured, found by tracing. */
  function edge(spin: number, side: 1 | -1) {
    const from: Vec3 = [0, 0, 40];
    const ray = (angle: number) => launch(from, [side * Math.sin(angle), 0, -Math.cos(angle)], spin);
    let [inside, outside] = [0, 0.3];
    for (let i = 0; i < 40; i++) {
      const middle = (inside + outside) / 2;
      if (traceRay(ray(middle), { ...DEFAULT_TRACE, maxSteps: 2000 }).fate === 'captured') inside = middle;
      else outside = middle;
    }
    return ray(inside).constants.angularMomentum;
  }

  // The camera is on +z and the gas at x < 0 comes towards it. Light from there
  // turns with the hole. Traced backwards it has negative angular momentum.
  test.each(SPINS)('at spin %f they have the angular momentum from theory', (spin) => {
    expect(Math.abs(edge(spin, -1) / -criticalImpact(spin, 'prograde') - 1)).toBeLessThan(1e-3);
    expect(Math.abs(edge(spin, 1) / criticalImpact(spin, 'retrograde') - 1)).toBeLessThan(1e-3);
  });
});

describe('against Hamilton\'s equations in Kerr-Schild coordinates', () => {
  const cases = [0.5, 0.9, 0.998].flatMap((spin) =>
    [at(6, 0.1), at(10, 0.9), at(5, -1.45)].flatMap((from) =>
      [0.5, 2, 3.5, 5].map((around, i) => ({ spin, from, direction: look(from, 0.35 + 0.17 * i, around) })),
    ),
  );

  test('a launched ray is light: p·p = 0, with energy 1 far away', () => {
    for (const { spin, from, direction } of cases) {
      const { state, constants } = launch(from, direction, spin);
      const p = reference.momentum(from, velocity(state, constants), -spin);
      expect(Math.abs(reference.energy(from, p, -spin))).toBeLessThan(1e-12);
      expect(from[2] * p[0] - from[0] * p[2]).toBeCloseTo(constants.angularMomentum, 12);
    }
  });

  test('the observer sees perpendicular directions as perpendicular, at the local energy', () => {
    // For light a and b, p_a·p_b = E² (cos(angle) - 1) for every observer
    for (const { spin, from } of cases) {
      const { f, l } = reference.metric(from, -spin);
      const four = (direction: Vec3) => {
        const ray = launch(from, direction, spin);
        return { p: reference.momentum(from, velocity(ray.state, ray.constants), -spin), e: ray.observerShift };
      };
      const [d, e] = [look(from, 0.4, 1), look(from, 1.9, 2.5)];
      const [a, b] = [four(d), four(e)];
      const product = dot(a.p, b.p) - 1 - f * (1 + dot(l, a.p)) * (1 + dot(l, b.p));
      expect(product / (a.e * b.e)).toBeCloseTo(dot(d, e) - 1, 10);
    }
  });

  test('the same path: end points agree to 1e-7', () => {
    for (const { spin, from, direction } of cases) {
      const ray = launch(from, direction, spin);
      const { states, steps } = path(ray, 0.01, 12);
      const affine = steps.reduce((sum, dt, i) => sum + affineLength(states[i]!, states[i + 1]!, ray.constants, dt), 0);
      // The path of a captured ray is compared shortly before the horizon
      const count = 3000;
      let x = from;
      let p = reference.momentum(from, velocity(ray.state, ray.constants), -spin);
      for (let i = 0; i < count; i++) [x, p] = reference.step(x, p, -spin, affine / count);
      const end = states.at(-1)!;
      expect(Math.hypot(...add(position(end, ray.constants), -1, x))).toBeLessThan(1e-7);
      expect(Math.hypot(...add(velocity(end, ray.constants), -1, reference.velocity(x, p, -spin)))).toBeLessThan(1e-7);
    }
  });

  test('energy, angular momentum and Carter constant stay put with the step of the renderer', () => {
    const worst = [0, 0, 0];
    for (const { spin, from, direction } of cases) {
      const ray = launch(from, direction, spin);
      const quantities = (state: Ray['state']) => {
        const x = position(state, ray.constants);
        const p = reference.momentum(x, velocity(state, ray.constants), -spin);
        return [reference.energy(x, p, -spin), x[2] * p[0] - x[0] * p[2], reference.carter(x, p, -spin)];
      };
      const start = quantities(ray.state);
      for (const state of path(ray, DEFAULT_TRACE.stepSize).states) {
        // Momentum cannot be recovered from the velocity where f = 1, the edge of the ergosphere
        if (1 / state.u < 1.1) continue;
        quantities(state).forEach((value, i) => (worst[i] = Math.max(worst[i]!, Math.abs(value - start[i]!))));
      }
    }
    expect(Math.max(...worst), worst.join(' ')).toBeLessThan(5e-3);
  });
});

describe('shadow', () => {
  test('without spin it is the circle of schwarzschild.ts', () => {
    const from = at(14, 0.3);
    for (const direction of shadowOutline(from, 0, 16))
      expect(Math.acos(-dot(unit(from), direction))).toBeCloseTo(still.shadowAngle(14), 10);
  });

  test.each([0.5, 0.9, 0.998])('at spin %f traced rays end on the right side of the outline', (spin) => {
    for (const from of [at(4, 0.05), at(14, 0.3), at(20, 0), at(8, 1.2), [0, 9, 0] as Vec3]) {
      const outline = shadowOutline(from, spin, 24);
      expect(outline).toHaveLength(24);
      const sum = outline.reduce((total, d) => add(total, 1, d), [0, 0, 0] as Vec3);
      const centre = unit(sum);
      for (const direction of outline) {
        const towards = (k: number) => unit(add(centre, k, add(direction, -1, centre)));
        const fate = (k: number) => traceRay(launch(from, towards(k), spin), DEFAULT_TRACE).fate;
        expect(fate(0.99)).toBe('captured');
        expect(fate(1.01)).toBe('escaped');
      }
    }
  });

  test('at high spin the side that comes closer is nearer to the middle', () => {
    const from: Vec3 = [0, 0, 20];
    const sides = (spin: number) => {
      const x = shadowOutline(from, spin, 64).map((d) => d[0]);
      return Math.max(...x) / -Math.min(...x);
    };
    expect(sides(0)).toBeCloseTo(1, 8);
    expect(sides(0.5)).toBeGreaterThan(1.3);
    expect(sides(0.998)).toBeGreaterThan(2.5);
  });

  test('the outline is a closed curve without jumps', () => {
    for (const spin of SPINS)
      for (const from of [at(14, 0.1), [0, 9, 0] as Vec3, [1e-9, 9, 0] as Vec3]) {
        const outline = shadowOutline(from, spin, 90);
        const size = Math.max(...outline.map((d) => apart(d, outline[0]!)));
        outline.forEach((d, i) => expect(apart(d, outline[(i + 1) % 90]!)).toBeLessThan(0.08 * size));
      }
  });
});

describe('light from gas', () => {
  test('without spin speed, shift and temperature are as in disk.ts', () => {
    for (const r of [3, 4.5, 9, 25]) {
      expect(orbitalSpeed(r, 0)).toBeCloseTo(stillDisk.orbitalSpeed(r), 14);
      expect(temperatureProfile(r, 3)).toBeCloseTo(stillDisk.temperatureProfile(r, 3), 14);
      for (const l of [-4, 0, 2.5]) {
        const observer = 1 / Math.sqrt(1 - 1 / 14);
        expect(shiftFactor(r, l, 0, observer)).toBeCloseTo(stillDisk.shiftFactor(r, l, 14), 13);
      }
    }
  });

  test.each(SPINS)('at spin %f it is p·u for gas whose four-velocity has length -1', (spin) => {
    const from = at(12, 0.4);
    const ray = launch(from, look(from, 0.3, 2), spin);
    for (const r of [iscoRadius(spin) * 1.001, 4, 10]) {
      // In the metric as it is, not the one for rays traced backwards
      const wide = Math.hypot(r, spin / 2);
      const x: Vec3 = [wide * 0.6, 0, wide * 0.8];
      const { f, l } = reference.metric(x, spin);
      const w = orbitalSpeed(r, spin);
      const flow: Vec3 = [w * x[2], 0, -w * x[0]];
      const norm = dot(flow, flow) - 1 + f * (1 + dot(l, flow)) ** 2;
      const rate = 1 / Math.sqrt(-norm); // u^t
      // The photon has energy 1, and the opposite angular momentum of the traced ray
      const emitted = rate * (1 + w * ray.constants.angularMomentum);
      expect(shiftFactor(r, ray.constants.angularMomentum, spin, 1)).toBeCloseTo(1 / emitted, 10);
    }
  });

  test('gas on circular orbits follows geodesics: the length of u is stationary in r', () => {
    for (const spin of [0.5, 0.998])
      for (const r of [2.5, 8]) {
        const w = orbitalSpeed(r, spin);
        const norm = (s: number) => {
          const x: Vec3 = [Math.hypot(s, spin / 2), 0, 0];
          const { f, l } = reference.metric(x, spin);
          const flow: Vec3 = [0, 0, -w * x[0]];
          return dot(flow, flow) - 1 + f * (1 + dot(l, flow)) ** 2;
        };
        expect((norm(r + 1e-4) - norm(r - 1e-4)) / 2e-4).toBeCloseTo(0, 7);
      }
  });
});

describe('rays near the axis', () => {
  test.each(SPINS)('at spin %f they match rays slightly beside it', (spin) => {
    for (const angle of [0.4, 0.6, 1.5])
      for (const around of [0, 1, 3]) {
        const direction = look([0, 9, 0], angle, around);
        const on = traceRay(launch([0, 9, 0], direction, spin), DEFAULT_TRACE);
        const beside = traceRay(launch([1e-6, 9, 1e-6], direction, spin), DEFAULT_TRACE);
        expect(on.fate).toBe('escaped');
        expect(apart(on.velocity, beside.velocity)).toBeLessThan(1e-5);
      }
  });

  test('a ray that passes over the pole is as accurate as any other', () => {
    for (const spin of [0.5, 0.998])
      for (const offset of [0, 1e-7, 1e-3]) {
        // In the plane x = offset, over the top of the hole
        const from: Vec3 = [offset, 3.5, 12];
        const ray = launch(from, unit([0, 0, -1]), spin);
        const coarse = traceRay(ray, DEFAULT_TRACE);
        const fine = traceRay(ray, FINE);
        expect(coarse.fate).toBe('escaped');
        expect(apart(coarse.velocity, fine.velocity)).toBeLessThan(1e-3);
      }
  });

  test('a ray along the axis falls in', () => {
    const result = traceRay(launch([0, 9, 0], [0, -1, 0], 0.9), DEFAULT_TRACE);
    expect(result.fate).toBe('captured');
    expect(result.velocity.every(Number.isFinite)).toBe(true);
  });
});

describe('observer', () => {
  test('a camera can be at rest as close as r = 1.03 at every spin', () => {
    for (const spin of SPINS)
      for (const elevation of [0, 0.7, 1.5]) {
        // At the equator r is sqrt(|x|² - a²)
        const from = at(Math.hypot(1.03, spin / 2), elevation);
        const { state, constants, observerShift } = launch(from, look(from, 2.5, 1), spin);
        expect(Math.hypot(...add(position(state, constants), -1, from))).toBeLessThan(1e-12);
        expect(observerShift).toBeGreaterThan(1);
      }
  });

  test('where nothing can stay at rest the camera is put back to where it can', () => {
    for (const from of [[1.1, 0, 0], [0.8, 0.1, 0], [0, 0.55, 0]] as Vec3[]) {
      const ray = launch(from, unit([from[0], from[1], 0.1]), 0.998);
      const start = position(ray.state, ray.constants);
      expect(apart(start, from)).toBeLessThan(0.5);
      expect(radiusAt(start, 0.998)).toBeGreaterThan(radiusAt(from, 0.998));
      expect(ray.observerShift).toBeCloseTo(1 / Math.sqrt(0.02), 6);
      const { fate, velocity: end } = traceRay(ray, DEFAULT_TRACE);
      expect(fate).not.toBe('undecided');
      expect(end.every(Number.isFinite)).toBe(true);
    }
  });
});

describe('steps', () => {
  const rays = (spin: number) => {
    const from = at(20, 0.2);
    const list: Ray[] = [];
    for (let i = 0; i < 400; i++) {
      // Evenly spread over a disc around the hole
      const angle = 0.5 * Math.sqrt((i + 0.5) / 400);
      list.push(launch(from, look(from, angle, i * 2.39996), spin));
    }
    return list;
  };

  test('the renderer settings are enough at spin 0.9: 95% of rays are within 2e-4', () => {
    const errors: number[] = [];
    for (const ray of rays(0.9)) {
      const coarse = traceRay(ray, DEFAULT_TRACE);
      const fine = traceRay(ray, FINE);
      expect(coarse.fate).toBe(fine.fate);
      if (fine.fate === 'escaped') errors.push(apart(coarse.velocity, fine.velocity));
    }
    errors.sort((a, b) => a - b);
    expect(errors[Math.floor(errors.length * 0.95)]).toBeLessThan(2e-4);
  });

  test('a ray takes fewer steps than in schwarzschild.ts', () => {
    const from = at(20, 0.2);
    const mean = (steps: number[]) => steps.reduce((sum, n) => sum + n) / steps.length;
    const old = Array.from({ length: 200 }, (_, i) => {
      const direction = look(from, 0.5 * Math.sqrt(i / 200), i * 2.39996);
      return still.traceRay(from, still.launch(from, direction), DEFAULT_TRACE).steps;
    });
    for (const spin of SPINS)
      expect(mean(rays(spin).map((ray) => traceRay(ray, DEFAULT_TRACE).steps))).toBeLessThan(mean(old));
  });

  test('the affine length of a step is that of its parts', () => {
    for (const ray of rays(0.9).filter((_, i) => i % 20 === 0)) {
      const { states, steps } = path(ray, DEFAULT_TRACE.stepSize, 30);
      for (let i = 0; i + 1 < steps.length; i++) {
        let sum = 0;
        let state = states[i]!;
        for (let k = 0; k < 50; k++) {
          const next = advance(state, ray.constants, steps[i]! / 50);
          sum += affineLength(state, next, ray.constants, steps[i]! / 50);
          state = next;
        }
        const length = affineLength(states[i]!, states[i + 1]!, ray.constants, steps[i]!);
        expect(Math.abs(length / sum - 1)).toBeLessThan(1e-3);
      }
    }
  });

  test('a curve through the ends of a step stays close to the path', () => {
    // The disk is sampled on this curve: a cubic through both positions and velocities
    let worst = 0;
    for (const ray of rays(0.9)) {
      const { states, steps } = path(ray, DEFAULT_TRACE.stepSize, 25);
      for (let i = 0; i < steps.length; i++) {
        const [a, b] = [states[i]!, states[i + 1]!];
        if (1 / b.u > 15 || b.u <= 0) continue;
        const dt = steps[i]!;
        const middle = advance(a, ray.constants, dt / 2);
        const length = affineLength(a, b, ray.constants, dt);
        const s = affineLength(a, middle, ray.constants, dt / 2) / length;
        const [xa, xb] = [position(a, ray.constants), position(b, ray.constants)];
        const [va, vb] = [velocity(a, ray.constants), velocity(b, ray.constants)];
        const curve = [0, 1, 2].map(
          (k) =>
            (1 + 2 * s) * (1 - s) ** 2 * xa[k]! +
            s * (1 - s) ** 2 * length * va[k]! +
            s * s * (3 - 2 * s) * xb[k]! +
            s * s * (s - 1) * length * vb[k]!,
        ) as Vec3;
        const gap = Math.hypot(...add(curve, -1, position(middle, ray.constants))) * middle.u;
        worst = Math.max(worst, gap);
      }
    }
    expect(worst).toBeLessThan(0.01);
  });
});
