/**
 * Light rays around a non-spinning black hole, in units of the Schwarzschild
 * radius. This is the reference for src/shaders/geodesic.wgsl: both must stay
 * line-for-line equivalent, and the smoke test compares their results.
 *
 * The orbit of a light ray obeys u'' + u = 3/2 u² with u = 1/r. Exactly the same
 * orbit follows from flat-space motion under a = -3/2 h² x / r⁵, h = |x × v|.
 */
export type Vec3 = [number, number, number];

export interface TraceOptions {
  /** Step length as a fraction of r, away from the photon sphere. */
  stepSize: number;
  maxSteps: number;
  escapeRadius: number;
}

export interface TraceResult {
  /** `undecided` means the step limit ran out while the ray was still orbiting. */
  fate: 'captured' | 'escaped' | 'undecided';
  velocity: Vec3;
  steps: number;
}

export const DEFAULT_TRACE: TraceOptions = { stepSize: 0.15, maxSteps: 300, escapeRadius: 100 };

/** Rays from infinity below this impact parameter fall in: 3√3/2. */
export const CRITICAL_IMPACT = 1.5 * Math.sqrt(3);

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** a + s b */
const along = (a: Vec3, s: number, b: Vec3): Vec3 => [
  a[0] + s * b[0],
  a[1] + s * b[1],
  a[2] + s * b[2],
];

function acceleration(x: Vec3, h2: number): Vec3 {
  const r2 = dot(x, x);
  const k = (-1.5 * h2) / (r2 * r2 * Math.sqrt(r2));
  return [k * x[0], k * x[1], k * x[2]];
}

/** Proportional to r, and down to 30% of that near the unstable orbit at r = 1.5. */
export function stepLength(r: number, stepSize: number): number {
  const t = Math.min(Math.abs(r - 1.5) / 1.5, 1);
  return stepSize * r * (0.3 + 0.7 * t * t * (3 - 2 * t));
}

/**
 * Step of the ray parameter that gives this length. Rays seen by an observer at
 * rest are never faster than √3 where they can still escape, so for them it is
 * just `stepLength`. Only rays that start inside r = 1.5 are faster, up to several
 * hundred near the centre. They get shorter steps, by the power that keeps the
 * edge of the shadow within 0.04 degrees of theory down to r = 0.05.
 */
export function timeStep(r: number, v: Vec3, stepSize: number): number {
  return stepLength(r, stepSize) / Math.max(1, dot(v, v) / 3) ** 0.75;
}

/** Classical RK4 for x'' = a(x). h² is a constant of the motion. */
export function rk4Step(x: Vec3, v: Vec3, h2: number, dt: number): [Vec3, Vec3] {
  const half = 0.5 * dt;
  const k1 = acceleration(x, h2);
  const mid = along(x, half, v);
  const k2 = acceleration(mid, h2);
  const k3 = acceleration(along(mid, half * half, k1), h2);
  const k4 = acceleration(along(along(x, dt, v), dt * half, k2), h2);
  const sumX = along(along(k1, 1, k2), 1, k3);
  const sumV = along(along(along(k1, 2, k2), 2, k3), 1, k4);
  return [along(along(x, dt, v), (dt * dt) / 6, sumX), along(v, dt / 6, sumV)];
}

/**
 * Turns a direction seen by an observer at rest into the velocity the
 * integrator needs. Rulers near the hole are stretched along the radius, which
 * is why the two components are treated differently. The result is scaled so
 * that |x × v| is the impact parameter.
 */
export function launch(x: Vec3, direction: Vec3): Vec3 {
  const r = Math.sqrt(dot(x, x));
  const radial: Vec3 = [x[0] / r, x[1] / r, x[2] / r];
  const outward = dot(direction, radial);
  const stretch = 1 / Math.sqrt(1 - 1 / r);
  const sideways = along(direction, -outward, radial);
  return along([outward * radial[0], outward * radial[1], outward * radial[2]], stretch, sideways);
}

export function traceRay(position: Vec3, start: Vec3, options: TraceOptions): TraceResult {
  let x = position;
  let v = start;
  const cross: Vec3 = [
    x[1] * v[2] - x[2] * v[1],
    x[2] * v[0] - x[0] * v[2],
    x[0] * v[1] - x[1] * v[0],
  ];
  const h2 = dot(cross, cross);
  let steps = 0;
  while (steps < options.maxSteps) {
    const r = Math.sqrt(dot(x, x));
    const inward = dot(x, v) < 0;
    // No light ray turns outwards again inside the photon sphere, so this one is lost
    if (r < 1.5 && inward) return { fate: 'captured', velocity: v, steps };
    if (r >= options.escapeRadius && !inward) return { fate: 'escaped', velocity: v, steps };
    [x, v] = rk4Step(x, v, h2, timeStep(r, v, options.stepSize));
    steps++;
  }
  return { fate: 'undecided', velocity: v, steps };
}

/** Angle between the centre and the edge of the shadow for an observer at rest, r > 1.5. */
export function shadowAngle(r: number): number {
  return Math.asin((CRITICAL_IMPACT * Math.sqrt(1 - 1 / r)) / r);
}
