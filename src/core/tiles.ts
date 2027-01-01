import type { PixelSize } from './canvasSize';

/**
 * A frame is cut into tiles that are submitted one by one. Metal stops a
 * command buffer that runs too long, and Safari then drops the whole page.
 */
export interface TileGrid {
  columns: number;
  rows: number;
}

/** In pixels from the top left corner, and in workgroups across and down. */
export interface Tile {
  x: number;
  y: number;
  across: number;
  down: number;
}

export interface Workload extends PixelSize {
  samples: number;
  /** Typical steps per ray, see `stepsPerRay`. */
  steps: number;
}

export const WORKGROUP = 8;
export const LONGEST_SUBMIT_MS = 8;
/** Per sample. More would only add overhead. */
export const MOST_TILES = 64;

/** Assumed until the first frame was measured: a slow GPU. */
const CAUTIOUS_MS_PER_UNIT = 1e-6;
/** A tile full of gas or close to the hole takes longer than the mean. */
const UNEVENNESS = 1.5;
/** Room for the next frame to take longer before the grid changes again. */
const HEADROOM = 1.3;
const SHRINK_BELOW = 0.5;

/** Away from the hole a step is a fixed part of the radius, so most rays end after about 10 / stepSize steps. */
export function stepsPerRay(settings: { stepSize: number; maxSteps: number }): number {
  return Math.min(settings.maxSteps, 10 / settings.stepSize);
}

export function workUnits({ width, height, samples, steps }: Workload): number {
  return width * height * samples * steps;
}

/**
 * `msPerUnit` is the GPU time of earlier frames over their work, or null.
 * Returns `previous` unless it makes submits too long or needlessly short.
 */
export function planTiles(load: Workload, msPerUnit: number | null, previous: TileGrid): TileGrid {
  const sampleMs = (workUnits(load) / load.samples) * (msPerUnit ?? CAUTIOUS_MS_PER_UNIT);
  const needed = Math.min(MOST_TILES / HEADROOM, (sampleMs * UNEVENNESS) / LONGEST_SUBMIT_MS);
  const now = previous.columns * previous.rows;
  const fits = needed <= now && now <= MOST_TILES;
  if (fits && (now === 1 || needed > SHRINK_BELOW * now)) return previous;
  return gridOf(needed <= SHRINK_BELOW ? 1 : Math.ceil(needed * HEADROOM), load);
}

/** At most `count` tiles, or slightly fewer, as square as possible. */
function gridOf(count: number, { width, height }: PixelSize): TileGrid {
  let best: TileGrid = { columns: 1, rows: 1 };
  let least = Infinity;
  for (let rows = 1; rows <= count; rows++) {
    const columns = Math.floor(count / rows);
    const shape = Math.abs(Math.log((width * rows) / (height * columns)));
    const missing = count / (rows * columns) - 1;
    if (shape + 4 * missing < least) {
      least = shape + 4 * missing;
      best = { columns, rows };
    }
  }
  return best;
}

export function tilesOf(grid: TileGrid, { width, height }: PixelSize): Tile[] {
  const cuts = (pixels: number, parts: number) => {
    const groups = Math.ceil(pixels / WORKGROUP);
    return Array.from({ length: parts + 1 }, (_, i) => Math.round((i * groups) / parts));
  };
  const [xs, ys] = [cuts(width, grid.columns), cuts(height, grid.rows)];
  return ys.slice(1).flatMap((bottom, j) =>
    xs.slice(1).flatMap((right, i) => {
      const [across, down] = [right - xs[i]!, bottom - ys[j]!];
      // A tiny picture has fewer workgroups than the grid has tiles
      return across > 0 && down > 0 ? [{ x: xs[i]! * WORKGROUP, y: ys[j]! * WORKGROUP, across, down }] : [];
    }),
  );
}
