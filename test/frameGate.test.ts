import { expect, test } from 'vitest';
import { FrameGate } from '../src/core/frameGate';

test('lets no more frames through than the GPU may have queued', () => {
  const gate = new FrameGate(2);
  expect([gate.enter(), gate.enter(), gate.enter()]).toEqual([true, true, false]);
});

test('lets one more through for each finished frame', () => {
  const gate = new FrameGate(2);
  gate.enter();
  gate.enter();
  gate.leave();
  expect([gate.enter(), gate.enter()]).toEqual([true, false]);
});
