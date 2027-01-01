// Paths of light rays as thin flat lines over the finished picture, by straight
// projection: a diagram, not something the camera would see. Every segment of a path
// is a rectangle that faces the screen. The first draw call lays down a dark band and
// the second one the lines, so they can be told from a bright disk.

struct Lines {
  // Axes of the camera in xyz, and its position in the three w
  right: vec4f,
  up: vec4f,
  forward: vec4f,
  // Tangent of half the field of view, and size of the canvas in pixels
  tanHalf: vec2f,
  size: vec2f,
  // Pixels per point (1/72 inch on paper, one CSS pixel here)
  scale: f32,
  // Since the rays were fired, in rs/c
  time: f32,
  opacity: f32,
  // Of the hole
  spin: f32,
}

@group(0) @binding(0) var<uniform> lines: Lines;

struct Segment {
  // Both ends, with the time at which the light is there in w
  @location(0) start: vec4f,
  @location(1) end: vec4f,
  @location(2) colour: vec4f,
}

struct Corner {
  @builtin(position) position: vec4f,
  // Distance from the middle, and half the width, in pixels
  @location(0) across: f32,
  @location(1) @interpolate(flat) halfWidth: f32,
  @location(2) colour: vec4f,
}

const NEAREST = 0.02;
// In points
const LINE = 1.5;
const BAND = 3.5;
const BAND_COLOUR = vec4f(0.078, 0.078, 0.071, 0.6);

fn fromCamera(p: vec3f) -> vec3f {
  let d = p - vec3f(lines.right.w, lines.up.w, lines.forward.w);
  return vec3f(dot(d, lines.right.xyz), dot(d, lines.up.xyz), dot(d, lines.forward.xyz));
}

fn toPixels(p: vec3f) -> vec2f {
  return (p.xy / p.z / lines.tanHalf * vec2f(0.5, -0.5) + 0.5) * lines.size;
}

/// 0 behind the horizon, which is drawn as an opaque ball, else 1.
fn visible(p: vec3f) -> f32 {
  // Radius 1, or with spin smaller and a little flattened. Here it is stretched to 1
  let polar = 0.5 + 0.5 * sqrt(1.0 - lines.spin * lines.spin);
  let stretch = 1.0 / vec3f(sqrt(polar), polar, sqrt(polar));
  let camera = stretch * vec3f(lines.right.w, lines.up.w, lines.forward.w);
  let way = stretch * p - camera;
  let closest = clamp(-dot(camera, way) / dot(way, way), 0.0, 1.0);
  // Points on the ball itself stay visible, also where its outline is a little off
  return step(0.96, length(camera + closest * way));
}

@vertex
fn vertexMain(segment: Segment, @builtin(vertex_index) index: u32) -> Corner {
  var corner: Corner;
  corner.position = vec4f(0.0, 0.0, 0.0, 1.0);
  let duration = segment.end.w - segment.start.w;
  let grown = select(1.0, clamp((lines.time - segment.start.w) / duration, 0.0, 1.0), duration > 0.0);
  let last = mix(segment.start.xyz, segment.end.xyz, grown);
  var a = fromCamera(segment.start.xyz);
  var b = fromCamera(last);
  if (grown <= 0.0 || max(a.z, b.z) < NEAREST) {
    return corner;
  }
  // Cut off what is behind the camera
  if (a.z < NEAREST) {
    a = mix(a, b, (NEAREST - a.z) / (b.z - a.z));
  }
  if (b.z < NEAREST) {
    b = mix(b, a, (NEAREST - b.z) / (a.z - b.z));
  }

  let atEnd = (index & 1u) == 1u;
  let side = select(-1.0, 1.0, (index & 2u) == 2u);
  let isLine = index >= 4u;
  let p = toPixels(a);
  let q = toPixels(b);
  let along = q - p;
  let span = length(along);
  let direction = select(vec2f(1.0, 0.0), along / span, span > 1e-4);
  corner.halfWidth = 0.5 * lines.scale * select(BAND, LINE, isLine);
  // One pixel more on each side for the soft edge
  let reach = corner.halfWidth + 1.0;
  let pixel = select(p, q, atEnd) + side * reach * vec2f(-direction.y, direction.x);
  corner.position = vec4f((pixel / lines.size * 2.0 - 1.0) * vec2f(1.0, -1.0), 0.0, 1.0);
  corner.across = side * reach;
  let seen = visible(select(segment.start.xyz, last, atEnd));
  let colour = select(BAND_COLOUR, segment.colour, isLine);
  corner.colour = vec4f(colour.rgb, colour.a * seen * lines.opacity);
  return corner;
}

@fragment
fn fragmentMain(corner: Corner) -> @location(0) vec4f {
  let coverage = clamp(corner.halfWidth + 0.5 - abs(corner.across), 0.0, 1.0);
  return vec4f(corner.colour.rgb, corner.colour.a * coverage);
}
