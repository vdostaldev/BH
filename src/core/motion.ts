import type { Camera } from './camera';
import type { PixelSize } from './canvasSize';
import type { Settings } from './settings';

/** What changed since the previous frame, for the pass that reuses earlier frames. */
export interface Motion {
  /** False if nothing from earlier frames fits this one. */
  usable: boolean;
  cameraStill: boolean;
  /** Pixels by which the middle of the hole moved across the picture. */
  holeShift: number;
  /** Simulation time since the previous frame. */
  flowStep: number;
  /** Frames in a row in which neither the camera nor the gas moved. */
  stillFrames: number;
}

interface Seen {
  camera: Camera;
  settings: Settings;
  flowTime: number;
  size: PixelSize;
}

const LARGEST_TURN = 0.12; // radians
const LARGEST_MOVE = 0.12; // of the distance
const LARGEST_ZOOM = 1.15;
/** In rs/c. Gas at the inner edge turns by about 0.4 radians in this time. */
const LARGEST_FLOW_STEP = 3;

/** These act after the trace, or only on its quality, so earlier frames stay valid. */
const HARMLESS: ReadonlyArray<keyof Settings> = ['bloom', 'exposure', 'flowSpeed', 'samplesPerPixel'];

const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]!));

function jumped(a: Camera, b: Camera): boolean {
  const zoom = a.tanHalf[1] / b.tanHalf[1];
  return (
    Math.max(distance(a.forward, b.forward), distance(a.up, b.up)) > LARGEST_TURN ||
    distance(a.position, b.position) > LARGEST_MOVE * Math.hypot(...b.position) ||
    Math.max(zoom, 1 / zoom) > LARGEST_ZOOM
  );
}

const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, v, i) => sum + v * b[i]!, 0);

/** Where the middle of the hole is in the picture, in pixels from the centre. */
function holeAt({ position, right, up, forward, tanHalf }: Camera, size: PixelSize): [number, number] {
  const depth = dot(position, forward);
  return [
    ((dot(position, right) / depth / tanHalf[0]) * size.width) / 2,
    ((dot(position, up) / depth / tanHalf[1]) * size.height) / 2,
  ];
}

const same = (a: Camera, b: Camera) =>
  (['position', 'right', 'up', 'forward', 'tanHalf'] as const).every((key) => distance(a[key], b[key]) === 0);

export class MotionTracker {
  private last: Seen | null = null;
  private stillFrames = 0;

  next(seen: Seen): Motion {
    const { last } = this;
    this.last = { ...seen, settings: { ...seen.settings }, size: { ...seen.size } };
    const flowStep = last ? seen.flowTime - last.flowTime : 0;
    const usable =
      last !== null &&
      Math.abs(flowStep) <= LARGEST_FLOW_STEP &&
      last.size.width === seen.size.width &&
      last.size.height === seen.size.height &&
      (Object.keys(seen.settings) as Array<keyof Settings>).every(
        (key) => HARMLESS.includes(key) || last.settings[key] === seen.settings[key],
      ) &&
      !jumped(last.camera, seen.camera);
    const cameraStill = usable && same(last.camera, seen.camera);
    this.stillFrames = cameraStill && flowStep === 0 ? this.stillFrames + 1 : 0;
    return {
      usable,
      cameraStill,
      holeShift: usable ? distance(holeAt(seen.camera, seen.size), holeAt(last.camera, seen.size)) : 0,
      flowStep: usable ? flowStep : 0,
      stillFrames: this.stillFrames,
    };
  }

  forget(): void {
    this.last = null;
    this.stillFrames = 0;
  }
}
