import { beforeEach, describe, expect, test } from 'vitest';
import type { Pose } from '../src/core/camera';
import { LIMITS, OrbitControl } from '../src/core/orbit';

/** A scene with a field the orbit knows nothing about. */
const scene = (seconds: number): Pose =>
  ({ azimuth: 0.3 + 0.1 * seconds, elevation: 0.2, distance: 14, fieldOfView: 0.8, roll: 0, lookRight: 0, lookUp: 0 }) as Pose;

const run = (orbit: OrbitControl, seconds: number, rate = 60): Pose => {
  for (let i = 0; i < Math.round(seconds * rate); i++) orbit.advance(1 / rate);
  return orbit.pose();
};

/** A finger that moves `dx`, `dy` in `ms` and lets go without resting. */
function flick(orbit: OrbitControl, dx: number, dy: number, ms = 100): number {
  orbit.grab(0);
  const moves = 10;
  for (let i = 1; i <= moves; i++) orbit.drag(dx / moves, dy / moves, (i * ms) / moves);
  orbit.release(ms);
  return ms;
}

let orbit: OrbitControl;
beforeEach(() => (orbit = new OrbitControl(scene)));

describe('drift', () => {
  test('follows the scene until the user moves the camera', () => {
    expect(orbit.pose()).toEqual(scene(0));
    expect(run(orbit, 2).azimuth).toBeCloseTo(0.5, 6);
    expect(orbit.drifting).toBe(true);
  });

  test('stops when the user takes over, without a jump', () => {
    const before = run(orbit, 2);
    orbit.grab(0);
    orbit.drag(0.0001, 0, 10);
    expect(orbit.drifting).toBe(false);
    expect(orbit.pose().azimuth).toBeCloseTo(before.azimuth, 3);
    orbit.halt();
    const held = orbit.pose();
    expect(run(orbit, 5)).toEqual(held);
  });

  test('goes on when a finger only touches the picture', () => {
    orbit.grab(0);
    orbit.release(50);
    expect(run(orbit, 1).azimuth).toBeCloseTo(0.4, 6);
  });

  test('passes fields it does not control through from the scene', () => {
    orbit.grab(0);
    orbit.drag(0.1, 0.1, 10);
    expect(orbit.pose()).toMatchObject({ roll: 0, fieldOfView: 0.8 });
  });
});

describe('dragging', () => {
  test('moves the picture with the finger', () => {
    orbit.grab(0);
    orbit.drag(0.1, 0, 10);
    expect(orbit.pose().azimuth).toBeLessThan(0.3); // camera to the left, hole to the right
    orbit.drag(0, 0.1, 20);
    expect(orbit.pose().elevation).toBeGreaterThan(0.2); // camera up, hole down
  });

  test('pinching out comes closer by the same ratio', () => {
    orbit.grab(0);
    orbit.pinch(2, 10);
    expect(orbit.pose().distance).toBeCloseTo(7, 6);
  });
});

describe('inertia', () => {
  test('carries on after a flick and comes to rest', () => {
    flick(orbit, 0.2, 0);
    const released = orbit.pose().azimuth;
    const after = run(orbit, 0.3).azimuth;
    expect(after).toBeLessThan(released - 0.1);
    const rest = run(orbit, 8).azimuth;
    expect(rest).toBeLessThan(after);
    expect(run(orbit, 1).azimuth).toBe(rest);
  });

  test('ends in the same place at any frame rate', () => {
    const ends = [5, 30, 120].map((rate) => {
      const o = new OrbitControl(scene);
      flick(o, 0.2, 0.05);
      return run(o, 6, rate);
    });
    for (const end of ends) {
      expect(end.azimuth).toBeCloseTo(ends[0]!.azimuth, 3);
      expect(end.elevation).toBeCloseTo(ends[0]!.elevation, 3);
    }
  });

  test('also works when the whole flick falls between two frames', () => {
    orbit.grab(0);
    orbit.drag(0.1, 0, 20);
    orbit.release(25);
    const released = orbit.pose().azimuth;
    expect(run(orbit, 1).azimuth).toBeLessThan(released - 0.1);
  });

  test('does not start when the finger rested before letting go', () => {
    orbit.grab(0);
    orbit.drag(0.2, 0, 50);
    orbit.release(400);
    const held = orbit.pose();
    expect(run(orbit, 1)).toEqual(held);
  });

  test('stops when a finger comes down or the gesture is interrupted', () => {
    flick(orbit, 0.2, 0);
    run(orbit, 0.1);
    orbit.grab(1000);
    const caught = orbit.pose();
    expect(run(orbit, 1)).toEqual(caught);
    orbit.drag(0.1, 0, 1010);
    orbit.halt();
    const halted = orbit.pose();
    expect(run(orbit, 1)).toEqual(halted);
  });

  test('a pinch coasts too', () => {
    orbit.grab(0);
    for (let i = 1; i <= 10; i++) orbit.pinch(1.03, i * 10);
    orbit.release(100);
    const released = orbit.pose().distance;
    expect(run(orbit, 2).distance).toBeLessThan(released * 0.98);
  });

  test('a wheel step glides and covers exactly the requested ratio', () => {
    orbit.glide(2);
    expect(orbit.pose().distance).toBeCloseTo(14, 6);
    run(orbit, 0.1);
    orbit.glide(1.5);
    expect(run(orbit, 6).distance).toBeCloseTo(14 / 3, 2);
  });
});

describe('limits', () => {
  test('the camera never reaches a pole', () => {
    for (const dy of [5, -10]) {
      orbit.grab(0);
      orbit.drag(0, dy, 10);
      orbit.release(20);
      expect(Math.abs(run(orbit, 2).elevation)).toBeLessThan(LIMITS.elevation);
      expect(Math.abs(orbit.pose().elevation)).toBeGreaterThan(LIMITS.elevation - 0.02);
    }
    expect(LIMITS.elevation).toBeLessThan(Math.PI / 2);
  });

  test('distance stays between 2.5 and 60', () => {
    orbit.grab(0);
    orbit.pinch(1000, 10);
    orbit.release(20);
    expect(run(orbit, 2).distance).toBeGreaterThanOrEqual(2.5);
    expect(orbit.pose().distance).toBeLessThan(2.6);
    orbit.grab(0);
    orbit.pinch(1e-6, 10);
    orbit.release(20);
    expect(run(orbit, 2).distance).toBeLessThanOrEqual(60);
    expect(orbit.pose().distance).toBeGreaterThan(58);
  });

  test('slow down near the limit instead of stopping dead', () => {
    orbit.grab(0);
    const steps: number[] = [];
    let last = orbit.pose().distance;
    for (let i = 1; i <= 60; i++) {
      orbit.pinch(1.03, i);
      const now = orbit.pose().distance;
      steps.push(last / now - 1);
      last = now;
    }
    expect(steps[0]).toBeCloseTo(0.03, 6);
    const slowing = steps.filter((s) => s > 0.0005 && s < 0.029);
    expect(slowing.length).toBeGreaterThan(5);
    for (let i = 1; i < steps.length; i++) expect(steps[i]!).toBeLessThanOrEqual(steps[i - 1]! + 1e-9);
  });

  test('pinching far past the limit does not have to be undone first', () => {
    orbit.grab(0);
    orbit.pinch(1000, 10);
    orbit.pinch(0.5, 20);
    expect(orbit.pose().distance).toBeGreaterThan(2.7);
  });
});

describe('reset', () => {
  test('glides back to the scene and drifts again', () => {
    run(orbit, 1);
    orbit.grab(0);
    orbit.drag(0.4, 0.3, 10);
    orbit.pinch(3, 20);
    orbit.halt();
    const away = orbit.pose();
    orbit.reset();
    expect(orbit.pose().azimuth).toBeCloseTo(away.azimuth, 6);
    const between = run(orbit, 0.5);
    expect(between.distance).toBeGreaterThan(away.distance);
    expect(between.distance).toBeLessThan(14);
    const back = run(orbit, 3);
    expect(orbit.drifting).toBe(true);
    expect(back.distance).toBe(14);
    expect(run(orbit, 1).azimuth - back.azimuth).toBeCloseTo(0.1, 6);
  });

  test('takes the short way round after many turns', () => {
    orbit.grab(0);
    for (let i = 1; i <= 50; i++) orbit.drag(0.5, 0, i * 200);
    orbit.halt();
    orbit.reset();
    let last = orbit.pose().azimuth;
    let travelled = 0;
    for (let i = 0; i < 180; i++) {
      const now = orbit.advance(1 / 60).azimuth;
      const step = Math.abs(now - last);
      // The turn counter may wrap once, by a whole number of turns
      travelled += Math.min(step, Math.abs(step - Math.round(step / (2 * Math.PI)) * 2 * Math.PI));
      last = now;
    }
    expect(travelled).toBeLessThan(Math.PI + 0.5);
  });

  test('can be interrupted on the way', () => {
    orbit.grab(0);
    orbit.pinch(3, 10);
    orbit.halt();
    orbit.reset();
    const half = run(orbit, 0.5).distance;
    orbit.grab(1000);
    orbit.drag(0.01, 0, 1010);
    orbit.halt();
    expect(run(orbit, 2).distance).toBeCloseTo(half, 2);
  });
});

test('a tilted camera turns the drag with it, so the picture follows the finger', () => {
  const roll = 0.3;
  const drag = (o: OrbitControl, right: number, down: number) => {
    const before = o.pose();
    o.grab(0);
    o.drag(right, down, 10);
    const after = o.pose();
    return [after.azimuth - before.azimuth, after.elevation - before.elevation] as const;
  };
  const [turn, lift] = drag(new OrbitControl((s) => ({ ...scene(s), roll })), 0.1, 0);
  const [level] = drag(new OrbitControl(scene), 0.1, 0);
  expect(turn).toBeCloseTo(level * Math.cos(roll), 6);
  expect(lift).toBeCloseTo(-level * Math.sin(roll), 6);
});
