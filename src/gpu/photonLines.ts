import { orbitCamera } from '../core/camera';
import type { PixelSize } from '../core/canvasSize';
import type { ExperimentsFrame, Fan } from '../experiments';
import { horizonRadius } from '../physics/kerr';
import type { Vec3 } from '../physics/schwarzschild';
import source from '../shaders/photonLines.wgsl?raw';
import { buildPipeline, compileShader } from './shader';

/** Both ends with their times, and the colour. */
const FLOATS = 12;
const UNIFORM_FLOATS = 20;
/** The same as --signal, --ink and --quiet in style.css. */
const CAPTURED = [0xb5 / 255, 0x32 / 255, 0x1b / 255, 1];
const ESCAPED = [0xe8 / 255, 0xe3 / 255, 0xd5 / 255, 1];
const HORIZON = [0xa8 / 255, 0xa4 / 255, 0x98 / 255, 1];
const HORIZON_SEGMENTS = 96;

/**
 * Draws the rays of photon mode over the finished picture. This happens on the GPU and
 * not on a second canvas on top, so lines and picture always belong to the same frame,
 * and no further layer of the size of the screen has to be blended in. WebGPU lines are
 * one pixel wide, so every segment is a thin rectangle.
 *
 * The paths are uploaded once. How far the light has come is decided in the shader.
 */
export class PhotonLines {
  private readonly uniforms: GPUBuffer;
  private readonly bindings: GPUBindGroup;
  private segments: GPUBuffer | null = null;
  private count = 0;
  private uploaded: Fan['photons'] | null = null;

  private constructor(
    private readonly device: GPUDevice,
    private readonly pipeline: GPURenderPipeline,
    layout: GPUBindGroupLayout,
  ) {
    this.uniforms = device.createBuffer({
      label: 'photon lines',
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.bindings = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: { buffer: this.uniforms } }],
    });
  }

  static async create(device: GPUDevice, canvasFormat: GPUTextureFormat): Promise<PhotonLines> {
    const module = await compileShader(device, 'photonLines.wgsl', source);
    const layout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
    });
    const pipeline = await buildPipeline(
      'photonLines.wgsl',
      device.createRenderPipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: {
          module,
          entryPoint: 'vertexMain',
          buffers: [
            {
              arrayStride: FLOATS * 4,
              stepMode: 'instance',
              attributes: [0, 1, 2].map((i) => ({ shaderLocation: i, offset: i * 16, format: 'float32x4' as const })),
            },
          ],
        },
        primitive: { topology: 'triangle-strip' },
        fragment: {
          module,
          entryPoint: 'fragmentMain',
          targets: [
            {
              format: canvasFormat,
              blend: {
                color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
      }),
    );
    return new PhotonLines(device, pipeline, layout);
  }

  /** `traced` only gives the shape of the picture. */
  draw(
    encoder: GPUCommandEncoder,
    target: GPUTextureView,
    canvasWidth: number,
    traced: PixelSize,
    { pose, fan, width }: ExperimentsFrame,
  ): void {
    if (!fan) return;
    if (fan.photons !== this.uploaded) this.upload(fan);
    const aspect = traced.width / traced.height;
    const { right, up, forward, position, tanHalf } = orbitCamera(pose, aspect);
    this.device.queue.writeBuffer(
      this.uniforms,
      0,
      new Float32Array([
        ...right, position[0],
        ...up, position[1],
        ...forward, position[2],
        ...tanHalf, canvasWidth, canvasWidth / aspect,
        canvasWidth / width, fan.time, fan.opacity, fan.spin,
      ]),
    );
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindings);
    pass.setVertexBuffer(0, this.segments);
    pass.draw(4, this.count, 0);
    pass.draw(4, this.count, 4);
    pass.end();
  }

  private upload(fan: Fan): void {
    const data: number[] = [];
    const add = (path: ArrayLike<number>, colour: number[]) => {
      for (let i = 4; i < path.length; i += 4)
        data.push(...Array.from({ length: 8 }, (_, k) => path[i - 4 + k]!), ...colour);
    };
    add(horizon(fan.normal, fan.spin), HORIZON);
    // The rays that fall in are fewer where both run side by side, so they go on top
    for (const fate of ['escaped', 'captured'] as const)
      for (const photon of fan.photons)
        if (photon.fate === fate) add(photon.path, fate === 'captured' ? CAPTURED : ESCAPED);

    this.segments?.destroy();
    this.segments = this.device.createBuffer({
      label: 'photon lines',
      size: data.length * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(this.segments, 0, new Float32Array(data));
    this.count = data.length / FLOATS;
    this.uploaded = fan.photons;
  }
}

/**
 * Outline of the horizon in the plane of the fan, where the rays that fall in end: a
 * circle of radius 1, or with spin an ellipse, smaller and a little flattened. All of
 * it is there at time 0.
 */
function horizon(normal: Vec3, spin: number): number[] {
  const size = Math.hypot(...normal);
  const n = normal.map((v) => v / size) as Vec3;
  // Two directions in the plane. The fan never lies flat enough for the first to vanish
  const level = Math.hypot(n[2], n[0]) || 1;
  const a: Vec3 = level < 1e-3 ? [1, 0, 0] : [n[2] / level, 0, -n[0] / level];
  const b: Vec3 = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]];
  const radius = horizonRadius(spin);
  const wide = Math.hypot(radius, spin / 2);
  const high = Math.hypot(radius, (spin / 2) * n[1]);
  const points: number[] = [];
  for (let i = 0; i <= HORIZON_SEGMENTS; i++) {
    const turn = (2 * Math.PI * i) / HORIZON_SEGMENTS;
    points.push(...a.map((v, k) => wide * Math.cos(turn) * v + high * Math.sin(turn) * b[k]!), 0);
  }
  return points;
}
