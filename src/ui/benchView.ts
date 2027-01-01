import './bench.css';
import { compareRuns } from '../bench/compare';
import { resultNotes } from '../bench/describe';
import { browserEnvironment } from '../bench/environment';
import { exportRuns, type ExportOutcome } from '../bench/export';
import type { BenchHost, Environment } from '../bench/host';
import { FRAME_LIMIT_MS, heatPlan, quickPlan, type BenchKind } from '../bench/plan';
import { BenchRunner, type Progress } from '../bench/runner';
import type { BenchRun } from '../bench/run';
import type { Point } from '../bench/stats';
import { RunStore } from '../bench/storage';
import { comparisonTable, format, runTable } from './benchTables';
import { button, copyText, el } from './dom';
import { LinePlot, type PlotOptions } from './linePlot';

const NAME: Record<BenchKind, string> = { quick: 'Quick run', heat: 'Heat run' };
const CONFIRM_MS = 4000;

const EXPORTED: Record<ExportOutcome, string> = {
  shared: 'Shared',
  cancelled: 'Export JSON',
  saved: 'Saved to downloads',
  copied: 'Copied as text',
  failed: 'Export was refused',
};

const measuredSeconds = (kind: BenchKind) =>
  (kind === 'quick' ? quickPlan() : heatPlan()).stages.reduce((sum, s) => sum + s.measureMs, 0) / 1000;

function clock(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function date(run: BenchRun): string {
  const options = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } as const;
  return new Date(run.startedAt).toLocaleString('en-GB', options);
}

/** The quick run is about the time per frame, the heat run about the speed. */
function plotOptions(
  kind: BenchKind,
  series: readonly { name: string; points: readonly Point[] }[],
  pauses: BenchRun['pauses'] = [],
): PlotOptions {
  const common = {
    xMax: measuredSeconds(kind),
    marks: pauses.map((p) => ({ x: p.at, label: `paused ${format(p.length)} s` })),
  };
  const lines = (y: (p: Point) => number) =>
    series.map((s) => ({ name: s.name, points: s.points.map((p) => ({ x: p.seconds, y: y(p) })) }));
  if (kind === 'quick')
    return {
      ...common,
      yTitle: 'GPU time per frame, ms',
      xTitle: 's',
      xTicks: [0, 10, 20, 30, 40, 50],
      formatX: (x) => format(x),
      formatY: (y) => format(y, y > 0 && y < 100 && y % 1 ? 1 : 0),
      reference: { y: FRAME_LIMIT_MS, label: '16.7 ms, 60 fps' },
      series: lines((p) => p.gpuMs),
    };
  return {
    ...common,
    yTitle: 'Million ray steps per second',
    xTitle: 'min',
    xTicks: [0, 120, 240, 360, 480, 600],
    formatX: (x) => (x % 60 ? clock(x) : String(x / 60)),
    formatY: (y) => format(y),
    series: lines((p) => p.megaStepsPerSecond),
  };
}

export interface BenchViewOptions {
  page?: Environment;
  store?: RunStore;
  /** For the error sheet. */
  onError?: (error: unknown) => void;
}

/**
 * The benchmark in the panel, and `bar`, which goes directly on the screen: it
 * holds the stop button and has to stay visible when the panel is closed.
 */
export class BenchView {
  readonly element = el('section', 'bench');
  readonly bar = el('div', 'bench-bar');
  private readonly runner: BenchRunner;
  private readonly store: RunStore;

  private readonly barTitle = el('strong');
  private readonly barNumbers = el('span');
  private readonly stop: HTMLButtonElement;

  private readonly startArea: HTMLElement;
  private readonly liveArea = el('div', 'live');
  private readonly liveText = el('p');
  private readonly livePlot = new LinePlot();
  private readonly message = el('p', 'message');
  private readonly resultArea = el('div', 'result');
  private readonly pastArea = el('div', 'past');
  /** Ids of the runs to compare, in the order they were picked. */
  private picked: string[] = [];
  private shownPoints = -1;

  constructor(
    host: BenchHost,
    { page = browserEnvironment, store = new RunStore(), onError = () => {} }: BenchViewOptions = {},
  ) {
    this.store = store;
    this.runner = new BenchRunner(host, page, (progress) => this.showProgress(progress));
    const start = (kind: BenchKind) => button(`Start ${NAME[kind].toLowerCase()}`, () => void this.start(kind, onError));
    this.startArea = el(
      'div',
      'start',
      start('quick'),
      el('p', '', 'Up to 60 seconds. The load rises in ten stages until one frame takes the GPU longer than 16.7 ms.'),
      start('heat'),
      el('p', '', 'Ten minutes of the same heavy load, to see whether the device slows down as it gets warm. Leave the page open.'),
    );
    this.stop = button('Stop', () => {
      this.stop.disabled = true;
      this.stop.textContent = 'Stopping';
      this.runner.stop();
    });
    this.bar.append(el('div', '', this.barTitle, this.barNumbers), this.stop);
    this.bar.hidden = true;
    this.liveArea.append(this.liveText, this.livePlot.element);
    this.element.append(
      el('h2', '', 'Benchmark'),
      el('p', '', 'Picture size, camera path and time steps are fixed, so runs can be compared. The score is how many ray steps the GPU really carries out per second.'),
      this.startArea,
      this.liveArea,
      this.message,
      this.resultArea,
      this.pastArea,
    );
    this.showIdle();
  }

  get running(): boolean {
    return this.runner.running !== null;
  }

  private async start(kind: BenchKind, onError: (error: unknown) => void): Promise<void> {
    if (this.running) return;
    this.stop.disabled = false;
    this.stop.textContent = 'Stop';
    this.bar.hidden = false;
    this.startArea.hidden = true;
    this.resultArea.hidden = true;
    this.pastArea.hidden = true;
    this.message.hidden = true;
    this.liveArea.hidden = false;
    this.shownPoints = -1;
    let problem = '';
    let finished = false;
    try {
      const run = await this.runner.run(kind);
      if (run) {
        this.store.add(run);
        this.showRun(run);
        finished = true;
      } else {
        this.resultArea.replaceChildren();
        problem = 'Stopped before there was a result.';
      }
    } catch (error) {
      this.resultArea.replaceChildren();
      problem = `The test failed: ${error instanceof Error ? error.message : String(error)}`;
      onError(error);
    }
    this.showIdle(problem);
    if (finished) this.resultArea.scrollIntoView({ block: 'start' });
  }

  private showIdle(problem = ''): void {
    this.bar.hidden = true;
    this.liveArea.hidden = true;
    this.startArea.hidden = false;
    this.resultArea.hidden = false;
    const text = [problem, this.store.problem].filter(Boolean).join(' ');
    this.message.textContent = text;
    this.message.hidden = text === '';
    this.listRuns();
  }

  private showProgress(p: Progress): void {
    const stage = p.kind === 'quick' ? `, stage ${p.stage} of ${p.stages}` : '';
    this.barTitle.textContent = `${NAME[p.kind]}${stage}`;
    const time = `${clock(p.seconds)} of ${clock(p.totalSeconds)}`;
    const note = p.phase === 'measuring' || p.phase === 'stopping' ? '' : `  ${p.phase}`;
    this.barNumbers.textContent = `${time}${note}`;
    this.liveText.textContent = p.live
      ? `${format(p.live.megaStepsPerSecond)} million steps per second, GPU ${format(p.live.gpuMs, 1)}\u00a0ms${p.live.estimated ? ' (estimated)' : ''}, ${format(p.live.fps)} fps`
      : 'The first numbers appear after the warm-up.';
    if (p.points.length === this.shownPoints) return;
    this.shownPoints = p.points.length;
    this.livePlot.show(plotOptions(p.kind, [{ name: 'This run', points: p.points }]));
  }

  private showRun(run: BenchRun): void {
    const s = run.summary;
    const row = (label: string, value: string) => [el('dt', '', label), el('dd', '', value)];
    const plot = new LinePlot();
    plot.show(plotOptions(run.kind, [{ name: NAME[run.kind], points: run.points }], run.pauses));
    const numbers = runTable(run);
    numbers.hidden = run.kind === 'heat';
    const toggle = button('Show every minute', () => {
      numbers.hidden = !numbers.hidden;
      toggle.textContent = numbers.hidden ? 'Show every minute' : 'Hide every minute';
      toggle.setAttribute('aria-expanded', String(!numbers.hidden));
    });
    toggle.hidden = run.kind === 'quick';
    toggle.setAttribute('aria-expanded', 'false');

    this.resultArea.replaceChildren(
      el('h3', '', `${NAME[run.kind]}, ${date(run)}`),
      el('p', 'score', el('strong', '', format(s.megaStepsPerSecond)), 'million ray steps per second'),
      el('p', 'verdict', resultNotes(run)[0]!),
      plot.element,
      el(
        'dl',
        '',
        ...row('GPU time', `${format(s.gpuMs, 2)} ms per frame${run.timing.estimated ? ', estimated' : ''}`),
        ...row('Average fps', `${format(s.fps, 1)}${run.cappedAtHz === null ? '' : `, held by the ${run.cappedAtHz} Hz display`}`),
        ...row('1 % low', `${format(s.low, 1)} fps`),
        ...(run.throttling === null ? [] : row('Last minute', `${format(run.throttling * 100)} % of the first`)),
        ...row('Display loop', run.displayHz === null ? 'irregular' : `${run.displayHz} Hz`),
        ...row('Timing', run.timing.label),
      ),
      ...resultNotes(run).slice(1).map((text) => el('p', '', text)),
      numbers,
      el('div', 'actions', toggle, this.exportButton([run]), this.deleteButton(run)),
    );
  }

  private showComparison(a: BenchRun, b: BenchRun): void {
    const comparison = compareRuns(a, b);
    const parts: Node[] = [el('h3', '', 'Two runs compared')];
    if (a.kind === b.kind) {
      const plot = new LinePlot();
      const name = (run: BenchRun, which: string) => `${which}, ${date(run)}`;
      plot.show(
        plotOptions(a.kind, [
          { name: name(a, 'First'), points: a.points },
          { name: name(b, 'Second'), points: b.points },
        ]),
      );
      parts.push(plot.element);
    } else parts.push(el('p', '', `First: ${NAME[a.kind]}, ${date(a)}. Second: ${NAME[b.kind]}, ${date(b)}.`));
    this.resultArea.replaceChildren(
      ...parts,
      comparisonTable(comparison),
      ...comparison.warnings.map((text) => el('p', '', text)),
      el('div', 'actions', this.exportButton([a, b])),
    );
  }

  private listRuns(): void {
    const { runs } = this.store;
    this.picked = this.picked.filter((id) => runs.some((r) => r.id === id));
    this.pastArea.hidden = runs.length === 0;
    this.pastArea.replaceChildren(
      el('h3', '', 'Runs on this device'),
      ...(runs.length > 1 ? [el('p', '', 'Tap a run to open it, or mark two to compare them.')] : []),
      el('ol', '', ...runs.map((run) => this.runRow(run))),
      el('div', 'actions', this.exportButton(runs, runs.length > 1 ? 'Export all as JSON' : 'Export JSON')),
    );
    this.pastArea.querySelector<HTMLElement>('.actions')!.hidden = runs.length < 2;
  }

  private runRow(run: BenchRun): HTMLElement {
    const open = button('', () => {
      this.showRun(run);
      this.resultArea.scrollIntoView({ block: 'start' });
    });
    const note = run.ended === 'finished' ? '' : `, ${run.ended}`;
    open.append(
      el('span', '', `${NAME[run.kind]}${note}`),
      el('span', 'number', format(run.summary.megaStepsPerSecond)),
      el('small', '', date(run)),
    );
    const pick = button('Compare', () => this.pick(run.id), 'pick');
    pick.setAttribute('aria-pressed', String(this.picked.includes(run.id)));
    pick.setAttribute('aria-label', `Compare ${NAME[run.kind]}, ${date(run)}`);
    pick.hidden = this.store.runs.length < 2;
    return el('li', '', open, pick);
  }

  private pick(id: string): void {
    this.picked = this.picked.includes(id) ? this.picked.filter((p) => p !== id) : [...this.picked.slice(-1), id];
    this.listRuns();
    const runs = this.picked.map((p) => this.store.runs.find((r) => r.id === p)!);
    // The older run comes first, so the change reads forwards in time
    const [a, b] = runs.sort((x, y) => x.startedAt.localeCompare(y.startedAt));
    if (!a || !b) return;
    this.showComparison(a, b);
    this.resultArea.scrollIntoView({ block: 'start' });
  }

  private exportButton(runs: readonly BenchRun[], label = 'Export JSON'): HTMLButtonElement {
    const node = button(label, async () => {
      const outcome = await exportRuns(runs, copyText);
      if (outcome !== 'cancelled') node.textContent = EXPORTED[outcome];
      setTimeout(() => (node.textContent = label), 2000);
    });
    return node;
  }

  private deleteButton(run: BenchRun): HTMLButtonElement {
    let sure = false;
    const node = button('Delete', () => {
      if (!sure) {
        sure = true;
        node.textContent = 'Delete for good?';
        setTimeout(() => {
          sure = false;
          node.textContent = 'Delete';
        }, CONFIRM_MS);
        return;
      }
      this.store.remove(run.id);
      this.resultArea.replaceChildren();
      this.showIdle();
    });
    return node;
  }
}
