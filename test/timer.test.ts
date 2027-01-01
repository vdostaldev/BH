import { afterEach, describe, expect, test, vi } from 'vitest';
import { GpuTimer } from '../src/gpu/timer';
import {
  TICK_SCALE,
  contradiction,
  estimateGpuMs,
  judge,
  passDurations,
  type Sample,
} from '../src/gpu/timestamps';
import { FakeGpu, nanoseconds, type FakeBehaviour } from './fakeGpu';

describe('passDurations', () => {
  const compute = { kind: 'compute', begin: 1_000_000n, end: 5_000_000n } as const;
  const render = { kind: 'render', begin: 5_200_000n, end: 5_500_000n } as const;

  test('gives the span over all passes and each kind on its own', () => {
    expect(passDurations([compute, render])).toEqual({ span: 4.5, compute: 4, render: 0.3 });
  });

  test('does not count overlapping passes twice', () => {
    const second = { kind: 'compute', begin: 3_000_000n, end: 7_000_000n } as const;
    expect(passDurations([compute, second]).compute).toBe(6);
  });

  test('leaves the gap between compute passes out', () => {
    const second = { kind: 'compute', begin: 8_000_000n, end: 9_000_000n } as const;
    expect(passDurations([compute, second])).toEqual({ span: 8, compute: 5, render: null });
  });

  test('a zero was never written, so it gives no reading', () => {
    expect(passDurations([{ ...compute, end: 0n }, render])).toEqual({ span: null, compute: null, render: 0.3 });
  });

  test('an end before the beginning gives no reading', () => {
    expect(passDurations([{ ...compute, end: 500_000n }]).compute).toBeNull();
  });

  test('keeps a duration of zero, which is normal when the browser rounds', () => {
    expect(passDurations([{ ...compute, end: compute.begin }]).compute).toBe(0);
  });
});

describe('estimateGpuMs', () => {
  test('is the time from submit to completion when the GPU was idle', () => {
    expect(estimateGpuMs({ submitted: 100, previousDone: 90, done: 112 })).toBe(12);
  });

  test('does not count waiting behind the previous frame', () => {
    expect(estimateGpuMs({ submitted: 100, previousDone: 130, done: 160 })).toBe(30);
  });
});

describe('judge', () => {
  const load = (wall: number, span: number | null, compute: number | null = span): Sample[] =>
    [0.98, 1, 1.03].map((k) => ({
      wall: wall * k + 1,
      span: span === null ? null : span * k,
      compute: compute === null ? null : compute * k,
      render: 0.1,
    }));

  test('takes timestamps that agree with the clock as they are', () => {
    expect(judge(load(16, 15.8), load(48, 47.5), 1)).toMatchObject({ source: 'span', scale: 1 });
  });

  test('converts ticks when both loads give the ratio of a 24 MHz counter', () => {
    const verdict = judge(load(16, 0.384), load(48, 1.152), 1);
    expect(verdict).toMatchObject({ source: 'span', scale: 125 / 3 });
    expect(verdict.ratios.span!.slope).toBeCloseTo(TICK_SCALE, 0);
  });

  test('does not convert when only one load happens to give that ratio', () => {
    expect(judge(load(16, 0.384), load(48, 0.384), 1).source).toBeNull();
  });

  test('is not misled when the callback takes longer for an empty load', () => {
    // Measured in Chromium with timestamps turned into ticks
    const verdict = judge(load(11.8, 0.284), load(34.3, 0.82), 2.6);
    expect(verdict.scale).toBe(TICK_SCALE);
  });

  test('rejects times that grow right but start from a wrong offset', () => {
    expect(judge(load(16, 46), load(64, 94), 1).source).toBeNull();
  });

  test('does not guess any other factor', () => {
    expect(judge(load(16, 8), load(48, 24), 1).source).toBeNull();
    expect(judge(load(16, 0.5), load(48, 1.5), 1).source).toBeNull();
  });

  test('falls back to the compute passes when only they agree', () => {
    expect(judge(load(16, 0.03, 15.8), load(48, 0.03, 47.5), 1)).toMatchObject({ source: 'compute', scale: 1 });
  });

  test('trusts nothing that was not written or is zero', () => {
    expect(judge(load(16, null), load(48, null), 1).source).toBeNull();
    expect(judge(load(16, 0), load(48, 0), 1).source).toBeNull();
  });
});

describe('contradiction', () => {
  test('accepts timestamps a little below the clock', () => {
    expect(contradiction(5, 6.5, 1)).toBe(false);
  });

  test('a frame cannot take almost no time if the clock says 5 ms', () => {
    expect(contradiction(0.03, 6, 1)).toBe(true);
  });

  test('the GPU cannot be busy for longer than the clock says', () => {
    expect(contradiction(30, 10, 1)).toBe(true);
  });

  test('says nothing about very short frames, where the callback delay dominates', () => {
    expect(contradiction(0.1, 4, 2)).toBe(false);
  });
});

describe('GpuTimer', () => {
  afterEach(() => vi.restoreAllMocks());

  async function calibrated(behaviour: Partial<FakeBehaviour>, hasTimestamps = true) {
    const gpu = new FakeGpu(behaviour);
    vi.spyOn(performance, 'now').mockImplementation(() => gpu.now);
    const device = gpu.device;
    const timer = new GpuTimer(device, hasTimestamps);
    await timer.calibrate();
    const frame = async (ms: number) => {
      gpu.setFrame(ms);
      timer.beginFrame();
      const encoder = device.createCommandEncoder();
      encoder.beginComputePass(timer.computePass()).end();
      encoder.beginRenderPass({ colorAttachments: [], ...timer.renderPass() }).end();
      timer.resolve(encoder);
      device.queue.submit([encoder.finish()]);
      return timer.afterSubmit();
    };
    return { gpu, timer, frame };
  }

  const ticks: FakeBehaviour['stamp'] = (_, begin, end) => ({
    begin: BigInt(Math.round(begin / TICK_SCALE)),
    end: BigInt(Math.round(end / TICK_SCALE)),
  });

  /** What the iPad showed: 0.03 ms, whatever the frame. */
  const tooShort = { begin: 1_000_000n, end: 1_030_000n };

  test('uses nanosecond timestamps as they are', async () => {
    const { timer, frame } = await calibrated({});
    expect(timer.estimated).toBe(false);
    expect(timer.label).toBe('timestamp-query');
    const reading = await frame(4);
    expect(reading!.estimated).toBe(false);
    expect(reading!.ms).toBeCloseTo(4.1, 2);
  });

  test('converts ticks of a 24 MHz counter and says so', async () => {
    const { timer, frame } = await calibrated({ stamp: ticks });
    expect(timer.label).toBe('timestamp-query, ticks converted');
    expect((await frame(4))!.ms).toBeCloseTo(4.1, 2);
    expect(timer.diagnostics).toMatch(/41\.\d/);
  });

  test.each([1, TICK_SCALE])('finds the unit with a clock of 1 ms and uneven callbacks (1 tick = %d ns)', async (unit) => {
    for (let i = 0; i < 40; i++) {
      // Different phases of the clock, and GPUs of different speed
      let seed = i * 7919 + 1;
      const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
      const gpu = new FakeGpu({
        stamp: (_, begin, end) => ({ begin: BigInt(Math.round(begin / unit)), end: BigInt(Math.round(end / unit)) }),
        callbackMs: (work) => (work < 1 ? 2.5 : 1) + random() * 1.5,
        msPerIteration: 0.0005 * 1.2 ** i,
      });
      gpu.now += random();
      vi.spyOn(performance, 'now').mockImplementation(() => Math.floor(gpu.now));
      const timer = new GpuTimer(gpu.device, true);
      await timer.calibrate();
      const label = unit === 1 ? 'timestamp-query' : 'timestamp-query, ticks converted';
      expect(timer.label, timer.diagnostics).toBe(label);
      expect(Math.max(...gpu.submits)).toBeLessThan(100);
      vi.restoreAllMocks();
    }
  });

  test('measures the compute passes when the end of the render pass is wrong', async () => {
    // As if the end were taken after the vertex stage, which runs early
    const stamp: FakeBehaviour['stamp'] = (kind, begin, end) =>
      kind === 'compute' ? nanoseconds(kind, begin, end) : { begin: 1n, end: BigInt(Math.round(begin)) };
    const { timer, frame } = await calibrated({ stamp });
    expect(timer.label).toBe('timestamp-query, compute passes only');
    expect((await frame(4))!.ms).toBeCloseTo(4, 2);
  });

  test('falls back to the estimate when timestamps make no sense, and keeps the raw values', async () => {
    const { timer, frame } = await calibrated({ stamp: () => tooShort });
    expect(timer.estimated).toBe(true);
    expect(timer.label).toBe('estimated');
    expect(timer.diagnostics).toMatch(/0\.0\d/);
    const reading = await frame(4);
    expect(reading!.estimated).toBe(true);
    expect(reading!.ms).toBeCloseTo(5.6, 1);
  });

  test('accepts timestamps rounded to 1 ms, and the mean stays right', async () => {
    const round = (ns: number) => BigInt(Math.floor(ns / 1e6) * 1_000_000);
    const { timer, frame } = await calibrated({
      stamp: (_, begin, end) => ({ begin: round(begin), end: round(end) }),
      callbackMs: 1.37,
    });
    expect(timer.estimated).toBe(false);
    for (let i = 0; i < 30; i++) await frame(0.5);
    expect(timer.milliseconds()).toBeGreaterThan(0.3);
    expect(timer.milliseconds()).toBeLessThan(0.9);
  });

  test('stops trusting timestamps that only fail on real frames', async () => {
    let broken = false;
    const stamp: FakeBehaviour['stamp'] = (kind, begin, end) =>
      broken ? tooShort : nanoseconds(kind, begin, end);
    const { timer, frame } = await calibrated({ stamp });
    expect(timer.estimated).toBe(false);
    broken = true;
    for (let i = 0; i < 40; i++) await frame(8);
    expect(timer.estimated).toBe(true);
    expect(timer.milliseconds()).toBeGreaterThan(7);
    expect(timer.diagnostics).toMatch(/real frames/);
  });

  test('without timestamp-query it estimates and does not run a calibration', async () => {
    const { gpu, timer, frame } = await calibrated({}, false);
    expect(gpu.submits).toHaveLength(0);
    expect(timer.estimated).toBe(true);
    expect((await frame(4))!.estimated).toBe(true);
  });

  test('no calibration load keeps the GPU busy for long', async () => {
    for (const msPerIteration of [0.0001, 0.004, 0.2]) {
      const { gpu } = await calibrated({ msPerIteration });
      expect(Math.max(...gpu.submits)).toBeLessThan(100);
    }
  });

  test('changes to the compute passes when the span only fails on real frames', async () => {
    let early = false;
    const stamp: FakeBehaviour['stamp'] = (kind, begin, end) =>
      early && kind === 'render' ? { begin: 1n, end: 2n } : nanoseconds(kind, begin, end);
    const { timer, frame } = await calibrated({ stamp });
    expect(timer.label).toBe('timestamp-query');
    early = true;
    for (let i = 0; i < 40; i++) await frame(8);
    expect(timer.label).toBe('timestamp-query, compute passes only');
    expect(timer.milliseconds()).toBeCloseTo(8, 1);
  });

  test('measures a frame that is split into more submits and passes than there are queries', async () => {
    const { gpu, timer } = await calibrated({});
    const { device } = gpu;
    gpu.setFrame(2);
    timer.beginFrame();
    const { first, last } = timer.computeSpan();
    for (let i = 0; i < 20; i++) {
      const encoder = device.createCommandEncoder();
      encoder.beginComputePass(i === 0 ? first : i === 19 ? last : {}).end();
      if (i === 19) {
        encoder.beginRenderPass({ colorAttachments: [], ...timer.renderPass() }).end();
        timer.resolve(encoder);
      }
      device.queue.submit([encoder.finish()]);
    }
    const reading = await timer.afterSubmit();
    expect(reading!.estimated).toBe(false);
    expect(reading!.ms).toBeCloseTo(40.1, 1);
  });

  test('the estimate counts from the first submit of a frame if it is told when that was', async () => {
    const { gpu, timer } = await calibrated({}, false);
    const started = gpu.now;
    timer.beginFrame();
    gpu.now += 30;
    expect((await timer.afterSubmit(started))!.ms).toBeCloseTo(30, 0);
  });

  test('keeps trusting timestamps when frames are queued back to back', async () => {
    // The clock then contains no callback delay, which must not look like a contradiction
    const { timer, frame } = await calibrated({ callbackMs: 2.6 });
    let previous = frame(4);
    for (let i = 0; i < 80; i++) {
      const next = frame(4);
      await previous;
      previous = next;
    }
    await previous;
    expect(timer.label, timer.diagnostics).toBe('timestamp-query');
  });

  test('submits in flight at the same time do not share queries', async () => {
    const { gpu, timer } = await calibrated({});
    const used: number[] = [];
    const submit = () => {
      timer.beginFrame();
      for (const pass of [timer.computePass(), timer.renderPass()])
        used.push(pass.timestampWrites!.beginningOfPassWriteIndex!, pass.timestampWrites!.endOfPassWriteIndex!);
      const encoder = gpu.device.createCommandEncoder();
      timer.resolve(encoder);
      return timer.afterSubmit();
    };
    await Promise.all([submit(), submit(), submit()]);
    expect(new Set(used).size).toBe(12);
  });
});
