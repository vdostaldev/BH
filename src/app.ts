import { fitCanvas, type PixelSize } from './core/canvasSize';
import type { ErrorLog } from './core/errorLog';
import { FrameGate } from './core/frameGate';
import { FrameStats, detectDisplayRate } from './core/frameStats';
import type { PoseSource } from './core/orbit';
import type { Settings } from './core/settings';
import type { TileGrid } from './core/tiles';
import type { HostInfo } from './bench/host';
import { Experiments } from './experiments';
import { StartupError, createGpuContext, type GpuContext } from './gpu/context';
import { ShaderError, compileShader } from './gpu/shader';
import { Renderer, type Drawn, type Frame } from './gpu/renderer';
import { GpuTimer } from './gpu/timer';

const LONGEST_STEP_MS = 100;
const FRAMES_IN_FLIGHT = 2;

export function logException(log: ErrorLog, error: unknown): void {
  if (error instanceof ShaderError) log.add('shader', error.message, error.detail);
  else if (error instanceof StartupError) log.add('startup', error.message);
  else if (error instanceof Error) log.add('javascript', `${error.name}: ${error.message}`, error.stack);
  else log.add('javascript', String(error));
}

/** Owns the GPU device, the frame loop and the numbers shown in the readout. */
export class App {
  gpu: GpuContext | null = null;
  /** Size of the traced picture. */
  size: PixelSize = { width: 0, height: 0 };
  view = { showSteps: false, markShadow: false };
  readonly experiments = new Experiments();
  private timer: GpuTimer | null = null;
  private renderer: Renderer | null = null;
  private canvasContext: GPUCanvasContext | null = null;
  private frameRequest = 0;
  private lastTime: number | null = null;
  private flowTime = 0;
  private starting = false;
  /** Size of the picture while the benchmark has the renderer. */
  private lentSize: PixelSize | null = null;
  private gate = new FrameGate(FRAMES_IN_FLIGHT);
  private readonly displayStats = new FrameStats(1000);
  private readonly drawnStats = new FrameStats(1000);

  constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly log: ErrorLog,
    private readonly onStateChange: () => void,
    /** Changed from outside at any time, so it is read again every frame. */
    readonly settings: Settings,
    /** Can be swapped while running, for a flight or a benchmark path. */
    public camera: PoseSource,
  ) {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pause();
      else this.resume();
    });
  }

  /** False after a lost device, a failed start or an exception in a frame. */
  get healthy(): boolean {
    return this.starting || this.renderer !== null;
  }

  /** Frames actually drawn per second, not callbacks of the display loop. */
  get fps(): number | null {
    return this.drawnStats.fps();
  }

  get displayRate(): number | null {
    return detectDisplayRate(this.displayStats.intervals());
  }

  get gpuTime(): { ms: number; estimated: boolean } | null {
    const ms = this.timer?.milliseconds() ?? null;
    return ms === null || !this.timer ? null : { ms, estimated: this.timer.estimated };
  }

  /** How GPU time is measured and what the check against the clock gave. */
  get gpuTiming(): string | null {
    return this.timer?.diagnostics ?? null;
  }

  async start(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    this.halt();
    this.gpu?.release();
    this.gpu = null;
    try {
      const gpu = await createGpuContext(this.log, () => this.halt());
      this.gpu = gpu;
      const format = navigator.gpu.getPreferredCanvasFormat();
      const renderer = await Renderer.create(gpu.device, format);
      const context = this.canvas.getContext('webgpu');
      if (!context) throw new StartupError('The canvas refused a WebGPU context.');
      context.configure({ device: gpu.device, format, alphaMode: 'opaque' });
      this.canvasContext = context;
      const timer = new GpuTimer(gpu.device, gpu.hasTimestamps);
      await timer.calibrate();
      this.timer = timer;
      this.gate = new FrameGate(FRAMES_IN_FLIGHT);
      this.size = { width: 0, height: 0 };
      this.renderer = renderer;
    } catch (error) {
      logException(this.log, error);
    } finally {
      this.starting = false;
    }
    if (!document.hidden) this.resume();
    this.onStateChange();
  }

  /** Stops the normal loop and gives the renderer to the benchmark, with a picture of this size. */
  async lend(size: Readonly<PixelSize>): Promise<void> {
    const { renderer, gpu, canvas } = this;
    if (!renderer || !gpu) throw new Error('The GPU is not running.');
    this.lentSize = { ...size };
    this.pause();
    await gpu.device.queue.onSubmittedWorkDone();
    // The canvas gets this size too, so that showing the picture is the same work on every device
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.classList.add('lent');
    renderer.resize({ ...size });
    renderer.resetHistory();
    this.size = { ...size };
    this.resetStats();
  }

  /** One frame for the benchmark, counting its steps. Only after `lend`. */
  drawLent(frame: Frame, tiles: TileGrid): Drawn {
    const { renderer, timer, canvasContext, lentSize } = this;
    if (!renderer || !timer || !canvasContext || !lentSize) throw new Error('The GPU device was lost.');
    renderer.fixTileGrid(tiles);
    this.drawnStats.push(performance.now());
    const drawn = renderer.draw(canvasContext.getCurrentTexture().createView(), lentSize.width, frame, timer, true);
    if (!drawn) throw new Error('The renderer has no targets.');
    return drawn;
  }

  takeBack(): void {
    this.lentSize = null;
    this.canvas.classList.remove('lent');
    this.renderer?.fixTileGrid(null);
    this.renderer?.resetHistory();
    // The next frame sets the size again
    this.size = { width: 0, height: 0 };
    if (!document.hidden) this.resume();
  }

  describe(): HostInfo {
    const info = this.gpu?.adapter.info;
    const names = [info?.vendor, info?.architecture, info?.device, info?.description];
    return {
      device: [...new Set(names)].filter(Boolean).join(', ') || 'not named',
      build: __BUILD_COMMIT__,
      timing: { label: this.timer?.label ?? 'estimated', diagnostics: this.timer?.diagnostics ?? '' },
    };
  }

  /** Compiles a broken shader through the normal path, to show what an error looks like. */
  async raiseShaderError(): Promise<void> {
    if (!this.gpu) return;
    const broken = '@compute @workgroup_size(1)\nfn main() {\n  let mass = horizon * 2.0;\n}\n';
    try {
      await compileShader(this.gpu.device, 'selftest.wgsl', broken);
    } catch (error) {
      logException(this.log, error);
    }
  }

  /** Destroys the device without announcing it, so it counts as a real loss. */
  dropDevice(): void {
    this.gpu?.device.destroy();
  }

  private pause(): void {
    cancelAnimationFrame(this.frameRequest);
    this.frameRequest = 0;
  }

  private resume(): void {
    if (this.frameRequest || !this.renderer || this.lentSize) return;
    this.resetStats();
    this.lastTime = null;
    this.frameRequest = requestAnimationFrame(this.frame);
  }

  private halt(): void {
    this.pause();
    this.renderer = null;
    this.timer = null;
    this.resetStats();
    this.onStateChange();
  }

  private resetStats(): void {
    this.displayStats.reset();
    this.drawnStats.reset();
  }

  private readonly frame = (time: number): void => {
    try {
      this.render(time);
      this.frameRequest = requestAnimationFrame(this.frame);
    } catch (error) {
      logException(this.log, error);
      this.halt();
    }
  };

  private render(time: number): void {
    const { renderer, timer, gpu, gate, canvasContext } = this;
    if (!renderer || !timer || !gpu || !canvasContext) return;

    this.displayStats.push(time);
    if (!gate.enter()) return;
    this.drawnStats.push(time);
    // The camera gets the real time, otherwise coasting would depend on the frame rate
    const elapsed = this.lastTime === null ? 0 : (time - this.lastTime) / 1000;
    this.lastTime = time;

    const box = this.canvas.getBoundingClientRect();
    const experiments = this.experiments.step({
      seconds: Math.min(elapsed, LONGEST_STEP_MS / 1000),
      orbit: this.camera.advance(elapsed),
      width: box.width,
      height: box.height,
      settings: this.settings,
    });
    this.flowTime += experiments.gasTime;
    const limit = gpu.device.limits.maxTextureDimension2D;
    const shown = fitCanvas(box.width, box.height, window.devicePixelRatio, limit);
    const traced = fitCanvas(shown.width, shown.height, this.settings.renderScale, limit);
    if (shown.width !== this.canvas.width || shown.height !== this.canvas.height) {
      this.canvas.width = shown.width;
      this.canvas.height = shown.height;
    }
    if (traced.width !== this.size.width || traced.height !== this.size.height) {
      renderer.resize(traced);
      this.size = traced;
    }
    renderer.draw(
      canvasContext.getCurrentTexture().createView(),
      shown.width,
      {
        pose: experiments.pose,
        settings: this.settings,
        flowTime: this.flowTime,
        experiments,
        ...this.view,
      },
      timer,
    );
    // Rejects only when the device is lost, which is reported elsewhere
    gpu.device.queue.onSubmittedWorkDone().then(
      () => gate.leave(),
      () => {},
    );
  }
}
