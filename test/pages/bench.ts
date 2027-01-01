// The benchmark interface with a simulated renderer, and the GPU timer and the
// step counter on a real one. Used by scripts/check-bench.cjs.
import '@fontsource/b612/latin-400.css';
import '@fontsource/b612/latin-700.css';
import '@fontsource/b612-mono/latin-400.css';
import '../../src/ui/style.css';
import { GpuTimer } from '../../src/gpu/timer';
import { StepCounter } from '../../src/gpu/stepCounter';
import countSource from '../../src/shaders/count.wgsl?raw';
import geodesicSource from '../../src/shaders/geodesic.wgsl?raw';
import { browserEnvironment } from '../../src/bench/environment';
import { RESOLUTION, benchView, quickPlan } from '../../src/bench/plan';
import { BenchRunner } from '../../src/bench/runner';
import { orbitCamera } from '../../src/core/camera';
import { launch, traceRay, type Vec3 } from '../../src/physics/schwarzschild';
import { BenchView } from '../../src/ui/benchView';
import { button, el } from '../../src/ui/dom';
import { FakeBench } from '../fakeBench';
import { TraceHost } from './traceHost';

const query = new URLSearchParams(location.search);

const channel = new MessageChannel();
const waiting: Array<() => void> = [];
channel.port1.onmessage = () => waiting.shift()?.();
const nextTask = () => new Promise<void>((resolve) => (waiting.push(resolve), channel.port2.postMessage(0)));
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

const fake = new FakeBench({
  // Gets slower as it warms up, with a little noise
  speed: (now) => {
    const warm = 1 - Math.exp(-Math.max(0, now - 60_000) / 90_000);
    const noise = 0.006 * Math.sin(now * 0.013) + 0.004 * Math.sin(now * 0.0071);
    return 2.1e10 * (1 - 0.21 * warm + noise) * Number(query.get('speed') ?? 1);
  },
  wait: query.has('slow') ? nextFrame : nextTask,
});
const view = new BenchView(fake, { page: fake });

const panel = el('aside', 'panel', el('div', 'scroll', view.element));
// The real page has its own buttons for this, see src/ui/panel.ts
const root = document.documentElement;
root.dataset.panel = 'open';
const toggle = button('Close panel', () => (root.dataset.panel = root.dataset.panel === 'open' ? 'closed' : 'open'), 'toggle');
toggle.style.cssText = 'position: fixed; z-index: 9; top: 12px; right: 12px; width: 112px; height: 44px';
const readout = el('output', 'readout', '119 fps   GPU 4.10 ms   2420 × 1668');
document.querySelector('#interface')!.append(readout, toggle, panel, view.bar);

async function gpuDevice(): Promise<GPUDevice> {
  const adapter = await navigator.gpu.requestAdapter();
  const features = ['timestamp-query' as const].filter((f) => adapter!.features.has(f));
  const device = await adapter!.requestDevice({ requiredFeatures: features });
  device.addEventListener('uncapturederror', (event) => problems.push(event.error.message));
  return device;
}
const problems: string[] = [];

/** Calibrates on the GPU, with timestamps changed on the way to the page. */
async function calibrate(change: 'none' | 'ticks' | 'broken' | 'off') {
  const device = await gpuDevice();
  const original = GPUBuffer.prototype.getMappedRange;
  if (change === 'ticks' || change === 'broken')
    GPUBuffer.prototype.getMappedRange = function (...range) {
      const times = new BigUint64Array(original.apply(this, range));
      times.forEach((t, i) => {
        if (t > 0n) times[i] = change === 'ticks' ? (t * 3n) / 125n : 1_000_000n + BigInt(i) * 15_000n;
      });
      return times.buffer;
    };
  const submits: number[] = [];
  const submit = device.queue.submit.bind(device.queue);
  device.queue.submit = (commands) => {
    const from = performance.now();
    submit(commands);
    void device.queue.onSubmittedWorkDone().then(() => submits.push(performance.now() - from));
  };
  const from = performance.now();
  const timer = new GpuTimer(device, change !== 'off');
  await timer.calibrate();
  const took = performance.now() - from;
  GPUBuffer.prototype.getMappedRange = original;
  return { label: timer.label, diagnostics: timer.diagnostics, longest: Math.max(0, ...submits), took, problems };
}

const WIDTH = 61; // Not a multiple of the workgroup, so some invocations have no pixel
const HEIGHT = 50;

/** Counts steps the way the tracing pass will, and adds them up pixel by pixel as a check. */
async function countSteps() {
  const device = await gpuDevice();
  const counter = new StepCounter(device);
  const steps = device.createBuffer({
    size: WIDTH * HEIGHT * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const readback = device.createBuffer({
    size: WIDTH * HEIGHT * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const layout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }],
  });
  const module = device.createShaderModule({
    code: `${geodesicSource}${countSource.replace('@group(2)', '@group(1)')}
      @group(0) @binding(0) var<storage, read_write> steps: array<u32>;
      override row = 0u;

      @compute @workgroup_size(8, 8)
      fn trace(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) index: u32) {
        let p = vec2u(id.x, id.y + row);
        var taken = 0u;
        if (p.x < ${WIDTH}u && p.y < ${HEIGHT}u) {
          let x = vec3f(0.0, 0.0, 14.0);
          let direction = normalize(vec3f((vec2f(p) - vec2f(30.0, 25.0)) * 0.016, -1.0));
          taken = traceRay(x, launch(x, direction), 0.15, 300u, 100.0).steps;
          steps[p.y * ${WIDTH}u + p.x] = taken;
        }
        countSteps(taken, index);
      }

      // 2^31 per workgroup, to pass the range of 32 bits
      @compute @workgroup_size(64)
      fn overflow(@builtin(local_invocation_index) index: u32) {
        countSteps(33554432u, index);
      }`,
  });
  const pipeline = (entryPoint: string, row?: number) =>
    device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout, counter.layout] }),
      compute: { module, entryPoint, ...(row === undefined ? {} : { constants: { row } }) },
    });
  const bindings = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: steps } }] });
  const run = (encoder: GPUCommandEncoder, p: GPUComputePipeline, x: number, y = 1) => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(p);
    pass.setBindGroup(0, bindings);
    pass.setBindGroup(1, counter.bindGroup);
    pass.dispatchWorkgroups(x, y);
    pass.end();
  };

  // Two frames in flight, each in two tiles with a submit of its own
  const top = pipeline('trace', 0);
  const bottom = pipeline('trace', 24);
  const frame = () => {
    const first = device.createCommandEncoder();
    counter.clear(first);
    run(first, top, Math.ceil(WIDTH / 8), 3);
    device.queue.submit([first.finish()]);
    const last = device.createCommandEncoder();
    run(last, bottom, Math.ceil(WIDTH / 8), 4);
    const ticket = counter.copy(last);
    last.copyBufferToBuffer(steps, 0, readback, 0, readback.size);
    device.queue.submit([last.finish()]);
    return counter.read(ticket);
  };
  const counted = await Promise.all([frame(), frame()]);
  await readback.mapAsync(GPUMapMode.READ);
  const expected = new Uint32Array(readback.getMappedRange()).reduce((a, b) => a + b, 0);

  const encoder = device.createCommandEncoder();
  counter.clear(encoder);
  run(encoder, pipeline('overflow'), 5);
  const ticket = counter.copy(encoder);
  device.queue.submit([encoder.finish()]);
  return { counted, expected, large: await counter.read(ticket), problems };
}

/** Steps of the first stage, estimated on the CPU from every 40th pixel in both directions. */
function expectedSteps(): number {
  const { width, height } = RESOLUTION;
  const camera = orbitCamera(benchView(0).pose, width / height);
  const { stepSize, maxSteps } = quickPlan().stages[0]!.settings;
  let sum = 0;
  let rays = 0;
  for (let y = 20; y < height; y += 40)
    for (let x = 20; x < width; x += 40) {
      const [u, v] = [(2 * x) / width - 1, 1 - (2 * y) / height];
      const d = camera.forward.map(
        (f, i) => f + u * camera.tanHalf[0] * camera.right[i]! + v * camera.tanHalf[1] * camera.up[i]!,
      );
      const length = Math.hypot(...d);
      const direction = d.map((c) => c / length) as Vec3;
      sum += traceRay(camera.position, launch(camera.position, direction), { stepSize, maxSteps, escapeRadius: 100 }).steps;
      rays++;
    }
  return (sum / rays) * width * height;
}

/** A quick run with real frames, real timing and the real page, hidden once on the way. */
async function realRun() {
  const device = await gpuDevice();
  const tiles: number[] = [];
  const host = await TraceHost.create(device);
  const render = host.render.bind(host);
  host.render = (frame) => (tiles.push(frame.tiles), render(frame));
  const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  setTimeout(setHidden, 4000, true);
  setTimeout(setHidden, 4600, false);
  const run = await new BenchRunner(host, browserEnvironment).run('quick');
  return { run, tiles, expected: expectedSteps(), problems };
}

Object.assign(window, { calibrate, countSteps, fake, realRun });
