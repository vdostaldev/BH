// Needs a storage buffer `blackbody` with the table from src/physics/blackbody.ts.

/// Colour with luminance 1 of a black body. The table is even in log T, 800 to 40000 K.
fn blackbodyColour(kelvin: f32) -> vec3f {
  let last = f32(arrayLength(&blackbody) - 1u);
  let at = clamp(log(kelvin / 800.0) / log(50.0), 0.0, 1.0) * last;
  let low = u32(min(floor(at), last - 1.0));
  return mix(blackbody[low].rgb, blackbody[low + 1u].rgb, at - f32(low));
}
