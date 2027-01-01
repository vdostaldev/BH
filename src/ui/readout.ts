import type { App } from '../app';
import { el } from './dom';

/** Live numbers: fps, GPU time, resolution. */
export class Readout {
  private readonly parts = [el('span'), el('span'), el('span')];
  readonly element = el('output', 'readout', ...this.parts);

  constructor(private readonly app: App) {}

  update(): void {
    const { fps, gpuTime, size } = this.app;
    const rate = fps === null ? '– fps' : `${fps.toFixed(0)} fps`;
    const gpu =
      gpuTime === null
        ? 'GPU –'
        : `GPU ${gpuTime.ms.toFixed(2)} ms${gpuTime.estimated ? ' estimated' : ''}`;
    const texts = [rate, gpu, `${size.width} × ${size.height}`];
    this.parts.forEach((part, i) => (part.textContent = texts[i]!));
  }
}
