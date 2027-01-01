// Test plate for milestone 1. Everything is laid out in device pixels, so any
// rescaling between the canvas and the display shows up in the line pairs.

struct Params {
  resolution: vec2f,
  handAngle: f32,
  pad: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var target_: texture_storage_2d<rgba16float, write>;

const TAU = 6.283185307179586;
const GROUND = vec3f(0.035, 0.035, 0.032);
const INK = vec3f(0.910, 0.890, 0.835);
const SIGNAL = vec3f(0.847, 0.267, 0.169);

// Coverage of a line of the given width when its centre is `distance` px away.
fn stroke(distance: f32, width: f32) -> f32 {
  return clamp(0.5 * width + 0.5 - abs(distance), 0.0, 1.0);
}

fn insideBox(p: vec2f, centre: vec2f, halfSize: vec2f) -> bool {
  let d = abs(p - centre);
  return d.x < halfSize.x && d.y < halfSize.y;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(params.resolution);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let p = vec2f(id.xy) + 0.5 - 0.5 * params.resolution;
  let unit = min(params.resolution.x, params.resolution.y);
  let r = length(p);
  // Clockwise from the top, like a clock. 0..TAU
  let angle = atan2(-p.x, p.y) + 0.5 * TAU;

  var ink = 0.0;

  // Circles
  let dial = 0.42 * unit;
  ink = max(ink, stroke(r - dial, 2.0));
  ink = max(ink, 0.6 * stroke(r - 0.5 * dial, 1.5));

  // 120 ticks: one for each frame of a second at 120 Hz
  let ticks = 120.0;
  let nearest = round(angle / TAU * ticks);
  let offset = (angle - nearest * TAU / ticks) * r;
  let major = (u32(nearest) % 10u) == 0u;
  let tickLength = select(0.035, 0.075, major) * unit;
  if (r < dial && r > dial - tickLength) {
    ink = max(ink, stroke(offset, select(1.5, 3.0, major)));
  }

  // Centre cross
  if (r < 0.5 * dial) {
    ink = max(ink, 0.35 * max(stroke(p.x, 1.0), stroke(p.y, 1.0)));
  }

  var colour = mix(GROUND, INK, ink);

  // One pixel line pairs, vertical on the left and horizontal on the right
  let patchHalf = vec2f(0.055 * unit);
  let patchOffset = vec2f(0.13 * unit, 0.0);
  let inner = 0.5 * dial;
  if (insideBox(p, vec2f(-patchOffset.x, 0.0), patchHalf) && r < inner * 1.2) {
    colour = select(vec3f(0.0), vec3f(1.0), (id.x & 1u) == 0u);
  }
  if (insideBox(p, vec2f(patchOffset.x, 0.0), patchHalf) && r < inner * 1.2) {
    colour = select(vec3f(0.0), vec3f(1.0), (id.y & 1u) == 0u);
  }

  // Grey staircase, 11 steps from black to white
  let stairHalf = vec2f(0.15 * unit, 0.022 * unit);
  let stairCentre = vec2f(0.0, 0.285 * unit);
  if (insideBox(p, stairCentre, stairHalf)) {
    let along = (p.x + stairHalf.x) / (2.0 * stairHalf.x);
    colour = vec3f(floor(along * 11.0) / 10.0);
  }

  // Sweeping hand
  let direction = vec2f(sin(params.handAngle), -cos(params.handAngle));
  let along = dot(p, direction);
  let across = p.x * direction.y - p.y * direction.x;
  if (along > 0.5 * dial && along < dial - 0.01 * unit) {
    colour = mix(colour, SIGNAL, stroke(across, 5.0));
  }

  textureStore(target_, id.xy, vec4f(colour, 1.0));
}
