import { detectDisplayRate } from '../core/frameStats';
import type { Environment } from './host';

const RATE_FRAMES = 60;
const LONGEST_RATE_CHECK_MS = 2000;

/** Intervals of the display loop. Gives up if it does not run, as in a hidden page. */
function displayIntervals(): Promise<number[]> {
  return new Promise((resolve) => {
    const times: number[] = [];
    let request = 0;
    const finish = () => {
      clearTimeout(timer);
      cancelAnimationFrame(request);
      resolve(times.slice(1).map((t, i) => t - times[i]!));
    };
    const timer = setTimeout(finish, LONGEST_RATE_CHECK_MS);
    const tick = (time: number) => {
      times.push(time);
      if (times.length > RATE_FRAMES) finish();
      else request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
  });
}

/** Without this the iPad switches its screen off during a heat run, which hides the page. */
async function keepAwake(): Promise<() => void> {
  let lock: WakeLockSentinel | null = null;
  let released = false;
  const request = async () => {
    if (released || document.hidden || !navigator.wakeLock) return;
    try {
      lock = await navigator.wakeLock.request('screen');
      if (released) await lock.release();
    } catch {
      // Refused, for example in low power mode. The test still works, but may be paused.
    }
  };
  // The browser drops the lock whenever the page is hidden
  document.addEventListener('visibilitychange', request);
  await request();
  return () => {
    released = true;
    document.removeEventListener('visibilitychange', request);
    void lock?.release().catch(() => {});
  };
}

export const browserEnvironment: Environment = {
  now: () => performance.now(),
  hidden: () => document.hidden,
  onHide(listener) {
    const onChange = () => document.hidden && listener();
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  },
  whenVisible: () =>
    new Promise((resolve) => {
      const onChange = () => {
        if (document.hidden) return;
        document.removeEventListener('visibilitychange', onChange);
        resolve();
      };
      document.addEventListener('visibilitychange', onChange);
      onChange();
    }),
  displayRate: async () => detectDisplayRate(await displayIntervals()),
  keepAwake,
};
