import type { BenchRun } from './run';

export const STORAGE_KEY = 'event-horizon-bench.runs';
export const MAX_RUNS = 30;
const VERSION = 1;

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const NOT_SAVED = 'This result is not saved and will be gone when the page closes. Export it to keep it.';

function isRun(value: unknown): value is BenchRun {
  const run = value as Partial<BenchRun> | null;
  return (
    typeof run?.id === 'string' &&
    (run.kind === 'quick' || run.kind === 'heat') &&
    typeof run.summary?.megaStepsPerSecond === 'number' &&
    Array.isArray(run.stages) &&
    Array.isArray(run.points)
  );
}

/** Past runs on this device, newest first. Never throws, `problem` says what went wrong. */
export class RunStore {
  runs: BenchRun[] = [];
  problem: string | null = null;
  private storage: KeyValueStore | null = null;

  /** Reading `localStorage` can throw, so it is passed as a function. */
  constructor(open: () => KeyValueStore = () => localStorage) {
    try {
      this.storage = open();
      this.load(this.storage);
    } catch {
      this.storage = null;
    }
  }

  add(run: BenchRun): void {
    this.runs = [run, ...this.runs.filter((r) => r.id !== run.id)].slice(0, MAX_RUNS);
    this.save();
  }

  remove(id: string): void {
    this.runs = this.runs.filter((r) => r.id !== id);
    this.save();
  }

  private load(storage: KeyValueStore): void {
    const text = storage.getItem(STORAGE_KEY);
    if (text === null) return;
    try {
      const data = JSON.parse(text) as { version: number; runs: unknown[] };
      if (data.version > VERSION) {
        this.problem = 'Saved runs come from a newer version of this page and are left as they are.';
        this.storage = null;
        return;
      }
      this.runs = data.runs.filter(isRun);
    } catch {
      this.problem = 'Saved runs could not be read. They were set aside and a new list was started.';
      storage.setItem(`${STORAGE_KEY}.unreadable`, text);
      storage.removeItem(STORAGE_KEY);
    }
  }

  private save(): void {
    if (!this.storage) {
      this.problem = [this.problem, NOT_SAVED].filter((v, i, all) => v && all.indexOf(v) === i).join(' ');
      return;
    }
    // When storage is full, the oldest runs make room for the new one
    for (let count = this.runs.length; count >= Math.min(1, this.runs.length); count--) {
      const runs = this.runs.slice(0, count);
      try {
        this.storage.setItem(STORAGE_KEY, JSON.stringify({ version: VERSION, runs }));
        this.runs = runs;
        this.problem = null;
        return;
      } catch {
        // Try again with one run less
      }
    }
    this.problem = NOT_SAVED;
  }
}
