import { expect, test } from 'vitest';
import { fitCanvas } from '../src/core/canvasSize';

test('matches device pixels on an 11-inch iPad Pro in both orientations', () => {
  expect(fitCanvas(1210, 834, 2, 8192)).toEqual({ width: 2420, height: 1668 });
  expect(fitCanvas(834, 1210, 2, 8192)).toEqual({ width: 1668, height: 2420 });
});

test('keeps the aspect ratio when the texture limit forces a smaller size', () => {
  expect(fitCanvas(4000, 2000, 2, 4096)).toEqual({ width: 4096, height: 2048 });
});

test('never returns zero while the page is being laid out', () => {
  expect(fitCanvas(0, 0, 2, 8192)).toEqual({ width: 1, height: 1 });
});
