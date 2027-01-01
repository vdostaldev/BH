import computeSource from '../shaders/calibrate.wgsl?raw';
import drawSource from '../shaders/calibrateDraw.wgsl?raw';
import { buildPipeline, compileShader } from './shader';

const VALUES = 65536;
const WORKGROUP = 64;
const SIDE = 64;
const FORMAT: GPUTextureFormat = 'rgba8unorm';

export interface PassTimestamps {
  compute: { timestampWrites?: GPUComputePassTimestampWrites };
  render: { timestampWrites?: GPURenderPassTimestampWrites };
}

/** One compute pass of adjustable length and a draw that depends on it, like a real frame. */
export class CalibrationLoad {
  private readonly uniform: GPUBuffer;
  private readonly values: GPUBuffer;
  private readonly target: GPUTexture;
  private readonly computeBindings: GPUBindGroup;
  private readonly drawBindings: GPUBindGroup;

  private constructor(
    private readonly device: GPUDevice,
    private readonly computePipeline: GPUComputePipeline,
    private readonly drawPipeline: GPURenderPipeline,
    computeLayout: GPUBindGroupLayout,
    drawLayout: GPUBindGroupLayout,
  ) {
    this.uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.values = device.createBuffer({ size: VALUES * 4, usage: GPUBufferUsage.STORAGE });
    this.target = device.createTexture({
      size: [SIDE, SIDE],
      format: FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.computeBindings = device.createBindGroup({
      layout: computeLayout,
      entries: [
        { binding: 0, resource: { buffer: this.uniform } },
        { binding: 1, resource: { buffer: this.values } },
      ],
    });
    this.drawBindings = device.createBindGroup({
      layout: drawLayout,
      entries: [{ binding: 0, resource: { buffer: this.values } }],
    });
  }

  static async create(device: GPUDevice): Promise<CalibrationLoad> {
    const [compute, draw] = await Promise.all([
      compileShader(device, 'calibrate.wgsl', computeSource),
      compileShader(device, 'calibrateDraw.wgsl', drawSource),
    ]);
    const computeLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const drawLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } }],
    });
    const [computePipeline, drawPipeline] = await Promise.all([
      buildPipeline(
        'calibrate.wgsl',
        device.createComputePipelineAsync({
          layout: device.createPipelineLayout({ bindGroupLayouts: [computeLayout] }),
          compute: { module: compute, entryPoint: 'computeMain' },
        }),
      ),
      buildPipeline(
        'calibrateDraw.wgsl',
        device.createRenderPipelineAsync({
          layout: device.createPipelineLayout({ bindGroupLayouts: [drawLayout] }),
          vertex: { module: draw, entryPoint: 'vertexMain' },
          fragment: { module: draw, entryPoint: 'fragmentMain', targets: [{ format: FORMAT }] },
        }),
      ),
    ]);
    return new CalibrationLoad(device, computePipeline, drawPipeline, computeLayout, drawLayout);
  }

  encode(encoder: GPUCommandEncoder, iterations: number, timestamps: PassTimestamps): void {
    this.device.queue.writeBuffer(this.uniform, 0, new Uint32Array([iterations, 0, 0, 0]));
    const compute = encoder.beginComputePass(timestamps.compute);
    compute.setPipeline(this.computePipeline);
    compute.setBindGroup(0, this.computeBindings);
    compute.dispatchWorkgroups(VALUES / WORKGROUP);
    compute.end();
    const draw = encoder.beginRenderPass({
      colorAttachments: [{ view: this.target.createView(), loadOp: 'clear', storeOp: 'store' }],
      ...timestamps.render,
    });
    draw.setPipeline(this.drawPipeline);
    draw.setBindGroup(0, this.drawBindings);
    draw.draw(3);
    draw.end();
  }

  /** Only once nothing is in the queue any more. */
  destroy(): void {
    this.uniform.destroy();
    this.values.destroy();
    this.target.destroy();
  }
}
