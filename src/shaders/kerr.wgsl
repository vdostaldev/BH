// Light rays around a spinning black hole, Schwarzschild radius = 1, axis +y.
// Equivalent to src/physics/kerr.ts, which explains the equations and has the tests.
//
// Positions are Cartesian Kerr-Schild coordinates. u = 1/r and the direction n
// move as oscillators in a time t with dt = d(lambda) / (r^2 + a^2 cos^2(theta)).

const KERR_CAPTURED = 0u;
const KERR_ESCAPED = 1u;
const KERR_UNDECIDED = 2u;

struct KerrState {
  // 1/r, and its change per unit of dt. Negative means outward.
  u: f32,
  du: f32,
  // Turn around +y in radians
  turn: f32,
  // Direction as seen from the centre, before the turn. Length 1.
  n: vec3f,
  dn: vec3f,
}

// What does not change along a ray. The photon energy at infinity is 1.
struct KerrConstants {
  a: f32,
  // y component of cross(x, p) for the ray traced backwards
  angularMomentum: f32,
  // a^2 + a L
  offset: f32,
  // Carter's constant in the form Q + (L + a)^2
  carter: f32,
  // Q + L^2
  sideways: f32,
  // 1/r of the innermost photon orbit
  lost: f32,
}

struct KerrRay {
  state: KerrState,
  constants: KerrConstants,
  // Frequency seen by the observer over frequency at infinity
  observerShift: f32,
}

struct KerrResult {
  velocity: vec3f,
  fate: u32,
  steps: u32,
}

fn kerrQuarterTurn(v: vec3f) -> vec3f {
  return vec3f(v.z, 0.0, -v.x);
}

fn kerrTurned(v: vec3f, angle: f32) -> vec3f {
  let c = cos(angle);
  let s = sin(angle);
  return vec3f(c * v.x + s * v.z, v.y, c * v.z - s * v.x);
}

fn kerrHorizonRadius(spin: f32) -> f32 {
  return 0.5 + 0.5 * sqrt(1.0 - spin * spin);
}

// The prograde one, which is the innermost
fn kerrPhotonOrbitRadius(spin: f32) -> f32 {
  return 1.0 + cos(2.0 / 3.0 * acos(-spin));
}

fn kerrIscoRadius(spin: f32) -> f32 {
  let third = 1.0 / 3.0;
  let z1 = 1.0 + pow(1.0 - spin * spin, third) * (pow(1.0 + spin, third) + pow(1.0 - spin, third));
  let z2 = sqrt(3.0 * spin * spin + z1 * z1);
  return 0.5 * (3.0 + z2 - sqrt(max((3.0 - z1) * (3.0 + z1 + 2.0 * z2), 0.0)));
}

fn kerrRadiusAt(x: vec3f, spin: f32) -> f32 {
  let a = 0.5 * spin;
  let s = 0.5 * (dot(x, x) - a * a);
  return sqrt(s + sqrt(s * s + a * a * x.y * x.y));
}

// For an observer at rest at x who looks along `direction`. Closer than where
// f = 0.98 nobody can stay at rest, and the camera is put back outward to there.
fn kerrLaunch(x: vec3f, direction: vec3f, spin: f32) -> KerrRay {
  let a = 0.5 * spin;
  let inside = kerrRadiusAt(x, spin);
  let level = (inside * x + a * kerrQuarterTurn(x)) / (inside * inside + a * a);
  let n = vec3f(level.x, x.y / inside, level.z);
  let tilt = a * n.y;
  let r = max(inside, (1.0 + sqrt(1.0 - 3.8416 * tilt * tilt)) / 1.96);
  let f = r / (r * r + tilt * tilt);

  // Momentum of light with energy 1 at infinity. Rulers are stretched along n.
  let s = sqrt(1.0 - f);
  let outward = dot(direction, n);
  let radial = (outward + f) / (1.0 - f);
  let p = direction / s + (radial - outward / s) * n;

  // Motion on the sphere: the part of p that moves n while r stays the same
  let pulled = r * p + a * kerrQuarterTurn(p);
  let dn = pulled - dot(pulled, n) * n;
  let q = kerrQuarterTurn(n);
  let l = dot(dn, q);
  let u = 1.0 / r;
  let du = u + a * l * u * u - (1.0 - u + a * a * u * u) * radial;
  let mixed = dn + a * q;

  let state = KerrState(u, du, 0.0, n, dn);
  let constants = KerrConstants(
    a,
    l,
    a * (a + l),
    dot(mixed, mixed),
    dot(dn, dn) - tilt * tilt,
    1.0 / kerrPhotonOrbitRadius(spin),
  );
  return KerrRay(state, constants, 1.0 / s);
}

// u'' / u
fn kerrPullOnU(u: f32, c: KerrConstants) -> f32 {
  let cubic = 2.0 * (c.offset * c.offset - c.a * c.a * c.carter);
  return 2.0 * c.offset - c.carter + u * (1.5 * c.carter + u * cubic);
}

fn kerrPullOnN(n: vec3f, c: KerrConstants) -> vec3f {
  let a2 = c.a * c.a;
  return -(c.sideways + 2.0 * a2 * n.y * n.y) * n + vec3f(0.0, a2 * n.y, 0.0);
}

// Two forms of the same number. The first is regular at the horizon for a ray
// that falls in, the second far away.
fn kerrTurnRate(u: f32, du: f32, inward: bool, c: KerrConstants) -> f32 {
  let u2 = u * u;
  let top = select(1.0 + c.offset * u2 - du, c.carter * u2, inward);
  let bottom = select(1.0 - u + c.a * c.a * u2, 1.0 + c.offset * u2 + du, inward);
  return c.a * (1.0 - top / bottom);
}

fn kerrStepLength(state: KerrState, c: KerrConstants, stepSize: f32) -> f32 {
  let turning = abs(kerrTurnRate(state.u, state.du, state.du > 0.0, c));
  let even = (sqrt(4.0 + c.sideways) + turning) / (1.5 * stepSize);
  let change = abs(state.du) / (state.u * min(3.0 * stepSize, 0.8));
  return 1.0 / max(even, change);
}

// One step of classical RK4 for the whole state
fn kerrAdvance(state: KerrState, c: KerrConstants, dt: f32) -> KerrState {
  let u = state.u;
  let du = state.du;
  let n = state.n;
  let dn = state.dn;
  let half = 0.5 * dt;
  let inward = du > 0.0;

  let a1 = u * kerrPullOnU(u, c);
  let b1 = kerrPullOnN(n, c);
  let t1 = kerrTurnRate(u, du, inward, c);

  let u2 = u + half * du;
  let n2 = n + half * dn;
  let a2 = u2 * kerrPullOnU(u2, c);
  let b2 = kerrPullOnN(n2, c);
  let t2 = kerrTurnRate(u2, du + half * a1, inward, c);

  let u3 = u2 + half * half * a1;
  let a3 = u3 * kerrPullOnU(u3, c);
  let b3 = kerrPullOnN(n2 + half * half * b1, c);
  let t3 = kerrTurnRate(u3, du + half * a2, inward, c);

  let u4 = u + dt * du + dt * half * a2;
  let a4 = u4 * kerrPullOnU(u4, c);
  let b4 = kerrPullOnN(n + dt * dn + dt * half * b2, c);
  let t4 = kerrTurnRate(u4, du + dt * a3, inward, c);

  let sixth = dt / 6.0;
  return KerrState(
    u + dt * (du + sixth * (a1 + a2 + a3)),
    du + sixth * (a1 + 2.0 * (a2 + a3) + a4),
    state.turn + sixth * (t1 + 2.0 * (t2 + t3) + t4),
    n + dt * (dn + sixth * (b1 + b2 + b3)),
    dn + sixth * (b1 + 2.0 * (b2 + b3) + b4),
  );
}

fn kerrFateOf(state: KerrState, c: KerrConstants, escapeRadius: f32) -> u32 {
  if (state.du > 0.0) {
    return select(KERR_UNDECIDED, KERR_CAPTURED, state.u > c.lost);
  }
  return select(KERR_UNDECIDED, KERR_ESCAPED, state.u * escapeRadius <= 1.0);
}

fn kerrPosition(state: KerrState, c: KerrConstants) -> vec3f {
  return kerrTurned(state.n / state.u - c.a * kerrQuarterTurn(state.n), state.turn);
}

// dx/d(lambda). Close to length 1, and exactly the direction of flight far away.
fn kerrVelocity(state: KerrState, c: KerrConstants) -> vec3f {
  let u = state.u;
  let n = state.n;
  let au = c.a * u;
  let rate = kerrTurnRate(u, state.du, state.du > 0.0, c);
  let moved = u * state.dn - state.du * n - au * u * kerrQuarterTurn(state.dn);
  let swept = kerrQuarterTurn(n) + au * vec3f(n.x, 0.0, n.z);
  let level = au * n.y;
  return kerrTurned((moved + rate * u * swept) / (1.0 + level * level), state.turn);
}

// lambda between two states that are dt apart
fn kerrAffineLength(start: KerrState, end: KerrState, c: KerrConstants, dt: f32) -> f32 {
  let bend = dt * dt * (kerrPullOnU(start.u, c) + kerrPullOnU(end.u, c)) / 12.0;
  let level = start.n.y * start.n.y + end.n.y * end.n.y;
  let slope = start.n.y * start.dn.y - end.n.y * end.dn.y;
  return dt * ((1.0 + bend) / (start.u * end.u) + c.a * c.a * (0.5 * level + dt * slope / 6.0));
}

fn kerrTraceRay(ray: KerrRay, stepSize: f32, maxSteps: u32, escapeRadius: f32) -> KerrResult {
  let constants = ray.constants;
  var state = ray.state;
  var fate = KERR_UNDECIDED;
  var steps = 0u;
  while (steps < maxSteps) {
    fate = kerrFateOf(state, constants, escapeRadius);
    if (fate != KERR_UNDECIDED) {
      break;
    }
    state = kerrAdvance(state, constants, kerrStepLength(state, constants, stepSize));
    steps++;
  }
  return KerrResult(kerrVelocity(state, constants), fate, steps);
}
