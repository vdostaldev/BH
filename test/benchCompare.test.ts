import { describe, expect, test } from 'vitest';
import { compareRuns } from '../src/bench/compare';
import { limitText, resultNotes } from '../src/bench/describe';
import { exportName, exportText, shareRuns } from '../src/bench/export';
import { fakeRun, fakeSummary } from './fakeRun';

describe('compareRuns', () => {
  const a = fakeRun();
  const b = fakeRun({
    startedAt: '2027-01-02T10:00:00.000Z',
    summary: fakeSummary({ megaStepsPerSecond: 20_900, gpuMs: 16.5, fps: 60.5 }),
  });
  const row = (label: string) => compareRuns(a, b).rows.find((r) => r.label === label)!;

  test('gives the change from the first to the second run', () => {
    expect(row('Score').change).toBeCloseTo(0.1, 6);
    expect(row('Score').better).toBe(true);
  });

  test('a shorter GPU time is better', () => {
    expect(row('GPU time').change).toBeLessThan(0);
    expect(row('GPU time').better).toBe(true);
  });

  test('a change below 1 % is neither better nor worse', () => {
    const rows = compareRuns(a, fakeRun({ summary: fakeSummary({ megaStepsPerSecond: 19_050 }) })).rows;
    expect(rows.find((r) => r.label === 'Score')!.better).toBeNull();
  });

  test('finds nothing to warn about between two runs of the same build', () => {
    expect(compareRuns(a, b).warnings).toEqual([]);
  });

  test.each([
    [{ kind: 'heat' as const }, /different tests/],
    [{ benchVersion: 2 }, /different versions/],
    [{ build: 'fff0000' }, /different builds/],
    [{ timing: { estimated: true, label: 'estimated', diagnostics: '' } }, /estimated/],
    [{ interrupted: true }, /interrupted/],
    [{ ended: 'stopped' as const }, /stopped/],
  ])('warns when runs cannot be compared directly: %o', (change, text) => {
    expect(compareRuns(a, fakeRun(change)).warnings.join(' ')).toMatch(text);
  });

  test('compares throttling of two heat runs', () => {
    const rows = compareRuns(fakeRun({ kind: 'heat', throttling: 0.8 }), fakeRun({ kind: 'heat', throttling: 0.9 })).rows;
    expect(rows.find((r) => r.label === 'Throttled to')!.better).toBe(true);
  });

  test('warns when the same stage took a different number of steps', () => {
    const c = fakeRun({ summary: fakeSummary({ stepsPerFrame: 3.0e8 }) });
    expect(compareRuns(a, c).warnings.join(' ')).toMatch(/number of steps/);
  });
});

describe('result in words', () => {
  test('says at which load the limit was passed', () => {
    expect(limitText(fakeRun())).toBe('Passed 16.7 ms at stage 1 of 10, with 340 million steps per frame.');
  });

  test('never calls a capped frame rate the limit of the GPU', () => {
    const run = fakeRun({ cappedAtHz: 120, summary: fakeSummary({ fps: 119.8, gpuMs: 4 }) });
    const text = resultNotes(run).join(' ');
    expect(text).toMatch(/held at 120 fps by the display/);
    expect(text).toMatch(/250 fps/);
  });

  test('names the display rate and that frames did not wait for it', () => {
    expect(resultNotes(fakeRun()).join(' ')).toMatch(/120 Hz.*did not wait/);
  });

  test('explains an estimate', () => {
    const run = fakeRun({ timing: { estimated: true, label: 'estimated', diagnostics: '' } });
    expect(resultNotes(run).join(' ')).toMatch(/estimated/);
  });

  test('explains throttling, a failure and an interruption', () => {
    const run = fakeRun({
      kind: 'heat',
      throttling: 0.82,
      ended: 'failed',
      reason: 'Lost.',
      interrupted: true,
      pauses: [{ at: 100, length: 30 }],
    });
    const text = resultNotes(run).join(' ');
    expect(text).toMatch(/18 % slower/);
    expect(text).toMatch(/Lost\./);
    expect(text).toMatch(/cool/);
  });
});

describe('export', () => {
  const runs = [fakeRun()];

  test('is JSON with a format version', () => {
    const data = JSON.parse(exportText(runs));
    expect(data).toMatchObject({ app: 'Event Horizon Bench', format: 1 });
    expect(data.runs).toEqual(runs);
  });

  test('the file name has no characters that a file system refuses', () => {
    expect(exportName(runs)).toBe('event-horizon-bench-quick-2027-01-01-1000.json');
    expect(exportName([...runs, ...runs])).toMatch(/^event-horizon-bench-2-runs-[\d-]+\.json$/);
  });

  const ways = (share: (() => Promise<void>) | null, save = true, copy = true) => {
    const used: string[] = [];
    return {
      used,
      share: share && (() => (used.push('share'), share())),
      save: () => (used.push('save'), save),
      copy: async () => (used.push('copy'), copy),
    };
  };

  test('uses the share sheet where files can be shared', async () => {
    const w = ways(async () => {});
    expect(await shareRuns(w)).toBe('shared');
    expect(w.used).toEqual(['share']);
  });

  test('closing the share sheet is not an error', async () => {
    const w = ways(async () => {
      throw new DOMException('closed', 'AbortError');
    });
    expect(await shareRuns(w)).toBe('cancelled');
    expect(w.used).toEqual(['share']);
  });

  test('downloads, then copies, if sharing fails', async () => {
    const refuse = async () => {
      throw new DOMException('no', 'NotAllowedError');
    };
    expect(await shareRuns(ways(refuse))).toBe('saved');
    expect(await shareRuns(ways(null))).toBe('saved');
    expect(await shareRuns(ways(null, false))).toBe('copied');
    expect(await shareRuns(ways(null, false, false))).toBe('failed');
  });
});
