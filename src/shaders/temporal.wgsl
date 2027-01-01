// Pass 3: mixes the frame with the ones before it, which removes jagged edges
// and the grain of the disk samples.
//
// Light bends, so a projection cannot tell where something was on the screen.
// The rays can: each pixel knows its anchor, the point of the gas or the sky it
// shows, now and in the previous frame. The gas is turned back along its orbit,
// then the pixel that showed this point is searched in the previous anchors.
// This follows gas and stars in every image of the disk, also while the camera moves.

@group(0) @binding(1) var current: texture_2d<f32>;
@group(0) @binding(2) var anchors: texture_2d<f32>;
@group(0) @binding(3) var previousAnchors: texture_2d<f32>;
// Linear light, and in alpha the number of frames in it
@group(0) @binding(4) var history: texture_2d<f32>;
@group(0) @binding(5) var smoothly: sampler;
@group(0) @binding(6) var resolved: texture_storage_2d<rgba16float, write>;

// How many frames are averaged. Once nothing has moved for SETTLED frames, the
// picture is kept as it is. Gas changes while it moves, so it gets few frames.
const SETTLED = 128.0;
const STILL = 32.0;
const MOVING_SKY = 16.0;
const MOVING_GAS = 6.0;
// For motion by QUICK pixels per frame or more, and for content that is new
const QUICK = 8.0;
const FEWEST = 4.0;
// Sharpness of the cubic filter for the history: 0.5 is Catmull-Rom. Slightly
// more makes up for what is lost when a picture is resampled again and again.
const SHARPNESS = 0.65;

const NOTHING = 0u;
const SKY = 1u;
const DISK = 2u;

struct Anchor {
  point: vec3f,
  kind: u32,
}

struct Origin {
  position: vec2f,
  found: bool,
}

fn readAnchor(e: vec2f) -> Anchor {
  if (e.x > 20.0) {
    return Anchor(vec3f(e.x - GAS, 0.0, e.y), DISK);
  }
  if (e.x > 2.0) {
    return Anchor(vec3f(0.0), NOTHING);
  }
  return Anchor(decodeDirection(e), SKY);
}

fn inside(p: vec2i) -> bool {
  return all(p >= vec2i(0)) && all(p < vec2i(view.resolution));
}

fn anchorAt(p: vec2i) -> Anchor {
  if (!inside(p)) {
    return Anchor(vec3f(0.0), NOTHING);
  }
  return readAnchor(textureLoad(anchors, p, 0).xy);
}

/// How far the anchor moves from one pixel to the next. Of the two neighbours
/// the closer one counts, because the other can lie behind an edge.
fn slope(p: vec2i, offset: vec2i, here: Anchor) -> vec3f {
  let after = anchorAt(p + offset);
  let before = anchorAt(p - offset);
  let a = after.point - here.point;
  let b = here.point - before.point;
  let useA = after.kind == here.kind;
  let useB = before.kind == here.kind;
  if (useA && (!useB || dot(a, a) < dot(b, b))) {
    return a;
  }
  return select(vec3f(0.0), b, useB);
}

/// Where the content of this pixel was in the previous frame, in pixels
fn originOf(p: vec2i, here: Anchor) -> Origin {
  let centre = vec2f(p) + 0.5;
  if (here.kind == NOTHING || (view.cameraStill > 0.0 && (here.kind == SKY || view.flowStep == 0.0))) {
    return Origin(centre, true);
  }
  var wanted = here.point;
  if (here.kind == DISK) {
    let turned = orbitalSpeed(gasRadius(wanted, view.spin), view.spin) * view.flowStep;
    let s = sin(turned);
    let c = cos(turned);
    wanted = vec3f(wanted.x * c - wanted.z * s, 0.0, wanted.z * c + wanted.x * s);
  }

  // Newton's method. Two unknowns and up to three equations, so least squares.
  let dx = slope(p, vec2i(1, 0), here);
  let dy = slope(p, vec2i(0, 1), here);
  let xx = dot(dx, dx);
  let yy = dot(dy, dy);
  let xy = dot(dx, dy);
  let determinant = xx * yy - xy * xy;
  if (determinant <= 1e-4 * xx * yy) {
    return Origin(centre, false);
  }
  var at = vec2f(p) + view.subpixel;
  var step_ = vec2f(0.0);
  for (var i = 0; i < 3; i++) {
    let q = vec2i(floor(at));
    if (!inside(q)) {
      return Origin(centre, false);
    }
    let there = readAnchor(textureLoad(previousAnchors, q, 0).xy);
    if (there.kind != here.kind) {
      return Origin(centre, false);
    }
    let missing = wanted - there.point;
    let side = vec2f(dot(dx, missing), dot(dy, missing));
    step_ = vec2f(yy * side.x - xy * side.y, xx * side.y - xy * side.x) / determinant;
    at = vec2f(q) + view.previousSubpixel + step_;
  }
  let found = all(abs(step_) < vec2f(1.5));
  return Origin(select(centre, at + 0.5 - view.subpixel, found), found);
}

fn luminance(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

// Averages are taken on compressed values, close to what the eye sees. A single
// bright star then does not outweigh all the other frames.
fn compress(c: vec3f) -> vec3f {
  return c * view.exposure / (1.0 + luminance(c) * view.exposure);
}

fn expand(c: vec3f) -> vec3f {
  return c / (max(1.0 - luminance(c), 1e-4) * view.exposure);
}

fn toYCoCg(c: vec3f) -> vec3f {
  return vec3f(0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * (c.r - c.b), 0.5 * c.g - 0.25 * (c.r + c.b));
}

fn fromYCoCg(c: vec3f) -> vec3f {
  let low = c.x - c.z;
  return vec3f(low + c.y, c.x + c.z, low - c.y);
}

/// Cubic filter in five reads (Keys, 1981), without the four corners
fn sharpHistory(position: vec2f) -> vec3f {
  let centre = floor(position - 0.5) + 0.5;
  let f = position - centre;
  let g = 1.0 - f;
  let w0 = -SHARPNESS * f * g * g;
  let w1 = 1.0 + f * f * ((2.0 - SHARPNESS) * f + SHARPNESS - 3.0);
  let w2 = 1.0 + g * g * ((2.0 - SHARPNESS) * g + SHARPNESS - 3.0);
  let w3 = -SHARPNESS * g * f * f;
  let middle = w1 + w2;
  let p0 = (centre - 1.0) / view.resolution;
  let p1 = (centre + w2 / middle) / view.resolution;
  let p3 = (centre + 2.0) / view.resolution;
  var weights = array<f32, 5>(
    middle.x * middle.y, w0.x * middle.y, w3.x * middle.y, middle.x * w0.y, middle.x * w3.y,
  );
  var places = array<vec2f, 5>(p1, vec2f(p0.x, p1.y), vec2f(p3.x, p1.y), vec2f(p1.x, p0.y), vec2f(p1.x, p3.y));
  var sum = vec3f(0.0);
  var total = 0.0;
  for (var i = 0; i < 5; i++) {
    sum += weights[i] * textureSampleLevel(history, smoothly, places[i], 0.0).rgb;
    total += weights[i];
  }
  return max(sum / total, vec3f(0.0));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  if (!inside(p)) {
    return;
  }
  let light = textureLoad(current, p, 0).rgb;
  if (view.history == 0.0) {
    textureStore(resolved, p, vec4f(light, 1.0));
    return;
  }
  if (view.stillFrames > SETTLED) {
    textureStore(resolved, p, textureLoad(history, p, 0));
    return;
  }

  let here = anchorAt(p);
  let origin = originOf(p, here);
  let moved = length(origin.position - vec2f(p) - 0.5);
  var old = vec4f(0.0);
  if (moved == 0.0) {
    old = textureLoad(history, p, 0);
  } else if (inside(vec2i(floor(origin.position)))) {
    let frames = textureLoad(history, vec2i(floor(origin.position)), 0).a;
    old = vec4f(sharpHistory(origin.position), frames);
  }

  // The history may not leave the range of colours found around this pixel. The
  // range gets wider while nothing moves, so that the average can settle. It is
  // also wide where the sky and the hole stand still: the inner rings of light
  // are thinner than a pixel, and most frames miss them.
  var spread = 1.0 + 0.25 * view.stillFrames;
  var least = 1e-5;
  let wasDisk = readAnchor(textureLoad(previousAnchors, p, 0).xy).kind == DISK;
  let shift = select(moved, view.holeShift, here.kind == NOTHING);
  var limit = mix(select(MOVING_SKY, MOVING_GAS, here.kind == DISK), FEWEST, smoothstep(0.0, QUICK, moved));
  if (here.kind != DISK && !wasDisk && shift < 0.1) {
    spread = max(spread, 4.0);
    least = 0.15;
    limit = STILL;
  }
  if (!origin.found) {
    limit = FEWEST;
  }
  if (view.stillFrames > 0.0) {
    limit = SETTLED;
  }
  let now = toYCoCg(compress(light));
  var mean = vec3f(0.0);
  var squares = vec3f(0.0);
  for (var i = 0; i < 9; i++) {
    let q = clamp(p + vec2i(i % 3, i / 3) - 1, vec2i(0), vec2i(view.resolution) - 1);
    let c = toYCoCg(compress(textureLoad(current, q, 0).rgb));
    mean += c / 9.0;
    squares += c * c / 9.0;
  }
  let reach = spread * sqrt(max(squares - mean * mean, vec3f(0.0))) + least;
  let away = toYCoCg(compress(old.rgb)) - mean;
  let excess = abs(away) / reach;
  let kept = mean + away / max(1.0, max(excess.x, max(excess.y, excess.z)));

  let frames = min(old.a, limit);
  let mixed = mix(kept, now, 1.0 / (frames + 1.0));
  textureStore(resolved, p, vec4f(expand(fromYCoCg(mixed)), frames + 1.0));
}
