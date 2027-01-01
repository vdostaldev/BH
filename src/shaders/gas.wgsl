// Light from the disk: a thin layer of glowing, partly transparent gas.
// Needs view.wgsl, geodesic.wgsl, observer.wgsl, disk.wgsl and blackbody.wgsl.

@group(0) @binding(3) var noiseField: texture_3d<f32>;
@group(0) @binding(4) var noiseSampler: sampler;
@group(0) @binding(5) var<storage, read> blackbody: array<vec4f>;

// Half of the layer that is followed, in scale heights
const LAYER = 2.5;
const BRIGHTEST = 3.0e4;
// How fast the noise changes around the disk and per factor e in radius. The
// structure is the same at every radius, only its size grows with r. It is about
// five times longer along the orbit than across, as in simulations of magnetised disks.
const AROUND = 0.34;
const OUTWARD = 1.5;
// New patterns already trail: their angle falls by this much per factor e in radius
const TRAIL = 1.7;

/// Turbulence with mean 0 and deviation about 1, carried round by the gas.
/// Two patterns take turns, see src/physics/flow.ts.
fn turbulence(p: vec3f, r: f32, height: f32) -> vec2f {
  var sum = vec2f(0.0);
  let out = OUTWARD * log(r);
  let across = length(p.xz);
  let angularSpeed = orbitalSpeed(r, view.spin);
  for (var i = 0u; i < 2u; i++) {
    let layer = view.flow[i];
    let turned = angularSpeed * layer.w - TRAIL * log(r);
    let s = sin(turned);
    let c = cos(turned);
    // Where this gas was when the pattern was new
    let origin = vec2f(p.x * c - p.z * s, p.z * c + p.x * s) / across;
    var q = vec3f(origin * AROUND, out + 0.03 * height) + layer.xyz;
    let coarse = textureSampleLevel(noiseField, noiseSampler, q, 0.0);
    var value = coarse.xy;
    var amplitude = 0.55;
    for (var octave = 1.0; octave < view.turbulenceDetail; octave += 1.0) {
      q = q.zxy * 4.3 + 0.37;
      value += amplitude * textureSampleLevel(noiseField, noiseSampler, q, 0.0).xy;
      amplitude *= 0.55;
    }
    sum += view.flowWeight[i] * value;
  }
  return sum;
}

/// Adds the light met between two points of a ray. `light.rgb` is the light so
/// far, `light.a` the share of light from further back that still gets through.
fn crossDisk(a: Ray, b: Ray, dt: f32, angularMomentum: f32, jitter: f32, light: ptr<function, vec4f>) {
  let ra = gasRadius(a.x, view.spin);
  let rb = gasRadius(b.x, view.spin);
  let largest = min(max(ra, rb), view.diskOuter);
  let edge = LAYER * view.diskThickness * largest;
  let lowest = select(min(abs(a.x.y), abs(b.x.y)), 0.0, a.x.y * b.x.y < 0.0);
  if (lowest > edge || max(ra, rb) < view.diskInner || min(ra, rb) > view.diskOuter) {
    return;
  }

  // Part of the step inside the layer
  let rise = b.x.y - a.x.y;
  var from_ = 0.0;
  var to = 1.0;
  if (abs(rise) > 1e-5) {
    let s1 = (-edge - a.x.y) / rise;
    let s2 = (edge - a.x.y) / rise;
    from_ = clamp(min(s1, s2), 0.0, 1.0);
    to = clamp(max(s1, s2), 0.0, 1.0);
  }
  let span = to - from_;
  if (span <= 0.0) {
    return;
  }
  let path = span * length(b.x - a.x);
  let count = clamp(ceil(view.diskSamples * path / (2.0 * edge)), 1.0, view.diskSamples);
  let ds = span / count;

  for (var i = 0.0; i < count; i += 1.0) {
    let p = between(a, b, dt, from_ + (i + jitter) * ds);
    let r = gasRadius(p, view.spin);
    if (r <= view.diskInner || r >= view.diskOuter) {
      continue;
    }
    let scaleHeight = view.diskThickness * r;
    let n = turbulence(p, r, p.y / scaleHeight);
    let height = p.y / scaleHeight - 0.35 * n.y;
    if (abs(height) > LAYER) {
      continue;
    }

    let edges = smoothstep(1.0, 1.10, r / view.diskInner) * (1.0 - smoothstep(0.62, 1.0, r / view.diskOuter));
    // Log-normal, like density in supersonic turbulence. The mean stays 1.
    let clumps = exp(1.15 * n.x - 0.8);
    let density = edges * clumps * exp(-0.5 * height * height);

    let far = mix(1.0, farShift(r, angularMomentum, view.spin), view.beaming);
    let g = mix(1.0, far * observerShift, view.beaming);
    // Optical depth in the frame of the gas: affine length times emitted frequency
    let depth = view.diskDensity / (2.5066 * scaleHeight) * density * dt * ds / far;
    let absorbed = 1.0 - exp(-depth);

    let temperature = view.diskTemperature * temperatureProfile(r, view.diskInner) * (1.0 + 0.09 * n.x);
    let observed = g * temperature;
    // Intensity goes with the fourth power of the observed temperature, so with g^4
    // and is kept within the range of the texture, which only matters deep in a fall
    let brightness = min(view.diskBrightness * pow(observed / view.diskTemperature, 4.0), BRIGHTEST);
    *light = vec4f((*light).rgb + (*light).a * absorbed * brightness * blackbodyColour(observed), (*light).a * (1.0 - absorbed));
    if ((*light).a < 0.004) {
      (*light).a = 0.0;
      return;
    }
  }
}
