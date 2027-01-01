import { describe, expect, test } from 'vitest';
import { MAX_RUNS, RunStore, STORAGE_KEY, type KeyValueStore } from '../src/bench/storage';
import { fakeRun } from './fakeRun';

class Memory implements KeyValueStore {
  items = new Map<string, string>();
  constructor(private readonly quota = Infinity) {}
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (value.length > this.quota) throw new DOMException('full', 'QuotaExceededError');
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

const run = (minute: number) => fakeRun({ startedAt: new Date(Date.UTC(2027, 0, 1, 10, minute)).toISOString() });

describe('RunStore', () => {
  test('keeps runs, newest first', () => {
    const memory = new Memory();
    const store = new RunStore(() => memory);
    store.add(run(1));
    store.add(run(2));
    expect(new RunStore(() => memory).runs).toEqual([run(2), run(1)]);
    expect(store.problem).toBeNull();
  });

  test('drops the oldest run beyond the limit', () => {
    const store = new RunStore(() => new Memory());
    for (let i = 0; i < MAX_RUNS + 3; i++) store.add(run(i));
    expect(store.runs).toHaveLength(MAX_RUNS);
    expect(store.runs[0]).toEqual(run(MAX_RUNS + 2));
    expect(store.runs.at(-1)).toEqual(run(3));
  });

  test('makes room when the browser says storage is full', () => {
    const one = JSON.stringify({ version: 1, runs: [run(0)] }).length;
    const memory = new Memory(one * 2.5);
    const store = new RunStore(() => memory);
    for (let i = 0; i < 4; i++) store.add(run(i));
    expect(store.runs.map((r) => r.id)).toEqual([run(3).id, run(2).id]);
    expect(new RunStore(() => memory).runs).toHaveLength(2);
  });

  test('a run that cannot be saved is still shown, with a warning', () => {
    const store = new RunStore(() => new Memory(10));
    store.add(run(1));
    expect(store.runs).toHaveLength(1);
    expect(store.problem).toMatch(/not saved/);
  });

  test('works without storage', () => {
    const store = new RunStore(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    store.add(run(1));
    expect(store.runs).toHaveLength(1);
    expect(store.problem).toMatch(/not saved/);
  });

  test('unreadable data is set aside, not lost', () => {
    const memory = new Memory();
    memory.setItem(STORAGE_KEY, '{broken');
    const store = new RunStore(() => memory);
    expect(store.runs).toEqual([]);
    expect(store.problem).toMatch(/could not be read/);
    store.add(run(1));
    expect([...memory.items.values()]).toContain('{broken');
  });

  test('data from a newer version of the app is left alone', () => {
    const memory = new Memory();
    const newer = JSON.stringify({ version: 99, runs: [] });
    memory.setItem(STORAGE_KEY, newer);
    const store = new RunStore(() => memory);
    store.add(run(1));
    expect(memory.getItem(STORAGE_KEY)).toBe(newer);
    expect(store.problem).toMatch(/newer version/);
  });

  test('skips entries that are not runs', () => {
    const memory = new Memory();
    memory.setItem(STORAGE_KEY, JSON.stringify({ version: 1, runs: [null, { id: 'x' }, run(1)] }));
    expect(new RunStore(() => memory).runs).toEqual([run(1)]);
  });

  test('removes a run', () => {
    const memory = new Memory();
    const store = new RunStore(() => memory);
    store.add(run(1));
    store.add(run(2));
    store.remove(run(1).id);
    expect(new RunStore(() => memory).runs).toEqual([run(2)]);
  });
});
