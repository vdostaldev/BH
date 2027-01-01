// Last pass: linear light to display values. Milestone 4 replaces the simple
// curve with a filmic one.

@group(0) @binding(1) var radiance: texture_2d<f32>;
@group(0) @binding(2) var smoothly: sampler;

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  // One triangle that covers the whole screen
  let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
}

fn encodeSrgb(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308));
}

// Interleaved gradient noise (Jimenez, 2014), hides the 8-bit steps in dark areas
fn dither(pixel: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(pixel + 5.588238 * (view.frame % 64.0), vec2f(0.06711056, 0.00583715)))) - 0.5;
}

@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let pixel = position.xy * view.canvasScale;
  let light = textureSampleLevel(radiance, smoothly, pixel / view.resolution, 0.0).rgb;
  var colour = encodeSrgb(1.0 - exp(-light * view.exposure));
  colour += dither(position.xy) / 255.0 * select(vec3f(0.0), vec3f(1.0), colour > vec3f(0.0));

  let direction = pixelDirection(pixel);
  let angle = acos(clamp(dot(direction, -normalize(view.position)), -1.0, 1.0));
  // Derivatives have to be taken outside the branch
  let change = length(vec2f(dpdx(angle), dpdy(angle)));
  if (view.markedAngle > 0.0) {
    // Dashed, so the traced edge stays visible in the gaps
    // Radians per pixel straight away from the middle of the shadow
    let across = abs(angle - view.markedAngle) / change;
    let around = atan2(dot(direction, view.up), dot(direction, view.right));
    let dash = step(0.5, fract(around / PI * 12.0));
    colour = mix(colour, vec3f(0.847, 0.267, 0.169), dash * clamp(1.5 - across, 0.0, 1.0));
  }
  return vec4f(colour, 1.0);
}
