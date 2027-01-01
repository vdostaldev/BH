import { describe, expect, test } from 'vitest';
import { flowLayers, LONGEST_SHEAR } from '../src/physics/flow';
import { orbitalSpeed } from '../src/physics/disk';

const speed = orbitalSpeed(3);
const times = Array.from({ length: 4000 }, (_, i) => i * 0.37);

describe('gas flow', () => {
  test('never winds up, however long it runs', () => {
    for (const t of [...times, 1e6, 1e7])
      for (const layer of flowLayers(t, speed))
        // Slope of an originally radial streak: r dφ/dr = 3/2 Ω age
        expect(1.5 * speed * layer.age).toBeLessThanOrEqual(LONGEST_SHEAR + 1e-9);
  });

  test('always trails, because the inner gas runs ahead', () => {
    for (const t of times) for (const layer of flowLayers(t, speed)) expect(layer.age).toBeGreaterThan(0);
  });

  test('keeps the same contrast while layers fade into each other', () => {
    for (const t of times) {
      const power = flowLayers(t, speed).reduce((sum, l) => sum + l.weight ** 2, 0);
      expect(power).toBeCloseTo(1, 9);
    }
  });

  test('a layer is invisible at the moment it is replaced', () => {
    let previous = flowLayers(0, speed);
    for (let t = 0.01; t < 200; t += 0.01) {
      const now = flowLayers(t, speed);
      now.forEach((layer, i) => {
        if (layer.seed.join() !== previous[i]!.seed.join()) expect(layer.weight).toBeLessThan(0.01);
      });
      previous = now;
    }
  });

  test('never shows the same pattern twice', () => {
    const seeds = new Set<string>();
    for (let t = 0; t < 20000; t += 1) for (const l of flowLayers(t, speed)) seeds.add(l.seed.join());
    const changes = new Set(times.map((t) => flowLayers(t, speed)[0]!.seed.join())).size;
    expect(changes).toBeGreaterThan(50);
    expect(seeds.size).toBeGreaterThan(1000);
  });

  test('is the same for the same time, so benchmark runs are comparable', () => {
    expect(flowLayers(123.4, speed)).toEqual(flowLayers(123.4, speed));
  });
});
