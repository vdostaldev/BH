// Light rays around a non-spinning black hole, Schwarzschild radius = 1.
// Equivalent to src/physics/schwarzschild.ts, which has the tests.

const CAPTURED = 0u;
const ESCAPED = 1u;
const UNDECIDED = 2u;

const TRAVELLING = 3u;
const ABSORBED = 4u;

struct Ray {
  x: vec3f,
  v: vec3f,
}

struct TraceResult {
  velocity: vec3f,
  fate: u32,
  steps: u32,
}

fn acceleration(x: vec3f, h2: f32) -> vec3f {
  let r2 = dot(x, x);
  return x * (-1.5 * h2 / (r2 * r2 * sqrt(r2)));
}

fn stepLength(r: f32, stepSize: f32) -> f32 {
  return stepSize * r * (0.3 + 0.7 * smoothstep(0.0, 1.5, abs(r - 1.5)));
}

/// Differs from stepLength only for the fast rays that start inside r = 1.5.
fn timeStep(ray: Ray, r: f32, stepSize: f32) -> f32 {
  return stepLength(r, stepSize) / pow(max(1.0, dot(ray.v, ray.v) / 3.0), 0.75);
}

/// For an observer at rest. observer.wgsl has the general case.
fn launch(x: vec3f, direction: vec3f) -> vec3f {
  let r = length(x);
  let radial = x / r;
  let outward = dot(direction, radial);
  return outward * radial + (direction - outward * radial) / sqrt(1.0 - 1.0 / r);
}

fn fateOf(ray: Ray, r: f32, escapeRadius: f32) -> u32 {
  let inward = dot(ray.x, ray.v) < 0.0;
  // No light ray turns outwards again inside the photon sphere, so this one is lost
  if (r < 1.5 && inward) {
    return CAPTURED;
  }
  if (r >= escapeRadius && !inward) {
    return ESCAPED;
  }
  return TRAVELLING;
}

/// One classical RK4 step for x'' = a(x). h2 is a constant of the motion.
fn advance(ray: Ray, h2: f32, dt: f32) -> Ray {
  let half = 0.5 * dt;
  let k1 = acceleration(ray.x, h2);
  let k2 = acceleration(ray.x + half * ray.v, h2);
  let k3 = acceleration(ray.x + half * ray.v + half * half * k1, h2);
  let k4 = acceleration(ray.x + dt * ray.v + dt * half * k2, h2);
  return Ray(
    ray.x + dt * ray.v + dt * dt / 6.0 * (k1 + k2 + k3),
    ray.v + dt / 6.0 * (k1 + 2.0 * k2 + 2.0 * k3 + k4),
  );
}

/// Point between two points of a ray, on the cubic that matches both velocities.
/// s runs from 0 at a to 1 at b.
fn between(a: Ray, b: Ray, dt: f32, s: f32) -> vec3f {
  let s2 = s * s;
  let s3 = s2 * s;
  return (2.0 * s3 - 3.0 * s2 + 1.0) * a.x + (s3 - 2.0 * s2 + s) * dt * a.v
    + (3.0 * s2 - 2.0 * s3) * b.x + (s3 - s2) * dt * b.v;
}

/// The bare loop, without anything in the way of the ray.
fn traceRay(start: vec3f, velocity: vec3f, stepSize: f32, maxSteps: u32, escapeRadius: f32) -> TraceResult {
  var ray = Ray(start, velocity);
  let h = cross(start, velocity);
  for (var steps = 0u; steps < maxSteps; steps++) {
    let r = length(ray.x);
    let fate = fateOf(ray, r, escapeRadius);
    if (fate != TRAVELLING) {
      return TraceResult(ray.v, fate, steps);
    }
    ray = advance(ray, dot(h, h), timeStep(ray, r, stepSize));
  }
  return TraceResult(ray.v, UNDECIDED, maxSteps);
}
