import type { Experiments, Point } from '../experiments';
import { button, el, toggleButton } from './dom';
import type { DragHandler, Gestures, ViewPoint } from './gestures';
import './experiments.css';

/** Content of the section in the panel. */
export function experimentsPanel(experiments: Experiments): HTMLElement {
  return el(
    'div',
    'experiments-panel',
    el(
      'p',
      '',
      'Tap the disk to drop a cloud of cold gas there. The tides pull it into a stream, which heats up and spirals in.',
    ),
    el(
      'p',
      '',
      'In photon mode, drag across the picture to fire light rays. Red ones fall in, pale ones escape. The small circle is the horizon.',
    ),
    el('p', '', 'In free fall the camera drops through the horizon, which takes about 20 seconds. Drag to look around. It needs a hole without spin.'),
    el(
      'div',
      'actions',
      toggleButton('Photon mode', (on) => (experiments.photonMode = on), experiments.photonMode),
      button('Free fall', () => experiments.startFall()),
    ),
  );
}

/** Numbers of the running experiment, and a way out of the fall when the panel is closed. */
export class ExperimentsReadout {
  private readonly text = el('output');
  private readonly reset = button('Reset view', () => {
    this.experiments.resetView();
    this.update();
  });
  readonly element = el('div', 'experiments', this.text, this.reset);

  constructor(private readonly experiments: Experiments) {
    this.update();
  }

  update(): void {
    const lines = this.experiments.status();
    this.text.hidden = lines === null;
    this.text.textContent = lines?.join('\n') ?? '';
    this.reset.hidden = !this.experiments.falling;
    this.element.hidden = this.text.hidden && this.reset.hidden;
  }
}

/** Taps go to the disk, and drags to photon mode or to the view during a fall. */
export class ExperimentsInput implements DragHandler {
  private from: Point = { x: 0, y: 0 };
  private last: Point = { x: 0, y: 0 };
  private routed = false;

  constructor(
    private readonly experiments: Experiments,
    private readonly gestures: Gestures,
    private readonly surface: HTMLElement,
  ) {
    gestures.onTap = (point) => {
      const { x, y } = this.pixels(point);
      return experiments.onTap(x, y);
    };
    // Who gets a drag is decided when the finger touches the glass, before `gestures` hears of it
    surface.addEventListener('pointerdown', () => this.route(), { capture: true });
  }

  private route(): void {
    const wanted = this.experiments.photonMode || this.experiments.falling;
    if (wanted === this.routed) return;
    this.routed = wanted;
    this.gestures.routeDrag(wanted ? this : null);
  }

  start(point: ViewPoint): void {
    this.from = this.last = this.pixels(point);
    this.experiments.onDrag(this.from, this.from, 'start');
  }

  move(point: ViewPoint): void {
    this.last = this.pixels(point);
    this.experiments.onDrag(this.from, this.last, 'move');
  }

  end(point: ViewPoint): void {
    this.experiments.onDrag(this.from, this.pixels(point), 'end');
  }

  cancel(): void {
    this.experiments.onDrag(this.from, this.last, 'cancel');
  }

  private pixels({ x, y }: ViewPoint): Point {
    const { width, height } = this.surface.getBoundingClientRect();
    return { x: x * width, y: y * height };
  }
}
