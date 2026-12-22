/**
 * The "Stay" ramp: the only colour in the interface.
 *
 * Every hue on screen answers one question: will the car be fine here, and for how long?
 *
 *   muted brick red   not an option for you: no parking now, or short of your "park until"
 *   terracotta -> amber -> ochre -> moss -> emerald
 *                     a short stay ........................... the full scale and beyond
 *   thin neutral grey no SFMTA data / median / park road (we genuinely don't know)
 *
 * The ramp runs on a normalised coordinate x in [0, 1], not on hours. How hours map onto x
 * depends on the user's scale (Settings → Color scale): x reaches 1 (full green) at a fixed
 * number of days, or at the Monday morning after the N-th weekend, when the car gets used.
 * Every surface (map line colour, width, opacity, draw order, the legend bar, its marker and
 * the swatches in the sheet) reads the same x, so they always agree.
 *
 * Stops are authored in OKLCH. Light theme deepens with length on Positron; dark theme
 * brightens on Dark Matter without neon. Adjacent stops sit ~8-11 ΔE (OKLab x100) apart and
 * colour is always backed by line width on the map and by numbers in the sheet.
 */
import { getSfDateParts, sfLocalToEpochMs } from './parkingEngine';
import type { EvalResult, UserSettings } from './types';

export type ResolvedTheme = 'light' | 'dark';

/**
 * How a curb is drawn, shared by the map and the sheet so a swatch never disagrees with the line:
 *   0 not an option (no parking now, short of the target, or under the supply filter): muted red
 *   1 no mapped parking (median, alley, park road): neutral grey, close in only
 *   2 spaces but no posted rules in SF data: neutral grey, dotted
 *   3 paid meter running now: warm grey, dashed
 *   4 qualifies: on the ramp
 */
export type CurbRole = 0 | 1 | 2 | 3 | 4;

export function curbRole(ev: EvalResult, sp: number, targetHours: number | null, minSpaces: number): CurbRole {
  const short = targetHours !== null && !ev.meetsTarget;
  if (ev.tier === -2) return 1;
  if (ev.tier === -1) return short ? 0 : 2;
  if (short || (minSpaces > 0 && sp >= 0 && sp < minSpaces)) return 0;
  if (ev.tier === 0) return 0;
  if (ev.tier === 1) return 3;
  return ev.hours > 0.01 ? 4 : 0;
}
type Lch = readonly [L: number, C: number, h: number];

/** Even stops along x: terracotta, amber, ochre, moss, emerald. */
export const STOP_X = [0, 0.25, 0.5, 0.75, 1] as const;

const STOPS_LCH: Record<ResolvedTheme, readonly Lch[]> = {
  dark: [
    [0.64, 0.15, 36], // terracotta red-orange
    [0.72, 0.145, 64], // amber
    [0.78, 0.14, 100], // warm ochre / citron
    [0.8, 0.155, 128], // fresh moss
    [0.8, 0.145, 160], // crisp emerald
  ],
  light: [
    [0.7, 0.15, 34],
    [0.65, 0.14, 66],
    [0.59, 0.12, 100],
    [0.52, 0.13, 132],
    [0.45, 0.115, 160],
  ],
};

/** Mapped, but it won't work for you: a dusty brick red, calmer than anything on the ramp. */
const UNAVAILABLE_LCH: Record<ResolvedTheme, Lch> = {
  dark: [0.5, 0.085, 22],
  light: [0.66, 0.085, 20],
};

// --- OKLab helpers (shared by the map expression, the legend and the UI swatches) ---
type Lab = [number, number, number];

function hexToLab(hex: string): Lab {
  const lin: number[] = [];
  for (let i = 1; i < 7; i += 2) {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    lin.push(c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }
  const [r, g, b] = lin;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function labToHex([L, a, b]: Lab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return (
    '#' +
    rgb
      .map((x) => {
        const c = Math.max(0, Math.min(1, x));
        const e = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
        return Math.round(e * 255)
          .toString(16)
          .padStart(2, '0');
      })
      .join('')
      .toUpperCase()
  );
}

const lchToLab = ([L, C, h]: Lch): Lab => [L, C * Math.cos((h * Math.PI) / 180), C * Math.sin((h * Math.PI) / 180)];

export const RAMP: Record<ResolvedTheme, readonly string[]> = {
  dark: STOPS_LCH.dark.map((s) => labToHex(lchToLab(s))),
  light: STOPS_LCH.light.map((s) => labToHex(lchToLab(s))),
};

/** Not an option right now: no parking, or short of the "park until" target. */
export const UNAVAILABLE: Record<ResolvedTheme, string> = {
  dark: labToHex(lchToLab(UNAVAILABLE_LCH.dark)),
  light: labToHex(lchToLab(UNAVAILABLE_LCH.light)),
};

/**
 * Already checked in this drive: the curb drops its time colour (it no longer advertises
 * anything) and becomes a thin, dashed, cool slate, as if crossed off. Cool so it never
 * reads as the warm ramp, the warm grey of paid meters, or the brick red of "not for you";
 * lighter (dark) / darker (light) than the no-data grey so it never reads as missing.
 */
const CHECKED_LCH: Record<ResolvedTheme, Lch> = {
  dark: [0.7, 0.03, 238],
  light: [0.56, 0.035, 242],
};
export const CHECKED: Record<ResolvedTheme, string> = {
  dark: labToHex(lchToLab(CHECKED_LCH.dark)),
  light: labToHex(lchToLab(CHECKED_LCH.light)),
};

/** No SFMTA data, a median, a park road: thin neutral grey, because we don't know. */
export const NO_DATA: Record<ResolvedTheme, string> = {
  dark: '#4A5157',
  light: '#B9BEC2',
};

/** Paid meter running now (only shown dashed when "free parking only" is on). */
export const PAID: Record<ResolvedTheme, string> = {
  dark: '#8C8577',
  light: '#9C9384',
};

const labCache: Partial<Record<ResolvedTheme, Lab[]>> = {};

/** Colour at a normalised ramp position x in [0, 1] (OKLab interpolation). */
export function rampColorX(theme: ResolvedTheme, x: number): string {
  const labs = (labCache[theme] ??= RAMP[theme].map(hexToLab));
  const t = Math.max(0, Math.min(1, x)) * (labs.length - 1);
  const i = Math.min(labs.length - 2, Math.floor(t));
  const f = t - i;
  const a = labs[i];
  const b = labs[i + 1];
  return labToHex([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]);
}

/**
 * Densely sampled [x, colour] stops for the map. MapLibre's interpolate-lab works in CIELAB;
 * sampling our OKLab ramp every 1/16 keeps the map within a hair of the legend and swatches.
 */
export function rampMapStops(theme: ResolvedTheme, n = 16): (number | string)[] {
  const out: (number | string)[] = [];
  for (let i = 0; i <= n; i++) out.push(i / n, rampColorX(theme, i / n));
  return out;
}

// ------------------------------------------------------------------ the scale: hours -> x

export type ScaleConfig = Pick<UserSettings, 'scaleMode' | 'scaleDays' | 'scaleWeekends'>;

/** What x is measured against: the saturation ceiling, and the "park until" target if any. */
export interface RampScale {
  /** Stay (from now) that saturates to full green. */
  ceilingHours: number;
  /** Hours from now to the "park until" target, or null for "Until: Any". */
  targetHours: number | null;
}

/** With a target, the ramp starts at a crisp orange (just makes it), not the red-orange of a 1h stay. */
export const TARGET_START = 0.16;
/** With a target, at least three days of spare time are needed for full green. */
const MIN_TARGET_SPAN_H = 72;
/** Knee of the log curve: hours, 1 day, 3 days, a week and the ceiling all get room to breathe. */
const KNEE_H = 12;

function curve(hours: number, span: number): number {
  if (span <= 0) return 1;
  const v = Math.log1p(Math.max(0, hours) / KNEE_H) / Math.log1p(span / KNEE_H);
  return Math.max(0, Math.min(1, v));
}

/** Stay (from now) at which the ramp is full green. */
export function effectiveCeiling(s: RampScale): number {
  return s.targetHours === null ? s.ceilingHours : Math.max(s.ceilingHours, s.targetHours + MIN_TARGET_SPAN_H);
}

/** Where the legend bar begins on x. */
export const rampStart = (s: RampScale): number => (s.targetHours === null ? 0 : TARGET_START);

/** Normalised ramp position of a stay of `hours` from now. Callers only pass curbs that qualify. */
export function rampX(hours: number, s: RampScale): number {
  if (s.targetHours === null) return curve(hours, s.ceilingHours);
  const span = effectiveCeiling(s) - s.targetHours;
  return TARGET_START + (1 - TARGET_START) * curve(hours - s.targetHours, span);
}

/** Position (0..1) along the legend bar, which spans [rampStart, 1] of the ramp. */
export function barPosition(hours: number, s: RampScale): number {
  const x0 = rampStart(s);
  return (rampX(hours, s) - x0) / (1 - x0);
}

export function rampColor(theme: ResolvedTheme, hours: number, s: RampScale): string {
  return rampColorX(theme, rampX(hours, s));
}

/** CSS gradient for the legend bar: the ramp from `from` to full green, sampled in OKLab. */
export function rampCssGradient(theme: ResolvedTheme, from = 0, n = 8): string {
  const parts: string[] = [];
  for (let i = 0; i <= n; i++) {
    const p = i / n;
    parts.push(`${rampColorX(theme, from + (1 - from) * p)} ${(p * 100).toFixed(1)}%`);
  }
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}

// ------------------------------------------------------------------ saturation ceiling

const MS_PER_HOUR = 3_600_000;

/**
 * Monday 8:00 AM (SF time) after the n-th upcoming weekend. On Saturday or Sunday the
 * weekend under way is the first; from Monday on, the coming one is. DST-safe: the date is
 * stepped in calendar days and resolved to an instant in America/Los_Angeles.
 */
export function weekendEndMs(nowMs: number, n: number): number {
  const p = getSfDateParts(nowMs);
  const toMonday = (1 - p.dow + 7) % 7 || 7;
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + toMonday + 7 * (Math.max(1, n) - 1)));
  return sfLocalToEpochMs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 8, 0);
}

/** Hours from now that saturate the ramp to full green (before any target adjustment). */
export function scaleCeilingHours(cfg: ScaleConfig, nowMs: number): number {
  if (cfg.scaleMode === 'weekends') return Math.max(1, (weekendEndMs(nowMs, cfg.scaleWeekends) - nowMs) / MS_PER_HOUR);
  return cfg.scaleDays * 24;
}

const wknds = (n: number) => `${n} wknd${n === 1 ? '' : 's'}`;

/** The legend's last tick: "14d+" or "2 wknds+". */
export function ceilingLabel(cfg: ScaleConfig): string {
  return cfg.scaleMode === 'weekends' ? `${wknds(cfg.scaleWeekends)}+` : `${cfg.scaleDays}d+`;
}

// ------------------------------------------------------------------ legend ticks

export interface Tick {
  /** 0..1 along the legend bar */
  pos: number;
  label: string;
}

/**
 * Tick labels for the legend, placed where their stay actually falls on the bar. Candidates
 * that would collide with a neighbour at the given bar width are dropped; the two ends stay.
 */
export function rampTicks(s: RampScale, cfg: ScaleConfig, nowMs: number, targetLabel: string, barPx: number): Tick[] {
  const ceil = effectiveCeiling(s);
  const th = s.targetHours;
  const weekendMarks: { h: number; label: string }[] = [];
  if (cfg.scaleMode === 'weekends') {
    for (let i = 1; i < cfg.scaleWeekends; i++) weekendMarks.push({ h: (weekendEndMs(nowMs, i) - nowMs) / MS_PER_HOUR, label: wknds(i) });
  }
  const cands: { h: number; label: string }[] = [];
  if (th === null) {
    cands.push({ h: 1, label: '1h' });
    cands.push({ h: 24, label: '1d' }, { h: 72, label: '3d' });
    if (cfg.scaleMode === 'days') cands.push({ h: 168, label: '1w' }, { h: 336, label: '2w' });
    cands.push(...weekendMarks);
  } else {
    cands.push({ h: th, label: targetLabel || 'now' });
    cands.push({ h: th + 24, label: '+1d' }, { h: th + 72, label: '+3d' });
    if (cfg.scaleMode === 'days') cands.push({ h: th + 168, label: '+1w' }, { h: th + 336, label: '+2w' });
    cands.push(...weekendMarks.filter((m) => m.h > th));
  }
  const first = cands[0];
  const mids = cands
    .slice(1)
    .filter((c) => c.h < ceil * 0.97)
    .sort((a, b) => a.h - b.h);
  const lastLabel = th !== null && ceil > s.ceilingHours ? '+3d' : ceilingLabel(cfg);

  const width = (label: string) => label.length * 6.4 + 2;
  const gap = 8 / barPx;
  const out: Tick[] = [{ pos: Math.max(0, barPosition(first.h, s)), label: first.label }];
  let right = out[0].pos + width(first.label) / barPx;
  const lastLeft = 1 - width(lastLabel) / barPx;
  for (const c of mids) {
    const pos = barPosition(c.h, s);
    const half = width(c.label) / 2 / barPx;
    if (pos - half < right + gap || pos + half > lastLeft - gap) continue;
    out.push({ pos, label: c.label });
    right = pos + half;
  }
  out.push({ pos: 1, label: lastLabel });
  return out;
}
