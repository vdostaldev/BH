import { describe, expect, test } from 'vitest';
import { ErrorLog } from '../src/core/errorLog';

describe('ErrorLog', () => {
  test('counts a repeated error instead of listing it again', () => {
    const log = new ErrorLog();
    log.add('gpu', 'Buffer too small', 'binding 2');
    log.add('gpu', 'Buffer too small', 'binding 2');
    log.add('gpu', 'Buffer too small', 'binding 3');
    expect(log.entries.map((e) => [e.detail, e.count])).toEqual([
      ['binding 2', 2],
      ['binding 3', 1],
    ]);
  });

  test('keeps the first errors when flooded and says how many were dropped', () => {
    const log = new ErrorLog(3);
    for (let i = 0; i < 10; i++) log.add('javascript', `error ${i}`);
    expect(log.entries.map((e) => e.message)).toEqual(['error 0', 'error 1', 'error 2']);
    expect(log.dropped).toBe(7);
    expect(log.toText('')).toContain('7 more errors not listed');
  });

  test('copied text holds kind, message, detail, count and the system report', () => {
    const log = new ErrorLog();
    log.add('shader', 'testcard.wgsl failed to compile', '12:5 unresolved identifier');
    log.add('shader', 'testcard.wgsl failed to compile', '12:5 unresolved identifier');
    const text = log.toText('Build: abc1234');
    expect(text).toContain('Shader');
    expect(text).toContain('testcard.wgsl failed to compile');
    expect(text).toContain('12:5 unresolved identifier');
    expect(text).toContain('2 times');
    expect(text).toContain('Build: abc1234');
  });

  test('tells listeners about each add and about clear', () => {
    const log = new ErrorLog();
    const sizes: number[] = [];
    log.subscribe(() => sizes.push(log.entries.length));
    log.add('javascript', 'a');
    log.add('javascript', 'a');
    log.clear();
    expect(sizes).toEqual([1, 1, 0]);
  });
});
