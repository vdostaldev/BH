import { beforeEach, describe, expect, test } from 'vitest';
import { orbitCamera, type Pose } from '../src/core/camera';
import { DEFAULT_SETTINGS, type Settings } from '../src/core/settings';
import { Experiments, type ExperimentsFrame } from '../src/experiments';
import { MOST_CLOUDS } from '../src/physics/cloud';
import { movingShadowAngle } from '../src/physics/fall';
import { summarise } from '../src/physics/photons';

const WIDTH = 800;
const HEIGHT = 600;
const orbit: Pose = {
  azimuth: 0.35,
  elevation: 0.36,
  distance: 20,
  fieldOfView: 0.73,
  lookRight: 0,
  lookUp: 0,
  roll: 0,
};

let experiments: Experiments;
let settings: Settings;
let frame: ExperimentsFrame;
const step = (seconds: number, pose = orbit) =>
  (frame = experiments.step({ seconds, orbit: pose, width: WIDTH, height: HEIGHT, settings }));
const run = (seconds: number) => {
  for (let t = 0; t < seconds - 1e-9; t += 0.1) step(0.1);
  return frame;
};

beforeEach(() => {
  experiments = new Experiments();
  settings = { ...DEFAULT_SETTINGS };
  step(0);
});

test('without an experiment the camera and the gas are left alone', () => {
  step(0.5);
  expect(frame.pose).toEqual(orbit);
  expect(frame.gasTime).toBe(0.5 * settings.flowSpeed);
  expect(frame.brightness).toBe(1);
  expect(frame.motion.infall).toBe(0);
  expect(frame.clouds).toHaveLength(0);
  expect(frame.fan).toBeNull();
  expect(experiments.status()).toBeNull();
});

describe('gas cloud', () => {
  test('a tap on the disk drops one there, a tap on the hole does not', () => {
    expect(experiments.onTap(WIDTH / 2, HEIGHT / 2)).toBe(false);
    expect(experiments.onTap(WIDTH * 0.25, HEIGHT * 0.5)).toBe(true);
    step(0);
    expect(frame.clouds).toHaveLength(1);
    // Left of the hole, seen from azimuth 0.35
    const { parcels } = frame.clouds[0]!;
    const camera = orbitCamera(orbit, WIDTH / HEIGHT);
    const [x, z] = [parcels[0]! * Math.sin(parcels[2]!), parcels[0]! * Math.cos(parcels[2]!)];
    expect(x * camera.right[0] + z * camera.right[2]).toBeLessThan(-3);
  });

  test('a new one replaces the oldest when there are too many', () => {
    experiments.onTap(WIDTH * 0.25, HEIGHT * 0.5);
    step(0);
    const first = frame.clouds[0]!;
    for (let i = 0; i < MOST_CLOUDS - 1; i++) experiments.onTap(WIDTH * 0.75, HEIGHT * 0.5);
    expect(step(0).clouds[0]).toBe(first);
    experiments.onTap(WIDTH * 0.75, HEIGHT * 0.5);
    expect(step(0).clouds).toHaveLength(MOST_CLOUDS);
    expect(frame.clouds).not.toContain(first);
  });

  test('moves with the gas, stands still with it, and is forgotten when it is gone', () => {
    experiments.onTap(WIDTH * 0.25, HEIGHT * 0.5);
    settings.flowSpeed = 0;
    run(5);
    expect(frame.clouds[0]!.age).toBe(0);
    settings.flowSpeed = 4;
    run(5);
    expect(frame.clouds[0]!.age).toBeCloseTo(20, 6);
    run(70);
    expect(frame.clouds).toHaveLength(0);
  });
});

describe('photon mode', () => {
  const left = { x: WIDTH * 0.2, y: HEIGHT / 2 };
  const right = { x: WIDTH * 0.35, y: HEIGHT / 2 };

  test('only takes drags when it is on', () => {
    expect(experiments.onDrag(left, right, 'end')).toBe(false);
    experiments.photonMode = true;
    expect(experiments.onDrag(left, right, 'end')).toBe(true);
  });

  test('shows the aim while dragging and fires at the end, from under the finger', () => {
    experiments.photonMode = true;
    experiments.onDrag(left, right, 'move');
    expect(step(0).fan!.photons).toHaveLength(1);
    experiments.onDrag(left, right, 'end');
    step(0);
    expect(frame.fan!.photons.length).toBeGreaterThanOrEqual(15);
    expect(frame.fan!.time).toBe(0);

    // Straight projection of the first point and of a point on the middle ray
    const camera = orbitCamera(orbit, WIDTH / HEIGHT);
    const project = (p: ArrayLike<number>, at: number) => {
      const d = [0, 1, 2].map((i) => p[at + i]! - camera.position[i]!);
      const along = (axis: number[]) => d.reduce((sum, v, i) => sum + v * axis[i]!, 0);
      const depth = along(camera.forward);
      return [
        ((along(camera.right) / depth / camera.tanHalf[0] + 1) / 2) * WIDTH,
        ((1 - along(camera.up) / depth / camera.tanHalf[1]) / 2) * HEIGHT,
      ];
    };
    const middle = frame.fan!.photons[(frame.fan!.photons.length - 1) / 2]!;
    const [x, y] = project(middle.path, 0);
    expect(x).toBeCloseTo(left.x, 1);
    expect(y).toBeCloseTo(left.y, 1);
    const [nextX, nextY] = project(middle.path, 40);
    expect(nextX).toBeGreaterThan(left.x + 5);
    expect(nextY).toBeCloseTo(left.y, 1);
  });

  test('aimed at the hole, some fall in and some go round', () => {
    experiments.photonMode = true;
    experiments.onDrag(left, right, 'end');
    const { captured, escaped, largestBending } = summarise(step(0).fan!.photons);
    expect(captured).toBeGreaterThan(5);
    expect(escaped).toBeGreaterThan(5);
    expect(largestBending).toBeGreaterThan(2 * Math.PI);
  });

  test('counts the rays as they arrive, then the fan fades away', () => {
    experiments.photonMode = true;
    experiments.onDrag(left, right, 'end');
    step(0);
    expect(experiments.status()).toEqual(['25 rays on their way']);
    run(14);
    const { captured, escaped } = summarise(frame.fan!.photons);
    expect(experiments.status()![0]).toMatch(
      new RegExp(`^${captured} fell in, ${escaped} escaped, largest bending 4\\d\\d°$`),
    );
    expect(frame.fan!.opacity).toBe(1);
    let seconds = 14;
    while (frame.fan && seconds < 40) {
      step(0.1);
      seconds += 0.1;
    }
    expect(seconds).toBeLessThan(25);
    expect(experiments.status()).toBeNull();
  });

  test('also shows light when the gas stands still', () => {
    settings.flowSpeed = 0;
    experiments.photonMode = true;
    experiments.onDrag(left, right, 'end');
    expect(run(1).fan!.time).toBeGreaterThan(1);
  });

  test('a cancelled or tiny drag fires nothing', () => {
    experiments.photonMode = true;
    experiments.onDrag(left, right, 'move');
    experiments.onDrag(left, right, 'cancel');
    expect(step(0).fan).toBeNull();
    experiments.onDrag(left, { x: left.x + 3, y: left.y }, 'end');
    expect(step(0).fan).toBeNull();
  });

  test('says why nothing starts inside the horizon', () => {
    experiments.photonMode = true;
    experiments.onDrag({ x: WIDTH / 2, y: HEIGHT / 2 }, right, 'end');
    expect(step(0).fan).toBeNull();
    expect(experiments.status()).toEqual(['No light gets out of there. Start the drag outside the hole.']);
    experiments.photonMode = false;
    expect(experiments.status()).toBeNull();
  });
});

describe('free fall', () => {
  /** Angle between the middle of the picture and the hole. */
  const offCentre = ({ pose }: ExperimentsFrame) => {
    const camera = orbitCamera(pose, WIDTH / HEIGHT);
    const inwards = camera.position.map((v) => -v / pose.distance);
    return Math.acos(camera.forward.reduce((sum, v, i) => sum + v * inwards[i]!, 0));
  };

  test('starts where the camera is, without a jump', () => {
    for (const distance of [20, 6, 2.5]) {
      const pose = { ...orbit, distance, lookRight: -0.1 };
      experiments.resetView();
      step(0, pose);
      experiments.startFall();
      expect(experiments.falling).toBe(true);
      expect(step(0, pose).pose).toEqual(pose);
      let last = frame;
      for (let i = 0; i < 300; i++) {
        step(1 / 60, pose);
        expect(frame.pose.distance).toBeLessThanOrEqual(last.pose.distance);
        expect(Math.abs(offCentre(frame) - offCentre(last))).toBeLessThan(0.02);
        expect(Math.abs(frame.pose.fieldOfView - last.pose.fieldOfView)).toBeLessThan(0.02);
        last = frame;
      }
    }
  });

  test('keeps the edge of the shadow in the picture all the way in', () => {
    experiments.startFall();
    while (frame.pose.distance > 0.051) {
      step(0.05);
      const edge = movingShadowAngle(frame.pose.distance, frame.motion);
      const half = frame.pose.fieldOfView / 2;
      expect(Math.abs(edge - offCentre(frame))).toBeLessThan(half);
    }
  });

  test('gets dark, stays there, and comes back with a reset', () => {
    experiments.startFall();
    run(40);
    expect(frame.brightness).toBe(0);
    expect(frame.pose.distance).toBe(0.05);
    const moved = { ...orbit, azimuth: 1 };
    step(0.1, moved);
    expect(frame.pose.azimuth).toBe(orbit.azimuth);
    experiments.resetView();
    expect(experiments.falling).toBe(false);
    expect(step(0.1, moved).pose).toEqual(moved);
    expect(frame.brightness).toBe(1);
  });

  test('the gas keeps the time of the falling camera', () => {
    experiments.startFall();
    let gas = 0;
    let fell = 0;
    while (frame.pose.distance > 1) {
      step(0.02);
      gas += frame.gasTime;
      if (frame.pose.distance < 10) fell += frame.gasTime;
    }
    // From r = 10 to 1: 2/3 (10^1.5 - 1)
    expect(fell / ((2 / 3) * (10 ** 1.5 - 1))).toBeCloseTo(1, 1);
    expect(gas).toBeGreaterThan(fell);
  });

  test('reports radius, time left and speed, and what is different inside', () => {
    experiments.startFall();
    while (frame.pose.distance > 4) step(0.01);
    expect(experiments.status()).toEqual(['r      3.99 rs', 'left   5.31 rs/c', 'speed  0.501 c']);
    while (frame.pose.distance > 0.5) step(0.01);
    expect(experiments.status()).toEqual([
      'r      0.50 rs, inside the horizon',
      'left   0.23 rs/c',
      'speed  1.416 c, nothing can hover here',
    ]);
  });

  test('a drag turns the view while falling, also in photon mode', () => {
    experiments.photonMode = true;
    experiments.startFall();
    run(2);
    const before = frame.pose;
    expect(experiments.onDrag({ x: 400, y: 300 }, { x: 500, y: 300 }, 'move')).toBe(true);
    step(0);
    // The picture follows the finger to the right, so the view turns left
    expect(frame.pose.lookRight).toBeLessThan(before.lookRight - 0.05);
    experiments.onDrag({ x: 400, y: 300 }, { x: 500, y: 300 }, 'end');
    const after = step(0).pose.lookRight;
    experiments.onDrag({ x: 100, y: 300 }, { x: 100, y: 300 }, 'start');
    expect(step(0).pose.lookRight).toBe(after);
    expect(frame.fan).toBeNull();
  });
});
