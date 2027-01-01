import { PRESET_LABELS, PRESET_NAMES } from '../core/presets';
import { formatNumber, formatValue, fromFraction, graduations, snap, toFraction } from '../core/scale';
import { RANGES, type NumericSetting } from '../core/settings';
import type { SettingsStore } from '../core/settingsStore';
import { button, el } from './dom';

/** Sideways movement that starts a drag, in CSS pixels. */
const SLOP = 6;
/** A finger that stays longer was resting, not tapping. */
const TAP_MS = 400;

/** A part of the panel that redraws itself from the store. */
export interface Control {
  element: HTMLElement;
  update(): void;
}

/**
 * Decides what a finger on a slider means. Positions are measured from the
 * left end of the scale, results are fractions of it, null means no change.
 */
export class SliderDrag {
  private state: 'idle' | 'pressed' | 'dragging' | 'ignored' = 'idle';
  private startX = 0;
  private startY = 0;
  private startTime = 0;
  private fraction = 0;
  private width = 1;
  private canTap = true;

  get dragging(): boolean {
    return this.state === 'dragging';
  }

  /** `fraction` is where the pointer is now. Times are in ms. */
  down(x: number, y: number, time: number, fraction: number, width: number, canTap: boolean): void {
    this.state = 'pressed';
    this.startTime = time;
    this.startX = x;
    this.startY = y;
    this.fraction = fraction;
    this.width = Math.max(1, width);
    this.canTap = canTap;
  }

  move(x: number, y: number): number | null {
    if (this.state === 'pressed') {
      const dx = Math.abs(x - this.startX);
      const dy = Math.abs(y - this.startY);
      if (Math.max(dx, dy) <= SLOP) return null;
      this.state = dx > dy ? 'dragging' : 'ignored';
      // Measured from here, so the pointer does not jump by the slop
      this.startX = x;
    }
    if (this.state !== 'dragging') return null;
    return Math.min(1, Math.max(0, this.fraction + (x - this.startX) / this.width));
  }

  up(time: number): number | null {
    const tapped = this.state === 'pressed' && this.canTap && time - this.startTime <= TAP_MS;
    this.state = 'idle';
    return tapped ? Math.min(1, Math.max(0, this.startX / this.width)) : null;
  }

  /** The browser took over, usually to scroll. Gives the fraction from before the drag. */
  cancel(): number | null {
    const before = this.state === 'dragging' ? this.fraction : null;
    this.state = 'idle';
    return before;
  }
}

const SVG = 'http://www.w3.org/2000/svg';

function drawing(className: string, viewBox: string, ...paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

const place = (node: HTMLElement | SVGElement, fraction: number) =>
  node.style.setProperty('--at', String(fraction));

/** The pointer: a wedge that stands on the scale, with a hairline across the marks. */
const needle = () => drawing('needle', '0 0 15 26', 'M0.5 0h14L7.5 13z', 'M7 12h1v14h-1z');
/** Stays where the pointer started, and shows once the pointer has left. */
const origin = () => drawing('origin', '0 0 15 26', 'M1.3 0.5h12.4L7.5 11.9z');

/** Lines at fractions of the width. Longer ones reach further down. */
function marks(groups: Array<{ at: number[]; length: number }>): SVGSVGElement {
  const ticks = groups.flatMap(({ at, length }) => at.map((f) => `M${(f * 1000).toFixed(2)} 0v${length}`)).join('');
  const svg = drawing('marks', '0 0 1000 12', ticks);
  svg.setAttribute('preserveAspectRatio', 'none');
  return svg;
}

/**
 * One numeric setting: name, value, a way back once it was changed, and the scale.
 * `isScrolling` is true while the panel moves, when a tap is meant to stop it.
 */
export function slider(key: NumericSetting, store: SettingsStore, isScrolling: () => boolean): Control {
  const { label, min, max, step } = RANGES[key];
  const value = el('output', 'value');
  const back = button('', () => store.change({ [key]: store.reference(key) }), 'back');
  const pointer = needle();
  const start = origin();
  const { major, minor, labels } = graduations(key);
  const fraction = (v: number) => toFraction(key, v);
  const numbers = labels.map(({ value: v, text }) => {
    const number = el('span', 'number', text);
    place(number, fraction(v));
    return number;
  });
  const track = el('div', 'track');
  track.append(
    marks([
      { at: major.map(fraction), length: 11 },
      { at: minor.map(fraction), length: 5 },
    ]),
    ...numbers,
    start,
    pointer,
  );
  const scale = el('div', 'scale', track);
  scale.tabIndex = 0;
  scale.setAttribute('role', 'slider');
  scale.setAttribute('aria-label', label);
  scale.setAttribute('aria-valuemin', String(min));
  scale.setAttribute('aria-valuemax', String(max));

  const drag = new SliderDrag();
  const set = (f: number | null) => {
    if (f !== null) store.change({ [key]: fromFraction(key, f) });
  };
  const finish = () => scale.classList.remove('held');
  scale.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const { left, width } = track.getBoundingClientRect();
    drag.down(e.clientX - left, e.clientY, e.timeStamp, fraction(store.settings[key]), width, !isScrolling());
  });
  scale.addEventListener('pointermove', (e) => {
    if (!e.isPrimary) return;
    const f = drag.move(e.clientX - track.getBoundingClientRect().left, e.clientY);
    if (!drag.dragging) return;
    if (!scale.classList.contains('held')) {
      scale.classList.add('held');
      scale.setPointerCapture(e.pointerId);
    }
    set(f);
  });
  scale.addEventListener('pointerup', (e) => {
    if (e.isPrimary) set(drag.up(e.timeStamp));
    finish();
  });
  // Arrives when the browser decides that the finger is scrolling the panel
  scale.addEventListener('pointercancel', (e) => {
    if (e.isPrimary) set(drag.cancel());
    finish();
  });
  scale.addEventListener('keydown', (e) => {
    const big = Math.max(step, (max - min) / 10);
    const now = store.settings[key];
    const next = {
      ArrowRight: now + step,
      ArrowUp: now + step,
      ArrowLeft: now - step,
      ArrowDown: now - step,
      PageUp: now + big,
      PageDown: now - big,
      Home: min,
      End: max,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    store.change({ [key]: snap(key, next) });
  });

  let shown: number | null = null;
  let shownReference: number | null = null;
  return {
    element: el('div', 'slider', el('div', 'heading', el('span', 'name', label), back, value), scale),
    update() {
      const now = store.settings[key];
      const reference = store.reference(key);
      if (now === shown && reference === shownReference) return;
      shown = now;
      shownReference = reference;
      const text = formatValue(key, now);
      value.textContent = text;
      scale.setAttribute('aria-valuenow', String(now));
      scale.setAttribute('aria-valuetext', text);
      place(pointer, fraction(now));
      place(start, fraction(reference));
      back.textContent = `back to ${formatNumber(key, reference)}`;
      back.setAttribute('aria-label', `${label}: back to ${formatValue(key, reference)}`);
      back.hidden = now === reference;
    },
  };
}

/** A scale with a few named positions. The outlined wedge marks where you came from. */
function positions(choices: HTMLElement[]) {
  const at = (i: number) => i / (choices.length - 1);
  const pointer = needle();
  const start = origin();
  return {
    element: el('div', 'stops', marks([{ at: choices.map((_, i) => at(i)), length: 11 }]), start, pointer, ...choices),
    /** An index below 0 means that none of the positions is taken. */
    show(active: number, from: number): void {
      pointer.style.visibility = active < 0 ? 'hidden' : '';
      if (active >= 0) place(pointer, at(active));
      place(start, at(from));
      choices.forEach((choice, i) => choice.classList.toggle('chosen', i === active));
    },
  };
}

/** Picks one of the presets. Once a quality slider differs, no position is taken. */
export function presetSelector(store: SettingsStore): Control {
  const buttons = PRESET_NAMES.map((name) => {
    const node = button(PRESET_LABELS[name], () => store.usePreset(name), 'stop');
    node.setAttribute('role', 'radio');
    return node;
  });
  const { element, show } = positions(buttons);
  element.setAttribute('role', 'radiogroup');
  element.setAttribute('aria-label', 'Preset');
  return {
    element,
    update() {
      const { preset, basePreset } = store;
      show(preset ? PRESET_NAMES.indexOf(preset) : -1, PRESET_NAMES.indexOf(basePreset));
      buttons.forEach((node, i) => node.setAttribute('aria-checked', String(PRESET_NAMES[i] === preset)));
    },
  };
}

/** A switch with two positions, for a setting that is on or off. */
export function toggle(key: 'beaming', label: string, explanation: string, store: SettingsStore): Control {
  const { element, show } = positions([el('span', 'stop', 'Off'), el('span', 'stop', 'On')]);
  const node = button('', () => store.change({ [key]: !store.settings[key] }), 'switch');
  node.setAttribute('role', 'switch');
  node.setAttribute('aria-label', label);
  node.append(el('span', 'name', label), element);
  return {
    element: el('div', 'toggle-row', node, el('p', '', explanation)),
    update() {
      const on = store.settings[key];
      show(Number(on), Number(store.reference(key)));
      node.setAttribute('aria-checked', String(on));
    },
  };
}
