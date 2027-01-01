import { beforeEach, describe, expect, test } from 'vitest';
import { orbitCamera, type Pose } from '../src/core/camera';
import { MotionTracker } from '../src/core/motion';
import { poseAt } from '../src/core/scene';
import { DEFAULT_SETTINGS, type Settings } from '../src/core/settings';

const size = { width: 700, height: 480 };
const frame = (change: { pose?: Partial<Pose>; settings?: Partial<Settings>; flowTime?: number; size?: typeof size } = {}) => ({
  camera: orbitCamera({ ...poseAt(0), ...change.pose }, 1.5),
  settings: { ...DEFAULT_SETTINGS, ...change.settings },
  flowTime: change.flowTime ?? 0,
  size: change.size ?? size,
});

describe('MotionTracker', () => {
  let tracker: MotionTracker;
  beforeEach(() => {
    tracker = new MotionTracker();
  });

  test('the first frame has no history', () => {
    expect(tracker.next(frame()).usable).toBe(false);
  });

  test('counts frames in which nothing moves, and starts again when something does', () => {
    tracker.next(frame());
    expect(tracker.next(frame())).toMatchObject({ usable: true, cameraStill: true, flowStep: 0, stillFrames: 1 });
    expect(tracker.next(frame()).stillFrames).toBe(2);
    expect(tracker.next(frame({ flowTime: 0.1 }))).toMatchObject({ usable: true, cameraStill: true, stillFrames: 0 });
    expect(tracker.next(frame({ flowTime: 0.1 })).stillFrames).toBe(1);
  });

  test('gives the simulation time that passed', () => {
    tracker.next(frame({ flowTime: 7 }));
    expect(tracker.next(frame({ flowTime: 7.25 })).flowStep).toBeCloseTo(0.25);
  });

  test('a slow camera keeps the history', () => {
    tracker.next(frame());
    const pose = { azimuth: poseAt(0).azimuth + 0.01 };
    expect(tracker.next(frame({ pose }))).toMatchObject({ usable: true, cameraStill: false, stillFrames: 0 });
  });

  test.each([
    ['around the hole', { azimuth: 2 }],
    ['closer', { distance: 9 }],
    ['to another direction', { lookRight: 0.5 }],
    ['to another lens', { fieldOfView: 1.2 }],
  ])('a jump of the camera %s drops it', (_, pose) => {
    tracker.next(frame());
    expect(tracker.next(frame({ pose })).usable).toBe(false);
    expect(tracker.next(frame({ pose })).usable).toBe(true);
  });

  test('so does a jump in time', () => {
    tracker.next(frame());
    expect(tracker.next(frame({ flowTime: 300 })).usable).toBe(false);
  });

  test('says how far the hole moves across the picture, in pixels', () => {
    tracker.next(frame());
    // The camera circles the hole and keeps it in the same place
    expect(tracker.next(frame({ pose: { azimuth: poseAt(0).azimuth + 0.01 } })).holeShift).toBeCloseTo(0, 6);
    tracker.forget();
    tracker.next(frame());
    const perRadian = size.height / (2 * Math.tan(poseAt(0).fieldOfView / 2));
    const turned = tracker.next(frame({ pose: { lookUp: poseAt(0).lookUp + 0.01 } })).holeShift;
    expect(turned / (0.01 * perRadian)).toBeCloseTo(1, 1);
  });

  test('settings that change the traced picture drop it, the others do not', () => {
    tracker.next(frame());
    expect(tracker.next(frame({ settings: { diskTemperature: 9000 } })).usable).toBe(false);
    const after = { diskTemperature: 9000, bloom: 0.9, exposure: 1, flowSpeed: 0, samplesPerPixel: 4 };
    expect(tracker.next(frame({ settings: after })).usable).toBe(true);
  });

  test('so does a new size', () => {
    tracker.next(frame());
    expect(tracker.next(frame({ size: { width: 480, height: 700 } })).usable).toBe(false);
  });

  test('forget() drops it on request', () => {
    tracker.next(frame());
    tracker.forget();
    expect(tracker.next(frame()).usable).toBe(false);
  });
});
