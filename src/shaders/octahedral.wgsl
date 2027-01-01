// Octahedral map: a direction in two numbers between -1 and 1.

fn encodeDirection(d: vec3f) -> vec2f {
  let p = d.xy / (abs(d.x) + abs(d.y) + abs(d.z));
  let folded = (1.0 - abs(p.yx)) * select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));
  return select(folded, p, d.z >= 0.0);
}

fn decodeDirection(e: vec2f) -> vec3f {
  let z = 1.0 - abs(e.x) - abs(e.y);
  let folded = (1.0 - abs(e.yx)) * select(vec2f(-1.0), vec2f(1.0), e >= vec2f(0.0));
  return normalize(vec3f(select(folded, e, z >= 0.0), z));
}

// An anchor says which point a pixel shows, in two numbers: a direction in the
// sky as above, a point of the disk as x + GAS and z, or nothing.
const NO_ANCHOR = vec2f(9.0, 0.0);
const GAS = 100.0;
