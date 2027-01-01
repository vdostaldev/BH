// The smallest BenchHost on a real GPU: it traces rays and counts steps, but
// draws nothing. Shows how timer, step counter and tiles work together.
import type { BenchFrame, BenchHost, FrameResult } from '../../src/bench/host';
import { splitRows } from '../../src/bench/tiles';
import { orbitCamera } from '../../src/core/camera';
import { StepCounter } from '../../src/gpu/stepCounter';
import { GpuTimer } from '../../src/gpu/timer';
import countSource from '../../src/shaders/count.wgsl?raw';
import geodesicSource from '../../src/shaders/geodesic.wgsl?raw';
import viewSource from '../../src/shaders/view.wgsl?raw';

const WORKGROUP = 8;
const TILE_BYTES = 256; // Alignment of a dynamic uniform offset
const MOST_TILES = 32;

const source = `${viewSource}${geodesicSource}${countSource.replace('@group(2)', '@group(1)')}
struct Tile { firstRow: u32 }
@group(0) @binding(1) var<uniform> tile: Tile;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) index: u32) {
  let pixel = vec2u(id.x, id.y + tile.firstRow);
  var steps = 0u;
  if (all(pixel < vec2u(view.resolution))) {
    let velocity = launch(view.position, pixelDirection(vec2f(pixel) + 0.5));
    steps = traceRay(view.position, velocity, view.stepSize, u32(view.maxSteps), view.escapeRadius).steps;
  }
  countSteps(steps, index);
}`;

export class TraceHost implements BenchHost {
  private constructor(
    private readonly device: GPUDevice,
    private readonly timer: GpuTimer,
    private readonly counter: StepCounter,
    private readonly pipeline: GPUComputePipeline,
    private readonly bindings: GPUBindGroup,
    private readonly view: GPUBuffer,
    private readonly tileBuffer: GPUBuffer,
  ) {}

  static async create(device: GPUDevice): Promise<TraceHost> {
    const timer = new GpuTimer(device, device.features.has('timestamp-query'));
    await timer.calibrate();
    const counter = new StepCounter(device);
    const usage = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    const view = device.createBuffer({ size: 1024, usage });
    const tiles = device.createBuffer({ size: TILE_BYTES * MOST_TILES, usage });
    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true } },
      ],
    });
    const pipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout, counter.layout] }),
      compute: { module: device.createShaderModule({ code: source }), entryPoint: 'main' },
    });
    const bindings = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: view } },
        { binding: 1, resource: { buffer: tiles, size: 16 } },
      ],
    });
    return new TraceHost(device, timer, counter, pipeline, bindings, view, tiles);
  }

  async begin(): Promise<void> {}

  end(): void {}

  describe() {
    return {
      device: 'software',
      build: 'test',
      timing: { label: this.timer.label, diagnostics: this.timer.diagnostics },
    };
  }

  async render({ settings, view, width, height, tiles }: BenchFrame): Promise<FrameResult> {
    const camera = orbitCamera(view.pose, width / height);
    const data = [
      ...camera.position, settings.stepSize,
      ...camera.right, settings.maxSteps,
      ...camera.up, 100,
      ...camera.forward, 1,
      width, height, ...camera.tanHalf,
      0, 0, view.seed, 0,
    ];
    // Writes and submits keep their order, so this is safe with a frame in flight
    this.device.queue.writeBuffer(this.view, 0, new Float32Array(data));
    const rows = splitRows(height, tiles, WORKGROUP);
    rows.forEach((r, i) => this.device.queue.writeBuffer(this.tileBuffer, i * TILE_BYTES, new Uint32Array([r.y, 0, 0, 0])));

    let ticket: GPUBuffer | null = null;
    const readings = rows.map((r, i) => {
      this.timer.beginFrame();
      const encoder = this.device.createCommandEncoder();
      if (i === 0) this.counter.clear(encoder);
      const pass = encoder.beginComputePass(this.timer.computePass());
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.bindings, [i * TILE_BYTES]);
      pass.setBindGroup(1, this.counter.bindGroup);
      pass.dispatchWorkgroups(Math.ceil(width / WORKGROUP), Math.ceil(r.height / WORKGROUP));
      pass.end();
      if (i === rows.length - 1) ticket = this.counter.copy(encoder);
      this.timer.resolve(encoder);
      this.device.queue.submit([encoder.finish()]);
      return this.timer.afterSubmit();
    });
    const [steps, ...times] = await Promise.all([this.counter.read(ticket!), ...readings]);
    if (times.some((t) => t === null)) throw new Error('The GPU device was lost.');
    return {
      gpuMs: times.reduce((sum, t) => sum + t!.ms, 0),
      slowestSubmitMs: Math.max(...times.map((t) => t!.ms)),
      steps,
      estimated: times.some((t) => t!.estimated),
    };
  }
}
