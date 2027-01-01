import { expect, test } from 'vitest';
import { joinCount } from '../src/gpu/stepCounter';

test('joins both halves of a count beyond 32 bits', () => {
  expect(joinCount(5, 0)).toBe(5);
  expect(joinCount(4294967295, 0)).toBe(4294967295);
  expect(joinCount(7, 2)).toBe(2 * 2 ** 32 + 7);
});
