import { KIND_LABEL, type ErrorLog } from '../core/errorLog';
import { button, copyButton, el } from './dom';

const REDRAW_MS = 200;

export class ErrorSheet {
  readonly element = el('section', 'errors');
  private readonly title = el('h2');
  private readonly list = el('ol');
  private readonly restart: HTMLButtonElement;
  private readonly dismiss: HTMLButtonElement;
  private scheduled = false;

  constructor(
    private readonly log: ErrorLog,
    getReport: () => string,
    private readonly isHealthy: () => boolean,
    onRestart: () => void,
  ) {
    this.restart = button('Restart renderer', () => {
      log.clear();
      onRestart();
    });
    this.dismiss = button('Dismiss', () => log.clear());
    this.element.setAttribute('role', 'alert');
    this.element.append(
      el(
        'header',
        '',
        this.title,
        copyButton('Copy', () => log.toText(getReport())),
        this.restart,
        this.dismiss,
      ),
      this.list,
    );
    log.subscribe(() => this.schedule());
    this.draw();
  }

  /** An error can arrive every frame, so redraws are limited. */
  schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => {
      this.scheduled = false;
      this.draw();
    }, REDRAW_MS);
  }

  private draw(): void {
    const { entries, dropped } = this.log;
    this.element.hidden = entries.length === 0;
    // With nothing running, restarting is the only way on
    this.restart.hidden = this.isHealthy();
    this.dismiss.hidden = !this.isHealthy();
    const total = entries.length + dropped;
    this.title.textContent = total === 1 ? '1 error' : `${total} errors`;
    this.list.replaceChildren(
      ...entries.map((e) => {
        const repeat = e.count > 1 ? `, ${e.count} times` : '';
        const item = el('li', '', el('h3', '', KIND_LABEL[e.kind] + repeat), el('p', '', e.message));
        if (e.detail) item.append(el('pre', '', e.detail));
        return item;
      }),
    );
  }
}
