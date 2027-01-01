/** Sequences that decide where the samples of a pixel lie. They go on from frame to frame. */

const GOLDEN = (Math.sqrt(5) - 1) / 2;

/** Radical inverse: the digits of `index` in `base`, mirrored at the point. */
export function halton(index: number, base: number): number {
  let value = 0;
  let digit = 1 / base;
  for (let rest = index; rest > 0; rest = Math.floor(rest / base)) {
    value += digit * (rest % base);
    digit /= base;
  }
  return value;
}

/** Where sample number `index` goes through its pixel, each 0..1. */
export function subpixel(index: number): [number, number] {
  // The sequence starts at a corner, so the first point is left out
  return [halton(index + 1, 2), halton(index + 1, 3)];
}

/** Shift of the samples inside the disk, as a part of their distance. */
export function diskShift(index: number): number {
  return (index * GOLDEN) % 1;
}
