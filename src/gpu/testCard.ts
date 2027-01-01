import type { PixelSize } from '../core/canvasSize';
import blitSource from '../shaders/blit.wgsl?raw';
import testCardSource from '../shaders/testcard.wgsl?raw';
import { buildPipeline, compileShader } from './shader';
import type { GpuTimer } from './timer';

const WORKGROUP = 8;
const SECONDS_PER_TURN = 4;

export class TestCard {
  private image: GPUTexture | null = null;
  private drawBindings: GPUBindGroup | null = null;
  private blitBindings: GPUBindGroup | null = null;
  private size: PixelSize = { width: 0, height: 0 };
  private readonly params: GPUBuffer;

  private constructor(
    private readonly device: GPUDevice,
    private readonly drawPipeline: GPUComputePipeline,
    private readonly blitPipeline: GPURenderPipeline,
  ) {
    this.params = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  static async create(device: GPUDevice, canvasFormat: GPUTextureFormat): Promise<TestCard> {
    const [draw, blit] = await Promise.all([
      compileShader(device, 'testcard.wgsl', testCardSource),
      compileShader(device, 'blit.wgsl', blitSource),
    ]);
    const [drawPipeline, blitPipeline] = await Promise.all([
      buildPipeline(
        'testcard.wgsl',
        device.createComputePipelineAsync({
          layout: 'auto',
          compute: { module: draw, entryPoint: 'main' },
        }),
      ),
      buildPipeline(
        'blit.wgsl',
        device.createRenderPipelineAsync({
          layout: 'auto',
          vertex: { module: blit, entryPoint: 'vertexMain' },
          fragment: {
            module: blit,
            entryPoint: 'fragmentMain',
            targets: [{ format: canvasFormat }],
          },
        }),
      ),
    ]);
    return new TestCard(device, drawPipeline, blitPipeline);
  }

  resize(size: PixelSize): void {
    this.size = size;
    this.image?.destroy();
    this.image = this.device.createTexture({
      size: [size.width, size.height],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    const view = this.image.createView();
    this.drawBindings = this.device.createBindGroup({
      layout: this.drawPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: view },
      ],
    });
    this.blitBindings = this.device.createBindGroup({
      layout: this.blitPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: view }],
    });
  }

  draw(canvasView: GPUTextureView, seconds: number, timer: GpuTimer): void {
    const { width, height } = this.size;
    const handAngle = ((seconds / SECONDS_PER_TURN) % 1) * 2 * Math.PI;
    this.device.queue.writeBuffer(this.params, 0, new Float32Array([width, height, handAngle, 0]));

    timer.beginFrame();
    const encoder = this.device.createCommandEncoder();

    const compute = encoder.beginComputePass(timer.firstPass());
    compute.setPipeline(this.drawPipeline);
    compute.setBindGroup(0, this.drawBindings);
    compute.dispatchWorkgroups(Math.ceil(width / WORKGROUP), Math.ceil(height / WORKGROUP));
    compute.end();

    const render = encoder.beginRenderPass({
      colorAttachments: [{ view: canvasView, loadOp: 'clear', storeOp: 'store' }],
      ...timer.lastPass(),
    });
    render.setPipeline(this.blitPipeline);
    render.setBindGroup(0, this.blitBindings);
    render.draw(3);
    render.end();

    timer.resolve(encoder);
    this.device.queue.submit([encoder.finish()]);
    timer.afterSubmit();
  }
}
