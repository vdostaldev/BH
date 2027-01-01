import { describe, expect, test } from 'vitest';
import { pickFeatures } from '../src/gpu/context';
import { formatShaderMessages } from '../src/gpu/shader';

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
