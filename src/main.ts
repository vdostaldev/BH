// These load a second file for Greek letters, but only when one is shown
import '@fontsource/b612/400.css';
import '@fontsource/b612/latin-700.css';
import '@fontsource/b612-mono/400.css';
import './ui/style.css';
import { App, logException } from './app';
import { AppBenchHost } from './benchHost';
import { ErrorLog } from './core/errorLog';
import { OrbitControl } from './core/orbit';
import { poseAt } from './core/scene';
import { SettingsStore, browserStorage } from './core/settingsStore';
import { BenchView } from './ui/benchView';
import { ErrorSheet } from './ui/errorSheet';
import { ExperimentsInput, ExperimentsReadout, experimentsPanel } from './ui/experiments';
import { Gestures } from './ui/gestures';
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
const store = new SettingsStore(browserStorage());
const orbit = new OrbitControl(poseAt);
const app = new App(canvas, log, () => sheet.schedule(), store.settings, orbit);
const sheet = new ErrorSheet(
  log,
  () => reportText(app),
  () => app.healthy,
  () => void app.start(),
);
const panel = new Panel(app, store, () => {
  app.experiments.resetView();
  orbit.reset();
});
const readout = new Readout(app);
const bench = new BenchView(new AppBenchHost(app), { onError: (error) => logException(log, error) });
panel.mount('experiments', experimentsPanel(app.experiments));
panel.mount('benchmark', bench.element);
const experiments = new ExperimentsReadout(app.experiments);
document.querySelector('#interface')!.append(readout.element, experiments.element, ...panel.elements, bench.bar, sheet.element);

const gestures = new Gestures(canvas, orbit);
new ExperimentsInput(app.experiments, gestures, canvas);
gestures.onTwoFingerTap = () => panel.toggleHidden();
gestures.onUnusedTap = () => panel.remind();
window.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'h' && !event.metaKey && !event.ctrlKey && !event.altKey) panel.toggleHidden();
});

// Safari may close the page without any further warning
window.addEventListener('pagehide', () => store.flush());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) store.flush();
});

// From here on errors go to the sheet instead of the fallback in index.html
window.__boot.started = true;
document.querySelector('#boot')?.remove();
for (const text of window.__boot.errors) log.add('startup', text);

setInterval(() => {
  readout.update();
  experiments.update();
  panel.update();
}, UI_UPDATE_MS);

// For the checks in scripts/smoke.cjs and the console of a desktop browser
Object.assign(window, { app });

void app.start();
