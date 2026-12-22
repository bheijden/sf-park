/**
 * The posted rules for a curb, in plain sentences. Only shown when the driver
 * opens "Details" on a curb - never in the glanceable layer.
 */
import type { RawBlockface } from './types';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_PLURAL = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const ORD = ['1st', '2nd', '3rd', '4th', '5th'];

export interface RuleRow {
  label: string;
  value: string;
  note?: string;
  tone?: 'ok' | 'warn';
}

function days(mask: number): string {
  if (mask === 0b1111111) return 'Daily';
  if (mask === 0b0111110) return 'Weekdays';
  if (mask === 0b1111110) return 'Mon–Sat';
  if (mask === 0b1000001) return 'Weekends';
  const order = [1, 2, 3, 4, 5, 6, 0];
  const on = order.filter((d) => mask & (1 << d));
  if (on.length === 1) return DAY_PLURAL[on[0]];
  return on.map((d) => DAY[d]).join(' & ').replace(/ & (?=.* & )/g, ', ');
}

function clock(min: number): { t: string; ap: string } {
  const m = ((min % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const mm = m % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return { t: mm ? `${h12}:${String(mm).padStart(2, '0')}` : `${h12}`, ap: h24 >= 12 ? 'PM' : 'AM' };
}

function span(startMin: number, endMin: number): string {
  if ((startMin === 0 && (endMin === 1440 || endMin === 0)) || endMin - startMin >= 1439) return 'all day';
  const a = clock(startMin);
  const b = clock(endMin);
  if (endMin === 1440 || endMin === 0) return `${a.t} ${a.ap}–midnight`;
  return a.ap === b.ap ? `${a.t}–${b.t} ${b.ap}` : `${a.t} ${a.ap}–${b.t} ${b.ap}`;
}

function weeks(mask: number): string {
  if (mask === 31 || mask === 0) return '';
  const on = ORD.filter((_, i) => mask & (1 << i));
  return `, ${on.join(' & ').replace(/ & (?=.* & )/g, ', ')} week${on.length > 1 ? 's' : ''}`;
}

function limit(min: number): string {
  if (min <= 0) return '';
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? '' : 's'}`;
  if (min > 60) return `${(min / 60).toFixed(1)} hours`;
  return `${min} minutes`;
}

export function describeCurbRules(bf: RawBlockface, permits: Set<string>): RuleRow[] {
  const rows: RuleRow[] = [];

  for (const [dm, fh, th, wm] of bf.sw ?? []) {
    rows.push({ label: 'Sweeping', value: `${days(dm)} ${span(fh * 60, th * 60)}${weeks(wm)}` });
  }

  for (const [rtype, dm, sm, em, lim, areas] of bf.rg ?? []) {
    const mine = areas.filter((a) => permits.has(a));
    const zoneNote =
      areas.length === 0
        ? undefined
        : mine.length > 0
          ? `Zone ${mine.join(', ')}, your permit applies`
          : `Zone ${areas.join(', ')} permits exempt`;
    const when = `${days(dm)} ${span(sm, em)}`;
    if (rtype === 0) {
      rows.push({ label: 'Time limit', value: `${limit(lim || 120)}, ${when}`, note: zoneNote, tone: mine.length ? 'ok' : undefined });
    } else if (rtype === 1) {
      rows.push({ label: 'Pay or permit', value: when, note: zoneNote, tone: mine.length ? 'ok' : undefined });
    } else if (rtype === 2) {
      rows.push({ label: 'No parking', value: 'Any time', tone: 'warn' });
    } else if (rtype === 3) {
      rows.push({ label: 'No parking', value: when, tone: 'warn' });
    } else if (rtype === 4) {
      rows.push({ label: 'No overnight', value: when, tone: 'warn' });
    } else if (rtype === 5) {
      rows.push({ label: 'Permit only', value: `Government permits, ${when}`, tone: 'warn' });
    }
  }

  for (const [dm, sm, em, lim, rate] of bf.mt ?? []) {
    const price = rate > 0 ? `$${(rate / 100).toFixed(2)}/h, ` : '';
    const max = lim > 0 ? `, ${limit(lim)} max` : '';
    rows.push({ label: 'Meters', value: `${price}${days(dm)} ${span(sm, em)}${max}` });
  }

  for (const [dm, sm, em] of bf.tw ?? []) {
    rows.push({ label: 'Tow-away', value: `${days(dm)} ${span(sm, em)}`, tone: 'warn' });
  }

  return rows;
}
