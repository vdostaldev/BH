// Shared by all passes. Layout written in src/gpu/renderer.ts.
struct View {
  position: vec3f,
  stepSize: f32,
  right: vec3f,
  maxSteps: f32,
  up: vec3f,
  escapeRadius: f32,
  forward: vec3f,
  exposure: f32,
  resolution: vec2f,
  tanHalf: vec2f,
  showSteps: f32,
  // Angle of the predicted shadow edge, or 0 when it is not drawn
  markedAngle: f32,
  frame: f32,
  pad: f32,
}

const PI = 3.141592653589793;

/// Direction seen through a pixel, for an observer at rest.
fn pixelDirection(view: View, pixel: vec2f) -> vec3f {
  let ndc = vec2f(2.0, -2.0) * pixel / view.resolution + vec2f(-1.0, 1.0);
  let p = ndc * view.tanHalf;
  return normalize(view.forward + p.x * view.right + p.y * view.up);
}
