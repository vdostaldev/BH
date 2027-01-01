import { describe, expect, test } from 'vitest';
import { pickFeatures } from '../src/gpu/context';
import { formatShaderMessages } from '../src/gpu/shader';
import { estimateGpuMs, timestampsToMs } from '../src/gpu/timer';

describe('pickFeatures', () => {
  test('asks only for features the adapter has', () => {
    expect(pickFeatures(new Set(['shader-f16', 'subgroups']))).toEqual(['shader-f16']);
    expect(pickFeatures(new Set())).toEqual([]);
  });
});

describe('formatShaderMessages', () => {
  const source = 'fn a() {\n  let x = y;\n}';

  test('shows the position, the message and the offending line with a pointer', () => {
    const text = formatShaderMessages(source, [
      { type: 'error', lineNum: 2, linePos: 11, message: "unresolved identifier 'y'" },
    ]);
    expect(text).toBe("2:11 unresolved identifier 'y'\n  let x = y;\n          ^");
  });

  test('leaves warnings out', () => {
    expect(
      formatShaderMessages(source, [{ type: 'warning', lineNum: 1, linePos: 1, message: 'unused' }]),
    ).toBe('');
  });

  test('copes with a message that has no position', () => {
    expect(
      formatShaderMessages(source, [{ type: 'error', lineNum: 0, linePos: 0, message: 'internal error' }]),
    ).toBe('internal error');
  });
});

describe('timestampsToMs', () => {
  test('converts nanoseconds to milliseconds', () => {
    expect(timestampsToMs(1_000_000n, 3_500_000n)).toBe(2.5);
  });

  test('rejects readings that cannot be a frame', () => {
    expect(timestampsToMs(0n, 0n)).toBeNull();
    expect(timestampsToMs(5_000_000n, 4_000_000n)).toBeNull();
    expect(timestampsToMs(1n, 60_000_000_000n)).toBeNull();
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
