// A GPU with a virtual clock, just large enough for GpuTimer. It can write
// timestamps in the ways Safari is suspected to, which no test browser does.

interface FakeBuffer {
  words: BigUint64Array;
  mapAsync(): Promise<void>;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

interface Stamp {
  begin: bigint;
  end: bigint;
}

interface Pass {
  kind: 'compute' | 'render';
  writes?: { beginningOfPassWriteIndex?: number; endOfPassWriteIndex?: number };
}

export interface FakeBehaviour {
  /** Turns true pass times in ns into what the browser writes. */
  stamp: (kind: 'compute' | 'render', begin: number, end: number) => Stamp;
  /** Delay between the end of the work and the page hearing about it. */
  callbackMs: number | ((workMs: number) => number);
  msPerIteration: number;
}

export const nanoseconds: FakeBehaviour['stamp'] = (_, begin, end) => ({
  begin: BigInt(Math.round(begin)),
  end: BigInt(Math.round(end)),
});

const RENDER_MS = 0.1;

export class FakeGpu {
  /** ms, what performance.now() returns. */
  now = 1000;
  submits: number[] = [];
  private gpuFree = 0;
  private load = 1;
  private done: Promise<void> = Promise.resolve();
  private readonly behaviour: FakeBehaviour;
  private readonly queries = new BigUint64Array(4096);

  constructor(behaviour: Partial<FakeBehaviour> = {}) {
    this.behaviour = { stamp: nanoseconds, callbackMs: 1.5, msPerIteration: 0.004, ...behaviour };
    Object.assign(globalThis, {
      GPUBufferUsage: new Proxy({}, { get: () => 1 }),
      GPUTextureUsage: new Proxy({}, { get: () => 1 }),
      GPUShaderStage: new Proxy({}, { get: () => 1 }),
      GPUMapMode: { READ: 1 },
    });
  }

  /** Length of the next frame that is not part of the calibration. */
  setFrame(ms: number): void {
    this.load = ms / this.behaviour.msPerIteration;
  }

  get device(): GPUDevice {
    const self = this;
    const device = {
      createQuerySet: () => ({ destroy() {} }),
      createBuffer: ({ size }: { size: number }): FakeBuffer => {
        const words = new BigUint64Array(Math.ceil(size / 8));
        return {
          words,
          mapAsync: () => self.whenDone(),
          getMappedRange: () => words.buffer as ArrayBuffer,
          unmap() {},
          destroy() {},
        };
      },
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: () => ({}),
      createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
      createComputePipelineAsync: async () => ({}),
      createRenderPipelineAsync: async () => ({}),
      pushErrorScope() {},
      popErrorScope: async () => null,
      createCommandEncoder: () => self.encoder(),
      queue: {
        writeBuffer: (_: unknown, __: number, data: Uint32Array) => void (self.load = data[0]!),
        submit: (commands: Array<() => void>) => commands.forEach((run) => run()),
        onSubmittedWorkDone: () => self.whenDone(),
      },
    };
    return device as unknown as GPUDevice;
  }

  private encoder(): unknown {
    const passes: Pass[] = [];
    const after: Array<() => void> = [];
    const pass = (kind: Pass['kind']) => (options: { timestampWrites?: Pass['writes'] } = {}) => {
      passes.push({ kind, writes: options.timestampWrites });
      return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, draw() {}, end() {} };
    };
    return {
      beginComputePass: pass('compute'),
      beginRenderPass: pass('render'),
      resolveQuerySet: (_: unknown, first: number, count: number, target: FakeBuffer, offset: number) =>
        after.push(() => target.words.set(this.queries.subarray(first, first + count), offset / 8)),
      copyBufferToBuffer: (from: FakeBuffer, at: number, to: FakeBuffer, toAt: number, size: number) =>
        after.push(() => to.words.set(from.words.subarray(at / 8, (at + size) / 8), toAt / 8)),
      finish: () => () => {
        this.run(passes);
        after.forEach((f) => f());
      },
    };
  }

  private run(passes: Pass[]): void {
    const { stamp, msPerIteration } = this.behaviour;
    let time = Math.max(this.now, this.gpuFree);
    const start = time;
    for (const { kind, writes } of passes) {
      const end = time + (kind === 'compute' ? this.load * msPerIteration : RENDER_MS);
      const s = stamp(kind, time * 1e6, end * 1e6);
      if (writes?.beginningOfPassWriteIndex !== undefined) this.queries[writes.beginningOfPassWriteIndex] = s.begin;
      if (writes?.endOfPassWriteIndex !== undefined) this.queries[writes.endOfPassWriteIndex] = s.end;
      time = end;
    }
    this.submits.push(time - start);
    this.gpuFree = time;
  }

  /** One after the other, with time for the page to react in between. */
  private whenDone(): Promise<void> {
    const { callbackMs } = this.behaviour;
    const delay = typeof callbackMs === 'number' ? callbackMs : callbackMs(this.submits.at(-1) ?? 0);
    const at = this.gpuFree + delay;
    this.done = this.done.then(async () => {
      for (let i = 0; i < 40; i++) await null;
      this.now = Math.max(this.now, at);
    });
    return this.done;
  }
}
