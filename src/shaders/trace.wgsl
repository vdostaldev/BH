// Pass 1: one light ray per pixel, backwards from the camera. Stores where in
// the sky it came from. What it crosses on the way goes into `light`, with the
// transparency in alpha. `anchor` names the point that gives most of the light,
// so that the temporal pass can find it in the previous frame.

// Pipelines are built with and without the code for gas clouds. Skipped by a uniform,
// that code still doubled the time per frame on the software GPU.
override CLOUDS: bool = false;
// With SPINNING the rays follow kerr.wgsl. Spin 0 uses the simpler equation of geodesic.wgsl
override SPINNING: bool = false;
// Counting costs time too, so only the benchmark does it
override COUNTING: bool = false;

@group(0) @binding(1) var skyDirection: texture_storage_2d<rg32float, write>;
@group(0) @binding(2) var light: texture_storage_2d<rgba16float, write>;
@group(1) @binding(0) var<uniform> part: Part;
@group(1) @binding(1) var anchor: texture_storage_2d<rg32float, write>;

fn luminance(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

/// Where the path through a and b meets the middle of the disk. It may lie a
/// little before a or behind b, because one crossing can take several steps.
fn middleOfDisk(a: Ray, b: Ray, dt: f32) -> vec2f {
  let rise = b.x.y - a.x.y;
  let safe = select(rise, 1e-5, abs(rise) < 1e-5);
  var s = clamp(-a.x.y / safe, -1.0, 2.0);
  s = clamp(s - between(a, b, dt, s).y / safe, -1.0, 2.0);
  s = clamp(s - between(a, b, dt, s).y / safe, -1.0, 2.0);
  return between(a, b, dt, s).xz;
}

/// What a ray has met so far
struct Path {
  // Light in rgb, and in alpha the share from further back that still gets through
  met: vec4f,
  // Point of the disk that gives most of the light, and how much
  source: vec2f,
  strongest: f32,
  crossings: i32,
  steps: u32,
  fate: u32,
  // Direction of flight at the end
  velocity: vec3f,
}

/// Adds the gas between two points of a ray that are `dt` apart
fn meetGas(a: Ray, b: Ray, dt: f32, angularMomentum: f32, jitter: f32, path: ptr<function, Path>) {
  var met = (*path).met;
  let before = luminance(met.rgb);
  if (CLOUDS) {
    crossCloud(a, b, dt, angularMomentum, jitter, false, &met);
  }
  if (view.diskDensity > 0.0) {
    crossDisk(a, b, dt, angularMomentum, jitter, &met);
  }
  if (CLOUDS) {
    crossCloud(a, b, dt, angularMomentum, jitter, true, &met);
  }
  (*path).met = met;
  (*path).crossings += i32(a.x.y * b.x.y < 0.0);
  let gained = luminance(met.rgb) - before;
  // The third image of the disk and all later ones are rings thinner than a
  // pixel. They stand still, whatever the gas in them does, so they get no anchor.
  if (gained > (*path).strongest && (*path).crossings < 3) {
    (*path).strongest = gained;
    (*path).source = middleOfDisk(a, b, dt);
  }
}

fn followRay(direction: vec3f, jitter: f32) -> Path {
  let launched = launchFrom(view.position, direction, view.observerEnergy, view.observerInfall);
  observerShift = launched.shift;
  let h = cross(view.position, launched.velocity);
  let h2 = dot(h, h);
  var ray = Ray(view.position, launched.velocity);
  var path: Path;
  path.met.a = 1.0;
  path.fate = UNDECIDED;
  let limit = u32(view.maxSteps);
  while (path.steps < limit) {
    let r = length(ray.x);
    let now = fateOf(ray, r, view.escapeRadius);
    if (now != TRAVELLING) {
      path.fate = now;
      break;
    }
    let dt = timeStep(ray, r, view.stepSize);
    let next = advance(ray, h2, dt);
    path.steps++;
    if (CLOUDS || view.diskDensity > 0.0) {
      meetGas(ray, next, dt, h.y, jitter, &path);
      if (path.met.a <= 0.0) {
        path.fate = ABSORBED;
        break;
      }
    }
    ray = next;
  }
  path.velocity = ray.v;
  return path;
}

/// The same around a spinning hole
fn followSpinning(direction: vec3f, jitter: f32) -> Path {
  let launched = kerrLaunch(view.position, direction, view.spin);
  let constants = launched.constants;
  var state = launched.state;
  observerShift = launched.observerShift;
  var path: Path;
  path.met.a = 1.0;
  path.fate = UNDECIDED;
  // Half the layer with gas in it, as an angle
  let layer = 1.1 * LAYER * select(view.diskThickness, max(view.diskThickness, CLOUD_HEIGHT), CLOUDS);
  let hasGas = CLOUDS || view.diskDensity > 0.0;
  let limit = u32(view.maxSteps);
  while (path.steps < limit) {
    let now = kerrFateOf(state, constants, view.escapeRadius);
    if (now != KERR_UNDECIDED) {
      path.fate = now;
      break;
    }
    var dt = kerrStepLength(state, constants, view.stepSize);
    // These steps are long. Near the gas they have to be short enough to meet it at
    // the right place. n.y is the sine of the angle above the plane
    let near = hasGas && abs(state.n.y) < layer + 1.3 * abs(state.dn.y) * dt;
    if (near) {
      dt = min(dt, 0.6 * view.stepSize * state.u);
    }
    let next = kerrAdvance(state, constants, dt);
    path.steps++;
    if (near) {
      let a = Ray(kerrPosition(state, constants), kerrVelocity(state, constants));
      let b = Ray(kerrPosition(next, constants), kerrVelocity(next, constants));
      let length = kerrAffineLength(state, next, constants, dt);
      meetGas(a, b, length, constants.angularMomentum, jitter, &path);
      if (path.met.a <= 0.0) {
        path.fate = ABSORBED;
        break;
      }
    }
    state = next;
  }
  path.velocity = kerrVelocity(state, constants);
  return path;
}

/// Returns the number of steps.
fn tracePixel(id: vec2u) -> u32 {
  let direction = pixelDirection(vec2f(id) + part.subpixel);
  // Spreads the sampling error of the disk evenly over neighbours (interleaved
  // gradient noise, Jimenez 2014) and, with the shift, over time. Swapping x and y
  // avoids that gas moving at just the right speed meets the same value every time.
  let cell = vec2f(select(id, id.yx, part.odd == 1u));
  let jitter = fract(52.9829189 * fract(dot(cell, vec2f(0.06711056, 0.00583715))) + part.diskShift);

  var path: Path;
  if (SPINNING) {
    path = followSpinning(direction, jitter);
  } else {
    path = followRay(direction, jitter);
  }
  var met = path.met;

  let escaped = path.fate == ESCAPED;
  let sky = select(vec2f(9.0), encodeDirection(normalize(path.velocity)), escaped);
  textureStore(skyDirection, id, vec4f(sky, 0.0, 0.0));
  // Thin gas in front of the sky belongs to the sky
  let isGas = path.strongest > select(0.0, 0.02 * met.a, escaped);
  let shown = select(select(NO_ANCHOR, sky, escaped), path.source + vec2f(GAS, 0.0), isGas);
  textureStore(anchor, id, vec4f(shown, 0.0, 0.0));

  if (view.showSteps > 0.0) {
    // Brightness is the step count. Rays that never reach the sky are red.
    let level = 0.02 + f32(path.steps) / 120.0;
    let tint = select(vec3f(1.0, 0.10, 0.04), vec3f(1.0, 0.96, 0.86), escaped);
    met = vec4f(tint * level, 0.0);
  }
  textureStore(light, id, met);
  return path.steps;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) inTile: vec3u, @builtin(local_invocation_index) index: u32) {
  let id = inTile.xy + part.corner;
  var steps = 0u;
  if (all(id < vec2u(view.resolution))) {
    steps = tracePixel(id);
  }
  if (COUNTING) {
    countSteps(steps, index);
  }
}
