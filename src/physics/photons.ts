/**
 * Paths of light rays fired near the hole, in units of the Schwarzschild radius
 * and of the time light needs to cross it. Uses the integrator of the renderer.
 */
import { hovering, launchFrom, movingShadowAngle } from './fall';
import { CRITICAL_IMPACT, rk4Step, timeStep, type Vec3 } from './schwarzschild';

export interface Photon {
  /** x, y, z and the time of a distant observer, for each point. */
  path: Float32Array;
  fate: 'captured' | 'escaped';
  /** Radians by which the direction turned in total, so more than 2π after a full orbit. */
  bending: number;
}

/** Fine enough for smooth lines. */
const STEP_SIZE = 0.04;
/** The rest of the way is traced with long steps, only for the bending. */
const LINE_ENDS = 60;
/** In the time of a distant observer, light never gets further in than the horizon. */
const HORIZON = 1.02;
/** Nothing that stands still can send light from further in. */
const CLOSEST_START = 1.05;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
};

function tracePhoton(origin: Vec3, direction: Vec3): Photon {
  const start = Math.hypot(...origin);
  let x = origin;
  let v = launchFrom(origin, direction, hovering(start)).velocity;
  const momentum = cross(x, v);
  const h2 = dot(momentum, momentum);
  const lineEnds = Math.max(LINE_ENDS, 1.2 * start);
  const path: number[] = [...x, 0];
  let time = 0;
  let bending = 0;
  let fate: Photon['fate'] = 'escaped';
  for (;;) {
    const r = Math.hypot(...x);
    const inward = dot(x, v) < 0;
    if (r < 1.5 && inward) fate = 'captured';
    if (r < HORIZON || (r > 30 * lineEnds && !inward)) break;
    const drawn = r < lineEnds;
    const dt = timeStep(r, v, drawn ? STEP_SIZE : 4 * STEP_SIZE);
    const [nextX, nextV] = rk4Step(x, v, h2, dt);
    bending += Math.atan2(Math.hypot(...cross(v, nextV)), dot(v, nextV));
    [x, v] = [nextX, nextV];
    if (!drawn) continue;
    // Light with energy 1 needs the time dλ / (1 - 1/r)
    const middle = Math.max(HORIZON, (r + Math.hypot(...x)) / 2);
    time += dt / (1 - 1 / middle);
    path.push(...x, time);
  }
  return { path: new Float32Array(path), fate, bending };
}

/** Half the angle of a fan from radius r, wide enough to reach past both sides of the hole. */
export const fanSpread = (r: number): number => Math.min(1.7 * movingShadowAngle(r, hovering(r)), 2.6);

/** Near-critical rays differ by this much from the critical impact parameter, enough for about one orbit. */
const NEAR_CRITICAL = 3e-4;

/** Angle from the direction of the hole at which a ray has this impact parameter. */
function angleFor(impact: number, r: number): number {
  const angle = Math.asin(Math.min(1, (impact * Math.sqrt(1 - 1 / r)) / r));
  return r < 1.5 ? Math.PI - angle : angle;
}

/**
 * Rays from one point, spread evenly around `direction` in the plane with the given
 * normal. Rays that orbit need an impact parameter within about 0.1% of the critical
 * one, which an even spread nearly always misses. So on each side of the hole, the
 * two rays next to the critical one are moved right beside it: one escapes after
 * about a full orbit, one falls in.
 */
export function launchFan(origin: Vec3, direction: Vec3, normal: Vec3, count: number, spread?: number): Photon[] {
  const r = Math.hypot(...origin);
  if (r < CLOSEST_START) return [];
  const n = unit(normal);
  const aim = unit(direction);
  const side = cross(n, aim);
  const half = spread ?? fanSpread(r);
  const angles = Array.from({ length: count }, (_, i) => (count === 1 ? 0 : half * ((2 * i) / (count - 1) - 1)));

  const inwards = unit(origin.map((v) => -v) as Vec3);
  const hole = Math.atan2(dot(inwards, side), dot(inwards, aim));
  const [inside, outside] = [-1, 1]
    .map((s) => angleFor(CRITICAL_IMPACT * (1 + s * NEAR_CRITICAL), r))
    .sort((a, b) => a - b) as [number, number];
  const placed = [...angles];
  if (count > 4)
    for (const s of [-1, 1]) {
      // Angles from the hole, growing away from it on this side
      const away = angles.map((angle) => s * (angle - hole));
      const last = nearest(away, (a) => a <= inside);
      const first = nearest(away, (a) => a >= outside, true);
      if (last < 0 || first < 0) continue;
      placed[last] = hole + s * inside;
      placed[first] = hole + s * outside;
    }
  return placed.map((angle) =>
    tracePhoton(origin, aim.map((v, i) => Math.cos(angle) * v + Math.sin(angle) * side[i]!) as Vec3),
  );
}

/** Index of the largest value that passes, or with `smallest` of the smallest, or -1. */
function nearest(values: number[], passes: (value: number) => boolean, smallest = false): number {
  let best = -1;
  values.forEach((value, i) => {
    if (passes(value) && (best < 0 || value < values[best]! === smallest)) best = i;
  });
  return best;
}

/** Where the front of the ray is, `time` after it was fired. */
export function pointAt({ path }: Photon, time: number): Vec3 {
  let i = 4;
  while (i < path.length - 4 && path[i + 3]! < time) i += 4;
  const [before, after] = [path[i - 1]!, path[i + 3]!];
  const share = Math.min(1, Math.max(0, (time - before) / (after - before)));
  return [0, 1, 2].map((k) => path[i - 4 + k]! + share * (path[i + k]! - path[i - 4 + k]!)) as Vec3;
}

/** `largestBending` counts only rays that escape, because only they end up with a direction. */
export function summarise(photons: readonly Photon[]): { captured: number; escaped: number; largestBending: number } {
  const escaped = photons.filter((p) => p.fate === 'escaped');
  return {
    captured: photons.length - escaped.length,
    escaped: escaped.length,
    largestBending: Math.max(0, ...escaped.map((p) => p.bending)),
  };
}
