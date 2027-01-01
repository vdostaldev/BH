/**
 * A cloud of gas dropped onto the disk, in units of the Schwarzschild radius and
 * of the time light needs to cross it.
 *
 * It consists of parcels that move independently on the orbits of massive
 * particles in the plane y = 0. Nothing in here stretches the cloud: it is torn
 * into a stream because its parts are on different orbits.
 *
 * All parcels share the time of a distant observer, which is also the time of the
 * disk. In that time nothing ever crosses the horizon. Parcels creep towards it,
 * fade by redshift, and are dropped just before it.
 *
 * With spin the orbits are those of Kerr's metric in the plane of the equator. Angles
 * are those of kerr.ts, whose coordinates follow light that leaves the hole.
 */
import { orbitCamera, type Pose } from '../core/camera';
import { ISCO } from './disk';
import { hovering, launchFrom, type Motion } from './fall';
import * as kerr from './kerr';
import { rk4Step, timeStep, type Vec3 } from './schwarzschild';

export const PARCELS = 256;
export const MOST_CLOUDS = 4;
/**
 * Numbers per parcel: radius, dr/dτ, angle, angular momentum per mass. The angle
 * counts from +z towards +x, the way the gas turns. A parcel that is gone has radius 0.
 */
export const STRIDE = 4;

export interface Cloud {
  parcels: Float64Array;
  /** Number of parcels that are not gone. */
  left: number;
  /** Since the drop. */
  age: number;
  /** Angular momentum falls by a factor e in this time. */
  dragTime: number;
  /** Optical depth times area (rs²) that each parcel stands for. Does not change. */
  mass: number;
}

/** Optical depth straight through the middle of a new cloud. */
const DEPTH = 10;
/** Of the radius of the horizon. */
const GONE = 1.02;
const LONGEST_STEP = 0.5;

/** Of a circular orbit, per mass (Bardeen, Press and Teukolsky 1972). */
function circularMomentum(r: number, spin: number): number {
  const a = spin / 2;
  const drag = a * Math.sqrt(2 * r);
  return (Math.sqrt(r / 2) * (r * r - drag + a * a)) / (r * Math.sqrt(r * r - 1.5 * r + drag));
}

/** Δ of Kerr's metric. It is 0 at the horizon, and r² - r without spin. */
const delta = (r: number, a: number): number => r * r - r + a * a;

/**
 * Real gas loses angular momentum through turbulent magnetic fields, in this disk
 * over hundreds of orbits. Here the drag is stronger, chosen so that a circular
 * orbit would shrink to the innermost stable one in 70 rs/c. The plunge and the slower outer parts come
 * on top, so at 4 rs/c per second 90% of a cloud are gone after 25 to 40 s, and later
 * only for drops from beyond r = 11. The limit keeps orbits close to the inner edge from being
 * endless.
 */
function dragTimeFrom(r: number, spin: number): number {
  const loses = Math.log(circularMomentum(r, spin) / circularMomentum(kerr.iscoRadius(spin), spin));
  return Math.min(450, 70 / loses);
}

interface DropOptions {
  parcels?: number;
  /** Standard deviation of the distance from the middle, along each axis. */
  size?: number;
  dragTime?: number;
  spin?: number;
}

/**
 * A round cloud that moves as one piece, with the velocity of the gas at its
 * middle. Further out that is too fast for a circular orbit and further in too
 * slow, which is what pulls it apart.
 */
export function dropCloud(radius: number, angle: number, options: DropOptions = {}): Cloud {
  const { spin = 0 } = options;
  const a = spin / 2;
  const r0 = Math.max(radius, kerr.iscoRadius(spin) + 0.01);
  const { parcels: count = PARCELS, size = 0.1 * r0, dragTime = dragTimeFrom(r0, spin) } = options;
  const speed = r0 * kerr.orbitalSpeed(r0, spin);
  const parcels = new Float64Array(count * STRIDE);
  let left = 0;
  for (let i = 0; i < count; i++) {
    // Normal distribution in two dimensions, without clumps: a sunflower pattern
    const away = size * Math.sqrt(-2 * Math.log(1 - (i + 0.5) / count));
    const around = i * Math.PI * (3 - Math.sqrt(5));
    const ahead = away * Math.sin(around);
    const outward = r0 + away * Math.cos(around);
    const r = Math.hypot(outward, ahead);
    const turned = Math.atan2(ahead, outward);
    // The common velocity, split along this parcel's own directions
    const radial = speed * Math.sin(turned);
    const sideways = speed * Math.cos(turned);
    // u·u = -1 gives the time of the parcel per time far away
    const turning = sideways / r;
    const around2 = r * r + a * a + (a * a) / r;
    const squared =
      1 - 1 / r + ((2 * a) / r) * turning - around2 * turning * turning - (r * r * radial * radial) / delta(r, a);
    // Too close to the hole to move like this at all
    if (r < GONE * kerr.horizonRadius(spin) || squared < 0.02) continue;
    const perProperTime = 1 / Math.sqrt(squared);
    const momentum = (around2 * turning - a / r) * perProperTime;
    parcels.set([r, radial * perProperTime, angle + turned, momentum], i * STRIDE);
    left++;
  }
  // A normal distribution covers 2π size². The size of the parcels adds to it, see parcelShape
  const mass = (DEPTH * 2 * Math.PI * size * size) / count;
  return { parcels, left, age: 0, dragTime, mass };
}

/** Conserved energy per mass, from u·u = -1. */
function energyOf(r: number, radial: number, momentum: number, a: number): number {
  const r2 = r * r;
  const around = 1 + (a * a * (1 + 1 / r)) / r2;
  const dragged = (a * momentum) / (r2 * r);
  const rest = radial * radial + 1 - 1 / r + (a * a + momentum * momentum * (1 - 1 / r)) / r2;
  return (dragged + Math.sqrt(dragged * dragged + around * rest)) / around;
}

export const parcelEnergy = (parcels: Float64Array, index: number, spin = 0): number =>
  energyOf(parcels[index * STRIDE]!, parcels[index * STRIDE + 1]!, parcels[index * STRIDE + 3]!, spin / 2);

/** dt/dτ and dφ/dτ, each times delta. */
function rates(r: number, energy: number, momentum: number, a: number): [time: number, turn: number] {
  return [
    (r * r + a * a + (a * a) / r) * energy - (a * momentum) / r,
    (1 - 1 / r) * momentum + (a * energy) / r,
  ];
}

type State = [r: number, radial: number, angle: number, momentum: number];

/**
 * Geodesic of a massive particle around a mass of 1/2, in proper time:
 * r'' = -1/2r² + (L² - a²(E² - 1))/r³ - 3(L - aE)²/2r⁴, which without spin is
 * -1/2r² + L²/r³ - 3L²/2r⁴. Divided by dt/dτ it gives the change per unit of distant
 * time. Drag takes away L at a steady rate. The last part of the turn changes from the
 * usual angle to the one of kerr.ts.
 */
function change([r, radial, , momentum]: State, drag: number, a: number): State {
  const energy = energyOf(r, radial, momentum, a);
  const [time, turn] = rates(r, energy, momentum, a);
  const perTime = delta(r, a) / time;
  const l2 = momentum * momentum - a * a * (energy * energy - 1);
  const near = (momentum - a * energy) ** 2;
  return [
    radial * perTime,
    ((l2 / r - 0.5 - (1.5 * near) / (r * r)) / (r * r)) * perTime,
    (turn - a * radial) / time,
    -drag * momentum,
  ];
}

const moved = (s: State, k: State, dt: number): State => [
  s[0] + dt * k[0],
  s[1] + dt * k[1],
  s[2] + dt * k[2],
  s[3] + dt * k[3],
];

/** Classical RK4. Parcels that have reached the horizon are gone. */
export function advanceCloud(cloud: Cloud, time: number, spin = 0): void {
  const a = spin / 2;
  const gone = GONE * kerr.horizonRadius(spin);
  const steps = Math.ceil(time / LONGEST_STEP);
  const dt = time / steps;
  const drag = 1 / cloud.dragTime;
  const { parcels } = cloud;
  for (let i = 0; i < parcels.length; i += STRIDE) {
    if (!parcels[i]) continue;
    let s: State = [parcels[i]!, parcels[i + 1]!, parcels[i + 2]!, parcels[i + 3]!];
    for (let step = 0; step < steps && s[0] > gone; step++) {
      const k1 = change(s, drag, a);
      const k2 = change(moved(s, k1, dt / 2), drag, a);
      const k3 = change(moved(s, k2, dt / 2), drag, a);
      const k4 = change(moved(s, k3, dt), drag, a);
      s = s.map((v, j) => v + (dt / 6) * (k1[j]! + 2 * k2[j]! + 2 * k3[j]! + k4[j]!)) as State;
    }
    parcels.set(s, i);
    if (s[0] > gone) continue;
    parcels[i] = 0;
    cloud.left--;
  }
  cloud.age += time;
}

/** In the sunflower pattern of a new cloud, these steps in the index lead to neighbours. */
const NEIGHBOURS = [-21, -13, -8, 8, 13, 21];
/** Smallest standard deviation of a parcel in radians, and how far it may be drawn out. */
const SMALLEST = 0.03;
const LONGEST = 0.45;

/**
 * Parcels are not points but pieces of gas, and are stretched like the cloud as a
 * whole. How much is read off the distances to the parcels that were around this one
 * at the start, so that the stream has no gaps however long it gets.
 *
 * The result is a normal distribution on a map with the angle across and log r down,
 * which shows shapes without distortion: [a, b, c] turns two independent numbers
 * (p, q) with deviation 1 into an angle a p and a log r of b p + c q.
 */
export function parcelShape({ parcels }: Cloud, index: number): [number, number, number] {
  const at = index * STRIDE;
  let [xx, xy, yy, count] = [0, 0, 0, 0];
  for (const step of NEIGHBOURS) {
    const other = at + step * STRIDE;
    if (other < 0 || other >= parcels.length || !parcels[other]) continue;
    const x = parcels[other + 2]! - parcels[at + 2]!;
    const y = Math.log(parcels[other]! / parcels[at]!);
    const shorten = Math.min(1, LONGEST / Math.sqrt(x * x + y * y));
    xx += (shorten * x) ** 2;
    xy += shorten * shorten * x * y;
    yy += (shorten * y) ** 2;
    count++;
  }
  // Deviations of half the distance close the gaps
  const weight = count ? 0.25 / count : 0;
  const a = Math.sqrt(SMALLEST ** 2 + weight * xx);
  const b = (weight * xy) / a;
  return [a, b, Math.sqrt(SMALLEST ** 2 + weight * yy - b * b)];
}

/**
 * Temperature over the maximum of the disk.
 *
 * Friction heats each square metre at a rate that goes with r⁻³, and it glows that
 * heat away on the spot, so T goes with r^(-3/4). The disk follows the same law, but
 * with a factor that makes it cold at its inner edge, where nothing rubs any more.
 * A cloud that is torn apart keeps rubbing, so it lacks that factor and gets hotter
 * all the way in. It starts cold, at a third, and friction heats it over some 75 rs/c.
 * So it first stands out against the disk as a dark cloud, later as a bright one.
 * `inner` is the inner edge of the disk, on which that maximum depends.
 */
export function cloudTemperature(r: number, age: number, inner = ISCO): number {
  const warmedUp = 1 - 0.67 * Math.exp(-age / 75);
  // 0.0566528 is the maximum of the disk's profile, see disk.ts
  return warmedUp * ((inner / r) ** 3 / 0.0566528) ** 0.25;
}

/**
 * Observed over emitted frequency for a camera far away. Unlike the disk's
 * shiftFactor it also holds for gas that moves inwards. The ray is the one traced
 * backwards from the camera: dr/dλ where it meets the parcel, and the y component of
 * x × v. `radial` and `momentum` are those of the parcel. Also in cloudCommon.wgsl.
 */
export function parcelShift(
  r: number,
  radial: number,
  momentum: number,
  rayRadial: number,
  rayMomentum: number,
  spin = 0,
): number {
  const a = spin / 2;
  const [time, turn] = rates(r, energyOf(r, radial, momentum, a), momentum, a);
  return delta(r, a) / (time + r * r * rayRadial * radial + rayMomentum * turn);
}

/**
 * First point where the light ray seen at (ndcX, ndcY) crosses the plane of the disk
 * between its edges, or null. Both coordinates run from -1 to 1, to the right and up.
 */
export function pick(
  pose: Pose,
  aspect: number,
  ndcX: number,
  ndcY: number,
  outerRadius: number,
  motion: Motion = hovering(pose.distance),
  spin = 0,
): Vec3 | null {
  const camera = orbitCamera(pose, aspect);
  const [px, py] = [ndcX * camera.tanHalf[0], ndcY * camera.tanHalf[1]];
  const towards = camera.forward.map((v, i) => v + px * camera.right[i]! + py * camera.up[i]!);
  const length = Math.hypot(...towards);
  const direction = towards.map((t) => t / length) as Vec3;
  if (spin > 0) return pickSpinning(camera.position, direction, outerRadius, spin);
  let x = camera.position;
  let v = launchFrom(x, direction, motion).velocity;
  const h2 = Math.hypot(x[1] * v[2] - x[2] * v[1], x[2] * v[0] - x[0] * v[2], x[0] * v[1] - x[1] * v[0]) ** 2;
  for (let step = 0; step < 2000; step++) {
    const r = Math.hypot(...x);
    const inward = x[0] * v[0] + x[1] * v[1] + x[2] * v[2] < 0;
    if (inward ? r < 1.5 : r > Math.max(outerRadius, pose.distance)) return null;
    const dt = timeStep(r, v, 0.05);
    const [nextX, nextV] = rk4Step(x, v, h2, dt);
    const hit = crossing(x, nextX);
    const at = hit ? Math.hypot(...hit) : 0;
    if (at > ISCO && at < outerRadius) return hit;
    [x, v] = [nextX, nextV];
  }
  return null;
}

/** Point between a and b in the plane of the disk, or null. */
function crossing(a: Vec3, b: Vec3): Vec3 | null {
  if (a[1] * b[1] > 0 || a[1] === b[1]) return null;
  const share = a[1] / (a[1] - b[1]);
  return [a[0] + share * (b[0] - a[0]), 0, a[2] + share * (b[2] - a[2])];
}

function pickSpinning(from: Vec3, direction: Vec3, outerRadius: number, spin: number): Vec3 | null {
  const { state: start, constants } = kerr.launch(from, direction, spin);
  const farthest = Math.max(outerRadius, 1.01 * Math.hypot(...from));
  const inner = kerr.iscoRadius(spin);
  let state = start;
  for (let step = 0; step < 2000; step++) {
    if (kerr.fateOf(state, constants, farthest) !== 'undecided') return null;
    const next = kerr.advance(state, constants, kerr.stepLength(state, constants, 0.04));
    if (state.n[1] * next.n[1] <= 0) {
      const hit = crossing(kerr.position(state, constants), kerr.position(next, constants));
      const at = hit ? kerr.radiusAt(hit, spin) : 0;
      if (at > inner && at < outerRadius) return hit;
    }
    state = next;
  }
  return null;
}
