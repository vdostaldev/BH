/**
 * Light rays around a spinning black hole, in units of the Schwarzschild radius
 * (so M = 1/2, and the spin length is a = spin / 2). The hole turns around +y,
 * like the gas. This is the reference for src/shaders/kerr.wgsl: both must stay
 * line-for-line equivalent, and scripts/check-kerr.cjs compares their results.
 *
 * Positions are Cartesian Kerr-Schild coordinates. Without spin they are the
 * coordinates of schwarzschild.ts. Far away they are those of flat space.
 *
 * Rays are traced backwards in time. Played backwards, a hole turns the other
 * way round. So the ray obeys the equations for light around a hole with spin -a,
 * and its angular momentum is the opposite of that of the real photon.
 *
 * Carter (1968) found that the motion along r and along the latitude separate
 * when time is measured in units that shrink with distance, dt = dλ / (r² + a² cos²θ).
 * With u = 1/r and the direction as a unit vector n, both become oscillators with
 * polynomial forces:
 *   u'' = (2A - K) u + 3/2 K u² + 2 (A² - a² K) u³
 *   n'' = -(N + 2 a² n_y²) n + a² n_y ŷ
 * There is no square root, and nothing is singular at the poles, at the horizon
 * or at infinity (u = 0). What is left is a turn around the axis, which depends
 * on u alone. It is kept as an angle.
 */
import type { TraceOptions, TraceResult, Vec3 } from './schwarzschild';

export interface RayState {
  /** 1/r, and its change per unit of dt. Negative means outward. */
  u: number;
  du: number;
  /** Direction as seen from the centre, before the turn around the axis. Length 1. */
  n: Vec3;
  dn: Vec3;
  /** Turn around +y in radians. */
  turn: number;
}

/** What does not change along a ray. The photon energy at infinity is 1. */
export interface RayConstants {
  a: number;
  /** y component of x × p for the ray traced backwards. */
  angularMomentum: number;
  /** A = a² + a L */
  offset: number;
  /** Carter's constant in the form K = Q + (L + a)². Never negative. */
  carter: number;
  /** N = Q + L², the square of the impact parameter far away. */
  sideways: number;
  /** 1/r of the innermost photon orbit. A ray going inward beyond it never turns around. */
  lost: number;
}

export interface Ray {
  state: RayState;
  constants: RayConstants;
  /** Frequency seen by the observer over frequency at infinity. */
  observerShift: number;
}

/** Prograde light turns the same way as the hole. */
type Side = 'prograde' | 'retrograde';

/** Impact parameter at the edge of the shadow without spin: 3√3/2. */
const CRITICAL_IMPACT = 1.5 * Math.sqrt(3);

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** a + s b */
const along = (a: Vec3, s: number, b: Vec3): Vec3 => [
  a[0] + s * b[0],
  a[1] + s * b[1],
  a[2] + s * b[2],
];
const scaled = (s: number, a: Vec3): Vec3 => [s * a[0], s * a[1], s * a[2]];
/** ŷ × v: a quarter turn around the axis, without the part along the axis. */
const quarterTurn = (v: Vec3): Vec3 => [v[2], 0, -v[0]];

/** Turns v by an angle around +y. */
function turned(v: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [c * v[0] + s * v[2], v[1], c * v[2] - s * v[0]];
}

export function horizonRadius(spin: number): number {
  return 0.5 + 0.5 * Math.sqrt(1 - spin * spin);
}

/** Circular light orbits in the plane of the equator (Bardeen, Press and Teukolsky 1972). */
export function photonOrbitRadius(spin: number, side: Side): number {
  return 1 + Math.cos((2 / 3) * Math.acos(side === 'prograde' ? -spin : spin));
}

/** Smallest impact parameter that escapes in the plane of the equator. */
export function criticalImpact(spin: number, side: Side): number {
  const s = side === 'prograde' ? spin : -spin;
  return 3 * Math.cos(Math.acos(-s) / 3) - s / 2;
}

/** Innermost stable circular orbit of gas that turns with the hole. */
export function iscoRadius(spin: number): number {
  const z1 = 1 + Math.cbrt(1 - spin * spin) * (Math.cbrt(1 + spin) + Math.cbrt(1 - spin));
  const z2 = Math.sqrt(3 * spin * spin + z1 * z1);
  return 0.5 * (3 + z2 - Math.sqrt((3 - z1) * (3 + z1 + 2 * z2)));
}

/** Radians per unit of time as seen from far away, for gas that turns with the hole. */
export function orbitalSpeed(r: number, spin: number): number {
  return Math.SQRT1_2 / (r * Math.sqrt(r) + spin * Math.SQRT1_2 / 2);
}

/**
 * Observed over emitted frequency for gas on a circular orbit at radius r.
 * `angularMomentum` is that of the ray traced backwards. The real photon runs the
 * other way, hence the plus sign. Zero where no circular orbit is possible.
 */
export function shiftFactor(
  r: number,
  angularMomentum: number,
  spin: number,
  observerShift: number,
): number {
  const s = (spin * Math.SQRT1_2) / (r * Math.sqrt(r));
  // Time of the gas per time far away, for r^(3/2) >> spin it is sqrt(1 - 1.5/r)
  const rate = Math.sqrt(Math.max(1 - 1.5 / r + s, 0)) / (1 + 0.5 * s);
  return (observerShift * rate) / (1 + orbitalSpeed(r, spin) * angularMomentum);
}

/** As in disk.ts. Pass `iscoRadius(spin)` as the inner edge. */
export function temperatureProfile(r: number, inner: number): number {
  const flux = (s: number) => s ** -3 * (1 - Math.sqrt(1 / s));
  return r <= inner ? 0 : (flux(r / inner) / flux(49 / 36)) ** 0.25;
}

/** Radius r of a point. Surfaces of equal r are slightly flattened spheres. */
export function radiusAt(x: Vec3, spin: number): number {
  const a = spin / 2;
  const s = 0.5 * (dot(x, x) - a * a);
  return Math.sqrt(s + Math.sqrt(s * s + a * a * x[1] * x[1]));
}

/** Direction n of a point with radius r. The metric is flat space plus a part along n. */
function directionAt(x: Vec3, r: number, a: number): Vec3 {
  const k = 1 / (r * r + a * a);
  const q = quarterTurn(x);
  return [k * (r * x[0] + a * q[0]), x[1] / r, k * (r * x[2] + a * q[2])];
}

/** Strength of gravity: f = r / (r² + a² cos²θ). Time at rest runs at sqrt(1 - f). */
const pull = (r: number, tilt: number): number => r / (r * r + tilt * tilt);

/**
 * Nobody can stay at rest where f reaches 1. That is the edge of the ergosphere,
 * r = 1 at the equator and less towards the poles. This is the radius where f = 0.98.
 */
const closestRest = (tilt: number): number =>
  (1 + Math.sqrt(1 - (1.96 * tilt) ** 2)) / 1.96;

/** Conserved energy per mass of an observer at rest at x. Light reaches them shifted by its inverse. */
export function restEnergy(x: Vec3, spin: number): number {
  const a = spin / 2;
  const inside = radiusAt(x, spin);
  const tilt = (a * x[1]) / inside;
  return Math.sqrt(1 - pull(Math.max(inside, closestRest(tilt)), tilt));
}

/**
 * Start of a ray for an observer at rest who looks along `direction`. A camera
 * further in than an observer can stay at rest is put back outward to where one can.
 */
export function launch(x: Vec3, direction: Vec3, spin: number): Ray {
  const a = spin / 2;
  const inside = radiusAt(x, spin);
  const n = directionAt(x, inside, a);
  const r = Math.max(inside, closestRest(a * n[1]));
  const f = pull(r, a * n[1]);

  // Momentum of light with energy 1 at infinity. Rulers are stretched along n.
  const s = Math.sqrt(1 - f);
  const outward = dot(direction, n);
  const radial = (outward + f) / (1 - f);
  const p = along(scaled(1 / s, direction), radial - outward / s, n);

  // Motion on the sphere: the part of p that moves n while r stays the same
  const pulled = along(scaled(r, p), a, quarterTurn(p));
  const dn = along(pulled, -dot(pulled, n), n);
  const q = quarterTurn(n);
  const angularMomentum = dot(dn, q);
  const u = 1 / r;
  const mixed = along(dn, a, q);
  return {
    state: {
      u,
      du: u + a * angularMomentum * u * u - (1 - u + a * a * u * u) * radial,
      n,
      dn,
      turn: 0,
    },
    constants: {
      a,
      angularMomentum,
      offset: a * (a + angularMomentum),
      carter: dot(mixed, mixed),
      sideways: dot(dn, dn) - a * a * n[1] * n[1],
      lost: 1 / photonOrbitRadius(spin, 'prograde'),
    },
    observerShift: 1 / s,
  };
}

/** u'' / u */
function pullOnU(u: number, c: RayConstants): number {
  const { a, offset, carter } = c;
  return 2 * offset - carter + u * (1.5 * carter + u * 2 * (offset * offset - a * a * carter));
}

function pullOnN(n: Vec3, c: RayConstants): Vec3 {
  const a2 = c.a * c.a;
  const k = -(c.sideways + 2 * a2 * n[1] * n[1]);
  return [k * n[0], k * n[1] + a2 * n[1], k * n[2]];
}

/**
 * Change of the turn around the axis. Both forms are equal for light. The first is
 * regular at the horizon for a ray that falls in, the second far away.
 */
function turnRate(u: number, du: number, inward: boolean, c: RayConstants): number {
  const { a, offset, carter } = c;
  const u2 = u * u;
  const top = inward ? carter * u2 : 1 + offset * u2 - du;
  const bottom = inward ? 1 + offset * u2 + du : 1 - u + a * a * u2;
  return a * (1 - top / bottom);
}

/**
 * Step for `advance`. Every ray oscillates at about its own impact parameter, so
 * equal parts of that are equally accurate, near the photon orbits too. Steps are
 * shorter where the hole drags the ray around, and r never grows or shrinks by more
 * than a fixed part. `stepSize` gives about the same accuracy as in schwarzschild.ts.
 */
export function stepLength(state: RayState, c: RayConstants, stepSize: number): number {
  const { u, du } = state;
  const turning = Math.abs(turnRate(u, du, du > 0, c));
  const even = (Math.sqrt(4 + c.sideways) + turning) / (1.5 * stepSize);
  const change = Math.abs(du) / (u * Math.min(3 * stepSize, 0.8));
  return 1 / Math.max(even, change);
}

/** One step of classical RK4 for the whole state. */
export function advance(state: RayState, c: RayConstants, dt: number): RayState {
  const { u, du, n, dn, turn } = state;
  const half = 0.5 * dt;
  const inward = du > 0;

  const a1 = u * pullOnU(u, c);
  const b1 = pullOnN(n, c);
  const t1 = turnRate(u, du, inward, c);

  const u2 = u + half * du;
  const du2 = du + half * a1;
  const a2 = u2 * pullOnU(u2, c);
  const n2 = along(n, half, dn);
  const b2 = pullOnN(n2, c);
  const t2 = turnRate(u2, du2, inward, c);

  const u3 = u2 + half * half * a1;
  const du3 = du + half * a2;
  const a3 = u3 * pullOnU(u3, c);
  const b3 = pullOnN(along(n2, half * half, b1), c);
  const t3 = turnRate(u3, du3, inward, c);

  const u4 = u + dt * du + dt * half * a2;
  const du4 = du + dt * a3;
  const a4 = u4 * pullOnU(u4, c);
  const b4 = pullOnN(along(along(n, dt, dn), dt * half, b2), c);
  const t4 = turnRate(u4, du4, inward, c);

  const sixth = dt / 6;
  return {
    u: u + dt * (du + sixth * (a1 + a2 + a3)),
    du: du + sixth * (a1 + 2 * (a2 + a3) + a4),
    n: along(along(n, dt, dn), dt * sixth, along(along(b1, 1, b2), 1, b3)),
    dn: along(dn, sixth, along(along(b1, 2, along(b2, 1, b3)), 1, b4)),
    turn: turn + sixth * (t1 + 2 * (t2 + t3) + t4),
  };
}

/** `undecided` as long as the ray is on its way. */
export function fateOf(state: RayState, c: RayConstants, escapeRadius: number): TraceResult['fate'] {
  if (state.du > 0) return state.u > c.lost ? 'captured' : 'undecided';
  return state.u * escapeRadius <= 1 ? 'escaped' : 'undecided';
}

export function position(state: RayState, c: RayConstants): Vec3 {
  return turned(along(scaled(1 / state.u, state.n), -c.a, quarterTurn(state.n)), state.turn);
}

/** dx/dλ. Close to length 1, and exactly the direction of flight far away. */
export function velocity(state: RayState, c: RayConstants): Vec3 {
  const { u, du, n, dn, turn } = state;
  const { a } = c;
  const rate = turnRate(u, du, du > 0, c);
  const q = quarterTurn(n);
  const moved = along(along(scaled(u, dn), -du, n), -a * u * u, quarterTurn(dn));
  const swept: Vec3 = [q[0] + a * u * n[0], 0, q[2] + a * u * n[2]];
  const scale = 1 / (1 + (a * n[1] * u) ** 2);
  return turned(scaled(scale, along(moved, rate * u, swept)), turn);
}

/**
 * λ between two states that are dt apart: the integral of r² + a² cos²θ. Where the
 * photon energy at infinity is 1, this is the length that absorption needs.
 */
export function affineLength(from: RayState, to: RayState, c: RayConstants, dt: number): number {
  const bend = (dt * dt * (pullOnU(from.u, c) + pullOnU(to.u, c))) / 12;
  const level = from.n[1] * from.n[1] + to.n[1] * to.n[1];
  const slope = from.n[1] * from.dn[1] - to.n[1] * to.dn[1];
  return dt * ((1 + bend) / (from.u * to.u) + c.a * c.a * (level / 2 + (dt * slope) / 6));
}

export function traceRay(ray: Ray, options: TraceOptions): TraceResult {
  const { constants } = ray;
  let { state } = ray;
  let fate: TraceResult['fate'] = 'undecided';
  let steps = 0;
  while (steps < options.maxSteps) {
    fate = fateOf(state, constants, options.escapeRadius);
    if (fate !== 'undecided') break;
    state = advance(state, constants, stepLength(state, constants, options.stepSize));
    steps++;
  }
  return { fate, velocity: velocity(state, constants), steps };
}

/** Inverse of `launch`: the direction in which an observer at rest sees a ray. */
function directionOf(r: number, n: Vec3, dn: Vec3, a: number, inward: boolean): Vec3 {
  const q = quarterTurn(n);
  const angularMomentum = dot(dn, q);
  const mixed = along(dn, a, q);
  const u = 1 / r;
  const gap = 1 - u + a * a * u * u;
  const square = (1 + a * (a + angularMomentum) * u * u) ** 2 - dot(mixed, mixed) * u * u * gap;
  const du = (inward ? 1 : -1) * Math.sqrt(Math.max(square, 0));
  const radial = (u + a * angularMomentum * u * u - du) / gap;

  // From motion on the sphere back to momentum
  const k = 1 / (r * r + a * a);
  const lifted = (v: Vec3): Vec3 => [k * (r * v[0] - a * v[2]), v[1] / r, k * (r * v[2] + a * v[0])];
  const part = lifted(dn);
  const upright = lifted(n);
  const p = along(part, (radial - dot(part, n)) / dot(upright, n), upright);

  const f = pull(r, a * n[1]);
  return along(scaled(Math.sqrt(1 - f), along(p, -dot(p, n), n)), (1 - f) * radial - f, n);
}

/**
 * Edge of the shadow for an observer at rest at any finite distance, as directions
 * that `launch` accepts. They go once around the edge in equal turns.
 *
 * Rays on the edge end on a light orbit of constant radius s. Bardeen (1973) gives
 * their angular momentum and Carter constant for every s. What is searched here is
 * the s whose ray reaches the observer from a given side.
 */
export function shadowOutline(x: Vec3, spin: number, count: number): Vec3[] {
  // Below this the formulas divide zero by zero, and the shadow is round anyway
  const round = spin < 1e-4;
  const a = round ? 0 : spin / 2;
  const r = radiusAt(x, 2 * a);
  const n = directionAt(x, r, a);
  const wide = Math.hypot(n[0], n[2]);
  // East is where the hole turns to. On the axis any direction will do.
  const east: Vec3 = wide > 1e-12 ? scaled(1 / wide, quarterTurn(n)) : [1, 0, 0];
  const north: Vec3 = [n[1] * east[2], n[2] * east[0] - n[0] * east[2], -n[1] * east[0]];

  /** Angular momentum of the real photon, and its speed on the sphere at the observer. */
  const orbit = (s: number): [number, number] => {
    if (round) return [0, CRITICAL_IMPACT];
    const k = a * (s - 0.5);
    const momentum = -(s * s * (s - 1.5) + a * a * (s + 0.5)) / k;
    const carter = (s ** 3 * (2 * a * a - s * (s - 1.5) ** 2)) / (k * k);
    return [momentum, Math.sqrt(Math.max(carter + momentum ** 2 + (a * n[1]) ** 2, 0))];
  };

  return Array.from({ length: count }, (_, i) => {
    const around = (2 * Math.PI * i) / count;
    // Angular momentum falls from the innermost to the outermost orbit
    let inner = photonOrbitRadius(2 * a, 'prograde');
    let outer = photonOrbitRadius(2 * a, 'retrograde');
    for (let k = 0; k < 50; k++) {
      const middle = (inner + outer) / 2;
      const [momentum, speed] = orbit(middle);
      if (momentum > wide * Math.cos(around) * speed) inner = middle;
      else outer = middle;
    }
    const [, speed] = orbit(inner);
    // Traced backwards, so the motion to the east has the other sign
    const dn = along(scaled(-Math.cos(around) * speed, east), Math.sin(around) * speed, north);
    return directionOf(r, n, dn, a, r > inner);
  });
}
