import type { Comparison } from '../bench/compare';
import type { BenchRun } from '../bench/run';
import type { Point } from '../bench/stats';
import { el } from './dom';

export const format = (value: number, digits = 0) =>
  value.toLocaleString('en', { minimumFractionDigits: digits, maximumFractionDigits: digits });

function table(head: readonly string[], rows: readonly (readonly string[])[], className = ''): HTMLTableElement {
  return el(
    'table',
    className,
    el('thead', '', el('tr', '', ...head.map((text) => el('th', '', text)))),
    el('tbody', '', ...rows.map((row) => el('tr', '', ...row.map((text, i) => el(i ? 'td' : 'th', '', text))))),
  );
}

export interface MinuteRow {
  minute: number;
  megaStepsPerSecond: number;
  gpuMs: number;
  fps: number;
}

/** Points have equal lengths, so their plain mean is the mean of the minute. */
export function minuteRows(points: readonly Point[]): MinuteRow[] {
  const minutes = new Map<number, Point[]>();
  for (const point of points) {
    const minute = Math.ceil(point.seconds / 60);
    minutes.set(minute, [...(minutes.get(minute) ?? []), point]);
  }
  return [...minutes].map(([minute, list]) => {
    const mean = (pick: (p: Point) => number) => list.reduce((sum, p) => sum + pick(p), 0) / list.length;
    return {
      minute,
      megaStepsPerSecond: mean((p) => p.megaStepsPerSecond),
      gpuMs: mean((p) => p.gpuMs),
      fps: mean((p) => p.fps),
    };
  });
}

/** The values behind the plot: stages of a quick run, minutes of a heat run. */
export function runTable(run: BenchRun): HTMLTableElement {
  if (run.kind === 'heat')
    return table(
      ['Minute', 'M steps/s', 'GPU ms', 'fps'],
      minuteRows(run.points).map((r) => [
        String(r.minute),
        format(r.megaStepsPerSecond),
        format(r.gpuMs, 2),
        format(r.fps, 1),
      ]),
    );
  return table(
    ['Stage', 'M steps/frame', 'GPU ms', 'fps', '1 % low', 'M steps/s'],
    run.stages.map(({ summary: s }, i) => [
      String(i + 1),
      format(s.stepsPerFrame / 1e6),
      format(s.gpuMs, 2),
      format(s.fps, 1),
      format(s.low, 1),
      format(s.megaStepsPerSecond),
    ]),
  );
}

export function comparisonTable({ rows }: Comparison): HTMLTableElement {
  const percent = (change: number) =>
    Math.abs(change) < 0.0005 ? '0 %' : `${change > 0 ? '+' : '−'}${format(Math.abs(change) * 100, 1)} %`;
  const verdict = { true: 'better', false: 'worse', null: 'same' };
  return table(
    ['', 'First', 'Second', 'Change'],
    rows.map((r) => [
      r.unit ? `${r.label}, ${r.unit}` : r.label,
      format(r.a, r.digits),
      format(r.b, r.digits),
      `${percent(r.change)} ${verdict[String(r.better) as keyof typeof verdict]}`,
    ]),
    'comparison',
  );
}
