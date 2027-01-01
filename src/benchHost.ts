import type { App } from './app';
import type { BenchFrame, BenchHost, FrameResult, HostInfo } from './bench/host';
import type { PixelSize } from './core/canvasSize';

/** The tile with the hole in it takes longer than the others, by about this factor. */
const UNEVENNESS = 2;

/** Lets the benchmark use the real renderer, so it measures what is on the screen otherwise. */
export class AppBenchHost implements BenchHost {
  constructor(private readonly app: App) {}

  async begin(size: Readonly<PixelSize>): Promise<void> {
    await this.app.lend(size);
  }

  async render({ settings, view, tiles }: BenchFrame): Promise<FrameResult> {
    const { timing, steps, submits } = this.app.drawLent(
      { pose: view.pose, settings, flowTime: view.seconds * settings.flowSpeed, showSteps: false, markShadow: false },
      { columns: 1, rows: tiles },
    );
    const [reading, count] = await Promise.all([timing, steps]);
    if (!reading || count === null) throw new Error('The GPU device was lost.');
    const { ms, estimated } = reading;
    return { gpuMs: ms, slowestSubmitMs: submits === 1 ? ms : (UNEVENNESS * ms) / submits, steps: count, estimated };
  }

  end(): void {
    this.app.takeBack();
  }

  describe(): HostInfo {
    return this.app.describe();
  }
}
