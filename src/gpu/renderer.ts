import { orbitCamera, type Camera, type Pose } from '../core/camera';
import type { PixelSize } from '../core/canvasSize';
import { diskShift, subpixel } from '../core/jitter';
import { MotionTracker, type Motion } from '../core/motion';
import type { Settings } from '../core/settings';
import {
  WORKGROUP,
  planTiles,
  stepsPerRay,
  tilesOf,
  workUnits,
  type Tile,
  type TileGrid,
  type Workload,
} from '../core/tiles';
import type { ExperimentsFrame } from '../experiments';
import { blackbodyTable } from '../physics/blackbody';
import { hovering, movingShadowAngle } from '../physics/fall';
import { ISCO } from '../physics/disk';
import { flowLayers } from '../physics/flow';
import { iscoRadius, orbitalSpeed, restEnergy } from '../physics/kerr';
import { EDGE_ENTRIES, shadowEdge } from '../physics/shadowEdge';
import blackbodySource from '../shaders/blackbody.wgsl?raw';
import diskSource from '../shaders/disk.wgsl?raw';
import cloudSource from '../shaders/cloud.wgsl?raw';
import cloudCommonSource from '../shaders/cloudCommon.wgsl?raw';
import countSource from '../shaders/count.wgsl?raw';
import gasSource from '../shaders/gas.wgsl?raw';
import geodesicSource from '../shaders/geodesic.wgsl?raw';
import kerrSource from '../shaders/kerr.wgsl?raw';
import noiseSource from '../shaders/noise.wgsl?raw';
import observerSource from '../shaders/observer.wgsl?raw';
import octahedralSource from '../shaders/octahedral.wgsl?raw';
import skySource from '../shaders/sky.wgsl?raw';
import traceSource from '../shaders/trace.wgsl?raw';
import viewSource from '../shaders/view.wgsl?raw';
import { CloudMap } from './cloudMap';
import { bind, pipelineLayout, read, sampler, table, target, uniform, write } from './layouts';
import { PhotonLines } from './photonLines';
import { PostProcess, type Pair } from './post';
import { buildPipeline, compileShader } from './shader';
import { StepCounter } from './stepCounter';
import type { GpuTimer, Reading } from './timer';

const VIEW_FLOATS = 64 + EDGE_ENTRIES;
const NOISE_SIZE = 128;
const BLACKBODY_ENTRIES = 256;
/** Far enough for the remaining deflection to be much smaller than a pixel. */
const ESCAPE_RADIUS = 100;
/** Radiance of the hottest part of the disk at rest. The stars are around 1. */
const DISK_BRIGHTNESS = 0.72;
/** `struct Part` in view.wgsl, and the alignment that dynamic offsets need. */
const PART_BYTES = 32;
const PART_STRIDE = 256;
/** Share of a new frame in the running mean of the GPU speed. */
const SPEED_UPDATE = 0.2;

/** Turbulence lives as long as shear at this radius allows, or at the inner edge if that is further out. */
const FLOW_RADIUS = 1.6;

export interface Frame {
  pose: Pose;
  settings: Settings;
  /** Simulation time in units of rs/c. Decides where the gas is. */
  flowTime: number;
  /** Show how many steps each ray took around the bare hole. */
  showSteps: boolean;
  /** Draw the outline that theory predicts for the shadow. */
  markShadow: boolean;
  /** Left out, the camera hovers and nothing is added to the scene. */
  experiments?: ExperimentsFrame;
}

export interface Drawn {
  /** GPU time of this frame, or null if the device was lost. */
  timing: Promise<Reading | null>;
  /** Ray steps that were executed, or null if they were not counted or the device was lost. */
  steps: Promise<number | null>;
  submits: number;
}

/** Variants of the same shader, all made at the start so that nothing is compiled while running. */
interface TracePipelines {
  plain: GPUComputePipeline;
  counting: GPUComputePipeline;
  clouds: GPUComputePipeline;
  spinning: GPUComputePipeline;
  spinningClouds: GPUComputePipeline;
}

/** Made once per device and shared by all frames. */
interface Assets {
  view: GPUBuffer;
  blackbody: GPUBuffer;
  noise: GPUTexture;
  repeat: GPUSampler;
}

interface Targets {
  textures: GPUTexture[];
  /** Index as in PostProcess: the anchors swap their roles every frame. */
  anchors: Pair<GPUTextureView>;
  trace: GPUBindGroup;
  /** Into the radiance, and into the second sum that is only needed for several samples. */
  sky: Pair<GPUBindGroup>;
}

/** Grows when a frame has more tiles and samples than ever before. */
interface Parts {
  buffer: GPUBuffer;
  capacity: number;
  sky: GPUBindGroup;
  trace: Pair<GPUBindGroup> | null;
}

export class Renderer {
  /** Deviation of the film grain in the middle greys, in display values. */
  grain = 0.008;
  private targets: Targets | null = null;
  private parts: Parts | null = null;
  private size: PixelSize = { width: 0, height: 0 };
  private hasSecondSum = false;
  private frames = 0;
  /** Rays per pixel since the history began. */
  private samples = 0;
  private previousSubpixel: [number, number] = [0.5, 0.5];
  private readonly motion = new MotionTracker();
  private readonly viewData = new Float32Array(VIEW_FLOATS);
  private grid: TileGrid = { columns: 1, rows: 1 };
  private fixedGrid: TileGrid | null = null;
  private msPerUnit: number | null = null;

  private constructor(
    private readonly device: GPUDevice,
    private readonly assets: Assets,
    private readonly clouds: CloudMap,
    private readonly lines: PhotonLines,
    private readonly tracePipelines: TracePipelines,
    private readonly counter: StepCounter,
    private readonly skyPipeline: GPUComputePipeline,
    private readonly post: PostProcess,
  ) {}

  static async create(device: GPUDevice, canvasFormat: GPUTextureFormat): Promise<Renderer> {
    const [noise, trace, sky, post] = await Promise.all([
      compileShader(device, 'noise.wgsl', noiseSource),
      compileShader(
        device,
        'trace.wgsl',
        [
          viewSource,
          octahedralSource,
          geodesicSource,
          kerrSource,
          observerSource,
          diskSource,
          blackbodySource,
          gasSource,
          cloudCommonSource,
          cloudSource,
          countSource,
          traceSource,
        ].join('\n'),
      ),
      compileShader(device, 'sky.wgsl', [viewSource, octahedralSource, observerSource, blackbodySource, skySource].join('\n')),
      PostProcess.create(device, canvasFormat),
    ]);
    const compute = GPUShaderStage.COMPUTE;
    const build = (name: string, module: GPUShaderModule, ...groups: GPUBindGroupLayoutEntry[][]) =>
      buildPipeline(
        name,
        device.createComputePipelineAsync({
          layout: pipelineLayout(device, ...groups),
          compute: { module, entryPoint: 'main' },
        }),
      );
    const counter = new StepCounter(device);
    // Shared by all variants, so they can share bind groups too
    const traceLayout = device.createPipelineLayout({
      bindGroupLayouts: [
        device.createBindGroupLayout({
          entries: [
            uniform(0, compute),
            write(1, 'rg32float'),
            write(2, 'rgba16float'),
            read(3, compute, 'float', '3d'),
            sampler(4, compute),
            table(5, compute),
            read(6, compute, 'float'),
          ],
        }),
        device.createBindGroupLayout({ entries: [uniform(0, compute, true), write(1, 'rg32float')] }),
        counter.layout,
      ],
    });
    const buildTrace = (constants: Record<string, number>) =>
      buildPipeline(
        'trace.wgsl',
        device.createComputePipelineAsync({
          layout: traceLayout,
          compute: { module: trace, entryPoint: 'main', constants },
        }),
      );
    const [clouds, lines, noisePipeline, plain, counting, withClouds, spinning, spinningClouds, skyPipeline] = await Promise.all([
      CloudMap.create(device),
      PhotonLines.create(device, canvasFormat),
      build('noise.wgsl', noise, [write(0, 'rgba16float', '3d')]),
      buildTrace({}),
      buildTrace({ COUNTING: 1 }),
      buildTrace({ CLOUDS: 1 }),
      buildTrace({ SPINNING: 1 }),
      buildTrace({ SPINNING: 1, CLOUDS: 1 }),
      build(
        'sky.wgsl',
        sky,
        [
          uniform(0, compute),
          read(1, compute),
          read(2, compute),
          write(3, 'rgba16float'),
          table(4, compute),
          read(5, compute),
        ],
        [uniform(0, compute, true)],
      ),
    ]);
    return new Renderer(
      device,
      createAssets(device, noisePipeline),
      clouds,
      lines,
      { plain, counting, clouds: withClouds, spinning, spinningClouds },
      counter,
      skyPipeline,
      post,
    );
  }

  /** The grid of the last frame, per sample. */
  get tileGrid(): TileGrid {
    return this.grid;
  }

  /** Keeps the number of tiles constant, for measurements. Null goes back to choosing it by the GPU time. */
  fixTileGrid(grid: TileGrid | null): void {
    this.fixedGrid = grid;
  }

  /**
   * Forgets all earlier frames and starts the sequences of samples and grain
   * again. The same input then gives the same pictures, frame by frame.
   */
  resetHistory(): void {
    this.motion.forget();
    this.frames = 0;
  }

  /** Size of the traced picture, which is scaled to the canvas at the end. */
  resize(size: PixelSize): void {
    this.size = size;
    this.allocate();
  }

  /** `counting` also counts the steps of all rays, which takes a little longer. */
  draw(
    canvasView: GPUTextureView,
    canvasWidth: number,
    frame: Frame,
    timer: GpuTimer,
    counting = false,
  ): Drawn | null {
    const samples = frame.showSteps ? 1 : Math.max(1, Math.round(frame.settings.samplesPerPixel));
    if (samples > 1 && !this.hasSecondSum) {
      this.hasSecondSum = true;
      this.allocate();
    }
    const { device, targets } = this;
    if (!targets) return null;
    const { settings, flowTime } = frame;
    const load: Workload = { ...this.size, samples, steps: stepsPerRay(settings) };
    this.grid = this.fixedGrid ?? planTiles(load, this.msPerUnit, this.grid);
    const tiles = tilesOf(this.grid, this.size);
    const camera = orbitCamera(frame.pose, this.size.width / this.size.height);
    const motion = this.motion.next({ camera, settings, flowTime, size: this.size });
    // While a slider moves there is no history. Always the same samples then keep the picture steady.
    if (!motion.usable) this.samples = 0;
    // The step view skips the temporal pass, so nothing fits the frame after it
    if (frame.showSteps) this.motion.forget();
    this.clouds.update(frame.experiments?.clouds ?? [], settings.spin);
    const parts = this.writeParts(tiles, samples, frame.showSteps);
    this.writeView(frame, camera, motion, canvasWidth, samples);
    const now = (this.frames % 2) as 0 | 1;

    // Every tile is a submit of its own. The passes after the trace are short
    // and share one. A frame with a single tile and sample is a single submit.
    timer.beginFrame();
    const span = timer.computeSpan();
    let encoder = device.createCommandEncoder();
    let started: number | undefined;
    let submits = 1;
    const submit = () => {
      device.queue.submit([encoder.finish()]);
      submits++;
      started ??= performance.now();
      encoder = device.createCommandEncoder();
    };
    this.clouds.draw(encoder);
    const tracePipeline = this.tracePipelines[this.variant(frame, counting)];
    if (counting) this.counter.clear(encoder);
    for (let sample = 0; sample < samples; sample++) {
      if (sample > 0) submit();
      tiles.forEach((tile, i) => {
        const pass = encoder.beginComputePass(sample + i === 0 ? span.first : {});
        pass.setPipeline(tracePipeline);
        pass.setBindGroup(0, targets.trace);
        pass.setBindGroup(1, parts.trace![now], [(sample * tiles.length + i) * PART_STRIDE]);
        pass.setBindGroup(2, this.counter.bindGroup);
        pass.dispatchWorkgroups(tile.across, tile.down);
        pass.end();
        if (tiles.length > 1) submit();
      });
      const isLast = sample === samples - 1;
      const pass = encoder.beginComputePass(isLast ? span.last : {});
      pass.setPipeline(this.skyPipeline);
      // The targets alternate so that the last sample ends in the radiance
      pass.setBindGroup(0, targets.sky[((samples - 1 - sample) % 2) as 0 | 1]);
      pass.setBindGroup(1, parts.sky, [sample * tiles.length * PART_STRIDE]);
      pass.dispatchWorkgroups(Math.ceil(this.size.width / WORKGROUP), Math.ceil(this.size.height / WORKGROUP));
      if (isLast && !frame.showSteps) this.post.encodeCompute(pass, now, settings.bloom > 0);
      pass.end();
    }
    const render = encoder.beginRenderPass({
      colorAttachments: [{ view: canvasView, loadOp: 'clear', storeOp: 'store' }],
      ...timer.renderPass(),
    });
    this.post.encodeDisplay(render, frame.showSteps ? null : now);
    render.end();
    if (frame.experiments) this.lines.draw(encoder, canvasView, canvasWidth, this.size, frame.experiments);
    timer.resolve(encoder);
    const ticket = counting ? this.counter.copy(encoder) : null;
    device.queue.submit([encoder.finish()]);

    const timing = timer.afterSubmit(started);
    void timing.then((reading) => {
      if (!reading) return;
      const speed = reading.ms / workUnits(load);
      this.msPerUnit = this.msPerUnit === null ? speed : this.msPerUnit + SPEED_UPDATE * (speed - this.msPerUnit);
    });
    this.frames++;
    this.samples += samples;
    // Reading fails only when the device is lost, which is reported elsewhere
    const steps = ticket ? this.counter.read(ticket).catch(() => null) : Promise.resolve(null);
    return { timing, steps, submits };
  }

  /** Steps are counted only in the benchmark, where the hole has no spin and there are no clouds. */
  private variant(frame: Frame, counting: boolean): keyof TracePipelines {
    if (counting) return 'counting';
    const hasClouds = this.clouds.range[1] > 0 && !frame.showSteps;
    if (frame.settings.spin > 0) return hasClouds ? 'spinningClouds' : 'spinning';
    return hasClouds ? 'clouds' : 'plain';
  }

  private allocate(): void {
    const { device, size, assets } = this;
    this.targets?.textures.forEach((t) => t.destroy());
    const full: [number, number] = [size.width, size.height];
    const textures = [
      target(device, 'sky direction', 'rg32float', full),
      target(device, 'light along the ray', 'rgba16float', full),
      target(device, 'radiance', 'rgba16float', full),
      target(device, 'radiance of earlier samples', 'rgba16float', this.hasSecondSum ? full : [1, 1]),
      target(device, 'anchor 0', 'rg32float', full),
      target(device, 'anchor 1', 'rg32float', full),
    ];
    const [direction, light, radiance, second, anchor0, anchor1] = textures.map((t) => t.createView());
    const view = { buffer: assets.view };
    const blackbody = { buffer: assets.blackbody };
    const sky = (to: GPUTextureView, from: GPUTextureView) =>
      bind(device, this.skyPipeline, [view, direction!, light!, to, blackbody, from]);
    const anchors: Pair<GPUTextureView> = [anchor0!, anchor1!];
    this.targets = {
      textures,
      anchors,
      trace: bind(device, this.tracePipelines.plain, [
        view,
        direction!,
        light!,
        assets.noise.createView(),
        assets.repeat,
        blackbody,
        this.clouds.view,
      ]),
      sky: [sky(radiance!, second!), sky(second!, radiance!)],
    };
    if (this.parts) this.parts.trace = null;
    this.post.resize(size, assets.view, radiance!, anchors);
    this.motion.forget();
  }

  /** One entry per sample and tile, in the order in which they are traced. */
  private writeParts(tiles: readonly Tile[], samples: number, centred: boolean): Parts {
    const { device } = this;
    const count = samples * tiles.length;
    if (!this.parts || this.parts.capacity < count) {
      this.parts?.buffer.destroy();
      const buffer = device.createBuffer({
        size: count * PART_STRIDE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const sky = bind(device, this.skyPipeline, [{ buffer, size: PART_BYTES }], 1);
      this.parts = { buffer, capacity: count, sky, trace: null };
    }
    const { parts } = this;
    const resource = { buffer: parts.buffer, size: PART_BYTES };
    parts.trace ??= this.targets!.anchors.map((anchor) =>
      bind(device, this.tracePipelines.plain, [resource, anchor], 1),
    ) as Pair<GPUBindGroup>;

    const data = new ArrayBuffer(count * PART_STRIDE);
    for (let i = 0; i < count; i++) {
      const sample = Math.floor(i / tiles.length);
      const tile = tiles[i % tiles.length]!;
      const offset = centred ? [0.5, 0.5] : subpixel(this.samples + sample);
      const at = i * PART_STRIDE;
      new Uint32Array(data, at, 2).set([tile.x, tile.y]);
      new Float32Array(data, at + 8, 4).set([...offset, diskShift(this.samples + sample), 1 / samples]);
      new Uint32Array(data, at + 24, 2).set([sample, (this.samples + sample) % 2]);
    }
    device.queue.writeBuffer(parts.buffer, 0, data);
    return parts;
  }

  /** Layout of `struct View` in view.wgsl. */
  private writeView(frame: Frame, camera: Camera, motion: Motion, canvasWidth: number, samples: number): void {
    const { width, height } = this.size;
    const { settings, pose, experiments } = frame;
    const { spin } = settings;
    const moving = experiments?.motion ?? hovering(pose.distance);
    // The step view shows work and not light, so it does not get darker during a fall
    const brightness = frame.showSteps ? 1 : (experiments?.brightness ?? 1);
    const inner = iscoRadius(spin);
    // The same supply of gas heats each radius as before (T goes with r^-3/4), and spin
    // only adds a hotter inner part. Its light would grow with closer^3 and drown the
    // rest, so the exposure makes up for a third of these stops.
    const closer = ISCO / inner;
    // With a lot of spin the innermost gas is so fast that patterns torn apart at its
    // pace would flicker everywhere else
    const flow = flowLayers(frame.flowTime, orbitalSpeed(Math.max(inner, FLOW_RADIUS), spin));
    const last = subpixel(this.samples + samples - 1);
    this.viewData.set([
      ...camera.position, settings.stepSize,
      ...camera.right, settings.maxSteps,
      ...camera.up, ESCAPE_RADIUS,
      ...camera.forward, 2 ** settings.exposure * brightness,
      width, height, ...camera.tanHalf,
      frame.showSteps ? 1 : 0,
      frame.markShadow ? movingShadowAngle(pose.distance, moving) : 0,
      this.frames % 4096,
      spin > 0 ? restEnergy(camera.position, spin) : moving.energy,
      inner, settings.diskOuterRadius, settings.diskThickness,
      frame.showSteps ? 0 : settings.diskDensity,
      settings.diskTemperature * closer ** 0.75, DISK_BRIGHTNESS * closer ** 2, settings.diskSamples, settings.turbulenceDetail,
      settings.beaming ? 1 : 0, width / canvasWidth, spin > 0 ? 0 : moving.infall, spin,
      ...flow.flatMap((layer) => [...layer.seed, layer.age]),
      ...flow.map((layer) => layer.weight), 0, 0,
      ...last, ...this.previousSubpixel,
      motion.flowStep, motion.stillFrames, motion.cameraStill ? 1 : 0, motion.usable ? 1 : 0,
      settings.bloom, this.grain, motion.holeShift, this.clouds.range[0],
      this.clouds.range[1], 0, 0, 0,
    ]);
    if (frame.markShadow && spin > 0) this.viewData.set(shadowEdge(camera.position, spin), VIEW_FLOATS - EDGE_ENTRIES);
    this.previousSubpixel = last;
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
  };
}
