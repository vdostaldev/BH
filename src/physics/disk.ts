/**
 * Gas on circular orbits around a non-spinning hole, in units of the
 * Schwarzschild radius and of the time light needs to cross it. Reference for
 * src/shaders/disk.wgsl. The gas turns around the +y axis.
 */

/** Innermost stable circular orbit. Gas further in cannot orbit and falls. */
export const ISCO = 3;

/** Radians per unit of time as seen from far away: Kepler's law, also exact here. */
export function orbitalSpeed(r: number): number {
  return Math.sqrt(0.5 / (r * r * r));
}

/**
 * Observed over emitted frequency, for gas at radius r and a camera at rest.
 * Contains Doppler shift, time dilation and gravitational redshift at once.
 * `angularMomentum` is the y component of x × v of the ray traced backwards
 * from the camera; the real photon runs the other way, hence the plus sign.
 */
export function shiftFactor(r: number, angularMomentum: number, cameraDistance: number): number {
  const far = Math.sqrt(1 - 1.5 / r) / (1 + orbitalSpeed(r) * angularMomentum);
  return far / Math.sqrt(1 - 1 / cameraDistance);
}

/**
 * Temperature over its maximum for a thin disk that loses its heat on the spot
 * (Shakura and Sunyaev 1973). Nothing heats the gas at the inner edge, so the
 * maximum lies at 49/36 of the inner radius.
 */
export function temperatureProfile(r: number, inner: number): number {
  const flux = (s: number) => s ** -3 * (1 - Math.sqrt(1 / s));
  return r <= inner ? 0 : (flux(r / inner) / flux(49 / 36)) ** 0.25;
}
