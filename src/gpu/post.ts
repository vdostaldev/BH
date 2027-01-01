import type { PixelSize } from '../core/canvasSize';
import { WORKGROUP } from '../core/tiles';
import bloomSource from '../shaders/bloom.wgsl?raw';
import diskSource from '../shaders/disk.wgsl?raw';
import displaySource from '../shaders/display.wgsl?raw';
import octahedralSource from '../shaders/octahedral.wgsl?raw';
import temporalSource from '../shaders/temporal.wgsl?raw';
import toneSource from '../shaders/tone.wgsl?raw';
import viewSource from '../shaders/view.wgsl?raw';
import { bind, pipelineLayout, read, sampler, target, uniform, write } from './layouts';
import { buildPipeline, compileShader } from './shader';

/** The smallest bloom level is about this many pixels high, so bloom keeps its size at any render scale. */
const SMALLEST_LEVEL = 20;

export type Pair<T> = [T, T];

interface Step {
  pipeline: GPUComputePipeline;
  group: GPUBindGroup;
  across: number;
  down: number;
}

interface Targets {
  textures: GPUTexture[];
  /** Two of each, because history and anchors swap their roles every frame. */
  temporal: Pair<Step>;
  bloom: Pair<Step[]>;
  display: Pair<GPUBindGroup>;
  displayRaw: GPUBindGroup;
}

interface Pipelines {
  temporal: GPUComputePipeline;
  bloomFirst: GPUComputePipeline;
  bloomDown: GPUComputePipeline;
  bloomUp: GPUComputePipeline;
  display: GPURenderPipeline;
}

/** Everything between the traced light and the canvas: temporal pass, bloom, tone curve. */
export class PostProcess {
  private targets: Targets | null = null;
  private readonly smooth: GPUSampler;

  private constructor(
    private readonly device: GPUDevice,
    private readonly pipelines: Pipelines,
  ) {
    this.smooth = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  }

  static async create(device: GPUDevice, canvasFormat: GPUTextureFormat): Promise<PostProcess> {
    const [temporal, bloom, display] = await Promise.all([
      compileShader(device, 'temporal.wgsl', [viewSource, octahedralSource, diskSource, temporalSource].join('\n')),
      compileShader(device, 'bloom.wgsl', bloomSource),
      compileShader(device, 'display.wgsl', [viewSource, toneSource, displaySource].join('\n')),
    ]);
    const compute = GPUShaderStage.COMPUTE;
    const fragment = GPUShaderStage.FRAGMENT;
    const halve = pipelineLayout(device, [read(0, compute, 'float'), sampler(1, compute), write(2, 'rgba16float')]);
    const build = (name: string, layout: GPUPipelineLayout, module: GPUShaderModule, entryPoint: string) =>
      buildPipeline(name, device.createComputePipelineAsync({ layout, compute: { module, entryPoint } }));
    const [temporalPipeline, bloomFirst, bloomDown, bloomUp, displayPipeline] = await Promise.all([
      build(
        'temporal.wgsl',
        pipelineLayout(device, [
          uniform(0, compute),
          read(1, compute),
          read(2, compute),
          read(3, compute),
          read(4, compute, 'float'),
          sampler(5, compute),
          write(6, 'rgba16float'),
        ]),
        temporal,
        'main',
      ),
      build('bloom.wgsl', halve, bloom, 'first'),
      build('bloom.wgsl', halve, bloom, 'down'),
      build(
        'bloom.wgsl',
        pipelineLayout(device, [
          read(0, compute, 'float'),
          sampler(1, compute),
          write(2, 'rgba16float'),
          read(3, compute),
        ]),
        bloom,
        'up',
      ),
      buildPipeline(
        'display.wgsl',
        device.createRenderPipelineAsync({
          layout: pipelineLayout(device, [
            uniform(0, fragment),
            read(1, fragment, 'float'),
            sampler(2, fragment),
            read(3, fragment, 'float'),
          ]),
          vertex: { module: display, entryPoint: 'vertexMain' },
          fragment: { module: display, entryPoint: 'fragmentMain', targets: [{ format: canvasFormat }] },
        }),
      ),
    ]);
    return new PostProcess(device, {
      temporal: temporalPipeline,
      bloomFirst,
      bloomDown,
      bloomUp,
      display: displayPipeline,
    });
  }

  resize(size: PixelSize, view: GPUBuffer, radiance: GPUTextureView, anchors: Pair<GPUTextureView>): void {
    const { device, smooth, pipelines } = this;
    this.targets?.textures.forEach((t) => t.destroy());
    const textures: GPUTexture[] = [];
    const create = (label: string, { width, height }: PixelSize) => {
      const texture = target(device, label, 'rgba16float', [width, height]);
      textures.push(texture);
      return texture.createView();
    };
    const step = (pipeline: GPUComputePipeline, resources: GPUBindingResource[], { width, height }: PixelSize): Step => ({
      pipeline,
      group: bind(device, pipeline, resources),
      across: Math.ceil(width / WORKGROUP),
      down: Math.ceil(height / WORKGROUP),
    });
    const history: Pair<GPUTextureView> = [create('history 0', size), create('history 1', size)];

    const count = Math.min(8, Math.max(2, Math.round(Math.log2(size.height / SMALLEST_LEVEL))));
    const sizes = Array.from({ length: count }, (_, i) => ({
      width: Math.max(1, Math.ceil(size.width / 2 ** (i + 1))),
      height: Math.max(1, Math.ceil(size.height / 2 ** (i + 1))),
    }));
    const halved = sizes.map((s, i) => create(`bloom down ${i}`, s));
    const summed = sizes.slice(0, -1).map((s, i) => create(`bloom up ${i}`, s));
    const bloomFrom = (picture: GPUTextureView): Step[] => [
      step(pipelines.bloomFirst, [picture, smooth, halved[0]!], sizes[0]!),
      ...halved.slice(1).map((to, i) => step(pipelines.bloomDown, [halved[i]!, smooth, to], sizes[i + 1]!)),
      ...summed
        .map((to, i) => step(pipelines.bloomUp, [summed[i + 1] ?? halved[i + 1]!, smooth, to, halved[i]!], sizes[i]!))
        .reverse(),
    ];
    const display = (picture: GPUTextureView) =>
      bind(device, pipelines.display, [{ buffer: view }, picture, smooth, summed[0]!]);
    const temporal = (now: 0 | 1) =>
      step(
        pipelines.temporal,
        [{ buffer: view }, radiance, anchors[now], anchors[1 - now]!, history[1 - now]!, smooth, history[now]],
        size,
      );
    this.targets = {
      textures,
      temporal: [temporal(0), temporal(1)],
      bloom: [bloomFrom(history[0]), bloomFrom(history[1])],
      display: [display(history[0]), display(history[1])],
      displayRaw: display(radiance),
    };
  }

  /** `now` says which half of the swapped textures belongs to this frame. */
  encodeCompute(pass: GPUComputePassEncoder, now: 0 | 1, bloom: boolean): void {
    if (!this.targets) return;
    for (const { pipeline, group, across, down } of [
      this.targets.temporal[now],
      ...(bloom ? this.targets.bloom[now] : []),
    ]) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(across, down);
    }
  }

  /** `now` as above, or null to show the traced light without the passes before. */
  encodeDisplay(pass: GPURenderPassEncoder, now: 0 | 1 | null): void {
    if (!this.targets) return;
    pass.setPipeline(this.pipelines.display);
    pass.setBindGroup(0, now === null ? this.targets.displayRaw : this.targets.display[now]);
    pass.draw(3);
  }
}
