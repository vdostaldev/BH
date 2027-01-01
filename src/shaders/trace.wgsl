// Pass 1: one light ray per pixel, backwards from the camera. Stores where in
// the sky it came from. What it crosses on the way goes into `light`, with the
// transparency in alpha.

@group(0) @binding(0) var<uniform> view: View;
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
  let direction = pixelDirection(view, vec2f(id.xy) + 0.5);
  let velocity = launch(view.position, direction);
  let ray = traceRay(view.position, velocity, view.stepSize, u32(view.maxSteps), view.escapeRadius);

  let escaped = ray.fate == ESCAPED;
  let sky = select(vec2f(9.0), encodeDirection(normalize(ray.velocity)), escaped);
  textureStore(skyDirection, id.xy, vec4f(sky, 0.0, 0.0));

  if (view.showSteps > 0.0) {
    // Brightness is the step count. Rays that never reach the sky are red.
    let level = 0.02 + f32(ray.steps) / 120.0;
    let tint = select(vec3f(1.0, 0.10, 0.04), vec3f(1.0, 0.96, 0.86), escaped);
    textureStore(light, id.xy, vec4f(tint * level, 0.0));
  } else {
    textureStore(light, id.xy, vec4f(0.0, 0.0, 0.0, 1.0));
  }
}
