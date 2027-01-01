import { orbitCamera, type Pose } from '../core/camera';
import type { PixelSize } from '../core/canvasSize';
import { shadowAngle, type TraceOptions } from '../physics/schwarzschild';
import displaySource from '../shaders/display.wgsl?raw';
import geodesicSource from '../shaders/geodesic.wgsl?raw';
import skySource from '../shaders/sky.wgsl?raw';
import traceSource from '../shaders/trace.wgsl?raw';
import viewSource from '../shaders/view.wgsl?raw';
import { buildPipeline, compileShader } from './shader';
import type { GpuTimer } from './timer';

const WORKGROUP = 8;
const VIEW_FLOATS = 24;

export interface Frame {
  pose: Pose;
  trace: TraceOptions;
  exposure: number;
  /** Show how many steps each ray took instead of the sky. */
  showSteps: boolean;
  /** Draw the outline that theory predicts for the shadow. */
  markShadow: boolean;
}

interface Targets {
  textures: GPUTexture[];
  trace: GPUBindGroup;
  sky: GPUBindGroup;
  display: GPUBindGroup;
}

// Layouts are written out, because the formats used here cannot be filtered
// and a browser may assume otherwise when it derives them from the shader.
const uniform = (visibility: number): GPUBindGroupLayoutEntry => ({
  binding: 0,
  visibility,
  buffer: { type: 'uniform' },
});
const read = (binding: number, visibility: number): GPUBindGroupLayoutEntry => ({
  binding,
  visibility,
  texture: { sampleType: 'unfilterable-float' },
});
const write = (binding: number, format: GPUTextureFormat): GPUBindGroupLayoutEntry => ({
  binding,
  visibility: GPUShaderStage.COMPUTE,
  storageTexture: { access: 'write-only', format },
});

export class Renderer {
  private targets: Targets | null = null;
  private size: PixelSize = { width: 0, height: 0 };
  private frameNumber = 0;
  private readonly view: GPUBuffer;
  private readonly viewData = new Float32Array(VIEW_FLOATS);

  private constructor(
    private readonly device: GPUDevice,
    private readonly tracePipeline: GPUComputePipeline,
    private readonly skyPipeline: GPUComputePipeline,
    private readonly displayPipeline: GPURenderPipeline,
  ) {
    this.view = device.createBuffer({
      size: VIEW_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  static async create(device: GPUDevice, canvasFormat: GPUTextureFormat): Promise<Renderer> {
    const [trace, sky, display] = await Promise.all([
      compileShader(device, 'trace.wgsl', viewSource + geodesicSource + traceSource),
      compileShader(device, 'sky.wgsl', viewSource + skySource),
      compileShader(device, 'display.wgsl', viewSource + displaySource),
    ]);
    const layout = (entries: GPUBindGroupLayoutEntry[]) =>
      device.createPipelineLayout({ bindGroupLayouts: [device.createBindGroupLayout({ entries })] });
    const compute = GPUShaderStage.COMPUTE;
    const fragment = GPUShaderStage.FRAGMENT;
    const pipelines = await Promise.all([
      buildPipeline(
        'trace.wgsl',
        device.createComputePipelineAsync({
          layout: layout([uniform(compute), write(1, 'rg32float'), write(2, 'rgba16float')]),
          compute: { module: trace, entryPoint: 'main' },
        }),
      ),
      buildPipeline(
        'sky.wgsl',
        device.createComputePipelineAsync({
          layout: layout([uniform(compute), read(1, compute), read(2, compute), write(3, 'rgba16float')]),
          compute: { module: sky, entryPoint: 'main' },
        }),
      ),
      buildPipeline(
        'display.wgsl',
        device.createRenderPipelineAsync({
          layout: layout([uniform(fragment), read(1, fragment)]),
          vertex: { module: display, entryPoint: 'vertexMain' },
          fragment: { module: display, entryPoint: 'fragmentMain', targets: [{ format: canvasFormat }] },
        }),
      ),
    ]);
    return new Renderer(device, ...pipelines);
  }

  resize(size: PixelSize): void {
    this.size = size;
    this.targets?.textures.forEach((t) => t.destroy());
    const target = (label: string, format: GPUTextureFormat) =>
      this.device.createTexture({
        label,
        size: [size.width, size.height],
        format,
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
    const skyDirection = target('sky direction', 'rg32float');
    const light = target('light along the ray', 'rgba16float');
    const radiance = target('radiance', 'rgba16float');
    const bind = (pipeline: GPUComputePipeline | GPURenderPipeline, textures: GPUTexture[]) =>
      this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.view } },
          ...textures.map((t, i) => ({ binding: i + 1, resource: t.createView() })),
        ],
      });
    this.targets = {
      textures: [skyDirection, light, radiance],
      trace: bind(this.tracePipeline, [skyDirection, light]),
      sky: bind(this.skyPipeline, [skyDirection, light, radiance]),
      display: bind(this.displayPipeline, [radiance]),
    };
  }

  draw(canvasView: GPUTextureView, frame: Frame, timer: GpuTimer): void {
    if (!this.targets) return;
    this.writeView(frame);
    const across = Math.ceil(this.size.width / WORKGROUP);
    const down = Math.ceil(this.size.height / WORKGROUP);

    timer.beginFrame();
    const encoder = this.device.createCommandEncoder();

    const compute = encoder.beginComputePass(timer.firstPass());
    compute.setPipeline(this.tracePipeline);
    compute.setBindGroup(0, this.targets.trace);
    compute.dispatchWorkgroups(across, down);
    compute.setPipeline(this.skyPipeline);
    compute.setBindGroup(0, this.targets.sky);
    compute.dispatchWorkgroups(across, down);
    compute.end();

    const render = encoder.beginRenderPass({
      colorAttachments: [{ view: canvasView, loadOp: 'clear', storeOp: 'store' }],
      ...timer.lastPass(),
    });
    render.setPipeline(this.displayPipeline);
    render.setBindGroup(0, this.targets.display);
    render.draw(3);
    render.end();

    timer.resolve(encoder);
    this.device.queue.submit([encoder.finish()]);
    timer.afterSubmit();
  }

  /** Layout of `struct View` in view.wgsl. */
  private writeView(frame: Frame): void {
    const { width, height } = this.size;
    const camera = orbitCamera(frame.pose, width / height);
    this.viewData.set([
      ...camera.position, frame.trace.stepSize,
      ...camera.right, frame.trace.maxSteps,
      ...camera.up, frame.trace.escapeRadius,
      ...camera.forward, frame.exposure,
      width, height, ...camera.tanHalf,
      frame.showSteps ? 1 : 0,
      frame.markShadow ? shadowAngle(frame.pose.distance) : 0,
      this.frameNumber++ % 4096,
      0,
    ]);
    this.device.queue.writeBuffer(this.view, 0, this.viewData);
  }
}
