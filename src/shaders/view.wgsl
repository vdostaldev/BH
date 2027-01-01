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
  // Of the traced picture, which can differ from the canvas
  resolution: vec2f,
  tanHalf: vec2f,
  showSteps: f32,
  // Angle of the predicted shadow edge, or 0 when it is not drawn
  markedAngle: f32,
  frame: f32,
  // Motion of the camera along the radius: conserved energy per mass, and below
  // -dr/dτ. See observer.wgsl
  observerEnergy: f32,
  diskInner: f32,
  diskOuter: f32,
  // Scale height over radius
  diskThickness: f32,
  // Optical depth straight through the disk
  diskDensity: f32,
  // Maximum over the disk, in kelvin
  diskTemperature: f32,
  diskBrightness: f32,
  diskSamples: f32,
  turbulenceDetail: f32,
  // 1 with Doppler effect and redshift, 0 without
  beaming: f32,
  canvasScale: f32,
  observerInfall: f32,
  // 0 to 0.998. The hole turns around +y, like the gas
  spin: f32,
  // Two turbulence patterns: seed in xyz, age in w
  flow: array<vec4f, 2>,
  flowWeight: vec4f,
  // Where the last sample went through its pixels, now and in the previous frame
  subpixel: vec2f,
  previousSubpixel: vec2f,
  // Simulation time since the previous frame
  flowStep: f32,
  // Frames in a row in which nothing moved
  stillFrames: f32,
  cameraStill: f32,
  // 0 if the previous frame does not fit this one
  history: f32,
  // Share of the light that is scattered in the lens
  bloom: f32,
  // Deviation of the film grain in the middle greys, in display values
  grain: f32,
  // Pixels by which the middle of the hole moved across the picture
  holeShift: f32,
  // Radii between which there are gas clouds
  cloudInner: f32,
  cloudOuter: f32,
  // With spin the shadow is not round: angle of its edge in 64 directions around
  // the middle, from src/physics/shadowEdge.ts. Used when markedAngle is not 0
  shadowEdge: array<vec4f, 16>,
}

/// One tile of one sample. Bound with a dynamic offset.
struct Part {
  // First pixel of the tile
  corner: vec2u,
  // Where the rays of this sample go through their pixels, 0..1
  subpixel: vec2f,
  // Moves the samples inside the disk, 0..1
  diskShift: f32,
  // Share of this sample in the pixel
  share: f32,
  // Number of the sample in this frame
  sample: u32,
  // 1 in every second sample
  odd: u32,
}

@group(0) @binding(0) var<uniform> view: View;

const PI = 3.141592653589793;

/// Direction seen through a pixel, in the frame of the observer.
fn pixelDirection(pixel: vec2f) -> vec3f {
  let ndc = vec2f(2.0, -2.0) * pixel / view.resolution + vec2f(-1.0, 1.0);
  let p = ndc * view.tanHalf;
  return normalize(view.forward + p.x * view.right + p.y * view.up);
}
