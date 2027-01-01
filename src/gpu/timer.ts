import { CalibrationLoad } from './calibrationLoad';
import {
  contradiction,
  estimateGpuMs,
  judge,
  median,
  passDurations,
  type Durations,
  type PassStamps,
  type Ratios,
  type Sample,
  type Source,
  type Verdict,
} from './timestamps';

const SAMPLES = 30;

// One query set for the whole life of the timer. Every submit in flight has its
// own part of it, otherwise the next frame can overwrite the times of this one.
// 16 passes of 2 timestamps of 8 bytes fill the 256 bytes that resolving needs
// as alignment.
const SLOTS = 64;
const PASSES = 16;
const QUERIES = PASSES * 2;
const SLOT_BYTES = QUERIES * 8;

const SHORT_LOAD_MS = 16;
const LONG_LOAD_FACTOR = 4;
const REPEATS = 4;
const LONGEST_CALIBRATION_MS = 3000;

export interface Reading {
  ms: number;
  estimated: boolean;
}

interface Slot {
  first: number;
  buffer: GPUBuffer | null;
  busy: boolean;
}

const show = (ms: number | null) => (ms === null ? 'missing' : ms.toPrecision(3));

/**
 * GPU time per frame, which can be one submit or several. Timestamps are used only after `calibrate` found that
 * they agree with the clock, and only as long as real frames do not contradict
 * them. Otherwise it is the time the queue needs to report completion, which
 * also contains callback delay and must be labelled as estimated.
 */
export class GpuTimer {
  private readonly querySet: GPUQuerySet | null = null;
  private readonly resolveBuffer: GPUBuffer | null = null;
  private readonly slots: Slot[] = [];
  private current: Slot | null = null;
  private kinds: PassStamps['kind'][] = [];
  private previousDone = 0;
  private verdict: Verdict = { source: null, scale: 1, ratios: { span: null, compute: null } };
  /** Time between the end of the work and the callback, measured with an empty load. */
  private callbackMs = 0;
  private calibration = 'not calibrated';
  private demotion = '';
  private samples: number[] = [];
  private recent: Sample[] = [];

  constructor(
    private readonly device: GPUDevice,
    hasTimestamps: boolean,
  ) {
    if (!hasTimestamps) {
      this.calibration = 'the browser offers no timestamp-query';
      return;
    }
    this.querySet = device.createQuerySet({ type: 'timestamp', count: SLOTS * QUERIES });
    this.resolveBuffer = device.createBuffer({
      size: SLOTS * SLOT_BYTES,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    for (let i = 0; i < SLOTS; i++) this.slots.push({ first: i * QUERIES, buffer: null, busy: false });
  }

  get estimated(): boolean {
    return this.verdict.source === null;
  }

  /** How GPU times are obtained, to be shown next to them. */
  get label(): string {
    const { source, scale } = this.verdict;
    if (source === null) return 'estimated';
    return [
      'timestamp-query',
      ...(source === 'compute' ? ['compute passes only'] : []),
      ...(scale === 1 ? [] : ['ticks converted']),
    ].join(', ');
  }

  /** Everything needed to find out from afar what the timestamps of a device mean. */
  get diagnostics(): string {
    const parts = [this.label, this.calibration, this.demotion];
    if (this.recent.length > 0) {
      const mean = (pick: (s: Sample) => number | null) => {
        const values = this.recent.map(pick).filter((v) => v !== null);
        return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
      };
      parts.push(
        `last ${this.recent.length} frames: raw passes ${show(mean((s) => s.span))}, ` +
          `compute ${show(mean((s) => s.compute))}, render ${show(mean((s) => s.render))}, ` +
          `clock ${show(mean((s) => s.wall))} ms`,
      );
    }
    return parts.filter(Boolean).join('; ');
  }

  /**
   * Measures loads of about 16 and 64 ms both ways. Needs an otherwise idle
   * queue, takes about half a second and never throws.
   */
  async calibrate(): Promise<void> {
    if (!this.querySet) return;
    try {
      const load = await CalibrationLoad.create(this.device);
      await this.runCalibration(load);
      load.destroy();
    } catch (error) {
      this.calibration = `calibration failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    this.samples = [];
    this.recent = [];
  }

  /** Call once per frame, before its first pass. */
  beginFrame(): void {
    this.kinds = [];
    this.current = this.slots.find((s) => !s.busy) ?? null;
  }

  /** Put into the descriptor of a compute pass. Up to 16 passes per frame are measured. */
  computePass(): { timestampWrites?: GPUComputePassTimestampWrites } {
    return this.pass('compute');
  }

  /**
   * One measurement over any number of passes, also in different submits: from
   * the beginning of the first to the end of the last, which must be two passes.
   */
  computeSpan(): Record<'first' | 'last', { timestampWrites?: GPUComputePassTimestampWrites }> {
    const { timestampWrites } = this.pass('compute');
    if (!timestampWrites) return { first: {}, last: {} };
    const { querySet, beginningOfPassWriteIndex, endOfPassWriteIndex } = timestampWrites;
    return {
      first: { timestampWrites: { querySet, beginningOfPassWriteIndex } },
      last: { timestampWrites: { querySet, endOfPassWriteIndex } },
    };
  }

  /** Put into the descriptor of a render pass. */
  renderPass(): { timestampWrites?: GPURenderPassTimestampWrites } {
    return this.pass('render');
  }

  /** Call at the end of the last command buffer of a frame. */
  resolve(encoder: GPUCommandEncoder): void {
    const { querySet, resolveBuffer, current } = this;
    if (!querySet || !resolveBuffer || !current || this.kinds.length === 0) return;
    current.buffer ??= this.device.createBuffer({
      size: SLOT_BYTES,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const at = current.first * 8;
    encoder.resolveQuerySet(querySet, current.first, this.kinds.length * 2, resolveBuffer, at);
    encoder.copyBufferToBuffer(resolveBuffer, at, current.buffer, 0, SLOT_BYTES);
  }

  /**
   * Call right after the last queue.submit of a frame, with the time of the first
   * one if there were several. Gives the GPU time, or null if the device was lost.
   */
  async afterSubmit(submitted = performance.now()): Promise<Reading | null> {
    const sample = await this.measure(submitted);
    if (!sample) return null;
    this.check(sample);
    const { source, scale } = this.verdict;
    const stamps = source && sample[source];
    const reading = stamps === null ? { ms: sample.wall, estimated: true } : { ms: stamps * scale, estimated: false };
    // A single frame without timestamps must not mix an estimate into the mean
    if (reading.estimated === this.estimated) this.push(this.samples, reading.ms);
    return reading;
  }

  /** Mean over the last frames, or null before the first reading. */
  milliseconds(): number | null {
    if (this.samples.length === 0) return null;
    return this.samples.reduce((a, b) => a + b, 0) / this.samples.length;
  }

  private pass(kind: PassStamps['kind']): { timestampWrites?: GPUComputePassTimestampWrites } {
    if (!this.querySet || !this.current || this.kinds.length === PASSES) return {};
    const index = this.current.first + this.kinds.push(kind) * 2 - 2;
    return {
      timestampWrites: {
        querySet: this.querySet,
        beginningOfPassWriteIndex: index,
        endOfPassWriteIndex: index + 1,
      },
    };
  }

  /** Times the last frame by the clock and, if possible, by timestamps. */
  private async measure(submitted = performance.now()): Promise<Sample | null> {
    const slot = this.kinds.length > 0 ? this.current : null;
    const kinds = this.kinds;
    this.current = null;
    this.kinds = [];
    const wall = this.device.queue.onSubmittedWorkDone().then(() => {
      const done = performance.now();
      const ms = estimateGpuMs({ submitted, previousDone: this.previousDone, done });
      this.previousDone = done;
      return ms;
    });
    try {
      const [ms, durations] = await Promise.all([wall, this.readBack(slot, kinds)]);
      return { wall: ms, ...durations };
    } catch {
      // Both fail only when the device is lost, which is reported elsewhere
      return null;
    }
  }

  private async readBack(slot: Slot | null, kinds: readonly PassStamps['kind'][]): Promise<Durations> {
    if (!slot?.buffer) return { span: null, compute: null, render: null };
    slot.busy = true;
    await slot.buffer.mapAsync(GPUMapMode.READ);
    const times = new BigUint64Array(slot.buffer.getMappedRange().slice(0));
    slot.buffer.unmap();
    slot.busy = false;
    return passDurations(kinds.map((kind, i) => ({ kind, begin: times[i * 2]!, end: times[i * 2 + 1]! })));
  }

  private async runCalibration(load: CalibrationLoad): Promise<void> {
    const started = performance.now();
    const run = async (iterations: number): Promise<Sample> => {
      if (performance.now() - started > LONGEST_CALIBRATION_MS) throw new Error('it took too long');
      this.beginFrame();
      const encoder = this.device.createCommandEncoder();
      load.encode(encoder, Math.round(iterations), { compute: this.computePass(), render: this.renderPass() });
      this.resolve(encoder);
      this.device.queue.submit([encoder.finish()]);
      const sample = await this.measure();
      if (!sample) throw new Error('the GPU device was lost');
      return sample;
    };

    await run(1); // The first use of a pipeline is slower
    const empty = [await run(1), await run(1), await run(1)];
    this.callbackMs = median(empty.map((s) => s.wall));

    // Grows step by step, so that no single load is long on any GPU
    let iterations = 16;
    for (;;) {
      const busy = (await run(iterations)).wall - this.callbackMs;
      const growth = Math.min(8, SHORT_LOAD_MS / Math.max(busy, 0.5));
      iterations = Math.max(1, iterations * growth);
      if (growth < 1.3) break;
    }

    // Once more if the first attempt decides nothing, because the page may have been busy
    for (let attempt = 0; attempt < 2 && this.verdict.source === null; attempt++) {
      const short: Sample[] = [];
      const long: Sample[] = [];
      // Alternating, so a change of the GPU clock affects both the same way
      for (let i = 0; i < REPEATS; i++) {
        short.push(await run(iterations));
        long.push(await run(iterations * LONG_LOAD_FACTOR));
      }
      this.verdict = judge(short, long, this.callbackMs);
      this.calibration = this.describe(short, long);
    }
  }

  private describe(short: readonly Sample[], long: readonly Sample[]): string {
    const { span, compute } = this.verdict.ratios;
    const list = (r: Ratios | null) =>
      r ? `${show(r.short)} short, ${show(r.long)} long, ${show(r.slope)} between them` : 'missing';
    const raw = (samples: readonly Sample[], key: keyof Durations) => {
      const values = samples.map((s) => s[key]).filter((v) => v !== null);
      return show(values.length ? median(values) : null);
    };
    const loads = [short, long].map(
      (s) =>
        `clock ${show(median(s.map((x) => x.wall)))} ms, raw passes ${raw(s, 'span')}, ` +
        `compute ${raw(s, 'compute')}, render ${raw(s, 'render')}`,
    );
    return (
      `clock / timestamps of all passes ${list(span)}; of compute ${list(compute)}; ` +
      `short load: ${loads[0]}; long load: ${loads[1]}; callback delay ${show(this.callbackMs)} ms`
    );
  }

  /** Real frames can go wrong where the calibration did not, for example when they overlap. */
  private check(sample: Sample): void {
    this.push(this.recent, sample);
    const source = this.verdict.source;
    if (source === null || this.recent.length < SAMPLES) return;
    const fails = (key: Source): [number, number] | null => {
      const usable = this.recent.filter((s) => s[key] !== null);
      if (usable.length < SAMPLES / 2) return [0, 0];
      const mean = (pick: (s: Sample) => number) => usable.reduce((a, s) => a + pick(s), 0) / usable.length;
      const stamps = mean((s) => s[key]!) * this.verdict.scale;
      const wall = mean((s) => s.wall);
      return contradiction(stamps, wall, this.callbackMs) ? [stamps, wall] : null;
    };
    const failed = fails(source);
    if (!failed) return;
    this.demotion =
      `real frames contradicted the calibration: ${show(failed[0])} ms by timestamps of ${source}, ` +
      `${show(failed[1])} ms by the clock`;
    const { ratios, scale } = this.verdict;
    const computeAgreed = ratios.compute !== null && Math.abs(ratios.compute.slope / scale - 1) < 0.15;
    const next = source === 'span' && computeAgreed && !fails('compute') ? 'compute' : null;
    this.verdict = { ...this.verdict, source: next };
    this.samples = [];
    this.recent = [];
  }

  private push<T>(list: T[], value: T): void {
    list.push(value);
    if (list.length > SAMPLES) list.shift();
  }
}
