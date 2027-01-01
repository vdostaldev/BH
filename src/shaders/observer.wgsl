// Light seen by an observer who hovers or moves along the radius, also inside the
// horizon. Equivalent to src/physics/fall.ts, which has the derivation and the tests.

struct Launch {
  velocity: vec3f,
  // Observed frequency over that far away, or 0 where no light can come from
  shift: f32,
}

// Shift of the ray that is being followed, for everything it meets
var<private> observerShift: f32 = 1.0;

/// `energy` is the conserved energy per mass of the observer, `infall` is -dr/dτ.
fn launchFrom(x: vec3f, direction: vec3f, energy: f32, infall: f32) -> Launch {
  let radial = normalize(x);
  let outward = dot(direction, radial);
  let conserved = energy + infall * outward;
  if (conserved < 1e-4) {
    // Would have to come from the hole itself. Inwards means captured at once
    return Launch(-radial, 0.0);
  }
  let shift = 1.0 / conserved;
  let along = (infall + energy * outward) * shift;
  return Launch(along * radial + shift * (direction - outward * radial), shift);
}
