/** Everything the user can change. Shared by the panel, the renderer and the benchmark. */
export interface Settings {
  // Quality
  renderScale: number;
  maxSteps: number;
  stepSize: number;
  samplesPerPixel: number;
  diskSamples: number;
  turbulenceDetail: number;
  bloom: number;
  // Physics
  spin: number;
  diskTemperature: number;
  diskThickness: number;
  diskDensity: number;
  diskOuterRadius: number;
  flowSpeed: number;
  exposure: number;
  beaming: boolean;
}

export type NumericSetting = Exclude<keyof Settings, 'beaming'>;

export interface Range {
  label: string;
  group: 'quality' | 'physics';
  min: number;
  max: number;
  step: number;
  /** Shown after the number. */
  unit: string;
}

export const RANGES: Record<NumericSetting, Range> = {
  renderScale: { label: 'Render scale', group: 'quality', min: 0.25, max: 2, step: 0.05, unit: '×' },
  maxSteps: { label: 'Max steps per ray', group: 'quality', min: 60, max: 1000, step: 10, unit: '' },
  stepSize: { label: 'Step size', group: 'quality', min: 0.04, max: 0.4, step: 0.01, unit: 'r' },
  samplesPerPixel: { label: 'Samples per pixel', group: 'quality', min: 1, max: 8, step: 1, unit: '' },
  diskSamples: { label: 'Disk volume samples', group: 'quality', min: 4, max: 64, step: 1, unit: '' },
  turbulenceDetail: { label: 'Turbulence detail', group: 'quality', min: 1, max: 4, step: 1, unit: '' },
  bloom: { label: 'Bloom', group: 'quality', min: 0, max: 1, step: 0.05, unit: '' },
  spin: { label: 'Spin', group: 'physics', min: 0, max: 0.998, step: 0.002, unit: '' },
  diskTemperature: { label: 'Disk temperature', group: 'physics', min: 2000, max: 20000, step: 100, unit: 'K' },
  diskThickness: { label: 'Disk thickness', group: 'physics', min: 0.004, max: 0.15, step: 0.002, unit: 'H/r' },
  diskDensity: { label: 'Disk density', group: 'physics', min: 0, max: 12, step: 0.1, unit: 'τ' },
  diskOuterRadius: { label: 'Outer radius', group: 'physics', min: 5, max: 30, step: 0.5, unit: 'rs' },
  flowSpeed: { label: 'Flow speed', group: 'physics', min: 0, max: 20, step: 0.5, unit: 'rs/c per s' },
  exposure: { label: 'Exposure', group: 'physics', min: -4, max: 4, step: 0.1, unit: 'EV' },
};

const PHYSICS = {
  spin: 0,
  diskTemperature: 7200,
  diskThickness: 0.012,
  diskDensity: 2.2,
  diskOuterRadius: 12,
  flowSpeed: 4,
  exposure: 0,
  beaming: true,
} satisfies Partial<Settings>;

export const DEFAULT_SETTINGS: Settings = {
  renderScale: 0.75,
  maxSteps: 300,
  stepSize: 0.15,
  samplesPerPixel: 1,
  diskSamples: 12,
  turbulenceDetail: 2,
  bloom: 0.35,
  ...PHYSICS,
};
