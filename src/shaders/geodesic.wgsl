// Light rays around a non-spinning black hole, Schwarzschild radius = 1.
// Equivalent to src/physics/schwarzschild.ts, which has the tests.

const CAPTURED = 0u;
const ESCAPED = 1u;
const UNDECIDED = 2u;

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

fn launch(x: vec3f, direction: vec3f) -> vec3f {
  let r = length(x);
  let radial = x / r;
  let outward = dot(direction, radial);
  return outward * radial + (direction - outward * radial) / sqrt(1.0 - 1.0 / r);
}

fn traceRay(start: vec3f, startVelocity: vec3f, stepSize: f32, maxSteps: u32, escapeRadius: f32) -> TraceResult {
  var x = start;
  var v = startVelocity;
  let h = cross(x, v);
  let h2 = dot(h, h);
  for (var steps = 0u; steps < maxSteps; steps++) {
    let r = length(x);
    let inward = dot(x, v) < 0.0;
    // No light ray turns around inside the photon sphere, so this one is lost
    if (r < 1.0 || (r < 1.5 && inward)) {
      return TraceResult(v, CAPTURED, steps);
    }
    if (r >= escapeRadius && !inward) {
      return TraceResult(v, ESCAPED, steps);
    }
    // Classical RK4 for x'' = a(x)
    let dt = stepLength(r, stepSize);
    let half = 0.5 * dt;
    let k1 = acceleration(x, h2);
    let k2 = acceleration(x + half * v, h2);
    let k3 = acceleration(x + half * v + half * half * k1, h2);
    let k4 = acceleration(x + dt * v + dt * half * k2, h2);
    x += dt * v + dt * dt / 6.0 * (k1 + k2 + k3);
    v += dt / 6.0 * (k1 + 2.0 * k2 + 2.0 * k3 + k4);
  }
  return TraceResult(v, UNDECIDED, maxSteps);
}
