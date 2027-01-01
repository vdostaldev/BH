import { beforeEach, describe, expect, test } from 'vitest';
import { GestureTracker, wheelRatio, type TrackerCallbacks } from '../src/ui/gestures';

type Call = [name: string, ...args: number[]];
let calls: Call[];
let tracker: GestureTracker;

const names = () => calls.map(([name]) => name);
const total = (name: string, index: number) =>
  calls.filter(([n]) => n === name).reduce((sum, call) => sum + (call[index] as number), 0);

beforeEach(() => {
  calls = [];
  const log =
    (name: string) =>
    (...args: number[]) =>
      void calls.push([name, ...args]);
  const callbacks: TrackerCallbacks = {
    grab: log('grab'),
    orbit: log('orbit'),
    pinch: log('pinch'),
    release: log('release'),
    halt: log('halt'),
    tap: log('tap'),
    twoFingerTap: log('twoFingerTap'),
    dragStart: log('dragStart'),
    dragMove: log('dragMove'),
    dragEnd: log('dragEnd'),
    dragCancel: log('dragCancel'),
  };
  tracker = new GestureTracker(callbacks);
});

const down = (id: number, x: number, y: number, time = 0, primary = false) => tracker.down({ id, x, y, time, primary });
const move = (id: number, x: number, y: number, time = 0) => tracker.move({ id, x, y, time });
const up = (id: number, x: number, y: number, time = 0) => tracker.up({ id, x, y, time });

describe('one finger', () => {
  test('a short touch is a tap, also when the finger rolls a little', () => {
    down(1, 100, 100, 0);
    move(1, 104, 102, 40);
    up(1, 104, 102, 120);
    expect(calls).toEqual([['grab', 0], ['tap', 100, 100], ['release', 120]]);
  });

  test('a long touch is not a tap', () => {
    down(1, 100, 100, 0);
    up(1, 100, 100, 900);
    expect(names()).toEqual(['grab', 'release']);
  });

  test('a movement orbits without a jump at the start, and is not a tap', () => {
    down(1, 100, 100, 0);
    move(1, 110, 100, 10);
    move(1, 130, 105, 20);
    up(1, 130, 105, 30);
    expect(calls).toEqual([['grab', 0], ['orbit', 20, 5, 20], ['release', 30]]);
  });

  test('coming back to the start does not turn a drag into a tap', () => {
    down(1, 100, 100, 0);
    move(1, 150, 100, 50);
    move(1, 100, 100, 100);
    up(1, 100, 100, 150);
    expect(names()).not.toContain('tap');
  });

  test('ignores a hovering pencil or mouse', () => {
    move(1, 10, 10);
    move(1, 200, 10);
    up(1, 200, 10);
    expect(calls).toEqual([]);
  });
});

describe('two fingers', () => {
  test('spreading reports the ratio, moving both reports the midpoint', () => {
    down(1, 100, 100);
    down(2, 200, 100);
    move(1, 90, 100);
    move(1, 50, 100);
    move(2, 250, 100);
    const ratio = calls.filter(([n]) => n === 'pinch').reduce((product, call) => product * call[1]!, 1);
    expect(ratio).toBeCloseTo(200 / 110, 6);
    expect(total('orbit', 1)).toBeCloseTo((-40 + 50) / 2, 6);
  });

  test('a finger added to a drag does not make the picture jump', () => {
    down(1, 100, 100);
    move(1, 120, 100);
    move(1, 140, 100);
    down(2, 600, 500);
    calls.length = 0;
    move(1, 141, 100);
    expect(Math.abs(total('orbit', 1))).toBeLessThanOrEqual(1);
    expect(calls.find(([n]) => n === 'pinch')![1]).toBeCloseTo(1, 1);
  });

  test('after one finger is lifted the other goes on orbiting, but only once it really moves', () => {
    down(1, 100, 100);
    down(2, 200, 100);
    move(2, 300, 100);
    up(2, 300, 100, 50);
    calls.length = 0;
    move(1, 103, 100, 60);
    expect(calls).toEqual([]);
    move(1, 115, 100, 70);
    move(1, 125, 100, 80);
    expect(calls).toEqual([['orbit', 10, 0, 80]]);
    up(1, 125, 100, 90);
    expect(names().at(-1)).toBe('release');
  });

  test('a two-finger tap is neither a tap nor a pinch', () => {
    down(1, 100, 100, 0);
    down(2, 200, 100, 30);
    up(1, 100, 100, 120);
    up(2, 201, 100, 150);
    expect(names()).toEqual(['grab', 'twoFingerTap', 'release']);
  });

  test('a third finger changes nothing, and can take the place of a lifted one', () => {
    down(1, 100, 100);
    down(2, 200, 100);
    down(3, 500, 500);
    move(3, 700, 700);
    expect(names()).toEqual(['grab']);
    up(1, 100, 100);
    move(2, 210, 100);
    expect(Math.abs(total('orbit', 1))).toBeLessThan(20);
    up(2, 210, 100);
    up(3, 700, 700);
    expect(names()).not.toContain('tap');
    expect(names()).not.toContain('twoFingerTap');
  });

  test('fingers in the same spot do not give an endless ratio', () => {
    down(1, 100, 100);
    down(2, 100, 100);
    move(2, 120, 100);
    move(2, 140, 100);
    for (const call of calls.filter(([n]) => n === 'pinch')) expect(call[1]).toBeLessThan(3);
  });
});

describe('interruptions', () => {
  test('a cancelled touch is not a tap and does not coast', () => {
    down(1, 100, 100, 0);
    tracker.cancel(1);
    expect(names()).toEqual(['grab', 'halt']);
    down(1, 100, 100, 100);
    up(1, 100, 100, 150);
    expect(names().slice(2)).toEqual(['grab', 'tap', 'release']);
  });

  test('cancelling one of two fingers leaves the other in control', () => {
    down(1, 100, 100);
    down(2, 200, 100);
    move(2, 260, 100);
    tracker.cancel(2);
    calls.length = 0;
    move(1, 120, 100);
    move(1, 130, 100);
    expect(names()).toEqual(['orbit']);
    up(1, 130, 100);
    expect(names()).toEqual(['orbit', 'release']);
  });

  test('cancelAll clears everything, once', () => {
    down(1, 100, 100);
    down(2, 200, 100);
    tracker.cancelAll();
    tracker.cancelAll();
    move(1, 300, 300);
    up(1, 300, 300);
    expect(names()).toEqual(['grab', 'halt']);
  });

  test('a finger whose end was never reported does not turn the next drag into a pinch', () => {
    down(1, 100, 100, 0, true);
    down(2, 400, 400, 5000, true); // the browser says it is the only one
    move(2, 420, 400, 5010);
    move(2, 440, 400, 5020);
    expect(names()).not.toContain('pinch');
    expect(total('orbit', 1)).toBe(20);
  });
});

describe('a drag routed elsewhere', () => {
  beforeEach(() => (tracker.routed = true));

  test('reports the exact start and does not orbit', () => {
    down(1, 100, 100);
    move(1, 120, 100);
    move(1, 130, 110);
    up(1, 130, 110, 400);
    expect(calls).toEqual([
      ['grab', 0],
      ['dragStart', 100, 100],
      ['dragMove', 120, 100],
      ['dragMove', 130, 110],
      ['dragEnd', 130, 110],
      ['release', 400],
    ]);
  });

  test('taps still work', () => {
    down(1, 100, 100, 0);
    up(1, 100, 100, 100);
    expect(names()).toEqual(['grab', 'tap', 'release']);
  });

  test('a second finger cancels it and zooms instead', () => {
    down(1, 100, 100);
    move(1, 120, 100);
    down(2, 220, 100);
    move(2, 240, 100);
    expect(names()).toEqual(['grab', 'dragStart', 'dragMove', 'dragCancel', 'pinch', 'orbit']);
    up(2, 240, 100);
    calls.length = 0;
    move(1, 200, 100);
    move(1, 260, 100);
    expect(calls).toEqual([]);
  });

  test('is cancelled by the system like everything else', () => {
    down(1, 100, 100);
    move(1, 120, 100);
    tracker.cancel(1);
    expect(names().slice(-2)).toEqual(['dragCancel', 'halt']);
  });

  test('switching the route in the middle of a drag ends it cleanly', () => {
    down(1, 100, 100);
    move(1, 120, 100);
    tracker.routed = false;
    expect(names().at(-1)).toBe('dragCancel');
    calls.length = 0;
    move(1, 140, 100);
    move(1, 160, 100);
    expect(names()).toEqual(['orbit']);
  });
});

describe('wheel', () => {
  test('scrolling up comes closer, down goes away by the same amount', () => {
    expect(wheelRatio(-100, 0, false)).toBeGreaterThan(1.05);
    expect(wheelRatio(-100, 0, false) * wheelRatio(100, 0, false)).toBeCloseTo(1, 10);
  });
  test('counts lines as more than pixels, and a trackpad pinch as stronger than a scroll', () => {
    expect(wheelRatio(-3, 1, false)).toBeGreaterThan(wheelRatio(-3, 0, false));
    expect(wheelRatio(-3, 0, true)).toBeGreaterThan(wheelRatio(-3, 0, false));
  });
  test('one wild event cannot throw the camera to the limit', () => {
    expect(wheelRatio(-100000, 0, false)).toBeLessThan(2);
  });
});
