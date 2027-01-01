// Gas on circular orbits. Equivalent to src/physics/disk.ts, which has the tests.

fn orbitalSpeed(r: f32) -> f32 {
  return sqrt(0.5 / (r * r * r));
}

/// Emitted to observed frequency, for an observer far away. Multiply by the
/// observer's own shift for the full factor g.
fn farShift(r: f32, angularMomentum: f32) -> f32 {
  return sqrt(max(1.0 - 1.5 / r, 0.0)) / (1.0 + orbitalSpeed(r) * angularMomentum);
}

fn temperatureProfile(r: f32, inner: f32) -> f32 {
  let s = r / inner;
  let flux = (1.0 - sqrt(1.0 / max(s, 1.0))) / (s * s * s);
  // Maximum of the line above, reached at s = 49/36
  return sqrt(sqrt(flux / 0.0566528));
}
