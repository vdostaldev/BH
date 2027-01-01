// Turning GPU timestamps into durations, and deciding whether to believe them.
// WebGPU promises nanoseconds. Safari on the iPad has shown 0.03 ms for frames
// that take milliseconds, so the numbers are checked against the clock.

export interface PassStamps {
  kind: 'compute' | 'render';
  begin: bigint;
  end: bigint;
}

/** In ms if the timestamps are nanoseconds. Null where there is no usable pair. */
export interface Durations {
  /** From the first beginning to the last end of all passes. */
  span: number | null;
  compute: number | null;
  render: number | null;
}

/** One load, measured by the clock (submit to completion) and by timestamps. */
export interface Sample extends Durations {
  wall: number;
}

export type Source = 'span' | 'compute';

export interface Verdict {
  /** Null if no timestamps can be trusted. */
  source: Source | null;
  scale: number;
  /** Clock time over timestamp time, for the short and the long load. */
  ratios: Record<Source, [number, number] | null>;
}

/** Nanoseconds per tick of Apple's 24 MHz counter: 1e9 / 24e6. */
export const TICK_SCALE = 125 / 3;

const LOADS_AGREE = 0.1;
const NEAR_ONE = 0.25;
const NEAR_TICKS = 0.1;

const NS_PER_MS = 1e6;

/** Length of the union, so passes that overlap are not counted twice. */
function covered(passes: readonly PassStamps[]): number | null {
  // A query that was never written resolves to zero
  if (passes.length === 0 || passes.some((p) => p.begin === 0n || p.end === 0n || p.end < p.begin)) return null;
  let total = 0n;
  let reached = 0n;
  for (const { begin, end } of [...passes].sort((a, b) => (a.begin < b.begin ? -1 : 1))) {
    const from = begin > reached ? begin : reached;
    if (end > from) total += end - from;
    if (end > reached) reached = end;
  }
  return Number(total) / NS_PER_MS;
}

export function passDurations(passes: readonly PassStamps[]): Durations {
  let span: number | null = null;
  if (covered(passes) !== null) {
    const begin = passes.reduce((a, p) => (p.begin < a ? p.begin : a), passes[0]!.begin);
    const end = passes.reduce((a, p) => (p.end > a ? p.end : a), passes[0]!.end);
    span = Number(end - begin) / NS_PER_MS;
  }
  return {
    span,
    compute: covered(passes.filter((p) => p.kind === 'compute')),
    render: covered(passes.filter((p) => p.kind === 'render')),
  };
}

/** All times in ms. Starts counting only once the previous frame was out of the way. */
export function estimateGpuMs(frame: { submitted: number; previousDone: number; done: number }): number {
  return frame.done - Math.max(frame.submitted, frame.previousDone);
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function ratio(samples: readonly Sample[], source: Source, overheadMs: number): number | null {
  const measured = samples.map((s) => s[source]).filter((v) => v !== null);
  if (measured.length < samples.length || samples.length === 0) return null;
  const stamps = median(measured);
  return stamps > 0 ? (median(samples.map((s) => s.wall)) - overheadMs) / stamps : null;
}

const near = (value: number, target: number, tolerance: number) => Math.abs(value / target - 1) <= tolerance;

/**
 * Compares timestamps with the clock for a short and a long load. A wrong unit
 * gives the same ratio for both, a wrong pair of samples does not. The only
 * factor ever applied is the one of the 24 MHz counter.
 */
export function judge(short: readonly Sample[], long: readonly Sample[], overheadMs: number): Verdict {
  const verdict: Verdict = { source: null, scale: 1, ratios: { span: null, compute: null } };
  for (const source of ['span', 'compute'] as const) {
    const a = ratio(short, source, overheadMs);
    const b = ratio(long, source, overheadMs);
    if (a === null || b === null) continue;
    verdict.ratios[source] = [a, b];
    if (verdict.source || !near(a, b, LOADS_AGREE)) continue;
    const mean = (a + b) / 2;
    const scale = near(mean, 1, NEAR_ONE) ? 1 : near(mean, TICK_SCALE, NEAR_TICKS) ? TICK_SCALE : null;
    if (scale !== null) Object.assign(verdict, { source, scale });
  }
  return verdict;
}

/**
 * Whether mean times of real frames rule the timestamps out. Much coarser than
 * the calibration, because the clock also sees everything the page does.
 */
export function contradiction(stampsMs: number, wallMs: number): boolean {
  if (stampsMs > wallMs * 1.25 + 1) return true;
  return wallMs > 4 && stampsMs < 0.1 * wallMs;
}
