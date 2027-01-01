import type { Vec3 } from '../physics/schwarzschild';

export interface Pose {
  /** Radians around the y axis. */
  azimuth: number;
  /** Radians above the plane y = 0. */
  elevation: number;
  distance: number;
  /** Radians across the shorter side of the picture. */
  fieldOfView: number;
}

export interface Camera {
  position: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  /** Tangent of half the field of view, horizontal and vertical. */
  tanHalf: [number, number];
}

/** A camera that looks at the origin. `aspect` is width over height. */
export function orbitCamera(pose: Pose, aspect: number): Camera {
  const { azimuth, elevation, distance, fieldOfView } = pose;
  const ca = Math.cos(azimuth);
  const sa = Math.sin(azimuth);
  const ce = Math.cos(elevation);
  const se = Math.sin(elevation);
  const t = Math.tan(fieldOfView / 2);
  return {
    position: [distance * ce * sa, distance * se, distance * ce * ca],
    right: [ca, 0, -sa],
    up: [-se * sa, ce, -se * ca],
    forward: [-ce * sa, -se, -ce * ca],
    tanHalf: aspect >= 1 ? [t * aspect, t] : [t, t / aspect],
  };
}
