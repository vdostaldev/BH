import { RANGES, type NumericSetting } from './settings';

const SPACE = '\u00a0';
const MINUS = '\u2212';

/** Most labelled marks on one scale, both ends included. */
const MOST_MARKS = 7;
/** Labels closer than this share of the scale would touch, or this much per character of both. */
const LABEL_GAP = 0.09;
const CHARACTER = 0.0155;

const decimals = (x: number): number => (String(x).split('.')[1] ?? '').length;
/** 0.1 + 0.2 becomes 0.3, and -0 becomes 0. */
const clean = (x: number, digits: number): number => Number(x.toFixed(digits)) + 0;

/** The nearest value the slider can show. */
export function snap(key: NumericSetting, value: number): number {
  const { min, max, step } = RANGES[key];
  const steps = Math.round((value - min) / step);
  const digits = Math.max(decimals(step), decimals(min));
  return Math.min(max, Math.max(min, clean(min + steps * step, digits)));
}

export function toFraction(key: NumericSetting, value: number): number {
  const { min, max } = RANGES[key];
  return (value - min) / (max - min);
}

export function fromFraction(key: NumericSetting, fraction: number): number {
  const { min, max } = RANGES[key];
  return snap(key, min + fraction * (max - min));
}

function write(key: NumericSetting, value: number, digits: number): string {
  const text = Math.abs(value).toFixed(digits);
  const sign = value < 0 ? MINUS : key === 'exposure' && value > 0 ? '+' : '';
  // Four digits stay together, longer numbers are split in threes
  const grouped = text.replace(/^\d{5,}/, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, SPACE));
  return sign + grouped;
}

/** The value without its unit. The number of decimals is fixed, so it does not jitter. */
export function formatNumber(key: NumericSetting, value: number): string {
  return key === 'renderScale' ? write(key, value * 100, 0) : write(key, value, decimals(RANGES[key].step));
}

export function formatValue(key: NumericSetting, value: number): string {
  const number = formatNumber(key, value);
  if (key === 'renderScale') return `${number}%`;
  const { unit } = RANGES[key];
  return unit ? number + SPACE + unit : number;
}

export interface Graduations {
  major: number[];
  minor: number[];
  labels: Array<{ value: number; text: string }>;
}

/** Where a ruler for this setting would have its marks: at multiples of 1, 2 or 5. */
export function graduations(key: NumericSetting): Graduations {
  const { min, max, step } = RANGES[key];
  const multiples = (of: number): number[] => {
    const digits = decimals(clean(of, 6));
    const first = Math.ceil(min / of - 1e-6);
    const last = Math.floor(max / of + 1e-6);
    return Array.from({ length: last - first + 1 }, (_, i) => clean((first + i) * of, digits));
  };

  let major = step;
  let minor = 0;
  if ((max - min) / step > MOST_MARKS) {
    const power = 10 ** Math.floor(Math.log10((max - min) / MOST_MARKS));
    const [digit, parts] = ([[1, 5], [2, 4], [5, 5], [10, 5]] as const).find(
      ([d]) => multiples(d * power).length <= MOST_MARKS,
    )!;
    major = digit * power;
    minor = major / parts;
  }
  const majors = multiples(major);
  const text = (value: number) => {
    const shown = key === 'renderScale' ? value * 100 : value;
    return write(key, shown, decimals(clean(shown, 6)));
  };
  const near = (a: number, b: number) =>
    Math.abs(a - b) / (max - min) < Math.max(LABEL_GAP, CHARACTER * (text(a).length + text(b).length));
  return {
    major: [...new Set([min, ...majors, max])],
    minor: minor >= step * 0.999 ? multiples(minor).filter((v) => !majors.includes(v)) : [],
    labels: [min, ...majors.filter((v) => !near(v, min) && !near(v, max)), max].map((value) => ({
      value,
      text: text(value),
    })),
  };
}
