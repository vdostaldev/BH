import type { BenchRun } from './run';

const FORMAT = 1;

export function exportText(runs: readonly BenchRun[]): string {
  return JSON.stringify({ app: 'Event Horizon Bench', format: FORMAT, runs }, null, 2);
}

export function exportName(runs: readonly BenchRun[]): string {
  const time = (runs[0]?.startedAt ?? '').slice(0, 16).replace('T', '-').replace(':', '');
  const what = runs.length === 1 ? runs[0]!.kind : `${runs.length}-runs`;
  return `event-horizon-bench-${what}-${time}.json`;
}

export type ExportOutcome = 'shared' | 'cancelled' | 'saved' | 'copied' | 'failed';

export interface ExportWays {
  /** Null if the browser cannot share files. */
  share: (() => Promise<void>) | null;
  /** False if the browser cannot download. */
  save: () => boolean;
  copy: () => Promise<boolean>;
}

export async function shareRuns({ share, save, copy }: ExportWays): Promise<ExportOutcome> {
  if (share)
    try {
      await share();
      return 'shared';
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
    }
  if (save()) return 'saved';
  return (await copy()) ? 'copied' : 'failed';
}

function download(file: File): boolean {
  // In a page opened from the home screen, Safari shows the file instead of saving it
  const standalone = (navigator as { standalone?: boolean }).standalone === true;
  if (standalone || !('download' in HTMLAnchorElement.prototype)) return false;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  return true;
}

/** Call straight from a tap, otherwise Safari refuses the share sheet. */
export function exportRuns(runs: readonly BenchRun[], copyText: (text: string) => Promise<boolean>): Promise<ExportOutcome> {
  const text = exportText(runs);
  const file = new File([text], exportName(runs), { type: 'application/json' });
  const data = { files: [file] };
  return shareRuns({
    share: navigator.canShare?.(data) ? () => navigator.share(data) : null,
    save: () => download(file),
    copy: () => copyText(text),
  });
}
