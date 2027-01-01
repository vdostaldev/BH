import type { Pose } from '../core/camera';
import type { PixelSize } from '../core/canvasSize';
import type { Settings } from '../core/settings';

/** Raise this whenever the work changes. Runs of different versions cannot be compared. */
export const BENCH_VERSION = 1;

export const RESOLUTION: Readonly<PixelSize> = { width: 1920, height: 1080 };
/** Simulated seconds from one frame to the next, however long it really takes. */
export const TIMESTEP = 1 / 60;
/** The camera path repeats after this many frames, so every device renders the same pictures. */
export const LOOP_FRAMES = 240;
/** Frame time at 60 fps. */
export const FRAME_LIMIT_MS = 1000 / 60;

export type BenchKind = 'quick' | 'heat';

export interface Stage {
  settings: Readonly<Settings>;
  /** Rendered but not counted, so the GPU clock and the number of tiles can settle. */
  warmUpMs: number;
  measureMs: number;
}

export interface BenchPlan {
  kind: BenchKind;
  stages: readonly Stage[];
  /** The run ends after the first stage whose mean GPU time per frame is above this. */
  stopAboveMs: number | null;
}

const STAGES = 10;
const LARGEST_STEP = 0.3;
const GROWTH = 1.45;
/** Product of step size and step limit, large enough for every ray to end. */
const STEP_BUDGET = 45;
const HEAT_STAGE = 9;

/**
 * Written out instead of taken from the defaults, so that changing a default
 * does not silently change the benchmark. Steps per ray are the only load that
 * is raised, because the score counts steps.
 */
function settingsFor(stage: number): Settings {
  const stepSize = LARGEST_STEP / GROWTH ** (stage - 1);
  return {
    renderScale: 1,
    maxSteps: Math.round(STEP_BUDGET / stepSize),
    stepSize,
    samplesPerPixel: 1,
    diskSamples: 16,
    turbulenceDetail: 3,
    bloom: 0.35,
    spin: 0,
    diskTemperature: 7200,
    diskThickness: 0.012,
    diskDensity: 2.2,
    diskOuterRadius: 12,
    flowSpeed: 4,
    exposure: 0,
    beaming: true,
  };
}

export function quickPlan(): BenchPlan {
  return {
    kind: 'quick',
    stages: Array.from({ length: STAGES }, (_, i) => ({
      settings: settingsFor(i + 1),
      warmUpMs: 1000,
      measureMs: 5000,
    })),
    stopAboveMs: FRAME_LIMIT_MS,
  };
}

export function heatPlan(): BenchPlan {
  return {
    kind: 'heat',
    stages: [{ settings: settingsFor(HEAT_STAGE), warmUpMs: 2000, measureMs: 600_000 }],
    stopAboveMs: null,
  };
}

/** What a frame shows. Depends on the frame number and nothing else. */
export interface BenchView {
  pose: Pose;
  /** Simulated time, for the gas flow. */
  seconds: number;
  seed: number;
}

const FLOW_START = 30;

export function benchView(frame: number): BenchView {
  const index = frame % LOOP_FRAMES;
  const phase = (2 * Math.PI * index) / LOOP_FRAMES;
  return {
    pose: {
      azimuth: 0.35 + 0.4 * Math.sin(phase),
      elevation: 0.16 + 0.07 * Math.sin(2 * phase),
      distance: 14,
      fieldOfView: (48 * Math.PI) / 180,
      lookRight: 0,
      lookUp: 0,
      roll: 0,
    },
    seconds: FLOW_START + index * TIMESTEP,
    seed: index,
  };
}
