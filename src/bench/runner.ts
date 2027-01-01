import type { BenchHost, Environment, FrameResult } from './host';
import {
  BENCH_VERSION,
  RESOLUTION,
  benchView,
  heatPlan,
  quickPlan,
  type BenchKind,
  type BenchPlan,
  type Stage,
} from './plan';
import type { BenchRun, Pause, StageResult } from './run';
import { Timeline, cappedAt, summarise, throttling, type FrameRecord, type Point, type Summary } from './stats';
import { MAX_TILES, nextTiles } from './tiles';

// Two, so the GPU always has the next frame waiting. With one it would idle and
// clock down during every callback.
const FRAMES_IN_FLIGHT = 2;
const WARM_UP_FRAMES = 3;
const PROGRESS_MS = 250;
const LIVE_MS = 1000;
const POINT_MS: Record<BenchKind, number> = { quick: 1000, heat: 2000 };
/** Less than this of a heat run is not worth keeping. */
const SHORTEST_HEAT_MS = 10_000;
const LONGEST_FRAME_MS = 30_000;
const NEXT_STAGE_LOAD = 1.5;

export interface Progress {
  kind: BenchKind;
  phase: 'preparing' | 'warming up' | 'measuring' | 'paused' | 'stopping';
  /** Counted from 1. */
  stage: number;
  stages: number;
  seconds: number;
  totalSeconds: number;
  /** Over the last second. */
  live: Summary | null;
  points: readonly Point[];
}

/** Runs the benchmark. Frames are rendered back to back, not in step with the display. */
export class BenchRunner {
  private session: Session | null = null;

  constructor(
    private readonly host: BenchHost,
    private readonly page: Environment,
    private readonly onProgress: (progress: Progress) => void = () => {},
  ) {}

  get running(): BenchKind | null {
    return this.session?.plan.kind ?? null;
  }

  /** Takes effect after the frames that are already on the GPU. */
  stop(): void {
    this.session?.stop();
  }

  /**
   * Null if it was stopped before there was a result. Throws if it failed before
   * there was one. Otherwise `ended` in the result says how it went.
   */
  async run(kind: BenchKind): Promise<BenchRun | null> {
    if (this.session) throw new Error('A test is already running.');
    this.session = new Session(this.host, this.page, kind === 'quick' ? quickPlan() : heatPlan(), this.onProgress);
    try {
      return await this.session.run();
    } finally {
      this.session = null;
    }
  }
}

interface Finished extends FrameResult {
  finished: number;
  epoch: number;
  measured: boolean;
}

/** One test from start to end. */
class Session {
  private stopping = false;
  private signalStop: () => void = () => {};
  private readonly stopped = new Promise<void>((resolve) => (this.signalStop = resolve));
  /** Goes up whenever the page is hidden. Frames from before then are not counted. */
  private epoch = 0;
  private hiddenAt = 0;
  private tiles = MAX_TILES;
  private slowestSubmitMs = 0;
  private readonly stages: StageResult[] = [];
  private readonly pauses: Pause[] = [];
  /** Frames of finished stages, and of the one being measured. */
  private kept: FrameRecord[] = [];
  private current: FrameRecord[] = [];
  private timeline: Timeline;
  private lastReport = -Infinity;
  private plannedMs = 0;
  private stageMs = 0;

  constructor(
    private readonly host: BenchHost,
    private readonly page: Environment,
    readonly plan: BenchPlan,
    private readonly onProgress: (progress: Progress) => void,
  ) {
    this.timeline = new Timeline(POINT_MS[plan.kind]);
  }

  stop(): void {
    this.stopping = true;
    this.signalStop();
  }

  async run(): Promise<BenchRun | null> {
    const startedAt = new Date().toISOString();
    this.hiddenAt = this.page.now();
    const removeListener = this.page.onHide(() => {
      this.epoch++;
      this.hiddenAt = this.page.now();
    });
    let letSleep = () => {};
    try {
      this.report('preparing');
      await this.host.begin(RESOLUTION);
      letSleep = await this.page.keepAwake();
      const displayHz = await this.page.displayRate();
      let failure: unknown = null;
      let limitReached = false;
      try {
        limitReached = await this.runStages();
      } catch (error) {
        failure = error ?? new Error('unknown');
      }
      const run = this.result(startedAt, displayHz, limitReached, failure);
      if (!run && failure) throw failure;
      return run;
    } finally {
      removeListener();
      letSleep();
      this.host.end();
    }
  }

  /** True if a stage went above the limit of the plan. */
  private async runStages(): Promise<boolean> {
    const { stages, stopAboveMs } = this.plan;
    for (const stage of stages) {
      await this.measure(stage);
      if (this.stopping) return false;
      const summary = summarise(this.current)!;
      this.stages.push({ stepSize: stage.settings.stepSize, tiles: this.tiles, summary });
      this.kept = this.kept.concat(this.current);
      this.current = [];
      this.plannedMs += stage.warmUpMs + stage.measureMs;
      this.stageMs = 0;
      if (stopAboveMs !== null && summary.gpuMs > stopAboveMs) return true;
      this.tiles = nextTiles(this.tiles, this.slowestSubmitMs * NEXT_STAGE_LOAD, true);
    }
    return false;
  }

  /** Fills `current` with the frames of one stage. */
  private async measure(stage: Stage): Promise<void> {
    const pending: Array<Promise<Finished | { error: unknown }>> = [];
    let index = 0;
    let warmUpFrames = 0;
    let warmUpFrom = this.page.now();
    let measuring = false;
    let previous: number | null = null;
    let epoch = this.epoch;
    const measuredMs = () => (this.current.at(-1)?.at ?? this.keptMs) - this.keptMs;

    try {
      while (!this.stopping && measuredMs() < stage.measureMs) {
        if (this.page.hidden() || this.epoch !== epoch) {
          await Promise.all(pending.splice(0));
          await this.waitUntilVisible();
          epoch = this.epoch;
          // The heat run goes on, a stage of the quick run starts again
          if (this.plan.kind === 'quick') this.discardStage();
          measuring = false;
          previous = null;
          warmUpFrames = 0;
          warmUpFrom = this.page.now();
          continue;
        }
        if (!measuring && warmUpFrames >= WARM_UP_FRAMES && this.page.now() - warmUpFrom >= stage.warmUpMs) {
          measuring = true;
          index = 0;
        }
        while (pending.length < FRAMES_IN_FLIGHT) pending.push(this.launch(stage, index++, measuring));
        const frame = await this.withDeadline(pending.shift()!);
        if ('error' in frame) throw frame.error;

        this.slowestSubmitMs = frame.slowestSubmitMs;
        this.tiles = nextTiles(this.tiles, frame.slowestSubmitMs, frame.measured);
        if (frame.epoch !== this.epoch) continue;
        if (frame.measured && previous !== null) this.record(frame, frame.finished - previous);
        else warmUpFrames++;
        previous = frame.finished;
        this.stageMs =
          measuredMs() > 0
            ? stage.warmUpMs + measuredMs()
            : Math.min(stage.warmUpMs, this.page.now() - warmUpFrom);
        this.reportNow(measuring ? 'measuring' : 'warming up');
      }
    } finally {
      await Promise.all(pending);
    }
  }

  private get keptMs(): number {
    return this.kept.at(-1)?.at ?? 0;
  }

  private async launch(stage: Stage, index: number, measured: boolean): Promise<Finished | { error: unknown }> {
    const epoch = this.epoch;
    try {
      const result = await this.host.render({
        ...RESOLUTION,
        settings: stage.settings,
        view: benchView(index),
        tiles: this.tiles,
      });
      return { ...result, finished: this.page.now(), epoch, measured };
    } catch (error) {
      return { error };
    }
  }

  /** A GPU that hangs must not leave the test running for ever. */
  private async withDeadline<T>(frame: Promise<T>): Promise<T> {
    for (;;) {
      const epoch = this.epoch;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<'late'>((resolve) => (timer = setTimeout(resolve, LONGEST_FRAME_MS, 'late')));
      const first = await Promise.race([frame, late]);
      clearTimeout(timer);
      if (first !== 'late') return first as T;
      // A hidden page is suspended, so being late means nothing then
      if (epoch === this.epoch && !this.page.hidden())
        throw new Error(`The GPU did not finish a frame within ${LONGEST_FRAME_MS / 1000} seconds.`);
    }
  }

  private async waitUntilVisible(): Promise<void> {
    const at = (this.current.at(-1)?.at ?? this.keptMs) / 1000;
    this.report('paused');
    if (this.page.hidden()) await Promise.race([this.page.whenVisible(), this.stopped]);
    this.pauses.push({ at, length: (this.page.now() - this.hiddenAt) / 1000 });
  }

  private discardStage(): void {
    this.current = [];
    this.timeline = new Timeline(POINT_MS[this.plan.kind]);
    for (const frame of this.kept) this.timeline.add(frame);
  }

  private record(frame: Finished, interval: number): void {
    const { gpuMs, steps, estimated } = frame;
    const at = (this.current.at(-1)?.at ?? this.keptMs) + interval;
    const record = { at, interval, gpuMs, steps, estimated };
    this.current.push(record);
    this.timeline.add(record);
  }

  private reportNow(phase: Progress['phase']): void {
    if (this.page.now() - this.lastReport >= PROGRESS_MS) this.report(this.stopping ? 'stopping' : phase);
  }

  private report(phase: Progress['phase']): void {
    this.lastReport = this.page.now();
    const frames = this.current.length > 0 ? this.current : this.kept;
    const end = frames.at(-1)?.at ?? 0;
    let first = frames.length;
    while (first > 0 && frames[first - 1]!.at > end - LIVE_MS) first--;
    this.onProgress({
      kind: this.plan.kind,
      phase,
      stage: Math.min(this.stages.length + 1, this.plan.stages.length),
      stages: this.plan.stages.length,
      seconds: (this.plannedMs + this.stageMs) / 1000,
      totalSeconds: this.plan.stages.reduce((sum, s) => sum + s.warmUpMs + s.measureMs, 0) / 1000,
      live: summarise(frames.slice(first)),
      points: this.timeline.points(),
    });
  }

  private result(startedAt: string, displayHz: number | null, limitReached: boolean, failure: unknown): BenchRun | null {
    const { kind } = this.plan;
    // Half a stage says nothing about the stage, but half a heat run is a shorter heat run
    const measuredMs = this.current.at(-1)?.at ?? 0;
    if (kind === 'heat' && measuredMs >= SHORTEST_HEAT_MS) {
      const stepSize = this.plan.stages[0]!.settings.stepSize;
      this.stages.push({ stepSize, tiles: this.tiles, summary: summarise(this.current)! });
      this.kept = this.current;
    } else this.discardStage();
    const summary = this.stages.at(-1)?.summary;
    if (!summary) return null;
    const { device, build, timing } = this.host.describe();
    return {
      id: `${startedAt} ${kind}`,
      kind,
      benchVersion: BENCH_VERSION,
      startedAt,
      resolution: { ...RESOLUTION },
      device,
      build,
      timing: { ...timing, estimated: summary.estimated },
      ended: failure ? 'failed' : this.stopping ? 'stopped' : 'finished',
      reason: failure ? (failure instanceof Error ? failure.message : String(failure)) : null,
      displayHz,
      cappedAtHz: cappedAt(summary, displayHz),
      summary,
      limitReached,
      stages: this.stages,
      points: [...this.timeline.points()],
      throttling: kind === 'heat' ? throttling(this.kept) : null,
      pauses: this.pauses,
      interrupted: kind === 'heat' && this.pauses.length > 0,
    };
  }
}
