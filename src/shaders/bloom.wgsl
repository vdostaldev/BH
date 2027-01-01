// Light scattered in the lens. The picture is halved several times and then
// added up again from the smallest to the largest, which gives a wide, smooth
// kernel. All weights add up to 1, so no light is gained or lost on the way.
// Filters after Jimenez, "Next generation post processing in Call of Duty", 2014.

@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var smoothly: sampler;
@group(0) @binding(2) var result: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var sharper: texture_2d<f32>;

// Share of the next wider level when going up
const SPREAD = 0.68;

fn sampleAt(uv: vec2f) -> vec3f {
  return textureSampleLevel(source, smoothly, uv, 0.0).rgb;
}

// A single very bright pixel would flicker as a large spot, so it counts less
fn calm(c: vec3f) -> f32 {
  return 1.0 / (1.0 + dot(c, vec3f(0.2126, 0.7152, 0.0722)));
}

fn halve(id: vec2u, first: bool) {
  let size = textureDimensions(result);
  if (any(id >= size)) {
    return;
  }
  let uv = (vec2f(id) + 0.5) / vec2f(size);
  let t = 1.0 / vec2f(textureDimensions(source));
  // Five overlapping boxes: one in the middle with half of the weight, four around it
  var around: array<vec3f, 9>;
  for (var i = 0; i < 9; i++) {
    around[i] = sampleAt(uv + t * 2.0 * vec2f(f32(i % 3) - 1.0, f32(i / 3) - 1.0));
  }
  var total = vec3f(0.0);
  var weights = 0.0;
  for (var i = 0; i < 4; i++) {
    let corner = vec2i(i & 1, i >> 1);
    let at = corner.x + 3 * corner.y;
    let inner = sampleAt(uv + t * (vec2f(corner) * 2.0 - 1.0));
    let outer = 0.25 * (around[at] + around[at + 1] + around[at + 3] + around[at + 4]);
    let a = 0.125 * select(1.0, calm(inner), first);
    let b = 0.125 * select(1.0, calm(outer), first);
    total += a * inner + b * outer;
    weights += a + b;
  }
  textureStore(result, id, vec4f(total / weights, 1.0));
}

@compute @workgroup_size(8, 8)
fn first(@builtin(global_invocation_id) id: vec3u) {
  halve(id.xy, true);
}

@compute @workgroup_size(8, 8)
fn down(@builtin(global_invocation_id) id: vec3u) {
  halve(id.xy, false);
}

@compute @workgroup_size(8, 8)
fn up(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(result);
  if (any(id.xy >= size)) {
    return;
  }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let t = 1.0 / vec2f(textureDimensions(source));
  var wide = vec3f(0.0);
  for (var i = 0; i < 9; i++) {
    let o = vec2i(i % 3, i / 3) - 1;
    wide += f32((2 - abs(o.x)) * (2 - abs(o.y))) / 16.0 * sampleAt(uv + t * vec2f(o));
  }
  textureStore(result, id.xy, vec4f(mix(textureLoad(sharper, id.xy, 0).rgb, wide, SPREAD), 1.0));
}
