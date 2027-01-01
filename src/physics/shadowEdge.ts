import { shadowOutline } from './kerr';
import type { Vec3 } from './schwarzschild';

/** The display shader interpolates between this many directions around the hole. */
export const EDGE_ENTRIES = 64;
/** More than entries, because the outline is not evenly spaced in angle. */
const OUTLINE_POINTS = 192;

/** Unit vectors towards the hole, to the right of it and above it, for an observer with +y upwards. */
function frame(x: Vec3): [Vec3, Vec3, Vec3] {
  const r = Math.hypot(...x);
  const ahead: Vec3 = [-x[0] / r, -x[1] / r, -x[2] / r];
  const level = Math.hypot(ahead[0], ahead[2]);
  const right: Vec3 = [-ahead[2] / level, 0, ahead[0] / level];
  const up: Vec3 = [-right[2] * ahead[1], right[2] * ahead[0] - right[0] * ahead[2], right[0] * ahead[1]];
  return [ahead, right, up];
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Direction at `angle` from the hole, where `around` is 0 to the right and grows upwards. */
export function aroundHole(x: Vec3, angle: number, around: number): Vec3 {
  const [ahead, right, up] = frame(x);
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  return [0, 1, 2].map(
    (i) => c * ahead[i]! + s * (Math.cos(around) * right[i]! + Math.sin(around) * up[i]!),
  ) as Vec3;
}

/** Angle between hole and shadow edge in EDGE_ENTRIES evenly spaced directions around the hole. */
export function shadowEdge(x: Vec3, spin: number): Float32Array {
  const [ahead, right, up] = frame(x);
  const turn = 2 * Math.PI;
  const points = shadowOutline(x, spin, OUTLINE_POINTS)
    .map((d) => ({
      around: (Math.atan2(dot(d, up), dot(d, right)) + turn) % turn,
      angle: Math.acos(Math.min(1, Math.max(-1, dot(d, ahead)))),
    }))
    .sort((a, b) => a.around - b.around);
  const first = points[0]!;
  const last = points.at(-1)!;
  const closed = [{ ...last, around: last.around - turn }, ...points, { ...first, around: first.around + turn }];

  let next = 1;
  return Float32Array.from({ length: EDGE_ENTRIES }, (_, i) => {
    const around = (i / EDGE_ENTRIES) * turn;
    while (closed[next]!.around < around) next++;
    const [a, b] = [closed[next - 1]!, closed[next]!];
    return a.angle + ((b.angle - a.angle) * (around - a.around)) / Math.max(b.around - a.around, 1e-9);
  });
}
