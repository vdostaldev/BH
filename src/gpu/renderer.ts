import { orbitCamera, type Pose } from '../core/camera';
import type { PixelSize } from '../core/canvasSize';
import type { Settings } from '../core/settings';
import { blackbodyTable } from '../physics/blackbody';
import { ISCO, orbitalSpeed } from '../physics/disk';
import { flowLayers } from '../physics/flow';
import { shadowAngle } from '../physics/schwarzschild';
import blackbodySource from '../shaders/blackbody.wgsl?raw';
import diskSource from '../shaders/disk.wgsl?raw';
import displaySource from '../shaders/display.wgsl?raw';
import gasSource from '../shaders/gas.wgsl?raw';
import geodesicSource from '../shaders/geodesic.wgsl?raw';
import noiseSource from '../shaders/noise.wgsl?raw';
import skySource from '../shaders/sky.wgsl?raw';
import traceSource from '../shaders/trace.wgsl?raw';
import viewSource from '../shaders/view.wgsl?raw';
import { buildPipeline, compileShader } from './shader';
import type { GpuTimer } from './timer';

const WORKGROUP = 8;
const VIEW_FLOATS = 48;
const NOISE_SIZE = 128;
const BLACKBODY_ENTRIES = 256;
/** Far enough for the remaining deflection to be much smaller than a pixel. */
const ESCAPE_RADIUS = 100;
/** Radiance of the hottest part of the disk at rest. The stars are around 1. */
const DISK_BRIGHTNESS = 0.9;

export interface Frame {
  pose: Pose;
  settings: Settings;
  /** Simulation time in units of rs/c. Decides where the gas is. */
  flowTime: number;
  /** Show how many steps each ray took around the bare hole. */
  showSteps: boolean;
  /** Draw the outline that theory predicts for the shadow. */
  markShadow: boolean;
}

/** Made once per device and shared by all frames. */
interface Assets {
  view: GPUBuffer;
  blackbody: GPUBuffer;
  noise: GPUTexture;
  repeat: GPUSampler;
  smooth: GPUSampler;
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
const read = (
  binding: number,
  visibility: number,
  sampleType: GPUTextureSampleType = 'unfilterable-float',
  viewDimension: GPUTextureViewDimension = '2d',
): GPUBindGroupLayoutEntry => ({ binding, visibility, texture: { sampleType, viewDimension } });
const sampler = (binding: number, visibility: number): GPUBindGroupLayoutEntry => ({
  binding,
  visibility,
  sampler: { type: 'filtering' },
});
const table = (binding: number, visibility: number): GPUBindGroupLayoutEntry => ({
  binding,
  visibility,
  buffer: { type: 'read-only-storage' },
});
const write = (
  binding: number,
  format: GPUTextureFormat,
  viewDimension: GPUTextureViewDimension = '2d',
): GPUBindGroupLayoutEntry => ({
  binding,
  visibility: GPUShaderStage.COMPUTE,
  storageTexture: { access: 'write-only', format, viewDimension },
});

export class Renderer {
  private targets: Targets | null = null;
  private size: PixelSize = { width: 0, height: 0 };
  private frameNumber = 0;
  private readonly viewData = new Float32Array(VIEW_FLOATS);

  private constructor(
    private readonly device: GPUDevice,
    private readonly assets: Assets,
    private readonly tracePipeline: GPUComputePipeline,
    private readonly skyPipeline: GPUComputePipeline,
    private readonly displayPipeline: GPURenderPipeline,
  ) {}

  static async create(device: GPUDevice, canvasFormat: GPUTextureFormat): Promise<Renderer> {
    const [noise, trace, sky, display] = await Promise.all([
      compileShader(device, 'noise.wgsl', noiseSource),
      compileShader(
        device,
        'trace.wgsl',
        [viewSource, geodesicSource, diskSource, blackbodySource, gasSource, traceSource].join('\n'),
      ),
      compileShader(device, 'sky.wgsl', [viewSource, blackbodySource, skySource].join('\n')),
      compileShader(device, 'display.wgsl', [viewSource, displaySource].join('\n')),
    ]);
    const layout = (entries: GPUBindGroupLayoutEntry[]) =>
      device.createPipelineLayout({ bindGroupLayouts: [device.createBindGroupLayout({ entries })] });
    const compute = GPUShaderStage.COMPUTE;
    const fragment = GPUShaderStage.FRAGMENT;
    const [noisePipeline, ...pipelines] = await Promise.all([
      buildPipeline(
        'noise.wgsl',
        device.createComputePipelineAsync({
          layout: layout([write(0, 'rgba16float', '3d')]),
          compute: { module: noise, entryPoint: 'main' },
        }),
      ),
      buildPipeline(
        'trace.wgsl',
        device.createComputePipelineAsync({
          layout: layout([
            uniform(compute),
            write(1, 'rg32float'),
            write(2, 'rgba16float'),
            read(3, compute, 'float', '3d'),
            sampler(4, compute),
            table(5, compute),
          ]),
          compute: { module: trace, entryPoint: 'main' },
        }),
      ),
      buildPipeline(
        'sky.wgsl',
        device.createComputePipelineAsync({
          layout: layout([
            uniform(compute),
            read(1, compute),
            read(2, compute),
            write(3, 'rgba16float'),
            table(4, compute),
          ]),
          compute: { module: sky, entryPoint: 'main' },
        }),
      ),
      buildPipeline(
        'display.wgsl',
        device.createRenderPipelineAsync({
          layout: layout([uniform(fragment), read(1, fragment, 'float'), sampler(2, fragment)]),
          vertex: { module: display, entryPoint: 'vertexMain' },
          fragment: { module: display, entryPoint: 'fragmentMain', targets: [{ format: canvasFormat }] },
        }),
      ),
    ]);
    return new Renderer(device, createAssets(device, noisePipeline), ...pipelines);
  }

  /** Size of the traced picture, which is scaled to the canvas at the end. */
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
    const { view, blackbody, noise, repeat, smooth } = this.assets;
    const bind = (pipeline: GPUComputePipeline | GPURenderPipeline, resources: GPUBindingResource[]) =>
      this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ buffer: view }, ...resources].map((resource, binding) => ({ binding, resource })),
      });
    const [directionView, lightView, radianceView] = [skyDirection, light, radiance].map((t) => t.createView());
    this.targets = {
      textures: [skyDirection, light, radiance],
      trace: bind(this.tracePipeline, [
        directionView!,
        lightView!,
        noise.createView(),
        repeat,
        { buffer: blackbody },
      ]),
      sky: bind(this.skyPipeline, [directionView!, lightView!, radianceView!, { buffer: blackbody }]),
      display: bind(this.displayPipeline, [radianceView!, smooth]),
    };
  }

  draw(canvasView: GPUTextureView, canvasWidth: number, frame: Frame, timer: GpuTimer): void {
    if (!this.targets) return;
    this.writeView(frame, canvasWidth);
    const across = Math.ceil(this.size.width / WORKGROUP);
    const down = Math.ceil(this.size.height / WORKGROUP);

    timer.beginFrame();
    const encoder = this.device.createCommandEncoder();

    const compute = encoder.beginComputePass(timer.computePass());
    compute.setPipeline(this.tracePipeline);
    compute.setBindGroup(0, this.targets.trace);
    compute.dispatchWorkgroups(across, down);
    compute.setPipeline(this.skyPipeline);
    compute.setBindGroup(0, this.targets.sky);
    compute.dispatchWorkgroups(across, down);
    compute.end();

    const render = encoder.beginRenderPass({
      colorAttachments: [{ view: canvasView, loadOp: 'clear', storeOp: 'store' }],
      ...timer.renderPass(),
    });
    render.setPipeline(this.displayPipeline);
    render.setBindGroup(0, this.targets.display);
    render.draw(3);
    render.end();

    timer.resolve(encoder);
    this.device.queue.submit([encoder.finish()]);
    void timer.afterSubmit();
  }

  /** Layout of `struct View` in view.wgsl. */
  private writeView(frame: Frame, canvasWidth: number): void {
    const { width, height } = this.size;
    const { settings, pose } = frame;
    const camera = orbitCamera(pose, width / height);
    const inner = ISCO;
    const flow = flowLayers(frame.flowTime, orbitalSpeed(inner));
    this.viewData.set([
      ...camera.position, settings.stepSize,
      ...camera.right, settings.maxSteps,
      ...camera.up, ESCAPE_RADIUS,
      ...camera.forward, 2 ** settings.exposure,
      width, height, ...camera.tanHalf,
      frame.showSteps ? 1 : 0,
      frame.markShadow ? shadowAngle(pose.distance) : 0,
      this.frameNumber++ % 4096,
      1 / Math.sqrt(1 - 1 / pose.distance),
      inner, settings.diskOuterRadius, settings.diskThickness,
      frame.showSteps ? 0 : settings.diskDensity,
      settings.diskTemperature, DISK_BRIGHTNESS, settings.diskSamples, settings.turbulenceDetail,
      settings.beaming ? 1 : 0, width / canvasWidth, 0, 0,
      ...flow.flatMap((layer) => [...layer.seed, layer.age]),
      ...flow.map((layer) => layer.weight), 0, 0,
    ]);
    this.device.queue.writeBuffer(this.assets.view, 0, this.viewData);
  }
}

function createAssets(device: GPUDevice, noisePipeline: GPUComputePipeline): Assets {
  const colours = blackbodyTable(BLACKBODY_ENTRIES);
  const blackbody = device.createBuffer({
    size: colours.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(blackbody, 0, colours);

  const noise = device.createTexture({
    label: 'noise',
    dimension: '3d',
    size: [NOISE_SIZE, NOISE_SIZE, NOISE_SIZE],
    format: 'rgba16float',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(noisePipeline);
  pass.setBindGroup(
    0,
    device.createBindGroup({
      layout: noisePipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: noise.createView() }],
    }),
  );
  pass.dispatchWorkgroups(NOISE_SIZE / 4, NOISE_SIZE / 4, NOISE_SIZE / 4);
  pass.end();
  device.queue.submit([encoder.finish()]);

  return {
    view: device.createBuffer({
      size: VIEW_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    }),
    blackbody,
    noise,
    repeat: device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      addressModeW: 'repeat',
    }),
    smooth: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }),
  };
}
