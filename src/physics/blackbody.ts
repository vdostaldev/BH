/** Colour of glowing matter: Planck's law seen by the CIE 1931 standard observer. */
export type Rgb = [number, number, number];

/** Kelvin. The table is spaced evenly in log T. */
export const TABLE_RANGE: readonly [number, number] = [800, 40_000];

const lobe = (x: number, centre: number, below: number, above: number): number =>
  Math.exp(-0.5 * ((x - centre) / (x < centre ? below : above)) ** 2);

/** Fit to the CIE 1931 colour matching functions (Wyman, Sloan and Shirley 2013). */
function observer(nm: number): [number, number, number] {
  return [
    1.056 * lobe(nm, 599.8, 37.9, 31.0) + 0.362 * lobe(nm, 442.0, 16.0, 26.7) - 0.065 * lobe(nm, 501.1, 20.4, 26.2),
    0.821 * lobe(nm, 568.8, 46.9, 40.5) + 0.286 * lobe(nm, 530.9, 16.3, 31.1),
    1.217 * lobe(nm, 437.0, 11.8, 36.0) + 0.681 * lobe(nm, 459.0, 26.0, 13.8),
  ];
}

function tristimulus(kelvin: number): [number, number, number] {
  const sum: [number, number, number] = [0, 0, 0];
  for (let nm = 380; nm <= 780; nm += 2) {
    // hc/k = 1.4388e7 nm K. The constant factor does not matter for colour.
    const planck = (500 / nm) ** 5 / Math.expm1(1.438777e7 / (nm * kelvin));
    observer(nm).forEach((value, i) => (sum[i]! += planck * value));
  }
  return sum;
}

export function blackbodyChromaticity(kelvin: number): [number, number] {
  const [x, y, z] = tristimulus(kelvin);
  return [x / (x + y + z), y / (x + y + z)];
}

/** Linear sRGB with luminance 1. Colours outside sRGB lose their negative part. */
export function blackbodyColour(kelvin: number): Rgb {
  const [x, y, z] = tristimulus(kelvin);
  const r = Math.max(0, 3.2406 * x - 1.5372 * y - 0.4986 * z);
  const g = Math.max(0, -0.9689 * x + 1.8758 * y + 0.0415 * z);
  const b = Math.max(0, 0.0557 * x - 0.204 * y + 1.057 * z);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return [r / luminance, g / luminance, b / luminance];
}

/** RGBA rows for the GPU. */
export function blackbodyTable(entries: number): Float32Array<ArrayBuffer> {
  const [low, high] = TABLE_RANGE;
  const table = new Float32Array(entries * 4);
  for (let i = 0; i < entries; i++)
    table.set([...blackbodyColour(low * (high / low) ** (i / (entries - 1))), 1], i * 4);
  return table;
}
