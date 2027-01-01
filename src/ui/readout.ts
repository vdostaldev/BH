import type { App } from '../app';
import { el } from './dom';

/** Live numbers: fps, GPU time, resolution. */
export class Readout {
  readonly element = el('output', 'readout');

  constructor(private readonly app: App) {}

  update(): void {
    const { fps, gpuTime, size } = this.app;
    const rate = fps === null ? '– fps' : `${fps.toFixed(0)} fps`;
    const gpu =
      gpuTime === null
        ? 'GPU –'
        : `GPU ${gpuTime.ms.toFixed(2)} ms${gpuTime.estimated ? ' estimated' : ''}`;
    this.element.textContent = `${rate}   ${gpu}   ${size.width} × ${size.height}`;
  }
}
