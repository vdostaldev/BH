/**
 * An observer who moves along the radius of a non-spinning hole, above all one
 * in free fall, in units of the Schwarzschild radius and the time light needs to
 * cross it. Reference for src/shaders/observer.wgsl.
 */
import { CRITICAL_IMPACT, type Vec3 } from './schwarzschild';

/**
 * `energy` is the conserved energy per mass, `infall` is -dr/dτ. They belong
 * together by energy² - infall² = 1 - 1/r. Both stay finite at the horizon, where
 * the speed relative to a hovering observer would become 1 and then lose its meaning.
 */
export interface Motion {
  energy: number;
  infall: number;
}

/** At rest, r > 1. */
export const hovering = (r: number): Motion => ({ energy: Math.sqrt(1 - 1 / r), infall: 0 });

/** With a share of the speed of an observer who fell from rest at infinity. */
export function fallingIn(r: number, share = 1): Motion {
  if (share >= 1) return { energy: 1, infall: Math.sqrt(1 / r) };
  const infall = share * Math.sqrt(1 / r);
  return { energy: Math.sqrt(1 - 1 / r + infall * infall), infall };
}

/** Fraction of the speed of light. Only means something for r > 1. */
export const speedPastHovering = (motion: Motion): number => motion.infall / motion.energy;

/** Until r = 0, for free fall from rest at infinity. */
export const properTimeLeft = (r: number): number => (2 / 3) * r ** 1.5;

/** Solution of dr/dτ = -sqrt(1/r). */
export const radiusAfter = (r0: number, properTime: number): number =>
  Math.max(0, r0 ** 1.5 - 1.5 * properTime) ** (2 / 3);

/**
 * Turns a direction seen by the observer into the velocity that the integrator
 * needs, and gives the observed frequency over the frequency far away.
 *
 * In the observer's frame the photon moves along -direction. Its conserved energy
 * is its local frequency times (energy + infall d_r), which has to be 1. Inside
 * the horizon this can be zero or less: such light would have to come from the
 * hole itself. There is none, so the shift is 0 and the ray points inwards,
 * which the integrator counts as captured.
 */
export function launchFrom(x: Vec3, direction: Vec3, motion: Motion): { velocity: Vec3; shift: number } {
  const r = Math.hypot(...x);
  const radial = x.map((v) => v / r) as Vec3;
  const outward = direction.reduce((sum, v, i) => sum + v * radial[i]!, 0);
  const { energy, infall } = motion;
  const conserved = energy + infall * outward;
  if (conserved < 1e-4) return { velocity: radial.map((v) => -v) as Vec3, shift: 0 };
  const shift = 1 / conserved;
  const along = shift * (infall + energy * outward);
  const velocity = radial.map((n, i) => along * n + shift * (direction[i]! - outward * n)) as Vec3;
  return { velocity, shift };
}

/**
 * Angle between the centre and the edge of the shadow. The edge has the critical
 * impact parameter: r sin(angle) = b (energy - infall cos(angle)). Outside the
 * photon sphere the ray at the edge starts inwards, inside it starts outwards,
 * which are the two solutions of that equation.
 */
export function movingShadowAngle(r: number, { energy, infall }: Motion): number {
  const turn = Math.acos(Math.min(1, (CRITICAL_IMPACT * energy) / Math.hypot(r, CRITICAL_IMPACT * infall)));
  return Math.atan2(r, CRITICAL_IMPACT * infall) + (r < 1.5 ? turn : -turn);
}

// --- The fall on screen ---

/**
 * Proper time does not run at a fixed rate on screen, or the part near the hole
 * would be over in a blink: from r = 1 to the centre it is 0.67 rs/c, from r = 20
 * it is 60. Instead, every second the same share of the remaining time passes.
 * That makes r fall by a factor e in this many seconds, so 20 s from r = 20 to 0.07.
 */
export const SECONDS_PER_E_FOLD = 3.4;
/** The engines push for this long. */
export const BOOST_SECONDS = 1.5;
/** The picture starts to fade at the first radius, and is black and stops at the second. */
export const FADE_RADII: readonly [number, number] = [0.1, 0.05];

export interface FallState {
  r: number;
  motion: Motion;
  /** Share of the speed of free fall, from 0 to 1 during the boost. */
  boosted: number;
  properTimeLeft: number;
  /** rs/c of the observer's time per second on screen. */
  rate: number;
  /** 1, and 0 once the picture is black. */
  brightness: number;
  ended: boolean;
}

/**
 * State after `seconds` on screen, for a camera that hovered at r0.
 *
 * A hovering camera is at rest. Falling "from rest at infinity" means that it
 * already has the speed sqrt(1/r) here, so something has to push it. During the
 * first 1.5 s its speed is raised smoothly from 0 to that, as by an engine that
 * points away from the hole. Radius, speed, aberration and Doppler shift belong
 * together at every moment, also during the push: dr/dτ = -share sqrt(1/r).
 * With dτ/dt proportional to r^1.5 this has an exact solution.
 */
export function fallAt(r0: number, seconds: number): FallState {
  const x = Math.min(seconds / BOOST_SECONDS, 1);
  const share = x * x * (3 - 2 * x);
  // Integral of the share
  const pushed = BOOST_SECONDS * (x ** 3 - 0.5 * x ** 4) + Math.max(0, seconds - BOOST_SECONDS);
  const [dim, black] = FADE_RADII;
  const r = Math.max(black, r0 * Math.exp(-pushed / SECONDS_PER_E_FOLD));
  const ended = r <= black;
  return {
    r,
    // Inside the horizon only free fall is left
    motion: fallingIn(r, r > 1 ? share : 1),
    boosted: share,
    properTimeLeft: properTimeLeft(r),
    rate: ended ? 0 : r ** 1.5 / SECONDS_PER_E_FOLD,
    brightness: Math.min(1, Math.max(0, Math.log(r / black) / Math.log(dim / black))),
    ended,
  };
}
