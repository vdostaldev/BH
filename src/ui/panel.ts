import type { App } from '../app';
import { PRESET_LABELS } from '../core/presets';
import { RANGES, type NumericSetting } from '../core/settings';
import type { SettingsStore } from '../core/settingsStore';
import { presetSelector, slider, toggle, type Control } from './controls';
import { button, copyButton, el, toggleButton } from './dom';
import { reportText, systemReport } from './report';

/** A tap this soon after the panel moved is meant to stop it, not to set a slider. */
const SCROLL_REST_MS = 150;
const HINT_MS = 6000;
const HINT_KEY = 'event-horizon-bench.knows-how-to-show';

/** Everything hidden, only readout and button, or the whole panel. */
export type PanelState = 'hidden' | 'closed' | 'open';
export type Slot = 'experiments' | 'benchmark';

function section(title: string, ...content: Node[]): HTMLElement {
  return el('section', '', el('h2', '', title), ...content);
}

/** Without trailing zeros: 0.56, 2, 0.1 */
const short = (x: number) => String(Number(x.toPrecision(2)));

export class Panel {
  /** Goes into the page as a whole: button, panel and message. */
  readonly elements: HTMLElement[];
  private readonly panel = el('aside', 'panel');
  private readonly openButton = button('Open panel', () => this.show('open'), 'open');
  private readonly hint = el('p', 'hint');
  private readonly table = el('dl');
  private readonly presetName = el('h1');
  private readonly presetWork = el('p', 'work');
  private readonly resetButton: HTMLButtonElement;
  private readonly unsaved = el('p', '', 'This browser does not let the page save settings. They last until you close it.');
  private readonly slots: Record<Slot, HTMLElement>;
  private readonly controls: Control[];
  private state: PanelState = 'closed';
  private beforeHiding: PanelState = 'closed';
  private lastScroll = -Infinity;
  private hintTimeout = 0;
  /** Takes the last reset back, until something else is changed. */
  private undo: (() => void) | null = null;

  constructor(
    private readonly app: App,
    private readonly store: SettingsStore,
    onResetView: () => void,
  ) {
    const isScrolling = () => performance.now() - this.lastScroll < SCROLL_REST_MS;
    const group = (name: 'quality' | 'physics') =>
      (Object.keys(RANGES) as NumericSetting[])
        .filter((key) => RANGES[key].group === name)
        .map((key) => slider(key, store, isScrolling));
    const presets = presetSelector(store);
    const quality = group('quality');
    const physics = group('physics');
    const beaming = toggle(
      'beaming',
      'Doppler beaming and redshift',
      'Switch it off to see how the gas glows by itself, without the effects of its speed and of gravity.',
      store,
    );
    this.controls = [presets, ...quality, ...physics, beaming];
    this.resetButton = button('', () => this.reset());

    // The benchmark brings its own title
    this.slots = { experiments: section('Experiments'), benchmark: el('div') };
    for (const slot of Object.values(this.slots)) slot.hidden = true;

    const scroll = el(
      'div',
      'scroll',
      el(
        'div',
        'sections',
        el(
          'section',
          'preset',
          el('div', '', el('div', 'state', this.presetName, this.resetButton), this.presetWork, this.unsaved),
          presets.element,
        ),
        section(
          'Quality',
          el('p', '', 'r is the distance to the hole.'),
          ...quality.map((c) => c.element),
        ),
        section(
          'Physics',
          el('p', '', 'rs is the Schwarzschild radius, τ optical depth.'),
          ...physics.map((c) => c.element),
          beaming.element,
        ),
        this.slots.experiments,
        this.slots.benchmark,
        section(
          'Camera',
          el('p', '', 'Drag to orbit, pinch to zoom. Reset the view to let it drift by itself again.'),
          el('div', 'actions', button('Reset view', onResetView)),
        ),
        section(
          'Check the shadow',
          el('p', '', 'Dashes mark where theory puts the edge. The step view shows the work per ray: brighter rays took more steps, red ones fell in.'),
          el(
            'div',
            'actions',
            toggleButton('Predicted edge', (on) => (app.view.markShadow = on)),
            toggleButton('Steps per ray', (on) => (app.view.showSteps = on)),
          ),
        ),
        section('This device', this.table, copyButton('Copy this report', () => reportText(app))),
        section(
          'Provoke an error',
          el('p', '', 'Each one must open the error sheet. After dropping the GPU, the picture stops until you restart it there.'),
          el(
            'div',
            'actions',
            button('Break a shader', () => void app.raiseShaderError()),
            button('Throw in JavaScript', () => {
              throw new Error('Deliberate error from the panel');
            }),
            button('Drop the GPU device', () => app.dropDevice()),
          ),
        ),
        section(
          'Event Horizon Bench',
          el('p', '', 'Every pixel is one light ray, followed backwards from the camera around the black hole.'),
        ),
      ),
    );
    scroll.addEventListener('scroll', () => (this.lastScroll = performance.now()), { passive: true });

    this.panel.id = 'panel';
    this.panel.setAttribute('aria-label', 'Settings');
    this.openButton.setAttribute('aria-controls', 'panel');
    this.hint.setAttribute('role', 'status');
    this.panel.append(
      el(
        'header',
        '',
        button('Hide everything', () => this.show('hidden')),
        button('Close panel', () => this.show('closed')),
      ),
      scroll,
    );
    this.elements = [this.openButton, this.panel, this.hint];

    store.subscribe(() => this.draw());
    this.draw();
    this.show('closed');
  }

  /** Puts an element into one of the sections kept free for it, and shows that section. */
  mount(slot: Slot, element: HTMLElement): void {
    this.slots[slot].append(element);
    this.slots[slot].hidden = false;
  }

  /** The stylesheet takes the state from the page, because the readout and the picture follow it too. */
  show(state: PanelState): void {
    if (state === 'hidden' && this.state !== 'hidden') this.beforeHiding = this.state;
    this.state = state;
    document.documentElement.dataset.panel = state;
    this.openButton.setAttribute('aria-expanded', String(state === 'open'));
    if (state === 'hidden') this.explainOnce();
    else this.hideHint();
    this.update();
  }

  /** Hides everything but the picture, or brings back what was there. */
  toggleHidden(): void {
    this.show(this.state === 'hidden' ? this.beforeHiding : 'hidden');
  }

  /** Says how to bring the interface back, if it is gone. */
  remind(): void {
    if (this.state !== 'hidden') return;
    // A mouse or trackpad means that there is probably a keyboard too
    const keyboard = matchMedia('(any-pointer: fine)').matches;
    this.hint.textContent = `Tap with two fingers${keyboard ? ' or press H' : ''} to bring the controls back.`;
    this.hint.classList.add('visible');
    clearTimeout(this.hintTimeout);
    this.hintTimeout = window.setTimeout(() => this.hideHint(), HINT_MS);
  }

  /** Refreshes the device report. Settings redraw themselves when they change. */
  update(): void {
    if (this.state !== 'open') return;
    const rows = systemReport(this.app);
    const values = this.table.querySelectorAll('dd');
    // Rewriting only changed values keeps a text selection alive
    if (values.length === rows.length)
      rows.forEach(([, value], i) => {
        if (values[i]!.textContent !== value) values[i]!.textContent = value;
      });
    else
      this.table.replaceChildren(
        ...rows.flatMap(([label, value]) => [el('dt', '', label), el('dd', '', value)]),
      );
  }

  private draw(): void {
    const { store } = this;
    const { renderScale, samplesPerPixel, maxSteps } = store.settings;
    for (const control of this.controls) control.update();
    const rays = short(renderScale ** 2 * samplesPerPixel);
    this.presetName.textContent = store.preset ? PRESET_LABELS[store.preset] : 'Custom';
    this.presetWork.textContent =
      `${rays} ${rays === '1' ? 'ray' : 'rays'} per screen pixel, up to ${maxSteps} steps each.` +
      (store.preset === 'melt' ? '\nMeant to overload the GPU.' : '') +
      (store.preset ? '' : `\nStarted from ${PRESET_LABELS[store.basePreset]}.`);
    this.undo = null;
    this.resetButton.textContent = 'Reset all';
    this.resetButton.hidden = store.isDefault;
    this.unsaved.hidden = store.canSave;
  }

  private reset(): void {
    const { store, undo } = this;
    if (undo) {
      undo();
      return;
    }
    const settings = { ...store.settings };
    const preset = store.basePreset;
    store.reset();
    this.undo = () => {
      store.usePreset(preset);
      store.change(settings);
    };
    this.resetButton.textContent = 'Undo reset';
    this.resetButton.hidden = false;
  }

  private explainOnce(): void {
    try {
      if (localStorage.getItem(HINT_KEY)) return;
      localStorage.setItem(HINT_KEY, '1');
    } catch {
      // Cannot remember it, so say it every time
    }
    this.remind();
  }

  private hideHint(): void {
    clearTimeout(this.hintTimeout);
    this.hint.classList.remove('visible');
  }
}
