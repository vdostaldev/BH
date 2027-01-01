import { MOST_CLOUDS, PARCELS, STRIDE, cloudTemperature, parcelShape, type Cloud } from '../physics/cloud';
import { iscoRadius } from '../physics/kerr';
import commonSource from '../shaders/cloudCommon.wgsl?raw';
import mapSource from '../shaders/cloudMap.wgsl?raw';
import { buildPipeline, compileShader } from './shader';

/** Angle and log r in nearly equal steps, 0.7° and 1.4%. */
const SIZE = { width: 512, height: 256 };
const FORMAT = 'rgba16float';
/** Of one parcel in the buffer: its state, temperature, mass and shape. */
const FLOATS = STRIDE + 5;

/**
 * Map of the gas clouds in the plane of the disk. Asking all parcels at every step
 * of every ray would be far too slow, so each frame they are drawn into a small
 * texture once, and the ray tracer looks the gas up there.
 */
export class CloudMap {
  readonly view: GPUTextureView;
  /** Smallest and largest radius with gas in it, or 0 and 0 without any. */
  range: [number, number] = [0, 0];
  private count = 0;
  private readonly buffer: GPUBuffer;
  private readonly data = new Float32Array(MOST_CLOUDS * PARCELS * FLOATS);

  private constructor(
    private readonly device: GPUDevice,
    private readonly pipeline: GPURenderPipeline,
  ) {
    this.view = device
      .createTexture({
        label: 'gas clouds',
        size: SIZE,
        format: FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })
      .createView();
    this.buffer = device.createBuffer({
      label: 'gas clouds',
      size: this.data.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
  }

  static async create(device: GPUDevice): Promise<CloudMap> {
    const module = await compileShader(device, 'cloudMap.wgsl', [commonSource, mapSource].join('\n'));
    const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one', operation: 'add' };
    const pipeline = await buildPipeline(
      'cloudMap.wgsl',
      device.createRenderPipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [] }),
        vertex: {
          module,
          entryPoint: 'vertexMain',
          buffers: [
            {
              arrayStride: FLOATS * 4,
              stepMode: 'instance',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: STRIDE * 4, format: 'float32x2' },
                { shaderLocation: 2, offset: (STRIDE + 2) * 4, format: 'float32x3' },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fragmentMain',
          targets: [{ format: FORMAT, blend: { color: add, alpha: add } }],
        },
      }),
    );
    return new CloudMap(device, pipeline);
  }

  /** Takes over the parcels of this frame. Call before `draw`. */
  update(clouds: readonly Cloud[], spin: number): void {
    const inner = iscoRadius(spin);
    let count = 0;
    let [low, high] = [Infinity, 0];
    for (const cloud of clouds)
      for (let i = 0; i < cloud.parcels.length; i += STRIDE) {
        const r = cloud.parcels[i]!;
        if (!r) continue;
        const at = count * FLOATS;
        this.data.set(cloud.parcels.subarray(i, i + STRIDE), at);
        this.data.set([cloudTemperature(r, cloud.age, inner), cloud.mass, ...parcelShape(cloud, i / STRIDE)], at + STRIDE);
        low = Math.min(low, r);
        high = Math.max(high, r);
        count++;
      }
    this.count = count;
    // Spots reach further in and out, those far from each other more than others
    this.range = count ? [Math.max(0.5, 0.8 * low), 1.25 * high] : [0, 0];
    if (count) this.device.queue.writeBuffer(this.buffer, 0, this.data, 0, count * FLOATS);
  }

  draw(encoder: GPUCommandEncoder): void {
    if (!this.count) return;
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.view, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setVertexBuffer(0, this.buffer);
    pass.draw(12, this.count);
    pass.end();
  }

}
