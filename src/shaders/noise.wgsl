// Runs once: fills a 3D texture with four independent noise fields. It repeats
// in all directions, so the gas can sample it anywhere with one filtered read.

@group(0) @binding(0) var field: texture_storage_3d<rgba16float, write>;

const CELLS = 6u;
const OCTAVES = 4u;
const NOISE_GAIN = 3.9;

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

fn gradientNoise(p: vec3f, period: u32, seed: u32) -> f32 {
  let cell = floor(p);
  let f = p - cell;
  let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var sum = 0.0;
  for (var i = 0u; i < 8u; i++) {
    let corner = vec3u(i & 1u, (i >> 1u) & 1u, i >> 2u);
    let key = (vec3u(cell) + corner) % period + vec3u(seed * 131u, seed * 61u, seed * 17u);
    let gradient = normalize(vec3f(hash(key) >> vec3u(8u)) / 8388608.0 - 1.0);
    let near = mix(1.0 - w, w, vec3f(corner));
    sum += near.x * near.y * near.z * dot(gradient, f - vec3f(corner));
  }
  return sum;
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec3f(textureDimensions(field));
  let p = (vec3f(id) + 0.5) / size;
  var value = vec4f(0.0);
  for (var channel = 0u; channel < 4u; channel++) {
    var amplitude = 1.0;
    var period = CELLS;
    for (var octave = 0u; octave < OCTAVES; octave++) {
      value[channel] += amplitude * gradientNoise(p * f32(period), period, channel * OCTAVES + octave + 1u);
      amplitude *= 0.70;
      period *= 2u;
    }
  }
  // Brings the standard deviation close to 1, see the check in scripts/smoke.cjs
  textureStore(field, id, value * NOISE_GAIN);
}
