/** Safari closes a page whose GPU work blocks for too long, so no submit may exceed this. */
export const LONGEST_SUBMIT_MS = 100;
export const MAX_TILES = 32;

// Aims well below the limit, because the tile with the hole takes longer than the others
const TARGET_MS = 50;

/**
 * Number of tiles for the next frame, given the slowest submit of this one.
 * While measuring it only changes to keep the limit, so that results do not
 * depend on when it changed.
 */
export function nextTiles(tiles: number, slowestSubmitMs: number, measuring: boolean): number {
  if (measuring && slowestSubmitMs <= LONGEST_SUBMIT_MS) return tiles;
  return Math.min(MAX_TILES, Math.max(1, Math.ceil((tiles * slowestSubmitMs) / TARGET_MS)));
}

export interface Rows {
  y: number;
  height: number;
}

/** Cuts the picture into bands that start at a workgroup border. */
export function splitRows(height: number, tiles: number, workgroup = 8): Rows[] {
  const groups = Math.ceil(height / workgroup);
  const count = Math.min(tiles, groups);
  return Array.from({ length: count }, (_, i) => {
    const y = Math.floor((i * groups) / count) * workgroup;
    const end = Math.min(height, Math.floor(((i + 1) * groups) / count) * workgroup);
    return { y, height: end - y };
  });
}
