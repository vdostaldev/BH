import type { Pose } from './camera';

/** Anything that can say where the camera is. Called once per drawn frame. */
export interface PoseSource {
  /** `seconds` is the real time since the last drawn frame. */
  advance(seconds: number): Pose;
}

export const LIMITS = {
  nearest: 2.5,
  farthest: 60,
  /** Radians. Short of the pole, where left and right would swap. */
  elevation: (85 * Math.PI) / 180,
};

/** Dragging across the shorter side of the view turns the camera half way round. */
const TURN_PER_VIEW = Math.PI;
/** Coasting slows down by a factor e in this time. */
const SPIN_DECAY = 0.45;
const ZOOM_DECAY = 0.2;
const MAX_SPIN = 6;
const MAX_ZOOM = 5;
const AT_REST = 2e-4;
/** Only movement this shortly before letting go counts towards the speed, in ms. */
const FLICK_MS = 80;
const SHORTEST_FLICK_MS = 16;
const RETURN_SECONDS = 1.6;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/**
 * A limit that is approached ever more slowly. Inside, the value is unchanged.
 * Within `margin` of a limit, movement fades out and never reaches it.
 */
class SoftRange {
  private readonly from: number;
  private readonly to: number;

  constructor(private readonly lo: number, private readonly hi: number, private readonly margin: number) {
    this.from = lo + margin;
    this.to = hi - margin;
  }

  /** What is shown for a position the user has dragged to. */
  show(raw: number): number {
    const { lo, hi, from, to, margin } = this;
    if (raw < from) return lo + margin * Math.exp((raw - from) / margin);
    if (raw > to) return hi - margin * Math.exp((to - raw) / margin);
    return raw;
  }

  /** The opposite of `show`. */
  hide(shown: number): number {
    const { lo, hi, from, to, margin } = this;
    const gap = margin * 0.02;
    if (shown < from) return from + margin * Math.log(Math.max(shown - lo, gap) / margin);
    if (shown > to) return to - margin * Math.log(Math.max(hi - shown, gap) / margin);
    return shown;
  }

  /** Stops far pulls past a limit from piling up, they would have to be undone first. */
  hold(raw: number): number {
    return clamp(raw, this.from - 4 * this.margin, this.to + 4 * this.margin);
  }
}

const ELEVATION = new SoftRange(-LIMITS.elevation, LIMITS.elevation, 0.25);
const ZOOM = new SoftRange(Math.log(LIMITS.nearest), Math.log(LIMITS.farthest), 0.15);

/** Azimuth, elevation and the logarithm of the distance, or how fast they change. */
interface Axes {
  azimuth: number;
  elevation: number;
  zoom: number;
}
const still = (): Axes => ({ azimuth: 0, elevation: 0, zoom: 0 });

/**
 * The camera follows the scene until the user moves it, then stays with the
 * user until `reset`. Whatever else the scene puts in its pose is passed on.
 */
export class OrbitControl implements PoseSource {
  private mode: 'scene' | 'user' | 'returning' = 'scene';
  private sceneSeconds = 0;
  /** Where the user has dragged to, before the soft limits. */
  private at = still();
  private speed = still();
  private moves: Array<Axes & { time: number }> = [];
  private grabTime = 0;
  private returnFrom = still();
  private returned = 0;

  constructor(private readonly scene: (seconds: number) => Pose) {}

  get drifting(): boolean {
    return this.mode !== 'user';
  }

  pose(): Pose {
    const base = this.scene(this.sceneSeconds);
    if (this.mode === 'scene') return base;
    if (this.mode === 'returning') {
      const t = this.returned;
      const ease = t * t * (3 - 2 * t);
      const mix = (from: number, to: number) => from + (to - from) * ease;
      const { azimuth, elevation, zoom } = this.returnFrom;
      const turns = Math.round((base.azimuth - azimuth) / (2 * Math.PI)) * 2 * Math.PI;
      return {
        ...base,
        azimuth: mix(azimuth, base.azimuth - turns),
        elevation: mix(elevation, base.elevation),
        distance: Math.exp(mix(zoom, Math.log(base.distance))),
      };
    }
    return {
      ...base,
      azimuth: this.at.azimuth,
      elevation: ELEVATION.show(this.at.elevation),
      distance: Math.exp(ZOOM.show(this.at.zoom)),
    };
  }

  advance(seconds: number): Pose {
    if (this.mode === 'user') this.coast(seconds);
    else this.sceneSeconds += seconds;
    if (this.mode === 'returning') {
      this.returned += seconds / RETURN_SECONDS;
      if (this.returned >= 1) this.mode = 'scene';
    }
    return this.pose();
  }

  /** A finger is down: whatever is coasting stops under it. Times are in ms. */
  grab(time: number): void {
    this.speed = still();
    this.moves = [];
    this.grabTime = time;
  }

  /** Movement as a share of the shorter side of the view, to the right and down. */
  drag(right: number, down: number, time: number): void {
    // The axes of the screen are tilted against the orbit by the roll of the camera
    const { roll } = this.pose();
    const along = right * Math.cos(roll) - down * Math.sin(roll);
    const over = right * Math.sin(roll) + down * Math.cos(roll);
    this.move({ azimuth: -along * TURN_PER_VIEW, elevation: over * TURN_PER_VIEW, zoom: 0 }, time);
  }

  /** `ratio` is the new distance between the fingers over the old one. */
  pinch(ratio: number, time: number): void {
    this.move({ azimuth: 0, elevation: 0, zoom: -Math.log(ratio) }, time);
  }

  /** The last finger is up. The camera keeps the speed it had at that moment. */
  release(time: number): void {
    const start = Math.max(time - FLICK_MS, this.grabTime);
    const seconds = Math.max(time - start, SHORTEST_FLICK_MS) / 1000;
    const recent = this.moves.filter((m) => m.time > start);
    const speed = (axis: keyof Axes, max: number) =>
      clamp(recent.reduce((sum, m) => sum + m[axis], 0) / seconds, -max, max);
    this.speed = {
      azimuth: speed('azimuth', MAX_SPIN),
      elevation: speed('elevation', MAX_SPIN),
      zoom: speed('zoom', MAX_ZOOM),
    };
    this.moves = [];
  }

  /** The gesture was taken away: stay where it ended. */
  halt(): void {
    this.speed = still();
    this.moves = [];
  }

  /** Comes closer by `ratio` in total, smoothly. For wheels, which move in jumps. */
  glide(ratio: number): void {
    this.takeOver();
    this.speed.zoom -= Math.log(ratio) / ZOOM_DECAY;
  }

  /** Back to the scene, where the slow drift goes on. */
  reset(): void {
    const { azimuth, elevation, distance } = this.pose();
    this.returnFrom = { azimuth, elevation, zoom: Math.log(distance) };
    this.returned = 0;
    this.halt();
    this.mode = 'returning';
  }

  private takeOver(): void {
    if (this.mode === 'user') return;
    const { azimuth, elevation, distance } = this.pose();
    this.at = { azimuth, elevation: ELEVATION.hide(elevation), zoom: ZOOM.hide(Math.log(distance)) };
    this.speed = still();
    this.mode = 'user';
  }

  private move(by: Axes, time: number): void {
    this.takeOver();
    this.shift(by);
    this.moves.push({ ...by, time });
    while (this.moves[0]!.time < time - FLICK_MS) this.moves.shift();
  }

  private shift(by: Axes): void {
    this.at.azimuth += by.azimuth;
    this.at.elevation = ELEVATION.hold(this.at.elevation + by.elevation);
    this.at.zoom = ZOOM.hold(this.at.zoom + by.zoom);
  }

  /** The exact solution of an exponential decay, so the frame rate does not matter. */
  private coast(seconds: number): void {
    const travel = still();
    const slow = (axis: keyof Axes, decay: number) => {
      const left = Math.exp(-seconds / decay);
      travel[axis] = this.speed[axis] * decay * (1 - left);
      this.speed[axis] *= left;
      if (Math.abs(this.speed[axis]) < AT_REST) this.speed[axis] = 0;
    };
    slow('azimuth', SPIN_DECAY);
    slow('elevation', SPIN_DECAY);
    slow('zoom', ZOOM_DECAY);
    this.shift(travel);
  }
}
