import type { App } from '../app';
import { button, copyButton, el } from './dom';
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
      el('p', '', 'Test plate. The simulation replaces it in milestone 2.'),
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
