import { describe, expect, test } from 'vitest';
import { FrameStats, detectDisplayRate } from '../src/core/frameStats';

/** Frame timestamps as Safari reports them: rounded to whole milliseconds. */
function ticks(hz: number, count: number, skip: (i: number) => boolean = () => false): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) if (!skip(i)) out.push(Math.round((i * 1000) / hz));
  return out;
}

function intervals(times: number[]): number[] {
  return times.slice(1).map((t, i) => t - times[i]!);
}

describe('detectDisplayRate', () => {
  test('recognises 120 Hz from millisecond-rounded timestamps', () => {
    expect(detectDisplayRate(intervals(ticks(120, 120)))).toBe(120);
  });

  test('recognises 60 Hz', () => {
    expect(detectDisplayRate(intervals(ticks(60, 60)))).toBe(60);
  });

  test('ignores a few dropped frames', () => {
    expect(detectDisplayRate(intervals(ticks(120, 120, (i) => i % 10 === 5)))).toBe(120);
  });

  test('gives no answer for irregular frame times', () => {
    const noisy = Array.from({ length: 60 }, (_, i) => 12 + ((i * 7919) % 23));
    expect(detectDisplayRate(noisy)).toBeNull();
  });

  test('gives no answer from too few frames', () => {
    expect(detectDisplayRate([8, 8, 9])).toBeNull();
  });
});

describe('FrameStats', () => {
  test('fps is frames over elapsed time, so dropped frames lower it', () => {
    const stats = new FrameStats(1000);
    for (const t of ticks(60, 61, (i) => i % 2 === 1)) stats.push(t);
    expect(stats.fps()).toBeCloseTo(30, 0);
  });

  test('only looks at the most recent window', () => {
    const stats = new FrameStats(1000);
    for (let t = 0; t <= 2000; t += 100) stats.push(t);
    for (let t = 2010; t <= 4000; t += 10) stats.push(t);
    expect(stats.fps()).toBeCloseTo(100, 0);
  });

  test('a reset drops the gap from a hidden tab', () => {
    const stats = new FrameStats(1000);
    stats.push(0);
    stats.push(10);
    stats.reset();
    for (let t = 60000; t <= 60500; t += 10) stats.push(t);
    expect(stats.fps()).toBeCloseTo(100, 0);
  });

  test('has no fps before two frames', () => {
    const stats = new FrameStats(1000);
    expect(stats.fps()).toBeNull();
    stats.push(5);
    expect(stats.fps()).toBeNull();
  });
});
