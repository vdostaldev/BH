const LONGEST_FRAME_MS = 10_000;
const SAMPLES = 30;

/** Milliseconds between two GPU timestamps, or null if they cannot be a frame. */
export function timestampsToMs(begin: bigint, end: bigint): number | null {
  const ms = Number(end - begin) / 1e6;
  return ms > 0 && ms < LONGEST_FRAME_MS ? ms : null;
}

/** All times in ms. Starts counting only once the previous frame was out of the way. */
export function estimateGpuMs(frame: {
  submitted: number;
  previousDone: number;
  done: number;
}): number {
  return frame.done - Math.max(frame.submitted, frame.previousDone);
}

interface Readback {
  buffer: GPUBuffer;
  busy: boolean;
}

/**
 * GPU time per frame. With timestamp-query it is measured on the GPU from the
 * start of the first pass to the end of the last. Without it, it is the time
 * the queue needs to report completion, which also contains callback delay.
 * Those values must be labelled as estimated.
 */
export class GpuTimer {
  readonly estimated: boolean;
  private readonly querySet: GPUQuerySet | null = null;
  private readonly resolveBuffer: GPUBuffer | null = null;
  private readonly readbacks: Readback[] = [];
  private current: Readback | null = null;
  private previousDone = 0;
  private samples: number[] = [];

  constructor(
    private readonly device: GPUDevice,
    hasTimestamps: boolean,
  ) {
    this.estimated = !hasTimestamps;
    if (!hasTimestamps) return;
    this.querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
    this.resolveBuffer = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    for (let i = 0; i < 3; i++)
      this.readbacks.push({
        buffer: device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        }),
        busy: false,
      });
  }

  /** Picks a free readback buffer. Frames without one simply go unmeasured. */
  beginFrame(): void {
    this.current = this.readbacks.find((r) => !r.busy) ?? null;
  }

  firstPass(): { timestampWrites?: GPUComputePassTimestampWrites } {
    if (!this.querySet || !this.current) return {};
    return { timestampWrites: { querySet: this.querySet, beginningOfPassWriteIndex: 0 } };
  }

  lastPass(): { timestampWrites?: GPURenderPassTimestampWrites } {
    if (!this.querySet || !this.current) return {};
    return { timestampWrites: { querySet: this.querySet, endOfPassWriteIndex: 1 } };
  }

  resolve(encoder: GPUCommandEncoder): void {
    if (!this.querySet || !this.resolveBuffer || !this.current) return;
    encoder.resolveQuerySet(this.querySet, 0, 2, this.resolveBuffer, 0);
    encoder.copyBufferToBuffer(this.resolveBuffer, 0, this.current.buffer, 0, 16);
  }

  /** Call right after queue.submit. */
  afterSubmit(): void {
    if (this.estimated) {
      const submitted = performance.now();
      this.device.queue.onSubmittedWorkDone().then(
        () => {
          const done = performance.now();
          this.record(estimateGpuMs({ submitted, previousDone: this.previousDone, done }));
          this.previousDone = done;
        },
        () => {},
      );
      return;
    }
    const readback = this.current;
    if (!readback) return;
    readback.busy = true;
    readback.buffer.mapAsync(GPUMapMode.READ).then(
      () => {
        const [begin, end] = new BigUint64Array(readback.buffer.getMappedRange());
        const ms = timestampsToMs(begin!, end!);
        readback.buffer.unmap();
        readback.busy = false;
        if (ms !== null) this.record(ms);
      },
      // Mapping only fails when the device is lost, which is reported elsewhere.
      () => {},
    );
  }

  /** Mean over the last frames, or null before the first reading. */
  milliseconds(): number | null {
    if (this.samples.length === 0) return null;
    return this.samples.reduce((a, b) => a + b, 0) / this.samples.length;
  }

  private record(ms: number): void {
    this.samples.push(ms);
    if (this.samples.length > SAMPLES) this.samples.shift();
  }
}
