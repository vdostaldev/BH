import type { BenchRun } from '../src/bench/run';
import type { Summary } from '../src/bench/stats';

export function fakeSummary(change: Partial<Summary> = {}): Summary {
  return {
    frames: 300,
    seconds: 5,
    fps: 55,
    low: 51,
    gpuMs: 18.1,
    stepsPerFrame: 3.4e8,
    megaStepsPerSecond: 19_000,
    busy: 0.99,
    estimated: false,
    ...change,
  };
}

export function fakeRun(change: Partial<BenchRun> = {}): BenchRun {
  const startedAt = change.startedAt ?? '2027-01-01T10:00:00.000Z';
  const kind = change.kind ?? 'quick';
  const summary = change.summary ?? fakeSummary();
  return {
    id: `${startedAt} ${kind}`,
    kind,
    benchVersion: 1,
    startedAt,
    resolution: { width: 1920, height: 1080 },
    device: 'apple',
    build: 'abc1234',
    timing: { estimated: false, label: 'timestamp-query', diagnostics: '' },
    ended: 'finished',
    reason: null,
    displayHz: 120,
    cappedAtHz: null,
    summary,
    limitReached: kind === 'quick',
    stages: [{ stepSize: 0.03, tiles: 1, summary }],
    points: [{ seconds: 1, fps: 55, gpuMs: 18.1, megaStepsPerSecond: 19_000 }],
    throttling: null,
    pauses: [],
    interrupted: false,
    ...change,
  };
}
