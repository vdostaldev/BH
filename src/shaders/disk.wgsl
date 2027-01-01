// Gas on circular orbits, turning with the hole. Equivalent to src/physics/kerr.ts,
// and without spin to src/physics/disk.ts, which have the tests.

fn orbitalSpeed(r: f32, spin: f32) -> f32 {
  return 0.70710678 / (r * sqrt(r) + 0.35355339 * spin);
}

/// Emitted to observed frequency, for an observer far away. Multiply by the
/// observer's own shift for the full factor g.
fn farShift(r: f32, angularMomentum: f32, spin: f32) -> f32 {
  let s = 0.70710678 * spin / (r * sqrt(r));
  let rate = sqrt(max(1.0 - 1.5 / r + s, 0.0)) / (1.0 + 0.5 * s);
  return rate / (1.0 + orbitalSpeed(r, spin) * angularMomentum);
}

/// Radius of gas near the plane of the disk. Spin flattens the coordinates a little.
fn gasRadius(p: vec3f, spin: f32) -> f32 {
  return sqrt(max(dot(p.xz, p.xz) - 0.25 * spin * spin, 1e-4));
}

fn temperatureProfile(r: f32, inner: f32) -> f32 {
  let s = r / inner;
  let flux = (1.0 - sqrt(1.0 / max(s, 1.0))) / (s * s * s);
  // Maximum of the line above, reached at s = 49/36
  return sqrt(sqrt(flux / 0.0566528));
}
