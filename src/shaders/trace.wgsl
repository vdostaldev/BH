// Pass 1: one light ray per pixel, backwards from the camera. Stores where in
// the sky it came from. What it crosses on the way goes into `light`, with the
// transparency in alpha.

@group(0) @binding(1) var skyDirection: texture_storage_2d<rg32float, write>;
@group(0) @binding(2) var light: texture_storage_2d<rgba16float, write>;

// Octahedral map: a direction in two numbers between -1 and 1
fn encodeDirection(d: vec3f) -> vec2f {
  let p = d.xy / (abs(d.x) + abs(d.y) + abs(d.z));
  let folded = (1.0 - abs(p.yx)) * select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));
  return select(folded, p, d.z >= 0.0);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.resolution);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let velocity = launch(view.position, pixelDirection(vec2f(id.xy) + 0.5));
  let h = cross(view.position, velocity);
  let h2 = dot(h, h);
  // A fixed pattern that spreads the sampling error of the disk evenly (Jimenez, 2014)
  let jitter = fract(52.9829189 * fract(dot(vec2f(id.xy), vec2f(0.06711056, 0.00583715))));

  var ray = Ray(view.position, velocity);
  var met = vec4f(0.0, 0.0, 0.0, 1.0);
  var fate = UNDECIDED;
  var steps = 0u;
  let limit = u32(view.maxSteps);
  while (steps < limit) {
    let r = length(ray.x);
    let now = fateOf(ray, r, view.escapeRadius);
    if (now != TRAVELLING) {
      fate = now;
      break;
    }
    let dt = stepLength(r, view.stepSize);
    let next = advance(ray, h2, dt);
    steps++;
    if (view.diskDensity > 0.0) {
      crossDisk(ray, next, dt, h.y, jitter, &met);
      if (met.a <= 0.0) {
        fate = ABSORBED;
        break;
      }
    }
    ray = next;
  }

  let escaped = fate == ESCAPED;
  let sky = select(vec2f(9.0), encodeDirection(normalize(ray.v)), escaped);
  textureStore(skyDirection, id.xy, vec4f(sky, 0.0, 0.0));

  if (view.showSteps > 0.0) {
    // Brightness is the step count. Rays that never reach the sky are red.
    let level = 0.02 + f32(steps) / 120.0;
    let tint = select(vec3f(1.0, 0.10, 0.04), vec3f(1.0, 0.96, 0.86), escaped);
    met = vec4f(tint * level, 0.0);
  }
  textureStore(light, id.xy, met);
}
