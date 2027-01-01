import type { PixelSize } from '../core/canvasSize';
import type { Settings } from '../core/settings';
import type { BenchView } from './plan';

export interface BenchFrame extends PixelSize {
  settings: Readonly<Settings>;
  view: BenchView;
  /** Split the tracing into this many submits, see `splitRows`. */
  tiles: number;
}

export interface FrameResult {
  /** GPU time of the whole frame, the sum over its submits. */
  gpuMs: number;
  slowestSubmitMs: number;
  /** Ray steps that were executed, from `StepCounter`. */
  steps: number;
  estimated: boolean;
}

/** All the benchmark needs from the renderer. */
export interface BenchHost {
  /** Stop the normal frame loop and prepare targets of this size. */
  begin(size: Readonly<PixelSize>): Promise<void>;
  /**
   * Render one frame and resolve once the GPU has finished it. Called again
   * before the previous frame is done, but never with more than two in flight.
   * Reject if the device is lost.
   */
  render(frame: BenchFrame): Promise<FrameResult>;
  /** Go back to normal. Also called after a failure. */
  end(): void;
  describe(): HostInfo;
}

export interface HostInfo {
  device: string;
  build: string;
  timing: { label: string; diagnostics: string };
}

/** What the runner needs from the page. */
export interface Environment {
  now(): number;
  hidden(): boolean;
  /** Returns a function that removes the listener. */
  onHide(listener: () => void): () => void;
  whenVisible(): Promise<void>;
  /** Rate of the display loop while nothing else runs, or null if it is irregular. */
  displayRate(): Promise<number | null>;
  /** Keeps the screen on until the returned function is called. */
  keepAwake(): Promise<() => void>;
}
