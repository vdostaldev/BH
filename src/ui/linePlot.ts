import { el } from './dom';
import { nearestIndex, ticks } from './plotScale';

export interface PlotPoint {
  x: number;
  y: number;
}

export interface PlotSeries {
  name: string;
  points: readonly PlotPoint[];
}

export interface PlotOptions {
  /** What is plotted, with its unit. Printed above the axis. */
  yTitle: string;
  xTitle: string;
  formatX: (x: number) => string;
  formatY: (y: number) => string;
  /** Right end of the x axis. */
  xMax: number;
  xTicks: readonly number[];
  reference?: { y: number; label: string };
  /** Points in time worth knowing about, such as a pause. */
  marks?: readonly { x: number; label: string }[];
  /** The first takes colour a, the second colour b. */
  series: readonly PlotSeries[];
}

const SVG = 'http://www.w3.org/2000/svg';
const HEIGHT = 190;
const MARGIN = { top: 16, right: 10, bottom: 22 };
const CHARACTER = 7.2; // Width at 11 px

function node(tag: string, attributes: Record<string, string | number>, text?: string): SVGElement {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}

/**
 * Lines over time. Dragging across it, or the arrow keys, read values into the
 * line above the plot, where a finger does not cover them. All values are also
 * in the table that belongs to the plot.
 */
export class LinePlot {
  readonly element = el('figure', 'plot');
  private readonly svg = node('svg', { role: 'img', tabindex: 0 }) as SVGSVGElement;
  private readonly title = el('span');
  private readonly value = el('output');
  private readonly legend = el('ul');
  private options: PlotOptions | null = null;
  private width = 0;
  /** Left edge of the plot, after the axis labels. */
  private left = 0;
  private cursor: number | null = null;

  constructor() {
    this.element.append(el('figcaption', '', this.title, this.value), this.legend, this.svg);
    new ResizeObserver(() => this.resize()).observe(this.element);
    const read = (event: PointerEvent) => this.readAt(event.clientX);
    this.svg.addEventListener('pointerdown', read);
    this.svg.addEventListener('pointermove', read);
    this.svg.addEventListener('pointerleave', () => this.moveCursor(null));
    this.svg.addEventListener('blur', () => this.moveCursor(null));
    this.svg.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      const points = this.options?.series[0]?.points ?? [];
      if (!step || points.length === 0) return;
      event.preventDefault();
      const from = this.cursor === null ? (step > 0 ? -1 : points.length) : nearestIndex(points, this.cursor);
      this.moveCursor(points[Math.min(points.length - 1, Math.max(0, from + step))]!.x);
    });
  }

  show(options: PlotOptions): void {
    this.options = options;
    this.title.textContent = options.yTitle;
    this.svg.setAttribute('aria-label', `${options.yTitle} over ${options.xTitle}`);
    this.legend.hidden = options.series.length < 2;
    this.legend.replaceChildren(
      ...options.series.map((s, i) => el('li', `key ${'ab'[i]}`, el('span', '', s.name), el('output'))),
    );
    this.draw();
  }

  private resize(): void {
    const width = Math.round(this.element.clientWidth);
    if (width === this.width || width === 0) return;
    this.width = width;
    this.draw();
  }

  private draw(): void {
    const { options, width } = this;
    if (!options || width === 0) return;
    const { series, xMax, formatX, formatY, reference } = options;
    const largest = Math.max(reference?.y ?? 0, ...series.flatMap((s) => s.points.map((p) => p.y)));
    const yTicks = ticks(largest * 1.08, 4);
    const left = Math.ceil(Math.max(...yTicks.map((t) => formatY(t).length)) * CHARACTER) + 8;
    this.left = left;
    const x = (value: number) => left + (value / xMax) * (width - left - MARGIN.right);
    const y = (value: number) =>
      HEIGHT - MARGIN.bottom - (value / yTicks.at(-1)!) * (HEIGHT - MARGIN.top - MARGIN.bottom);
    const [right, base] = [width - MARGIN.right, HEIGHT - MARGIN.bottom];

    const parts: SVGElement[] = [];
    for (const tick of yTicks) {
      parts.push(node('line', { class: 'grid', x1: left, x2: right, y1: y(tick), y2: y(tick) }));
      parts.push(node('text', { x: left - 8, y: y(tick) + 4, 'text-anchor': 'end' }, formatY(tick)));
    }
    for (const tick of options.xTicks) {
      const anchor = tick === 0 ? 'start' : tick === options.xTicks.at(-1) ? 'end' : 'middle';
      const label = tick === 0 ? `0 ${options.xTitle}` : formatX(tick);
      parts.push(node('text', { x: x(tick), y: HEIGHT - 5, 'text-anchor': anchor }, label));
    }
    for (const mark of options.marks ?? []) {
      const near = mark.x > xMax / 2;
      parts.push(node('line', { class: 'mark', x1: x(mark.x), x2: x(mark.x), y1: MARGIN.top, y2: base }));
      parts.push(
        node('text', { x: x(mark.x) + (near ? -5 : 5), y: base - 7, 'text-anchor': near ? 'end' : 'start' }, mark.label),
      );
    }
    if (reference) {
      parts.push(node('line', { class: 'reference', x1: left, x2: right, y1: y(reference.y), y2: y(reference.y) }));
      parts.push(node('text', { x: left + 4, y: y(reference.y) - 6 }, reference.label));
    }
    series.forEach(({ points }, i) => {
      if (points.length === 0) return;
      const path = points.map((p, k) => `${k ? 'L' : 'M'}${x(p.x).toFixed(1)} ${y(p.y).toFixed(1)}`).join('');
      parts.push(node('path', { class: `line ${'ab'[i]}`, d: path }));
      const end = points.at(-1)!;
      parts.push(node('circle', { class: `dot ${'ab'[i]}`, cx: x(end.x), cy: y(end.y), r: 4 }));
      // Left of the middle it would run into the axis
      if (series.length === 1 && end.x > xMax / 2)
        parts.push(
          node('text', { class: 'end', x: Math.min(x(end.x) + 4, right), y: y(end.y) - 10, 'text-anchor': 'end' }, formatY(end.y)),
        );
    });
    if (this.cursor !== null) parts.push(...this.cursorParts(x, y, base));

    this.svg.setAttribute('viewBox', `0 0 ${width} ${HEIGHT}`);
    this.svg.replaceChildren(...parts);
  }

  private cursorParts(x: (v: number) => number, y: (v: number) => number, base: number): SVGElement[] {
    const { series, formatX, formatY, xTitle } = this.options!;
    const at = this.cursor!;
    const found = series.map((s) => s.points[nearestIndex(s.points, at)]);
    const keys = this.legend.querySelectorAll('output');
    found.forEach((p, i) => keys[i] && (keys[i].textContent = p ? formatY(p.y) : ''));
    const time = `${formatX(at)} ${xTitle}`;
    this.value.textContent = series.length === 1 && found[0] ? `${formatY(found[0].y)} at ${time}` : time;
    return [
      node('line', { class: 'cursor', x1: x(at), x2: x(at), y1: MARGIN.top, y2: base }),
      ...found.flatMap((p, i) => (p ? [node('circle', { class: `dot ${'ab'[i]}`, cx: x(p.x), cy: y(p.y), r: 4 })] : [])),
    ];
  }

  private readAt(clientX: number): void {
    const points = this.options?.series[0]?.points ?? [];
    if (points.length === 0) return;
    const inside = clientX - this.svg.getBoundingClientRect().left - this.left;
    const value = (inside / (this.width - this.left - MARGIN.right)) * this.options!.xMax;
    this.moveCursor(points[nearestIndex(points, value)]!.x);
  }

  private moveCursor(x: number | null): void {
    if (x === this.cursor) return;
    this.cursor = x;
    if (x === null) for (const output of this.element.querySelectorAll('output')) output.textContent = '';
    this.draw();
  }
}
