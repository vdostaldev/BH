export type ErrorKind = 'startup' | 'javascript' | 'shader' | 'gpu' | 'device-lost';

export const KIND_LABEL: Record<ErrorKind, string> = {
  startup: 'Startup',
  javascript: 'JavaScript',
  shader: 'Shader',
  gpu: 'GPU validation',
  'device-lost': 'GPU device lost',
};

export interface LoggedError {
  kind: ErrorKind;
  message: string;
  detail: string;
  count: number;
  time: Date;
}

/**
 * Collects errors for the on-screen sheet. A GPU validation error usually
 * repeats every frame, so repeats are counted and the list has a fixed size.
 * The oldest errors are kept because the first one is normally the cause.
 */
export class ErrorLog {
  readonly entries: LoggedError[] = [];
  dropped = 0;
  private readonly listeners: Array<() => void> = [];

  constructor(private readonly capacity = 40) {}

  add(kind: ErrorKind, message: string, detail = ''): void {
    const known = this.entries.find(
      (e) => e.kind === kind && e.message === message && e.detail === detail,
    );
    if (known) known.count++;
    else if (this.entries.length < this.capacity)
      this.entries.push({ kind, message, detail, count: 1, time: new Date() });
    else this.dropped++;
    this.notify();
  }

  clear(): void {
    this.entries.length = 0;
    this.dropped = 0;
    this.notify();
  }

  subscribe(listener: () => void): void {
    this.listeners.push(listener);
  }

  toText(systemReport: string): string {
    const blocks = this.entries.map((e) => {
      const repeat = e.count > 1 ? `, ${e.count} times` : '';
      const head = `[${KIND_LABEL[e.kind]}] ${e.time.toISOString()}${repeat}`;
      return [head, e.message, e.detail].filter(Boolean).join('\n');
    });
    if (this.dropped > 0) blocks.push(`${this.dropped} more errors not listed`);
    if (systemReport) blocks.push(systemReport);
    return blocks.join('\n\n');
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
