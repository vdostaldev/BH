import { beforeEach, describe, expect, test } from 'vitest';
import { SliderDrag } from '../src/ui/controls';

/** Finger down 100 px from the left end of a scale 400 px wide, with the pointer at 0.5. */
let drag: SliderDrag;
beforeEach(() => {
  drag = new SliderDrag();
  drag.down(100, 20, 0, 0.5, 400, true);
});

describe('a finger on a slider', () => {
  test('drags from where the pointer is, it does not jump to the finger', () => {
    expect(drag.move(104, 20)).toBeNull();
    expect(drag.move(110, 20)).toBeCloseTo(0.5, 10);
    expect(drag.move(150, 25)).toBeCloseTo(0.6, 10);
    expect(drag.move(70, 25)).toBeCloseTo(0.4, 10);
    expect(drag.up(100)).toBeNull();
  });

  test('stays at the end and comes back where it left', () => {
    drag.move(110, 20);
    expect(drag.move(510, 20)).toBe(1);
    expect(drag.move(330, 20)).toBe(1);
    expect(drag.move(210, 20)).toBeCloseTo(0.75, 10);
  });

  test('that moves up or down is scrolling and changes nothing, even if it turns sideways later', () => {
    expect(drag.move(103, 40)).toBeNull();
    expect(drag.move(200, 60)).toBeNull();
    expect(drag.up(100)).toBeNull();
  });

  test('that only taps puts the pointer there', () => {
    expect(drag.up(100)).toBeCloseTo(0.25, 10);
  });

  test('that stops a scrolling panel with a tap changes nothing', () => {
    drag.down(100, 20, 0, 0.5, 400, false);
    expect(drag.up(100)).toBeNull();
  });

  test('that rests on the scale and leaves again changes nothing', () => {
    expect(drag.up(2000)).toBeNull();
  });

  test('that turns out to be scrolling gives back what it changed', () => {
    drag.move(110, 20);
    drag.move(150, 20);
    expect(drag.cancel()).toBeCloseTo(0.5, 10);
    drag.down(100, 20, 0, 0.5, 400, true);
    expect(drag.cancel()).toBeNull();
  });

  test('that is cancelled by the browser changes nothing any more', () => {
    drag.move(110, 20);
    drag.cancel();
    expect(drag.move(150, 20)).toBeNull();
    expect(drag.up(100)).toBeNull();
  });
});
