// Pass 1: one light ray per pixel, backwards from the camera. Stores where in
// the sky it came from. What it crosses on the way goes into `light`, with the
// transparency in alpha. `anchor` names the point that gives most of the light,
// so that the temporal pass can find it in the previous frame.

// Pipelines are built with and without the code for gas clouds. Skipped by a uniform,
// that code still doubled the time per frame on the software GPU.
override CLOUDS: bool = false;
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

/// Returns the number of steps.
fn tracePixel(id: vec2u) -> u32 {
  let direction = pixelDirection(vec2f(id) + part.subpixel);
  let launched = launchFrom(view.position, direction, view.observerEnergy, view.observerInfall);
  let velocity = launched.velocity;
  observerShift = launched.shift;
  let h = cross(view.position, velocity);
  let h2 = dot(h, h);
  // Spreads the sampling error of the disk evenly over neighbours (interleaved
  // gradient noise, Jimenez 2014) and, with the shift, over time. Swapping x and y
  // avoids that gas moving at just the right speed meets the same value every time.
  let cell = vec2f(select(id, id.yx, part.odd == 1u));
  let jitter = fract(52.9829189 * fract(dot(cell, vec2f(0.06711056, 0.00583715))) + part.diskShift);

  var ray = Ray(view.position, velocity);
  var met = vec4f(0.0, 0.0, 0.0, 1.0);
  var fate = UNDECIDED;
  var steps = 0u;
  var source = vec2f(0.0);
  var strongest = 0.0;
  var crossings = 0;
  let limit = u32(view.maxSteps);
  while (steps < limit) {
    let r = length(ray.x);
    let now = fateOf(ray, r, view.escapeRadius);
    if (now != TRAVELLING) {
      fate = now;
      break;
    }
    let dt = timeStep(ray, r, view.stepSize);
    let next = advance(ray, h2, dt);
    steps++;
    if (CLOUDS || view.diskDensity > 0.0) {
      crossings += i32(ray.x.y * next.x.y < 0.0);
      let before = luminance(met.rgb);
      if (CLOUDS) {
        crossCloud(ray, next, dt, h.y, jitter, false, &met);
      }
      if (view.diskDensity > 0.0) {
        crossDisk(ray, next, dt, h.y, jitter, &met);
      }
      if (CLOUDS) {
        crossCloud(ray, next, dt, h.y, jitter, true, &met);
      }
      let gained = luminance(met.rgb) - before;
      // The third image of the disk and all later ones are rings thinner than a
      // pixel. They stand still, whatever the gas in them does, so they get no anchor.
      if (gained > strongest && crossings < 3) {
        strongest = gained;
        source = middleOfDisk(ray, next, dt);
      }
      if (met.a <= 0.0) {
        fate = ABSORBED;
        break;
      }
    }
    ray = next;
  }

  let escaped = fate == ESCAPED;
  let sky = select(vec2f(9.0), encodeDirection(normalize(ray.v)), escaped);
  textureStore(skyDirection, id, vec4f(sky, 0.0, 0.0));
  // Thin gas in front of the sky belongs to the sky
  let isGas = strongest > select(0.0, 0.02 * met.a, escaped);
  let shown = select(select(NO_ANCHOR, sky, escaped), source + vec2f(GAS, 0.0), isGas);
  textureStore(anchor, id, vec4f(shown, 0.0, 0.0));

  if (view.showSteps > 0.0) {
    // Brightness is the step count. Rays that never reach the sky are red.
    let level = 0.02 + f32(steps) / 120.0;
    let tint = select(vec3f(1.0, 0.10, 0.04), vec3f(1.0, 0.96, 0.86), escaped);
    met = vec4f(tint * level, 0.0);
  }
  textureStore(light, id, met);
  return steps;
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
