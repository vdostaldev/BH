/**
 * Limits how many frames the GPU has queued. requestAnimationFrame keeps
 * firing at the display rate even when the GPU is slower. Without a limit the
 * queue grows, the picture lags behind, and the fps reading is wrong.
 */
export class FrameGate {
  private inFlight = 0;

  constructor(private readonly limit: number) {}

  enter(): boolean {
    if (this.inFlight >= this.limit) return false;
    this.inFlight++;
    return true;
  }

  leave(): void {
    this.inFlight--;
  }
}
