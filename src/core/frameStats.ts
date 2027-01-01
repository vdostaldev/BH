const KNOWN_RATES = [30, 48, 60, 80, 90, 120];
const MIN_INTERVALS = 20;

/**
 * Works out the rate of the display loop from frame intervals in ms.
 * Safari rounds frame timestamps to whole milliseconds, so at 120 Hz the
 * median is 8 ms (125 Hz). Averaging the intervals near the median undoes the
 * rounding and still ignores dropped frames.
 */
export function detectDisplayRate(intervals: readonly number[]): number | null {
  if (intervals.length < MIN_INTERVALS) return null;
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1]!;
  const regular = intervals.filter((d) => Math.abs(d - median) <= 0.25 * median);
  if (regular.length < 0.75 * intervals.length) return null;
  const hz = (1000 * regular.length) / regular.reduce((a, b) => a + b, 0);
  return KNOWN_RATES.find((rate) => Math.abs(hz - rate) / rate < 0.04) ?? null;
}

/** Frame timestamps over a sliding window. */
export class FrameStats {
  private times: number[] = [];

  constructor(private readonly windowMs: number) {}

  push(time: number): void {
    this.times.push(time);
    while (this.times.length > 2 && time - this.times[0]! > this.windowMs) this.times.shift();
  }

  /** Call after a pause, otherwise the pause counts as one very long frame. */
  reset(): void {
    this.times = [];
  }

  intervals(): number[] {
    return this.times.slice(1).map((t, i) => t - this.times[i]!);
  }

  fps(): number | null {
    const n = this.times.length;
    if (n < 2) return null;
    const elapsed = this.times[n - 1]! - this.times[0]!;
    return elapsed > 0 ? (1000 * (n - 1)) / elapsed : null;
  }
}
