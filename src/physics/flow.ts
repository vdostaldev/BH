/**
 * Turbulence that is carried round by the gas.
 *
 * Inner gas orbits faster, so any pattern painted on the disk winds up into ever
 * tighter stripes. Real turbulence is torn apart and renewed before that. Here
 * two patterns are carried along, each for a limited time. A pattern is
 * replaced by a new one while it is invisible, and the other covers for it.
 */
export interface FlowLayer {
  /** How long the pattern has been carried along. Multiply by orbital speed for the angle. */
  age: number;
  /** The squares of both weights add up to 1, which keeps the contrast constant. */
  weight: number;
  /** Position in the noise, each 0..1. */
  seed: [number, number, number];
}

/** Largest slope r dφ/dr of a streak that started out radial, at the inner edge. */
export const LONGEST_SHEAR = 4;
/** New patterns are already sheared a little, as turbulence in such a flow is. */
const SHEAR_AT_BIRTH = 0.2;
const LAYERS = 2;

/** Three numbers 0..1 from two integers (mulberry32). */
function seedFor(cycle: number, layer: number): [number, number, number] {
  let state = (Math.imul(cycle, 0x9e3779b1) ^ Math.imul(layer + 1, 0x85ebca6b)) | 0;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return [next(), next(), next()];
}

export function flowLayers(time: number, innerOrbitalSpeed: number): FlowLayer[] {
  const oldest = LONGEST_SHEAR / (1.5 * innerOrbitalSpeed);
  const born = SHEAR_AT_BIRTH * oldest;
  return Array.from({ length: LAYERS }, (_, layer) => {
    const cycles = time / (oldest - born) + layer / LAYERS;
    const cycle = Math.floor(cycles);
    const part = cycles - cycle;
    return {
      age: born + part * (oldest - born),
      weight: Math.sin(Math.PI * part),
      seed: seedFor(cycle, layer),
    };
  });
}
