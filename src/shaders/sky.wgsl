// Pass 2: the sky behind the hole, looked up in the directions from pass 1.
//
// Lensing stretches the sky by very different amounts across the picture. The
// difference between neighbouring rays says how much sky one pixel covers, and
// each star is spread over exactly that shape. Magnified stars therefore get
// brighter and stretch into arcs without any special case.
//
// With several samples per pixel, pass 1 and 2 run once per sample and add up.
// All pixels of a sample share one offset, so neighbours are always exactly one
// pixel apart and the differences stay right. It also needs no extra memory per sample.

@group(0) @binding(1) var skyDirection: texture_2d<f32>;
@group(0) @binding(2) var light: texture_2d<f32>;
@group(0) @binding(4) var<storage, read> blackbody: array<vec4f>;
@group(0) @binding(3) var radiance: texture_storage_2d<rgba16float, write>;
// Sum of the samples before this one
@group(0) @binding(5) var sum: texture_2d<f32>;
@group(1) @binding(0) var<uniform> part: Part;

// Spread of a star in pixels, and its true size in radians
const STAR_BLUR = 0.55;
const STAR_SIZE = 1.3e-4;

const GALAXY_POLE = vec3f(-0.50647, 0.85941, -0.07006);
const GALAXY_CENTRE = vec3f(-0.10006, -0.13928, -0.98518);
const BACKGROUND = vec3f(0.0011, 0.0012, 0.0015);
const BRIGHTEST = 3.0e4;

// What the motion and the depth of the camera do to the light of the sky
var<private> skyShift: f32;
var<private> skyTint: vec3f;

// Direction in xyz, and w = 1 if the ray reached the sky
fn directionAt(p: vec2i) -> vec4f {
  if (any(p < vec2i(0)) || any(p >= vec2i(view.resolution))) {
    return vec4f(0.0);
  }
  let e = textureLoad(skyDirection, p, 0).xy;
  if (e.x > 2.0) {
    return vec4f(0.0);
  }
  return vec4f(decodeDirection(e), 1.0);
}

// Change of direction from one pixel to the next
fn change(p: vec2i, offset: vec2i, d: vec3f) -> vec3f {
  let a = directionAt(p + offset);
  let b = directionAt(p - offset);
  if (a.w > 0.0 && b.w > 0.0) {
    return 0.5 * (a.xyz - b.xyz);
  }
  if (a.w > 0.0) {
    return a.xyz - d;
  }
  if (b.w > 0.0) {
    return d - b.xyz;
  }
  return vec3f(1.0);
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

fn unit(h: vec3u) -> vec3f {
  return vec3f(h >> vec3u(8u)) / 16777216.0;
}

fn noise(p: vec3f) -> f32 {
  let cell = floor(p);
  let f = p - cell;
  let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let base = vec3i(cell) + 4096;
  var sum = 0.0;
  for (var i = 0u; i < 8u; i++) {
    let corner = vec3u(i & 1u, (i >> 1u) & 1u, i >> 2u);
    let gradient = unit(hash(vec3u(base) + corner)) * 2.0 - 1.0;
    let near = mix(1.0 - w, w, vec3f(corner));
    sum += near.x * near.y * near.z * dot(gradient, f - vec3f(corner));
  }
  return sum;
}

// Octaves smaller than the sky covered by one pixel are left out
fn fbm(d: vec3f, frequency: f32, shift: f32, octaves: i32, coverage: f32) -> f32 {
  var sum = 0.0;
  var amplitude = 1.0;
  var q = d * frequency + shift;
  var scale = frequency;
  for (var i = 0; i < octaves; i++) {
    let visible = 1.0 - smoothstep(0.25, 0.7, scale * coverage);
    if (visible <= 0.0) {
      break;
    }
    sum += amplitude * visible * noise(q);
    amplitude *= 0.52;
    scale *= 2.03;
    q = q.yzx * 2.03 + 11.7;
  }
  return sum;
}

fn galaxy(d: vec3f, coverage: f32) -> vec3f {
  let latitude = dot(d, GALAXY_POLE);
  if (abs(latitude) > 0.62) {
    return vec3f(0.0);
  }
  let cloud = fbm(d, 2.7, 3.1, 5, coverage);
  let width = 0.115 * (1.0 + 0.55 * cloud);
  let band = exp(-pow(latitude / width, 2.0)) * (0.75 + 0.9 * cloud);
  let centre = exp((dot(d, GALAXY_CENTRE) - 1.0) / 0.06) * exp(-pow(latitude / 0.13, 2.0));

  let filaments = fbm(d, 8.5, 1.2 * cloud, 6, coverage);
  let lane = exp(-pow((latitude + 0.05 * cloud) / 0.055, 2.0));
  let dust = 2.2 * smoothstep(-0.25, 0.75, filaments + 0.42 * lane - 0.12);
  let reddening = exp(-dust * vec3f(0.86, 1.0, 1.14));

  let disk = 0.0145 * max(band, 0.0) * vec3f(0.84, 0.92, 1.10);
  let bulge = 0.027 * centre * (1.0 + 0.5 * cloud) * vec3f(1.12, 0.97, 0.80);
  return (disk + bulge) * reddening;
}

// Cube faces with equal angles per cell, so the star density is nearly even
fn toFace(d: vec3f) -> vec3f {
  let a = abs(d);
  var face = 0.0;
  var p = vec2f(0.0);
  if (a.x >= a.y && a.x >= a.z) {
    face = select(1.0, 0.0, d.x > 0.0);
    p = d.yz / a.x;
  } else if (a.y >= a.z) {
    face = select(3.0, 2.0, d.y > 0.0);
    p = d.zx / a.y;
  } else {
    face = select(5.0, 4.0, d.z > 0.0);
    p = d.xy / a.z;
  }
  return vec3f(atan(p) * (2.0 / PI) + 0.5, face);
}

fn fromFace(uv: vec2f, face: u32) -> vec3f {
  let p = tan((uv - 0.5) * (0.5 * PI));
  let s = select(1.0, -1.0, (face & 1u) == 1u);
  switch (face >> 1u) {
    case 0u: { return normalize(vec3f(s, p.x, p.y)); }
    case 1u: { return normalize(vec3f(p.y, s, p.x)); }
    default: { return normalize(vec3f(p.x, p.y, s)); }
  }
}

/// Most stars are cooler than the sun, the few hot ones are seen from far away
fn starColour(u: f32) -> vec3f {
  return blackbodyColour(skyShift * 3200.0 * pow(4.6, pow(u, 1.25)));
}

struct Coverage {
  direction: vec3f,
  t1: vec3f,
  t2: vec3f,
  // Inverse covariance: xx, xy, yy
  inverse: vec3f,
  peak: f32,
  size: f32,
}

// Stars with at least `faintest` flux, one candidate per cell. Their number falls
// with flux to the power -3/2, as it does for stars spread evenly through space.
fn stars(c: Coverage, cells: f32, share: f32, faintest: f32, brightest: f32) -> vec3f {
  let place = toFace(c.direction);
  let face = u32(place.z);
  let corner = vec2i(floor(place.xy * cells - 0.5));
  let crowding = 0.45 + 1.1 * exp(-pow(dot(c.direction, GALAXY_POLE) / 0.30, 2.0));
  let smallest = pow(faintest / brightest, 1.5);

  var sum = vec3f(0.0);
  for (var i = 0; i < 4; i++) {
    let cell = corner + vec2i(i & 1, i >> 1);
    if (any(cell < vec2i(0)) || any(cell >= vec2i(i32(cells)))) {
      continue;
    }
    let key = vec3u(vec2u(cell), face * 1024u + u32(cells));
    let a = hash(key);
    let chance = unit(a);
    if (chance.z > share * crowding) {
      continue;
    }
    let b = unit(hash(a));
    let star = fromFace((vec2f(cell) + 0.06 + 0.88 * chance.xy) / cells, face);
    let apart = star - c.direction;
    let q = vec2f(dot(apart, c.t1), dot(apart, c.t2));
    let distance = c.inverse.x * q.x * q.x + 2.0 * c.inverse.y * q.x * q.y + c.inverse.z * q.y * q.y;
    if (distance > 30.0) {
      continue;
    }
    let flux = faintest * pow(mix(smallest, 1.0, b.x), -2.0 / 3.0);
    sum += flux * exp(-0.5 * distance) * c.peak * starColour(b.y);
  }
  // Once a pixel covers a good part of a cell, only the average is left
  let blend = smoothstep(0.10, 0.30, c.size * cells * (2.0 / PI));
  let perSteradian = share * crowding * cells * cells * 6.0 / (4.0 * PI);
  let average = perSteradian * 3.0 * faintest * (1.0 - pow(smallest, 1.0 / 3.0)) * vec3f(1.05, 0.98, 0.95) * skyTint;
  return mix(sum, average, blend);
}

fn add(p: vec2i, light: vec3f) {
  var total = light * part.share;
  if (part.sample > 0u) {
    total += textureLoad(sum, p, 0).rgb;
  }
  textureStore(radiance, p, vec4f(total, 1.0));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  if (any(p >= vec2i(view.resolution))) {
    return;
  }
  let crossed = textureLoad(light, p, 0);
  let d = directionAt(p);
  if (d.w == 0.0 || crossed.a <= 0.0) {
    add(p, crossed.rgb);
    return;
  }

  var c: Coverage;
  c.direction = d.xyz;
  let helper = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(d.x) > 0.7);
  c.t1 = normalize(cross(d.xyz, helper));
  c.t2 = cross(d.xyz, c.t1);
  let dx = change(p, vec2i(1, 0), d.xyz) * STAR_BLUR;
  let dy = change(p, vec2i(0, 1), d.xyz) * STAR_BLUR;
  let jx = vec2f(dot(dx, c.t1), dot(dx, c.t2));
  let jy = vec2f(dot(dy, c.t1), dot(dy, c.t2));
  let own = STAR_SIZE * STAR_SIZE;
  let xx = jx.x * jx.x + jy.x * jy.x + own;
  let yy = jx.y * jx.y + jy.y * jy.y + own;
  let xy = jx.x * jx.y + jy.x * jy.y;
  let determinant = max(xx * yy - xy * xy, own * own);
  c.inverse = vec3f(yy, -xy, xx) / determinant;
  c.peak = 1.0 / (2.0 * PI * sqrt(determinant));
  c.size = sqrt(xx + yy);

  // Blackbody light stays blackbody light, at a temperature that is `skyShift` times
  // as high. Its intensity goes with the fourth power of that, like the disk's.
  let seen = pixelDirection(vec2f(p) + part.subpixel);
  let launched = launchFrom(view.position, seen, view.observerEnergy, view.observerInfall);
  skyShift = mix(1.0, launched.shift, view.beaming);
  skyTint = blackbodyColour(skyShift * 5800.0) / blackbodyColour(5800.0);
  var sky = (BACKGROUND + galaxy(d.xyz, c.size)) * skyTint;
  sky += stars(c, 9.0, 0.34, 4.5e-6, 1.5e-4);
  sky += stars(c, 34.0, 0.46, 5.0e-7, 4.5e-6);
  sky += stars(c, 118.0, 0.62, 6.0e-8, 5.0e-7);
  add(p, crossed.rgb + crossed.a * min(pow(skyShift, 4.0) * sky, vec3f(BRIGHTEST)));
}
