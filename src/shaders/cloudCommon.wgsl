// For the pass that draws the map of the gas clouds and for the one that reads it.

const TURN = 6.283185307179586;
// The map covers the radii from 0.5, the smallest horizon, to 40, evenly in log r
const CLOUD_RANGE = 4.3820266;

/// Place on the map, 0 to 1. Angles count from +z towards +x and may be any number of turns.
fn cloudPlace(r: f32, angle: f32) -> vec2f {
  return vec2f(fract(angle / TURN), log(2.0 * r) / CLOUD_RANGE);
}

/// Equivalent to parcelShift in src/physics/cloud.ts, which has the tests. The limit
/// only matters where rounding errors win, right at the horizon.
fn parcelShift(r: f32, radial: f32, momentum: f32, rayRadial: f32, rayMomentum: f32, spin: f32) -> f32 {
  let a = 0.5 * spin;
  let a2 = a * a;
  let r2 = r * r;
  let f = 1.0 - 1.0 / r;
  // Conserved energy per mass, from the length of the velocity
  let around = 1.0 + a2 * (1.0 + 1.0 / r) / r2;
  let dragged = a * momentum / (r2 * r);
  let rest = radial * radial + f + (a2 + momentum * momentum * f) / r2;
  let energy = (dragged + sqrt(max(dragged * dragged + around * rest, 0.0))) / around;
  let time = r2 * around * energy - a * momentum / r;
  let turn = f * momentum + a * energy / r;
  return max(r2 - r + a2, 0.0) / max(time + r2 * rayRadial * radial + rayMomentum * turn, 1e-3);
}
