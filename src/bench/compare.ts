import type { BenchRun } from './run';

export interface ComparisonRow {
  label: string;
  unit: string;
  digits: number;
  a: number;
  b: number;
  /** From the first to the second run, 0.1 means 10 % more. */
  change: number;
  /** Whether the second run did better. Null if they are within 1 %. */
  better: boolean | null;
}

export interface Comparison {
  rows: ComparisonRow[];
  /** Reasons not to read too much into the numbers. */
  warnings: string[];
}

const SAME = 0.01;

/**
 * Quick runs can end at different stages. The loads differ then, so both are
 * compared at the highest stage that both finished.
 */
export function compareRuns(a: BenchRun, b: BenchRun): Comparison {
  const quick = a.kind === 'quick' && b.kind === 'quick';
  const stage = Math.min(a.stages.length, b.stages.length);
  const x = quick ? a.stages[stage - 1]!.summary : a.summary;
  const y = quick ? b.stages[stage - 1]!.summary : b.summary;

  const row = (label: string, unit: string, digits: number, from: number, to: number, lower = false): ComparisonRow => {
    const change = from > 0 ? to / from - 1 : 0;
    return { label, unit, digits, a: from, b: to, change, better: Math.abs(change) < SAME ? null : change > 0 !== lower };
  };
  const rows = [
    row('Score', 'M steps/s', 0, x.megaStepsPerSecond, y.megaStepsPerSecond),
    row('Average fps', '', 1, x.fps, y.fps),
    row('1 % low', 'fps', 1, x.low, y.low),
    row('GPU time', 'ms', 2, x.gpuMs, y.gpuMs, true),
  ];
  if (a.throttling !== null && b.throttling !== null)
    rows.push(row('Throttled to', '%', 0, a.throttling * 100, b.throttling * 100));

  const either = (test: (run: BenchRun) => boolean) => test(a) || test(b);
  const warnings: string[] = [];
  if (a.kind !== b.kind) warnings.push('These are different tests with different loads. Only the score can be compared, and only roughly.');
  if (a.benchVersion !== b.benchVersion) warnings.push('The runs used different versions of the test, so the work was not the same.');
  else if (a.build !== b.build) warnings.push('The runs used different builds of this page. A change of the shaders can explain a difference.');
  if (a.kind === b.kind && Math.abs(x.stepsPerFrame / y.stepsPerFrame - 1) > SAME)
    warnings.push('The number of steps per frame differs, so the two runs did not do the same work.');
  if (either((r) => r.timing.estimated)) warnings.push('At least one run has estimated GPU times, which are a little too long.');
  if (quick && a.stages.length !== b.stages.length)
    warnings.push(`One run got further than the other. The numbers are from stage ${stage}, the highest that both finished.`);
  if (either((r) => r.interrupted)) warnings.push('At least one heat run was interrupted, so the device could cool down.');
  if (either((r) => r.ended !== 'finished')) warnings.push('At least one run was stopped or failed before its end.');
  return { rows, warnings };
}
