import type { PixelSize } from '../core/canvasSize';
import type { BenchKind } from './plan';
import type { Point, Summary } from './stats';

export interface Pause {
  /** Measured seconds when it began. */
  at: number;
  /** Seconds. */
  length: number;
}

export interface StageResult {
  stepSize: number;
  tiles: number;
  summary: Summary;
}

/** A finished test, as it is stored and exported. */
export interface BenchRun {
  id: string;
  kind: BenchKind;
  benchVersion: number;
  startedAt: string;
  resolution: PixelSize;
  device: string;
  build: string;
  timing: { estimated: boolean; label: string; diagnostics: string };
  ended: 'finished' | 'stopped' | 'failed';
  /** Why it failed. */
  reason: string | null;
  /** Rate of the display loop, measured before the test. Frames in the test do not wait for it. */
  displayHz: number | null;
  /** The display rate if it held the frame rate back after all. */
  cappedAtHz: number | null;
  /** Quick run: the last stage, which is the heaviest. Heat run: all of it. */
  summary: Summary;
  /** Quick run: whether a stage went above 16.7 ms. */
  limitReached: boolean;
  stages: StageResult[];
  points: Point[];
  /** Heat run: last minute over first minute. */
  throttling: number | null;
  pauses: Pause[];
  /** A pause let the device cool down in a heat run, so its throttling is not comparable. */
  interrupted: boolean;
}
