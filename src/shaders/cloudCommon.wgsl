// For the pass that draws the map of the gas clouds and for the one that reads it.

const TURN = 6.283185307179586;
// The map covers the radii from 1 to 40, evenly in log r
const CLOUD_RANGE = 3.6888795;

/// Place on the map, 0 to 1. Angles count from +z towards +x and may be any number of turns.
fn cloudPlace(r: f32, angle: f32) -> vec2f {
  return vec2f(fract(angle / TURN), log(r) / CLOUD_RANGE);
}

/// Equivalent to parcelShift in src/physics/cloud.ts, which has the tests. The limit
/// only matters where rounding errors win, right at the horizon.
fn parcelShift(r: f32, radial: f32, momentum: f32, rayRadial: f32, rayMomentum: f32) -> f32 {
  let f = 1.0 - 1.0 / r;
  let energy = sqrt(radial * radial + f * (1.0 + momentum * momentum / (r * r)));
  return 1.0 / max((energy + rayRadial * radial) / f + rayMomentum * momentum / (r * r), 1e-3);
}
