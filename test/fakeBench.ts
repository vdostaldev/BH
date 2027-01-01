// A renderer and a page with a virtual clock, for testing the benchmark runner.
import type { BenchFrame, BenchHost, Environment, FrameResult } from '../src/bench/host';

export interface FakeOptions {
  /** Steps per second the GPU manages at a given time in ms. */
  speed?: (now: number) => number;
  displayHz?: number | null;
  /** Extra time per submit in ms. */
  submitMs?: number;
  /** Lets the page do other things between frames. Only needed in a browser. */
  wait?: () => Promise<unknown>;
}

const STEPS_PER_PIXEL_AND_SIZE = 5.6; // steps per ray times step size, as in the real scene

export class FakeBench implements BenchHost, Environment {
  time = 0;
  frames: BenchFrame[] = [];
  submits: number[] = [];
  mostInFlight = 0;
  began = 0;
  ended = 0;
  awake = false;
  failAt = Infinity;
  isHidden = false;
  private inFlight = 0;
  private gpuFree = 0;
  private queue: Promise<void> = Promise.resolve();
  private events: Array<{ at: number; run: () => void }> = [];
  private readonly hideListeners = new Set<() => void>();
  private readonly showListeners = new Set<() => void>();

  constructor(private readonly options: FakeOptions = {}) {}

  /** Runs something at a point of virtual time. */
  schedule(at: number, run: () => void): void {
    this.events.push({ at, run });
    this.events.sort((a, b) => a.at - b.at);
  }

  hide(): void {
    this.isHidden = true;
    for (const f of this.hideListeners) f();
  }

  show(): void {
    this.isHidden = false;
    for (const f of this.showListeners) f();
    this.showListeners.clear();
  }

  // BenchHost

  async begin(): Promise<void> {
    this.began++;
  }

  end(): void {
    this.ended++;
  }

  describe() {
    return { device: 'fake', build: 'test', timing: { label: 'timestamp-query', diagnostics: 'none' } };
  }

  render(frame: BenchFrame): Promise<FrameResult> {
    if (this.time >= this.failAt) return Promise.reject(new Error('The GPU device was lost'));
    this.frames.push(frame);
    this.mostInFlight = Math.max(this.mostInFlight, ++this.inFlight);
    const steps = (frame.width * frame.height * STEPS_PER_PIXEL_AND_SIZE) / frame.settings.stepSize;
    const speed = this.options.speed?.(this.time) ?? 2e10;
    const gpuMs = (1000 * steps) / speed + frame.tiles * (this.options.submitMs ?? 0.02);
    // The tile with the hole takes longer than the others
    const slowestSubmitMs = frame.tiles === 1 ? gpuMs : (1.4 * gpuMs) / frame.tiles;
    this.submits.push(slowestSubmitMs);
    const end = Math.max(this.time, this.gpuFree) + gpuMs;
    this.gpuFree = end;
    const done = this.queue.then(async () => {
      for (let i = 0; i < 12; i++) await null;
      await this.options.wait?.();
      this.advance(end);
      this.inFlight--;
    });
    this.queue = done;
    return done.then(() => ({ gpuMs, slowestSubmitMs, steps, estimated: false }));
  }

  // Environment

  now(): number {
    return this.time;
  }

  hidden(): boolean {
    return this.isHidden;
  }

  onHide(listener: () => void): () => void {
    this.hideListeners.add(listener);
    return () => this.hideListeners.delete(listener);
  }

  whenVisible(): Promise<void> {
    return new Promise((done) => {
      this.showListeners.add(done);
      // Nothing is rendered while hidden, so time has to move on by itself
      queueMicrotask(() => this.events[0] && this.advance(this.events[0].at));
    });
  }

  async displayRate(): Promise<number | null> {
    return this.options.displayHz === undefined ? 120 : this.options.displayHz;
  }

  async keepAwake(): Promise<() => void> {
    this.awake = true;
    return () => (this.awake = false);
  }

  private advance(to: number): void {
    while (this.events[0] && this.events[0].at <= to) {
      const { at, run } = this.events.shift()!;
      this.time = Math.max(this.time, at);
      run();
    }
    this.time = Math.max(this.time, to);
  }
}
