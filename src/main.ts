import '@fontsource/b612/latin-400.css';
import '@fontsource/b612/latin-700.css';
import '@fontsource/b612-mono/latin-400.css';
import './ui/style.css';
import { App } from './app';
import { ErrorLog } from './core/errorLog';
import { ErrorSheet } from './ui/errorSheet';
import { Panel } from './ui/panel';
import { Readout } from './ui/readout';
import { reportText } from './ui/report';

const UI_UPDATE_MS = 250;

const log = new ErrorLog();

window.addEventListener('error', (event) => {
  const error: unknown = event.error;
  const where = `${event.filename}:${event.lineno}:${event.colno}`;
  log.add('javascript', event.message, error instanceof Error && error.stack ? error.stack : where);
});
window.addEventListener('unhandledrejection', (event) => {
  const reason: unknown = event.reason;
  if (reason instanceof Error) log.add('javascript', `${reason.name}: ${reason.message}`, reason.stack);
  else log.add('javascript', `Unhandled promise rejection: ${String(reason)}`);
});

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const app = new App(canvas, log, () => sheet.schedule());
const sheet = new ErrorSheet(
  log,
  () => reportText(app),
  () => app.healthy,
  () => void app.start(),
);
const panel = new Panel(app);
const readout = new Readout(app);
document.querySelector('#interface')!.append(readout.element, panel.toggle, panel.element, sheet.element);

// From here on errors go to the sheet instead of the fallback in index.html
window.__boot.started = true;
document.querySelector('#boot')?.remove();
for (const text of window.__boot.errors) log.add('startup', text);

setInterval(() => {
  readout.update();
  panel.update();
}, UI_UPDATE_MS);

// For the checks in scripts/smoke.cjs and the console of a desktop browser
Object.assign(window, { app });

void app.start();
