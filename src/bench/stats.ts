export interface FrameRecord {
  /** Measured time up to the end of this frame in ms. Pauses and warm-ups do not count. */
  at: number;
  /** Time since the previous frame was complete, in ms. */
  interval: number;
  gpuMs: number;
  steps: number;
  estimated: boolean;
}

export interface Summary {
  frames: number;
  seconds: number;
  /** Frames over time. */
  fps: number;
  /** Frame rate over the slowest 1 % of the frames, at least one. */
  low: number;
  /** Mean GPU time per frame. */
  gpuMs: number;
  stepsPerFrame: number;
  /** The score: steps that were executed, over GPU time. */
  megaStepsPerSecond: number;
  /** Share of the time in which the GPU was working. */
  busy: number;
  /** True if more than 1 % of the GPU times are estimates. */
  estimated: boolean;
}

export interface Point {
  /** Measured time at the end of this point. */
  seconds: number;
  fps: number;
  gpuMs: number;
  megaStepsPerSecond: number;
}

const MINUTE_MS = 60_000;

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

/** Steps and ms give million steps per second. */
const rate = (steps: number, ms: number) => (ms > 0 ? steps / ms / 1000 : 0);

/**
 * 1000 / (mean length in ms of the slowest 1 % of the frames, rounded up to a
 * whole frame). A single hiccup therefore counts, but not on its own.
 */
export function onePercentLow(intervals: readonly number[]): number {
  const slowest = [...intervals].sort((a, b) => b - a).slice(0, Math.ceil(intervals.length / 100));
  return (1000 * slowest.length) / sum(slowest);
}

export function summarise(frames: readonly FrameRecord[]): Summary | null {
  if (frames.length === 0) return null;
  const intervals = frames.map((f) => f.interval);
  const elapsed = sum(intervals);
  const gpu = sum(frames.map((f) => f.gpuMs));
  const steps = sum(frames.map((f) => f.steps));
  return {
    frames: frames.length,
    seconds: elapsed / 1000,
    fps: (1000 * frames.length) / elapsed,
    low: onePercentLow(intervals),
    gpuMs: gpu / frames.length,
    stepsPerFrame: steps / frames.length,
    megaStepsPerSecond: rate(steps, gpu),
    busy: Math.min(1, gpu / elapsed),
    estimated: frames.filter((f) => f.estimated).length > 0.01 * frames.length,
  };
}

/**
 * The display rate if it is what holds the frame rate back, otherwise null.
 * A rate close to the one of the display is a coincidence if the GPU was busy.
 */
export function cappedAt({ fps, gpuMs }: Pick<Summary, 'fps' | 'gpuMs'>, displayHz: number | null): number | null {
  if (displayHz === null) return null;
  const busy = (fps * gpuMs) / 1000;
  return Math.abs(fps / displayHz - 1) < 0.04 && busy < 0.9 ? displayHz : null;
}

/** Performance over time, in points of equal length. */
export class Timeline {
  private readonly list: Point[] = [];
  private frames = 0;
  private elapsed = 0;
  private gpu = 0;
  private steps = 0;

  constructor(private readonly pointMs: number) {}

  add(frame: FrameRecord): void {
    this.frames++;
    this.elapsed += frame.interval;
    this.gpu += frame.gpuMs;
    this.steps += frame.steps;
    if (this.elapsed < this.pointMs) return;
    this.list.push({
      seconds: frame.at / 1000,
      fps: (1000 * this.frames) / this.elapsed,
      gpuMs: this.gpu / this.frames,
      megaStepsPerSecond: rate(this.steps, this.gpu),
    });
    this.frames = this.elapsed = this.gpu = this.steps = 0;
  }

  /** Finished points only. */
  points(): readonly Point[] {
    return this.list;
  }
}

/** Performance in the last minute over the first minute. 1 means no throttling. */
export function throttling(frames: readonly FrameRecord[]): number | null {
  const end = frames.at(-1)?.at ?? 0;
  if (end < 2 * MINUTE_MS) return null;
  const performance = (from: number, to: number) => {
    const part = frames.filter((f) => f.at > from && f.at <= to);
    return rate(sum(part.map((f) => f.steps)), sum(part.map((f) => f.gpuMs)));
  };
  const first = performance(0, MINUTE_MS);
  return first > 0 ? performance(end - MINUTE_MS, end) / first : null;
}
