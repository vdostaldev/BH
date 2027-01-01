import { DEFAULT_SETTINGS, type Settings } from './settings';

/** The quality group of RANGES in settings.ts. */
export type QualitySettings = Pick<
  Settings,
  'renderScale' | 'maxSteps' | 'stepSize' | 'samplesPerPixel' | 'diskSamples' | 'turbulenceDetail' | 'bloom'
>;

const quality = (s: QualitySettings): QualitySettings => ({
  renderScale: s.renderScale,
  maxSteps: s.maxSteps,
  stepSize: s.stepSize,
  samplesPerPixel: s.samplesPerPixel,
  diskSamples: s.diskSamples,
  turbulenceDetail: s.turbulenceDetail,
  bloom: s.bloom,
});

// Bloom is a matter of taste and costs the same at any strength, so it stays as it is
const bloom = DEFAULT_SETTINGS.bloom;

export type PresetName = 'battery' | 'balanced' | 'ultra' | 'melt';

/** In order of how hard the GPU has to work. */
export const PRESETS: Record<PresetName, QualitySettings> = {
  battery: { renderScale: 0.5, maxSteps: 180, stepSize: 0.22, samplesPerPixel: 1, diskSamples: 8, turbulenceDetail: 1, bloom },
  balanced: quality(DEFAULT_SETTINGS),
  ultra: { renderScale: 1, maxSteps: 500, stepSize: 0.1, samplesPerPixel: 2, diskSamples: 24, turbulenceDetail: 3, bloom },
  /** Meant to be too much for an M5. At twice the resolution the targets would need over 1 GB, which Safari may not allow. */
  melt: { renderScale: 1.5, maxSteps: 1000, stepSize: 0.04, samplesPerPixel: 8, diskSamples: 64, turbulenceDetail: 4, bloom },
};

export const PRESET_NAMES = Object.keys(PRESETS) as PresetName[];

export const PRESET_LABELS: Record<PresetName, string> = {
  battery: 'Battery',
  balanced: 'Balanced',
  ultra: 'Ultra',
  melt: 'Melt',
};

/** The preset whose values are all in use, or null once any quality slider differs. */
export function activePreset(settings: Settings): PresetName | null {
  const matches = (name: PresetName) =>
    (Object.keys(PRESETS[name]) as Array<keyof QualitySettings>).every((key) => PRESETS[name][key] === settings[key]);
  return PRESET_NAMES.find(matches) ?? null;
}
