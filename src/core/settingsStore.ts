import { PRESETS, PRESET_NAMES, activePreset, type PresetName } from './presets';
import { snap } from './scale';
import { DEFAULT_SETTINGS, type NumericSetting, type Settings } from './settings';

/** The part of `localStorage` used here. */
export type SettingsStorage = Pick<Storage, 'getItem' | 'setItem'>;

const KEY = 'event-horizon-bench.settings';
/** Raise it when a setting changes its meaning. Older saves are then ignored. */
const VERSION = 1;
const SAVE_AFTER_MS = 400;

interface Saved {
  settings: Settings;
  /** The preset chosen last, even if sliders were moved since. */
  preset: PresetName;
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** The value if it can be used, moved into range if needed, otherwise undefined. */
function usable(key: keyof Settings, value: unknown): Settings[keyof Settings] | undefined {
  if (typeof DEFAULT_SETTINGS[key] === 'boolean') return typeof value === 'boolean' ? value : undefined;
  return typeof value === 'number' && Number.isFinite(value) ? snap(key as NumericSetting, value) : undefined;
}

/** Copies every usable value from `source`, and says whether anything changed. */
function assign(target: Settings, source: Record<string, unknown>): boolean {
  let changed = false;
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>) {
    const value = usable(key, source[key]);
    if (value === undefined || value === target[key]) continue;
    Object.assign(target, { [key]: value });
    changed = true;
  }
  return changed;
}

/** Reads what an older or a broken version may have written. Never throws. */
export function parseSettings(text: string | null): Saved {
  const result: Saved = { settings: { ...DEFAULT_SETTINGS }, preset: 'balanced' };
  let data: unknown;
  try {
    data = JSON.parse(text ?? '');
  } catch {
    return result;
  }
  if (!isRecord(data) || data.version !== VERSION || !isRecord(data.settings)) return result;
  assign(result.settings, data.settings);
  result.preset = PRESET_NAMES.find((name) => name === data.preset) ?? 'balanced';
  return result;
}

/** `localStorage`, or null where the browser refuses access to it. */
export function browserStorage(): SettingsStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Holds the settings in one object that never gets replaced, so others can keep a reference. */
export class SettingsStore {
  readonly settings: Settings;
  basePreset: PresetName;
  /** False once saving has failed. The settings then last until the page is closed. */
  canSave: boolean;
  private readonly listeners = new Set<() => void>();
  private timeout: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly storage: SettingsStorage | null) {
    this.canSave = storage !== null;
    let text: string | null = null;
    try {
      text = storage?.getItem(KEY) ?? null;
    } catch {
      this.canSave = false;
    }
    const saved = parseSettings(text);
    this.settings = saved.settings;
    this.basePreset = saved.preset;
  }

  /** Null when the quality sliders match no preset. */
  get preset(): PresetName | null {
    return activePreset(this.settings);
  }

  get isDefault(): boolean {
    return (Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>).every(
      (key) => this.settings[key] === DEFAULT_SETTINGS[key],
    );
  }

  /** The value a changed control goes back to: that of the preset, or the default for physics. */
  reference<K extends keyof Settings>(key: K): Settings[K] {
    const values: Settings = { ...DEFAULT_SETTINGS, ...PRESETS[this.basePreset] };
    return values[key];
  }

  change(values: Partial<Settings>): void {
    if (assign(this.settings, { ...values })) this.changed();
  }

  usePreset(name: PresetName): void {
    const different = this.basePreset !== name;
    this.basePreset = name;
    if (assign(this.settings, { ...PRESETS[name] }) || different) this.changed();
  }

  reset(): void {
    this.basePreset = 'balanced';
    assign(this.settings, { ...DEFAULT_SETTINGS });
    this.changed();
  }

  /** Called after every change, also when saving turns out to be impossible. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Saves now if anything is waiting. Call it when the page may be closed. */
  flush(): void {
    if (this.timeout === null) return;
    clearTimeout(this.timeout);
    this.timeout = null;
    const couldSave = this.canSave;
    try {
      const data = { version: VERSION, settings: this.settings, preset: this.basePreset };
      this.storage?.setItem(KEY, JSON.stringify(data));
      this.canSave = this.storage !== null;
    } catch {
      this.canSave = false;
    }
    if (this.canSave !== couldSave) this.listeners.forEach((listener) => listener());
  }

  private changed(): void {
    if (this.timeout !== null) clearTimeout(this.timeout);
    this.timeout = setTimeout(() => this.flush(), SAVE_AFTER_MS);
    this.listeners.forEach((listener) => listener());
  }
}
