/**
 * Relative-first time language. Everything the driver sees is "how long from now";
 * absolute dates only appear behind an explicit Details disclosure.
 */
import { formatSfDeadline, getSfDateParts } from './parkingEngine';
import type { MoveReasonType } from './types';

const HORIZON_H = 35 * 24;

/** Duration split into [number, unit] pairs, e.g. 2w 3d -> [['2','w'],['3','d']]. */
export function durationParts(hours: number): [string, string][] {
  if (hours <= 0) return [];
  if (hours >= HORIZON_H - 0.5) return [['5', 'w+']];
  if (hours < 1) return [[String(Math.max(1, Math.floor(hours * 60))), 'min']];
  if (hours < 4) {
    const h = Math.floor(hours);
    const m = Math.floor((hours - h) * 60);
    return m >= 5 ? [[String(h), 'h'], [String(m), 'm']] : [[String(h), 'h']];
  }
  if (hours < 24) return [[String(Math.floor(hours)), 'h']];
  const days = Math.floor(hours / 24);
  if (days < 3) {
    const h = Math.floor(hours - days * 24);
    return h > 0 ? [[String(days), 'd'], [String(h), 'h']] : [[String(days), 'd']];
  }
  if (days < 7) return [[String(days), 'd']];
  const w = Math.floor(days / 7);
  const d = days % 7;
  return d > 0 ? [[String(w), 'w'], [String(d), 'd']] : [[String(w), 'w']];
}

/** Compact string: "2w 3d", "1d 14h", "3h 20m", "45min". */
export function durationShort(hours: number): string {
  return durationParts(hours)
    .map(([n, u]) => (u === 'min' ? `${n} min` : `${n}${u}`))
    .join(' ');
}

/** Hero markup: big numerals, small units. */
export function durationHtml(hours: number): string {
  return durationParts(hours)
    .map(([n, u]) => `<span class="num">${n}</span><span class="unit">${u === 'min' ? ' min' : u}</span>`)
    .join('<span class="gap"> </span>');
}

/** "in 17h", "in 5d" */
export function inRelative(ms: number, nowMs: number): string {
  const h = (ms - nowMs) / 3_600_000;
  if (h <= 0) return 'now';
  return `in ${durationShort(h)}`;
}

/** "2 hours ago", "yesterday", "5 days ago" */
export function agoRelative(ms: number, nowMs: number): string {
  const h = (nowMs - ms) / 3_600_000;
  if (h < 1) return 'just now';
  if (h < 24) return `${Math.floor(h)} h ago`;
  const d = Math.floor(h / 24);
  if (d === 1) return 'yesterday';
  if (d < 14) return `${d} days ago`;
  return `${Math.floor(d / 7)} weeks ago`;
}

/** Plain phrase for what ends the stay (shown under the hero duration). */
export function untilPhrase(reason: MoveReasonType, hours: number, meterActiveNow: boolean): string {
  if (hours <= 0.01) {
    if (meterActiveNow || reason === 'meter') return 'Paid meter running now';
    switch (reason) {
      case 'tow': return 'Tow-away hours now';
      case 'sweeping': return 'Street sweeping now';
      case 'overnight': return 'No overnight parking';
      case 'gov_permit': return 'Government permits only';
      default: return 'No parking here';
    }
  }
  switch (reason) {
    case 'sweeping': return 'until street sweeping';
    case 'rpp_limit': return 'until the time limit runs out';
    case 'time_limit': return 'until the time limit runs out';
    case 'meter': return meterActiveNow ? 'until the meter limit' : 'until meters start';
    case 'tow': return 'until tow-away hours';
    case 'overnight': return 'until the overnight ban';
    case 'gov_permit': return 'until permit-only hours';
    case 'no_parking': return 'until no-parking hours';
    case 'clear': return 'with no sweeping or limits ahead';
    default: return 'by the citywide 72-hour rule';
  }
}

/** Exact SF wall-clock date for Details only, e.g. "Fri, Jan 15, 8 AM". */
export function exactDate(ms: number): string {
  return formatSfDeadline(ms).replace(/^(\w{3}) /, '$1, ');
}

/** yyyy-mm-ddThh:mm in SF local time for <input type="datetime-local"> */
export function toLocalInputValue(ms: number): string {
  const p = getSfDateParts(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}
