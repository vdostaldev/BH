import { hovering, movingShadowAngle, type FallState, type Motion } from '../physics/fall';
import type { Pose } from './camera';

/** Radians across the shorter side of the picture, close to the hole. */
const WIDE = 1.4;
/** The change happens between this radius and a sixth of it, or from just below the start. */
const TURN_FROM = 8;
const TURN_ACROSS = 6;
/** How far the edge of the shadow ends up below the middle, as part of half the picture. */
const EDGE_BELOW = 0.3;

export interface Look {
  right: number;
  up: number;
}

/**
 * Where the camera looks during a fall. The shadow grows to half of the sky, so
 * looking straight at it would soon show nothing but black. Instead the view widens
 * and turns up by as much as the shadow grows, which keeps its edge in the picture.
 * `look` is what the user adds by hand.
 */
export function fallPose(start: Pose, { r, motion }: FallState, look: Look): Pose {
  const from = Math.min(TURN_FROM, 0.9 * start.distance);
  const part = Math.min(1, Math.max(0, Math.log(from / r) / Math.log(TURN_ACROSS)));
  const near = part * part * (3 - 2 * part);
  const blend = (a: number, b: number) => a + near * (b - a);
  const fieldOfView = blend(start.fieldOfView, Math.max(start.fieldOfView, WIDE));
  const up = movingShadowAngle(r, motion) - (EDGE_BELOW * fieldOfView) / 2;
  return {
    ...start,
    distance: r,
    fieldOfView,
    lookRight: blend(start.lookRight, 0) + look.right,
    lookUp: blend(start.lookUp, up) + look.up,
  };
}

/** Frequency of light at the edge of the shadow over that far away. */
function shiftAtEdge(r: number, motion: Motion): number {
  return 1 / (motion.energy - motion.infall * Math.cos(movingShadowAngle(r, motion)));
}

/**
 * Factor for the exposure. Light from ahead gets brighter with the fourth power of
 * its blueshift, a hundredfold at r = 1.5, and would leave nothing but white. The
 * camera stops down by the third power, so the light still gets brighter but keeps its
 * structure. The last part fades to black, steeply, because the light is strong there.
 */
export function fallExposure(startRadius: number, { r, motion, brightness }: FallState, beaming: boolean): number {
  const gained = shiftAtEdge(r, motion) / shiftAtEdge(startRadius, hovering(startRadius));
  return brightness ** 6 * (beaming ? gained ** -3 : 1);
}
