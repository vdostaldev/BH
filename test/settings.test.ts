import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PRESETS, PRESET_NAMES, activePreset, type QualitySettings } from '../src/core/presets';
import { formatNumber, formatValue, graduations, snap } from '../src/core/scale';
import { DEFAULT_SETTINGS, RANGES, type NumericSetting, type Settings } from '../src/core/settings';
import { SettingsStore, parseSettings, type SettingsStorage } from '../src/core/settingsStore';

const KEYS = Object.keys(RANGES) as NumericSetting[];
const QUALITY = KEYS.filter((key) => RANGES[key].group === 'quality') as Array<keyof QualitySettings>;

describe('presets', () => {
  test('set the quality sliders, all of them and nothing else, to values they can show', () => {
    for (const name of PRESET_NAMES) {
      expect(Object.keys(PRESETS[name]).sort()).toEqual([...QUALITY].sort());
      for (const key of QUALITY) expect(snap(key, PRESETS[name][key])).toBe(PRESETS[name][key]);
    }
  });

  test('Balanced is the default, and is what a new user gets', () => {
    for (const key of QUALITY) expect(PRESETS.balanced[key]).toBe(DEFAULT_SETTINGS[key]);
    expect(activePreset(DEFAULT_SETTINGS)).toBe('balanced');
  });

  test('each one works the GPU harder than the one before', () => {
    const load = PRESET_NAMES.map((name) => {
      const p = PRESETS[name];
      return p.renderScale ** 2 * p.samplesPerPixel * p.maxSteps * p.diskSamples;
    });
    for (let i = 1; i < load.length; i++) expect(load[i]!).toBeGreaterThan(2 * load[i - 1]!);
  });

  test('Melt is every slider at its hardest, except for the resolution, which costs memory', () => {
    expect(PRESETS.melt.renderScale).toBe(1.5);
    for (const key of QUALITY.filter((k) => k !== 'bloom' && k !== 'stepSize' && k !== 'renderScale'))
      expect(PRESETS.melt[key]).toBe(RANGES[key].max);
    expect(PRESETS.melt.stepSize).toBe(RANGES.stepSize.min);
  });

  test('a changed quality slider means no preset, a changed physics slider does not', () => {
    expect(activePreset({ ...DEFAULT_SETTINGS, maxSteps: 310 })).toBeNull();
    expect(activePreset({ ...DEFAULT_SETTINGS, spin: 0.9 })).toBe('balanced');
    expect(activePreset({ ...DEFAULT_SETTINGS, ...PRESETS.ultra })).toBe('ultra');
  });
});

describe('scale', () => {
  test('snap clamps and removes rounding dust', () => {
    expect(snap('renderScale', 0.7500001)).toBe(0.75);
    expect(snap('exposure', 0.0000001)).toBe(0);
    expect(Object.is(snap('exposure', -0.01), 0)).toBe(true);
    expect(snap('spin', 2)).toBe(0.998);
    expect(snap('maxSteps', -5)).toBe(60);
    for (const key of KEYS) expect(snap(key, DEFAULT_SETTINGS[key])).toBe(DEFAULT_SETTINGS[key]);
  });

  test('values are written the way an instrument would', () => {
    expect(formatValue('renderScale', 0.75)).toBe('75%');
    expect(formatValue('diskTemperature', 8500)).toBe('8500\u00a0K');
    expect(formatValue('diskTemperature', 12000)).toBe('12\u00a0000\u00a0K');
    expect(formatValue('exposure', 1.5)).toBe('+1.5\u00a0EV');
    expect(formatValue('exposure', -0.5)).toBe('\u22120.5\u00a0EV');
    expect(formatValue('exposure', 0)).toBe('0.0\u00a0EV');
    expect(formatValue('spin', 0.9)).toBe('0.900');
    expect(formatValue('samplesPerPixel', 1)).toBe('1');
    expect(formatNumber('renderScale', 2)).toBe('200');
  });

  test('graduations are round numbers inside the range, and the ends are labelled', () => {
    for (const key of KEYS) {
      const { min, max } = RANGES[key];
      const { major, minor, labels } = graduations(key);
      for (const v of [...major, ...minor]) expect(v >= min && v <= max).toBe(true);
      expect(labels[0]!.value).toBe(min);
      expect(labels.at(-1)!.value).toBe(max);
      expect(labels.length).toBeGreaterThanOrEqual(4);
      expect(labels.length).toBeLessThanOrEqual(8);
      for (let i = 1; i < labels.length; i++)
        // A digit is about 1.5% of the narrowest scale wide
        expect((labels[i]!.value - labels[i - 1]!.value) / (max - min)).toBeGreaterThan(
          Math.max(0.085, 0.015 * (labels[i]!.text.length + labels[i - 1]!.text.length)),
        );
    }
    expect(graduations('samplesPerPixel').labels.map((l) => l.text)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(graduations('exposure').labels.map((l) => l.text)).toEqual(['\u22124', '\u22122', '0', '+2', '+4']);
    expect(graduations('renderScale').labels.map((l) => l.text)).toEqual(['25', '50', '100', '150', '200']);
  });
});

describe('reading saved settings', () => {
  const saved = (settings: unknown, extra = {}) => JSON.stringify({ version: 1, settings, ...extra });

  test('nothing, rubbish and other versions give the defaults', () => {
    for (const text of [null, '', 'not json', '[]', '7', 'null', '{"version":1}', '{"version":99,"settings":{"spin":0.5}}', saved(null), saved([1])])
      expect(parseSettings(text)).toEqual({ settings: DEFAULT_SETTINGS, preset: 'balanced' });
  });

  test('good values are kept, bad ones replaced one by one', () => {
    const { settings } = parseSettings(
      saved({ spin: 0.5, maxSteps: 99999, stepSize: 'big', bloom: null, diskSamples: -3, exposure: 1e999, beaming: false, gravity: 3, __proto__: { spin: 1 } }),
    );
    expect(settings).toEqual({ ...DEFAULT_SETTINGS, spin: 0.5, maxSteps: 1000, diskSamples: 4, beaming: false });
  });

  test('a toggle only accepts true and false', () => {
    expect(parseSettings(saved({ beaming: 'false' })).settings.beaming).toBe(true);
  });

  test('remembers the last preset, if it still exists', () => {
    expect(parseSettings(saved({}, { preset: 'ultra' })).preset).toBe('ultra');
    expect(parseSettings(saved({}, { preset: 'constructor' })).preset).toBe('balanced');
  });
});

describe('store', () => {
  class Memory implements SettingsStorage {
    text: string | null = null;
    writes = 0;
    getItem() {
      return this.text;
    }
    setItem(_key: string, value: string) {
      this.text = value;
      this.writes++;
    }
  }
  let memory: Memory;
  let store: SettingsStore;
  beforeEach(() => {
    vi.useFakeTimers();
    memory = new Memory();
    store = new SettingsStore(memory);
  });
  afterEach(() => vi.useRealTimers());

  test('changes the same object the renderer reads', () => {
    const live: Settings = store.settings;
    store.change({ spin: 0.5 });
    store.usePreset('melt');
    expect(live.spin).toBe(0.5);
    expect(live.samplesPerPixel).toBe(8);
    store.reset();
    expect(live).toEqual(DEFAULT_SETTINGS);
    expect(store.settings).toBe(live);
  });

  test('clamps whatever it is given', () => {
    store.change({ maxSteps: 1e9, exposure: Number.NaN });
    expect(store.settings.maxSteps).toBe(1000);
    expect(store.settings.exposure).toBe(0);
  });

  test('tells listeners only about real changes', () => {
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    store.change({ spin: 0 });
    expect(heard).not.toHaveBeenCalled();
    store.change({ spin: 0.1 });
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    store.change({ spin: 0.2 });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  test('saves once after a drag, and survives a reload', () => {
    for (let i = 1; i <= 50; i++) store.change({ spin: i / 100 });
    expect(memory.writes).toBe(0);
    vi.runAllTimers();
    expect(memory.writes).toBe(1);
    expect(new SettingsStore(memory).settings.spin).toBe(0.5);
  });

  test('flush saves at once, for when the page is about to go away', () => {
    store.change({ bloom: 1 });
    store.flush();
    expect(new SettingsStore(memory).settings.bloom).toBe(1);
    store.flush();
    vi.runAllTimers();
    expect(memory.writes).toBe(1);
  });

  test('knows what a changed slider goes back to: its preset, or the default for physics', () => {
    store.usePreset('ultra');
    store.change({ maxSteps: 900, spin: 0.5 });
    expect(store.preset).toBeNull();
    expect(store.basePreset).toBe('ultra');
    expect(store.reference('maxSteps')).toBe(PRESETS.ultra.maxSteps);
    expect(store.reference('spin')).toBe(DEFAULT_SETTINGS.spin);
    vi.runAllTimers();
    expect(new SettingsStore(memory).basePreset).toBe('ultra');
  });

  test('reset returns to Balanced and knows when there is nothing to reset', () => {
    expect(store.isDefault).toBe(true);
    store.usePreset('battery');
    store.change({ beaming: false });
    expect(store.isDefault).toBe(false);
    store.reset();
    expect(store.isDefault).toBe(true);
    expect(store.preset).toBe('balanced');
  });

  test('works without storage, and says that it cannot save', () => {
    const broken: SettingsStorage = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    for (const storage of [broken, null]) {
      const s = new SettingsStore(storage);
      const heard = vi.fn();
      s.change({ spin: 0.5 });
      s.subscribe(heard);
      vi.runAllTimers();
      expect(s.settings.spin).toBe(0.5);
      expect(s.canSave).toBe(false);
    }
    store.change({ spin: 0.5 });
    vi.runAllTimers();
    expect(store.canSave).toBe(true);
  });
});
