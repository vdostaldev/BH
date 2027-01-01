import type { Vec3 } from '../physics/schwarzschild';

export interface Pose {
  /** Radians around the y axis. */
  azimuth: number;
  /** Radians above the plane y = 0. */
  elevation: number;
  distance: number;
  /** Radians across the shorter side of the picture. */
  fieldOfView: number;
  /** Radians by which the view turns away from the hole, which moves it out of the middle. */
  lookRight: number;
  lookUp: number;
  /** Radians clockwise around the line of sight. */
  roll: number;
}

export interface Camera {
  position: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  /** Tangent of half the field of view, horizontal and vertical. */
  tanHalf: [number, number];
}

const combine = (...parts: Array<[number, Vec3]>): Vec3 =>
  [0, 1, 2].map((i) => parts.reduce((sum, [k, v]) => sum + k * v[i]!, 0)) as Vec3;

/** `aspect` is width over height. */
export function orbitCamera(pose: Pose, aspect: number): Camera {
  const { azimuth, elevation, distance, fieldOfView, lookRight, lookUp, roll } = pose;
  const ca = Math.cos(azimuth);
  const sa = Math.sin(azimuth);
  const ce = Math.cos(elevation);
  const se = Math.sin(elevation);
  const outward: Vec3 = [ce * sa, se, ce * ca];
  const right: Vec3 = [ca, 0, -sa];
  const up: Vec3 = [-se * sa, ce, -se * ca];

  // Turn right, then up, then roll
  const [cr, sr, cu, su] = [Math.cos(lookRight), Math.sin(lookRight), Math.cos(lookUp), Math.sin(lookUp)];
  const ahead = combine([-cr, outward], [sr, right]);
  const side = combine([cr, right], [sr, outward]);
  const forward = combine([cu, ahead], [su, up]);
  const over = combine([cu, up], [-su, ahead]);
  const [c, s] = [Math.cos(roll), Math.sin(roll)];
  const t = Math.tan(fieldOfView / 2);
  return {
    position: combine([distance, outward]),
    right: combine([c, side], [-s, over]),
    up: combine([c, over], [s, side]),
    forward,
    tanHalf: aspect >= 1 ? [t * aspect, t] : [t, t / aspect],
  };
}
