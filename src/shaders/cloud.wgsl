// Light from gas clouds, met on the way of a ray like that of the disk.
// Needs gas.wgsl and what that needs, and cloudCommon.wgsl.

@group(0) @binding(6) var cloudMap: texture_2d<f32>;

// Scale height over radius. Thicker than the disk, so a cloud rises out of it
const CLOUD_HEIGHT = 0.06;
// For half of the layer
const CLOUD_SAMPLES = 5.0;

/// Adds the light met between two points of a ray. Disk and clouds overlap. The disk
/// is much thinner, so the clouds are taken in two parts, with the disk in between:
/// `beyond` is false for the way up to the plane of the disk, and true for the rest.
fn crossCloud(a: Ray, b: Ray, dt: f32, angularMomentum: f32, jitter: f32, beyond: bool, light: ptr<function, vec4f>) {
  let ra = gasRadius(a.x, view.spin);
  let rb = gasRadius(b.x, view.spin);
  let edge = LAYER * CLOUD_HEIGHT * min(max(ra, rb), view.cloudOuter);
  let crosses = a.x.y * b.x.y < 0.0;
  let lowest = select(min(abs(a.x.y), abs(b.x.y)), 0.0, crosses);
  if ((beyond && !crosses) || lowest > edge || max(ra, rb) < view.cloudInner || min(ra, rb) > view.cloudOuter) {
    return;
  }

  // Part of the step inside the layer and on this side of the plane
  let rise = b.x.y - a.x.y;
  var from_ = 0.0;
  var to = 1.0;
  if (abs(rise) > 1e-5) {
    let s1 = (-edge - a.x.y) / rise;
    let s2 = (edge - a.x.y) / rise;
    from_ = clamp(min(s1, s2), 0.0, 1.0);
    to = clamp(max(s1, s2), 0.0, 1.0);
  }
  let plane = select(1.0, -a.x.y / rise, crosses);
  if (beyond) {
    from_ = max(from_, plane);
  } else {
    to = min(to, plane);
  }
  let span = to - from_;
  if (span <= 0.0) {
    return;
  }
  let count = clamp(ceil(CLOUD_SAMPLES * span * length(b.x - a.x) / edge), 1.0, CLOUD_SAMPLES);
  let ds = span / count;
  let closest = kerrHorizonRadius(view.spin) + 0.01;
  let halfRow = 0.5 / f32(textureDimensions(cloudMap).y);

  for (var i = 0.0; i < count; i += 1.0) {
    let s = from_ + (i + jitter) * ds;
    let p = between(a, b, dt, s);
    let r = gasRadius(p, view.spin);
    if (r < closest || r > view.cloudOuter) {
      continue;
    }
    let place = cloudPlace(r, atan2(p.x, p.z));
    let sums = textureSampleLevel(cloudMap, noiseSampler, vec2f(place.x, clamp(place.y, halfRow, 1.0 - halfRow)), 0.0);
    if (sums.x < 0.003) {
      continue;
    }
    let scaleHeight = CLOUD_HEIGHT * r;
    let height = p.y / scaleHeight;
    let n = turbulence(p, r, height);
    let density = exp(0.8 * n.x - 0.32 - 0.5 * height * height);
    let temperature = view.diskTemperature * sums.y / sums.x * (1.0 + 0.12 * n.x);

    let rayRadial = dot(mix(a.v, b.v, s), p) / sqrt(dot(p, p) - 0.25 * view.spin * view.spin);
    let far = mix(1.0, parcelShift(r, sums.z / sums.x, sums.w / sums.x, rayRadial, angularMomentum, view.spin), view.beaming);
    let g = mix(1.0, far * observerShift, view.beaming);
    let absorbed = 1.0 - exp(-sums.x / (2.5066 * scaleHeight) * density * dt * ds / far);
    let observed = g * temperature;
    let brightness = min(view.diskBrightness * pow(observed / view.diskTemperature, 4.0), BRIGHTEST);
    *light = vec4f((*light).rgb + (*light).a * absorbed * brightness * blackbodyColour(observed), (*light).a * (1.0 - absorbed));
    if ((*light).a < 0.004) {
      (*light).a = 0.0;
      return;
    }
  }
}
