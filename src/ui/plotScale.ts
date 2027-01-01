const NICE = [1, 2, 5, 10];

/** Round axis values from zero, with about `count` steps. The last one is not below `max`. */
export function ticks(max: number, count: number): number[] {
  if (!(max > 0)) return [0, 1];
  const rough = max / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const factor = NICE.find((n) => n * power >= rough * 0.999)!;
  const list = [0];
  // Multiplied out each time, so errors do not add up
  for (let i = 1; list.at(-1)! < max * 0.999; i++) list.push(Number((i * factor * power).toPrecision(12)));
  return list;
}

/** Index of the point closest to `x`, or -1 if there are none. Points are in order. */
export function nearestIndex(points: readonly { x: number }[], x: number): number {
  let best = -1;
  for (let i = 0; i < points.length; i++)
    if (best < 0 || Math.abs(points[i]!.x - x) <= Math.abs(points[best]!.x - x)) best = i;
  return best;
}
