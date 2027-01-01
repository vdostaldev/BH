import { describe, expect, test } from 'vitest';
import {
  LONGEST_SUBMIT_MS,
  MOST_TILES,
  planTiles,
  stepsPerRay,
  tilesOf,
  workUnits,
  type TileGrid,
  type Workload,
} from '../src/core/tiles';

const ONE: TileGrid = { columns: 1, rows: 1 };
const load = (change: Partial<Workload> = {}): Workload => ({
  width: 1600,
  height: 1200,
  samples: 1,
  steps: 70,
  ...change,
});
const count = (grid: TileGrid) => grid.columns * grid.rows;
/** Speed at which `work` takes `ms`. */
const speed = (work: Workload, ms: number) => ms / workUnits(work);

describe('tilesOf', () => {
  test('covers every pixel once, in whole workgroups of 8 pixels', () => {
    for (const [width, height] of [[525, 360], [64, 64], [1, 1], [1001, 17]] as const)
      for (const grid of [ONE, { columns: 3, rows: 2 }, { columns: 7, rows: 5 }]) {
        const hits = new Uint8Array(width * height);
        for (const tile of tilesOf(grid, { width, height })) {
          expect(tile.x % 8 + tile.y % 8).toBe(0);
          expect(tile.across * tile.down).toBeGreaterThan(0);
          for (let y = tile.y; y < Math.min(height, tile.y + tile.down * 8); y++)
            for (let x = tile.x; x < Math.min(width, tile.x + tile.across * 8); x++) hits[y * width + x]!++;
        }
        expect(hits.every((n) => n === 1)).toBe(true);
      }
  });

  test('tiles of one picture have nearly the same size', () => {
    const tiles = tilesOf({ columns: 5, rows: 3 }, { width: 1000, height: 700 });
    expect(tiles).toHaveLength(15);
    const areas = tiles.map((t) => t.across * t.down);
    expect(Math.max(...areas) / Math.min(...areas)).toBeLessThan(1.3);
  });
});

describe('stepsPerRay', () => {
  test('is limited by both settings', () => {
    expect(stepsPerRay({ stepSize: 0.15, maxSteps: 1000 })).toBe(stepsPerRay({ stepSize: 0.15, maxSteps: 300 }));
    expect(stepsPerRay({ stepSize: 0.04, maxSteps: 60 })).toBe(60);
    expect(stepsPerRay({ stepSize: 0.05, maxSteps: 1000 })).toBeGreaterThan(stepsPerRay({ stepSize: 0.2, maxSteps: 1000 }));
  });
});

describe('planTiles', () => {
  test('splits a large picture into many tiles while the speed is unknown, and leaves a tiny one whole', () => {
    expect(count(planTiles(load(), null, ONE))).toBeGreaterThan(8);
    expect(planTiles(load({ width: 64, height: 40 }), null, ONE)).toEqual(ONE);
  });

  test('does not split a frame that is short anyway', () => {
    expect(planTiles(load(), speed(load(), 3), { columns: 4, rows: 3 })).toEqual(ONE);
  });

  test('keeps every submit short as long as the limit on tiles allows it', () => {
    for (const ms of [5, 9, 20, 60, 200])
      for (const samples of [1, 4]) {
        const work = load({ samples });
        const tiles = count(planTiles(work, speed(work, ms), ONE));
        expect(ms / samples / tiles).toBeLessThanOrEqual(LONGEST_SUBMIT_MS);
      }
  });

  test('never asks for more than the limit, however slow the GPU is', () => {
    const work = load({ width: 5500, height: 4100, samples: 8 });
    const grid = planTiles(work, speed(work, 1e6), ONE);
    expect(count(grid)).toBeLessThanOrEqual(MOST_TILES);
    expect(count(grid)).toBeGreaterThan(MOST_TILES / 2);
  });

  test('reacts to changed settings at once, before the first slow frame', () => {
    const known = speed(load({ width: 800, height: 600 }), 5);
    const before = planTiles(load({ width: 800, height: 600 }), known, ONE);
    expect(count(planTiles(load({ width: 3200, height: 2400 }), known, before))).toBeGreaterThan(8 * count(before));
  });

  test('samples are traced one after the other, so they do not need more tiles each', () => {
    const known = speed(load(), 30);
    expect(planTiles(load({ samples: 8 }), known, ONE)).toEqual(planTiles(load(), known, ONE));
  });

  test('keeps its grid when the time varies by 10 %', () => {
    for (const ms of [4, 7.5, 8, 11, 16, 30, 90]) {
      let grid = planTiles(load(), speed(load(), ms), ONE);
      const first = grid;
      for (let i = 0; i < 50; i++) grid = planTiles(load(), speed(load(), ms * (1 + 0.1 * Math.sin(i * 1.7))), grid);
      expect(grid).toEqual(first);
    }
  });

  test('tiles are not long strips, in both orientations', () => {
    for (const [width, height] of [[1600, 1200], [1200, 1600], [3000, 1000]] as const) {
      const work = load({ width, height });
      const grid = planTiles(work, speed(work, 100), ONE);
      const shape = width / grid.columns / (height / grid.rows);
      expect(shape).toBeGreaterThan(0.4);
      expect(shape).toBeLessThan(2.5);
    }
  });
});
