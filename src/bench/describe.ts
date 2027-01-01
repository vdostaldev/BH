import { FRAME_LIMIT_MS, quickPlan } from './plan';
import type { BenchRun } from './run';

const limit = `${FRAME_LIMIT_MS.toFixed(1)} ms`;
const millions = (steps: number) => `${(steps / 1e6).toFixed(0)} million steps per frame`;

/** How far a quick run got. */
export function limitText(run: BenchRun): string {
  const all = quickPlan().stages.length;
  const reached = run.stages.length;
  if (run.limitReached) return `Passed ${limit} at stage ${reached} of ${all}, with ${millions(run.summary.stepsPerFrame)}.`;
  const last = `The last one took ${run.summary.gpuMs.toFixed(1)} ms with ${millions(run.summary.stepsPerFrame)}.`;
  return reached === all
    ? `Stayed below ${limit} through all ${all} stages. ${last}`
    : `Finished ${reached} of ${all} stages, all below ${limit}. ${last}`;
}

function throttlingText(run: BenchRun): string {
  if (run.throttling === null) return 'Too short to see throttling. That takes at least two minutes.';
  const change = Math.round((1 - run.throttling) * 100);
  if (Math.abs(change) < 1) return 'The last minute was as fast as the first.';
  return `The last minute was ${Math.abs(change)} % ${change > 0 ? 'slower' : 'faster'} than the first.`;
}

/** What has to be known to read the numbers of a run correctly. */
export function resultNotes(run: BenchRun): string[] {
  const { summary } = run;
  const notes = [run.kind === 'quick' ? limitText(run) : throttlingText(run)];
  if (run.cappedAtHz !== null)
    notes.push(
      `The frame rate was held at ${run.cappedAtHz} fps by the display loop. ` +
        `By GPU time alone this load would reach ${(1000 / summary.gpuMs).toFixed(0)} fps.`,
    );
  else {
    notes.push(
      run.displayHz === null
        ? 'The rate of the display loop was irregular. Test frames did not wait for it.'
        : `The display loop runs at ${run.displayHz} Hz. Test frames are rendered back to back and did not wait for it.`,
    );
    if (summary.busy < 0.85)
      notes.push(
        `The GPU was busy only ${(summary.busy * 100).toFixed(0)} % of the time, so the frame rate is not its limit. The score is not affected.`,
      );
  }
  if (run.timing.estimated)
    notes.push('GPU times are estimated from when the browser reports a frame as finished. They are a little too long.');
  if (run.pauses.length > 0) {
    const seconds = run.pauses.reduce((sum, p) => sum + p.length, 0);
    notes.push(
      `Paused for ${seconds.toFixed(0)} s while the page was hidden. ` +
        (run.interrupted ? 'The device could cool down, so do not trust the throttling.' : 'The stage was measured again.'),
    );
  }
  if (run.ended === 'stopped') notes.push('Stopped before the end.');
  if (run.ended === 'failed') notes.push(`Failed before the end: ${run.reason}`);
  return notes;
}
