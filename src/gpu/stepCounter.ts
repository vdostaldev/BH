const BYTES = 8;

export function joinCount(low: number, high: number): number {
  return high * 2 ** 32 + low;
}

/**
 * The buffer that count.wgsl adds to, and its readback. Per frame:
 *
 *   counter.clear(firstEncoder)
 *   pass.setBindGroup(2, counter.bindGroup)   for the tracing, in every tile
 *   const ticket = counter.copy(lastEncoder)
 *   queue.submit(...)
 *   const steps = await counter.read(ticket)
 *
 * The queue runs in order, so frames in flight do not disturb each other.
 */
export class StepCounter {
  /** Second bind group layout of the tracing pipeline. */
  readonly layout: GPUBindGroupLayout;
  readonly bindGroup: GPUBindGroup;
  private readonly count: GPUBuffer;
  private readonly free: GPUBuffer[] = [];

  constructor(private readonly device: GPUDevice) {
    this.layout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }],
    });
    this.count = device.createBuffer({
      label: 'step count',
      size: BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    this.bindGroup = device.createBindGroup({
      layout: this.layout,
      entries: [{ binding: 0, resource: { buffer: this.count } }],
    });
  }

  clear(encoder: GPUCommandEncoder): void {
    encoder.clearBuffer(this.count);
  }

  copy(encoder: GPUCommandEncoder): GPUBuffer {
    const ticket =
      this.free.pop() ??
      this.device.createBuffer({ size: BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    encoder.copyBufferToBuffer(this.count, 0, ticket, 0, BYTES);
    return ticket;
  }

  /** Call after the submit. Rejects if the device is lost. */
  async read(ticket: GPUBuffer): Promise<number> {
    await ticket.mapAsync(GPUMapMode.READ);
    const [low, high] = new Uint32Array(ticket.getMappedRange());
    const steps = joinCount(low!, high!);
    ticket.unmap();
    this.free.push(ticket);
    return steps;
  }
}
