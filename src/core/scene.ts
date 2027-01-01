import type { Pose } from './camera';

const DISTANCE = 14;
const FIELD_OF_VIEW = (48 * Math.PI) / 180;
const SECONDS_PER_ORBIT = 150;

/** The camera drifts around the hole, so the lensed sky keeps moving. */
export function poseAt(seconds: number): Pose {
  const turn = (2 * Math.PI * seconds) / SECONDS_PER_ORBIT;
  return {
    azimuth: 0.35 + turn,
    elevation: 0.16 + 0.07 * Math.sin(2 * turn),
    distance: DISTANCE,
    fieldOfView: FIELD_OF_VIEW,
  };
}
