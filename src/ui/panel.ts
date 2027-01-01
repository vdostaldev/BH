import type { App } from '../app';
import { button, copyButton, el, toggleButton } from './dom';
import { reportText, systemReport } from './report';

export class Panel {
  readonly element = el('aside', 'panel');
  readonly toggle: HTMLButtonElement;
  private readonly table = el('dl');

  constructor(private readonly app: App) {
    this.toggle = button('Open panel', () => this.setOpen(this.element.hidden !== false), 'toggle');
    this.toggle.setAttribute('aria-controls', 'panel');
    this.element.id = 'panel';
    const body = el(
      'div',
      'scroll',
      el('h1', '', 'Event Horizon Bench'),
      el('p', '', 'Every pixel is one light ray, followed backwards from the camera around the black hole.'),
      el('h2', '', 'Motion and gravity in the light'),
      el('p', '', 'The side of the disk that comes towards you is brighter and bluer. Switch this off to see the same gas without it.'),
      el(
        'div',
        'actions',
        toggleButton('Doppler and redshift', (on) => (app.settings.beaming = on), app.settings.beaming),
      ),
      el('h2', '', 'Check the shadow'),
      el('p', '', 'Dashes mark where theory puts the edge. The step view shows the work per ray: brighter rays took more steps, red ones fell in.'),
      el(
        'div',
        'actions',
        toggleButton('Predicted edge', (on) => (app.view.markShadow = on)),
        toggleButton('Steps per ray', (on) => (app.view.showSteps = on)),
      ),
      el('h2', '', 'This device'),
      this.table,
      copyButton('Copy this report', () => reportText(app)),
      el('h2', '', 'Provoke an error'),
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
    );
    this.element.append(body);
    this.setOpen(false);
  }

  update(): void {
    if (this.element.hidden) return;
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

  private setOpen(open: boolean): void {
    this.element.hidden = !open;
    this.toggle.textContent = open ? 'Close panel' : 'Open panel';
    this.toggle.setAttribute('aria-expanded', String(open));
    this.update();
  }
}
