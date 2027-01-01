import type { Pose } from './camera';

const DISTANCE = 20;
const FIELD_OF_VIEW = (42 * Math.PI) / 180;
const SECONDS_PER_ORBIT = 240;

/**
 * From well above the disk, close enough that it leaves the frame, with the
 * hole off centre and the horizon tilted. The camera drifts slowly.
 */
export function poseAt(seconds: number): Pose {
  const turn = (2 * Math.PI * seconds) / SECONDS_PER_ORBIT;
  return {
    azimuth: 0.35 + turn,
    elevation: 0.36 + 0.06 * Math.sin(2 * turn),
    distance: DISTANCE,
    fieldOfView: FIELD_OF_VIEW,
    lookRight: -0.1,
    lookUp: -0.045,
    roll: 0.24,
  };
}
