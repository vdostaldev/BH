// Last pass: scales the picture to the canvas, adds the light scattered in the
// lens, and turns linear light into display values with a little film grain.

@group(0) @binding(1) var picture: texture_2d<f32>;
@group(0) @binding(2) var smoothly: sampler;
@group(0) @binding(3) var scattered: texture_2d<f32>;

// Share of the light that bloom spreads at most
const MOST_BLOOM = 0.3;
// Size of a grain in canvas pixels
const GRAIN_SIZE = 1.5;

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

fn pictureAt(position: vec2f) -> vec3f {
  return textureSampleLevel(picture, smoothly, position / view.resolution, 0.0).rgb;
}

/// Catmull-Rom in five reads, for a picture with fewer pixels than the canvas.
/// Kept in the range of the nearest four, so there are no dark rims around bright light.
fn enlarged(position: vec2f) -> vec3f {
  let centre = floor(position - 0.5) + 0.5;
  let f = position - centre;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let middle = w1 + w2;
  let p0 = centre - 1.0;
  let p1 = centre + w2 / middle;
  let p3 = centre + 2.0;
  let sum = middle.x * middle.y * pictureAt(p1)
    + w0.x * middle.y * pictureAt(vec2f(p0.x, p1.y)) + w3.x * middle.y * pictureAt(vec2f(p3.x, p1.y))
    + middle.x * w0.y * pictureAt(vec2f(p1.x, p0.y)) + middle.x * w3.y * pictureAt(vec2f(p1.x, p3.y));
  let total = middle.x * middle.y + (w0.x + w3.x) * middle.y + middle.x * (w0.y + w3.y);

  let last = vec2i(view.resolution) - 1;
  let corner = vec2i(centre);
  let a = textureLoad(picture, clamp(corner, vec2i(0), last), 0).rgb;
  let b = textureLoad(picture, clamp(corner + vec2i(1, 0), vec2i(0), last), 0).rgb;
  let c = textureLoad(picture, clamp(corner + vec2i(0, 1), vec2i(0), last), 0).rgb;
  let d = textureLoad(picture, clamp(corner + vec2i(1, 1), vec2i(0), last), 0).rgb;
  return clamp(sum / total, min(min(a, b), min(c, d)), max(max(a, b), max(c, d)));
}

/// Mean over a canvas pixel that covers up to 2 × 2 traced ones
fn reduced(position: vec2f) -> vec3f {
  let o = 0.5 * (view.canvasScale - 1.0);
  return 0.25 * (pictureAt(position + vec2f(o, o)) + pictureAt(position + vec2f(-o, o))
    + pictureAt(position + vec2f(o, -o)) + pictureAt(position + vec2f(-o, -o)));
}

// Integer hash pcg3d (Jarzynski and Olano, 2020)
fn hash(key: vec3u) -> vec3u {
  var v = key * 1664525u + 1013904223u;
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v ^= v >> vec3u(16u);
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  return v;
}

/// Mean 0, deviation about 1, new in every frame
fn grain(canvasPixel: vec2f) -> f32 {
  let p = canvasPixel / GRAIN_SIZE;
  let cell = floor(p);
  let w = smoothstep(vec2f(0.0), vec2f(1.0), p - cell);
  var sum = 0.0;
  for (var i = 0u; i < 4u; i++) {
    let corner = vec2u(i & 1u, i >> 1u);
    let h = vec3f(hash(vec3u(vec2u(cell) + corner, u32(view.frame))) >> vec3u(8u)) / 16777216.0;
    let near = mix(1.0 - w, w, vec2f(corner));
    sum += near.x * near.y * (h.x + h.y + h.z - 1.5);
  }
  return 3.0 * sum;
}

/// Angle between the middle of the hole and the predicted edge of its shadow, in the
/// direction `away` from the middle
fn predictedEdge(middle: vec3f, away: vec3f) -> f32 {
  if (view.spin == 0.0) {
    return view.markedAngle;
  }
  let right = normalize(vec3f(-middle.z, 0.0, middle.x));
  let around = atan2(dot(away, cross(right, middle)), dot(away, right)) / (2.0 * PI) + 1.0;
  let place = fract(around) * 64.0;
  let i = u32(place) % 64u;
  let j = (i + 1u) % 64u;
  return mix(view.shadowEdge[i / 4u][i % 4u], view.shadowEdge[j / 4u][j % 4u], fract(place));
}

@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let pixel = position.xy * view.canvasScale;
  var colour: vec3f;
  if (view.showSteps > 0.0) {
    // Step counts are a measurement: no grain, no curve that changes the hue
    colour = encodeSrgb(1.0 - exp(-pictureAt(pixel)));
  } else {
    var light: vec3f;
    if (view.canvasScale > 1.0) {
      light = reduced(pixel);
    } else {
      light = enlarged(pixel);
    }
    if (view.bloom > 0.0) {
      let glow = textureSampleLevel(scattered, smoothly, pixel / view.resolution, 0.0).rgb;
      light = mix(light, glow, MOST_BLOOM * view.bloom);
    }
    colour = toneCurve(light * view.exposure);
    // Silver grains show most in the middle greys, and neither in black nor in white
    let grey = dot(colour, vec3f(0.2126, 0.7152, 0.0722));
    colour += view.grain * 4.0 * grey * (1.0 - grey) * grain(position.xy);
  }
  colour += dither(position.xy) / 255.0 * select(vec3f(0.0), vec3f(1.0), colour > vec3f(0.0));

  let direction = pixelDirection(pixel);
  let middle = -normalize(view.position);
  let along = dot(direction, middle);
  let angle = acos(clamp(along, -1.0, 1.0));
  // Derivatives have to be taken outside the branch
  let change = length(vec2f(dpdx(angle), dpdy(angle)));
  if (view.markedAngle > 0.0) {
    // In pixels. Dashed, so the traced edge stays visible in the gaps.
    let away = direction - along * middle;
    let across = abs(angle - predictedEdge(middle, away)) / change;
    let around = atan2(dot(away, view.up), dot(away, view.right));
    let dash = step(0.5, fract(around / PI * 12.0));
    colour = mix(colour, vec3f(0.847, 0.267, 0.169), dash * clamp(1.5 - across, 0.0, 1.0));
  }
  return vec4f(colour, 1.0);
}
