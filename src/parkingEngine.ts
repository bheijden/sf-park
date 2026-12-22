import type { EvalResult, MoveReasonType, ParkingCategory, ParkingDataset, RawBlockface } from './types';

const MS_PER_MIN = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
/** 35-day lookahead so 1st/3rd & 2nd/4th week sweeping ALWAYS resolves to the exact real date */
const HORIZON_DAYS = 35;
const HORIZON_HOURS = HORIZON_DAYS * 24;

export interface SfDayInfo {
  midnightMs: number;
  dayMinutes: number;
  dow: number;
  dowBit: number;
  weekBit: number;
  isSfHoliday: boolean;
  holidayName?: string;
  shortLabel: string;
}

export interface SfCalendarContext {
  startMs: number;
  startMinOfDay0: number;
  days: SfDayInfo[];
}

const sfPartsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  weekday: 'short',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
  hourCycle: 'h23',
});

const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function getSfDateParts(ms: number): {
  year: number;
  month: number;
  day: number;
  dow: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = sfPartsFmt.formatToParts(new Date(ms));
  let year = 2026, month = 1, day = 1, hour = 0, minute = 0, second = 0, dow = 0;
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'second') second = Number(p.value);
    else if (p.type === 'weekday') dow = DOW_NAMES.indexOf(p.value);
  }
  return { year, month, day, dow: dow < 0 ? 0 : dow, hour, minute, second };
}

export function sfLocalToEpochMs(year: number, month: number, day: number, hour = 0, minute = 0): number {
  let guess = Date.UTC(year, month - 1, day, hour + 8, minute, 0);
  for (let i = 0; i < 2; i++) {
    const p = getSfDateParts(guess);
    const desired = Date.UTC(year, month - 1, day, hour, minute, 0);
    const actual = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0);
    const diff = desired - actual;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function getSfSweepingHolidayName(year: number, month: number, day: number, dow: number): string | undefined {
  if (month === 1 && day === 1) return "New Year's Day";
  if (month === 6 && day === 19) return 'Juneteenth';
  if (month === 7 && day === 4) return 'Independence Day';
  if (month === 11 && day === 11) return 'Veterans Day';
  if (month === 12 && day === 25) return 'Christmas Day';
  const nth = Math.floor((day - 1) / 7) + 1;
  if (month === 1 && dow === 1 && nth === 3) return 'MLK Day';
  if (month === 2 && dow === 1 && nth === 3) return "Presidents' Day";
  if (month === 5 && dow === 1 && day + 7 > 31) return 'Memorial Day';
  if (month === 9 && dow === 1 && nth === 1) return 'Labor Day';
  if (month === 10 && dow === 1 && nth === 2) return "Indigenous Peoples' Day";
  if (month === 11 && dow === 4 && nth === 4) return 'Thanksgiving';
  if (month === 11 && dow === 5 && Math.floor((day - 2) / 7) + 1 === 4 && day > 1) return 'Day after Thanksgiving';
  void year;
  return undefined;
}

export function isSfSweepingHoliday(year: number, month: number, day: number, dow: number): boolean {
  return Boolean(getSfSweepingHolidayName(year, month, day, dow));
}

export function buildSfCalendar(startMs: number): SfCalendarContext {
  const p0 = getSfDateParts(startMs);
  const days: SfDayInfo[] = [];
  const totalDays = HORIZON_DAYS + 2;

  const midnights: number[] = new Array(totalDays + 1);
  for (let i = 0; i <= totalDays; i++) {
    const dt = new Date(Date.UTC(p0.year, p0.month - 1, p0.day + i));
    midnights[i] = sfLocalToEpochMs(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), 0, 0);
  }

  for (let i = 0; i < totalDays; i++) {
    const dt = new Date(Date.UTC(p0.year, p0.month - 1, p0.day + i));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    const dow = dt.getUTCDay();
    const nth0 = Math.floor((d - 1) / 7);
    const midnightMs = midnights[i];
    const dayMinutes = Math.round((midnights[i + 1] - midnightMs) / MS_PER_MIN);
    const holidayName = getSfSweepingHolidayName(y, m, d, dow);
    days.push({
      midnightMs,
      dayMinutes,
      dow,
      dowBit: 1 << dow,
      weekBit: 1 << nth0,
      isSfHoliday: Boolean(holidayName),
      holidayName,
      shortLabel: `${DOW_NAMES[dow]} ${MONTH_NAMES[m - 1]} ${d}`,
    });
  }

  const startMinOfDay0 = (startMs - days[0].midnightMs) / MS_PER_MIN;
  return { startMs, startMinOfDay0, days };
}

export function formatTimeMinutes(totalMin: number): string {
  const m = ((totalMin % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const mins = m % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return mins === 0 ? `${h12} ${suffix}` : `${h12}:${String(mins).padStart(2, '0')} ${suffix}`;
}

export function formatSfDeadline(ms: number): string {
  const p = getSfDateParts(ms);
  const timeStr = formatTimeMinutes(p.hour * 60 + p.minute);
  return `${DOW_NAMES[p.dow]} ${MONTH_NAMES[p.month - 1]} ${p.day}, ${timeStr}`;
}

export function formatDurationCompact(hours: number): string {
  if (hours <= 0) return 'No park';
  if (hours >= HORIZON_HOURS - 0.5) return '5w+';
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
  if (hours < 24) {
    const h = Math.floor(hours);
    const m = Math.round((hours - h) * 60);
    return m >= 15 ? `${h}h ${m}m` : `${h}h`;
  }
  const totalDays = Math.floor(hours / 24);
  if (totalDays < 7) {
    const remH = Math.round(hours - totalDays * 24);
    if (remH === 24) return totalDays + 1 === 7 ? '1w' : `${totalDays + 1}d`;
    return totalDays < 3 && remH > 0 ? `${totalDays}d ${remH}h` : `${totalDays}d`;
  }
  const roundedDays = Math.round(hours / 24);
  const weeks = Math.floor(roundedDays / 7);
  const remD = roundedDays % 7;
  return remD > 0 ? `${weeks}w ${remD}d` : `${weeks}w`;
}

/** Short plain-English relative phrase for the earliest move reason */
export function formatRelativeReason(reasonType: MoveReasonType, hours: number, meterActiveNow: boolean): string {
  if (hours <= 0.01) {
    if (meterActiveNow || reasonType === 'meter') return 'paid meter active now';
    if (reasonType === 'tow') return 'tow-away active now';
    if (reasonType === 'sweeping') return 'street sweeping now';
    if (reasonType === 'overnight') return 'no overnight parking';
    if (reasonType === 'gov_permit') return 'gov permit only now';
    return 'no parking now';
  }
  switch (reasonType) {
    case 'sweeping': return 'until next sweep';
    case 'rpp_limit': return 'until permit limit';
    case 'time_limit': return 'until time limit';
    case 'meter': return 'until meters start';
    case 'tow': return 'until tow-away';
    case 'overnight': return 'until overnight ban';
    case 'gov_permit': return 'until gov permit hours';
    case 'no_parking': return 'until no-parking window';
    case 'clear': return 'clear (5+ weeks)';
    default: return 'check street signs';
  }
}

export function computeTargetPresetMs(preset: string, nowMs: number, customIso: string | null): number | null {
  if (preset === 'none') return null;
  if (preset === 'custom' && customIso) {
    const m = customIso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (m) {
      return sfLocalToEpochMs(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
    }
    const parsed = Date.parse(customIso);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const p = getSfDateParts(nowMs);
  if (preset === 'tomorrow_9am') {
    const dt = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
    return sfLocalToEpochMs(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), 9, 0);
  }
  if (preset === 'next_mon_9am') {
    let add = (1 - p.dow + 7) % 7;
    if (add === 0) add = 7;
    const dt = new Date(Date.UTC(p.year, p.month - 1, p.day + add));
    return sfLocalToEpochMs(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), 9, 0);
  }
  if (preset === 'plus_24h') return nowMs + 24 * MS_PER_HOUR;
  if (preset === 'plus_3d') return nowMs + 72 * MS_PER_HOUR;
  if (preset === 'plus_7d') return nowMs + 168 * MS_PER_HOUR;
  return null;
}

export function formatPresetLabel(preset: string, targetMs: number | null): string {
  if (!targetMs || preset === 'none') return 'Until: Any';
  if (preset === 'tomorrow_9am') return 'Tomorrow 9 AM';
  if (preset === 'next_mon_9am') return 'Mon 9 AM';
  if (preset === 'plus_24h') return '24 hours';
  if (preset === 'plus_3d') return '3 days';
  if (preset === 'plus_7d') return '1 week';
  return formatSfDeadline(targetMs);
}

export function computeBlockfaceMidpoint(bf: RawBlockface): [number, number] {
  const c = bf.c;
  const n = c.length >> 1;
  if (n === 0) return [-122.4194, 37.7749];
  if (n === 1) return [c[0], c[1]];
  const midIdx = n >> 1;
  if (n === 2) {
    return [(c[0] + c[2]) * 0.5, (c[1] + c[3]) * 0.5];
  }
  return [c[midIdx * 2], c[midIdx * 2 + 1]];
}

export interface EvalOptions {
  permits: Set<string>;
  targetEndMs: number | null;
  avoidMeters: boolean;
}

export function evaluateBlockface(
  bf: RawBlockface,
  cal: SfCalendarContext,
  opts: EvalOptions,
  midLon: number,
  midLat: number
): EvalResult {
  const startMs = cal.startMs;
  const horizonMs = startMs + HORIZON_DAYS * MS_PER_DAY;

  const hasRules = Boolean(
    (bf.sw && bf.sw.length > 0) ||
    (bf.rg && bf.rg.length > 0) ||
    (bf.mt && bf.mt.length > 0) ||
    (bf.tw && bf.tw.length > 0)
  );

  // Completely unmapped stubs (no rules on file AND 0/unknown census spaces)
  if (!hasRules && bf.sp <= 0) {
    return {
      id: bf.id,
      hours: 0,
      moveByMs: null,
      category: 'unmapped',
      tier: -2,
      meetsTarget: false,
      hasRules: false,
      reasonType: 'no_data',
      reasonText:
        bf.sp === 0
          ? 'No mapped curb spaces (alley, driveway, or no-parking) — check signs'
          : 'No SFMTA parking schedule on file — check street signs',
      rppZones: [],
      permitExempt: false,
      hasMeters: false,
      meterRateCents: 0,
      meterActiveNow: false,
      meterLimitMin: 0,
      midLon,
      midLat,
    };
  }

  // A rule-less side that faces the other roadway of a divided street (Van Ness, Geary, Lincoln Way...)
  // is the median, and its census "spaces" are just half the street's total split onto it.
  // Nothing on file there means unknown, not "no sweeping": keep it grey, check the signs.
  if (!hasRules && bf.md) {
    return {
      id: bf.id,
      hours: 0,
      moveByMs: null,
      category: 'unregulated',
      tier: -1,
      meetsTarget: false,
      hasRules: false,
      reasonType: 'no_data',
      reasonText: 'Median side of a divided street, no rules on file — check signs',
      rppZones: [],
      permitExempt: false,
      hasMeters: false,
      meterRateCents: 0,
      meterActiveNow: false,
      meterLimitMin: 0,
      midLon,
      midLat,
    };
  }

  // Mapped legal curb spaces (sp > 0) with NO posted sweeping, RPP, or meters in SF data:
  // In SF (e.g. steep hills like Filbert between Polk & Van Ness), these have no mechanical sweeping — great parking!
  if (!hasRules && bf.sp > 0) {
    return {
      id: bf.id,
      hours: HORIZON_HOURS,
      moveByMs: null,
      category: 'days_7_plus',
      tier: 5,
      meetsTarget: true,
      hasRules: false,
      noPostedSweep: true,
      reasonType: 'clear',
      reasonText: 'No scheduled street sweeping or time limit on file',
      rppZones: [],
      permitExempt: false,
      hasMeters: false,
      meterRateCents: 0,
      meterActiveNow: false,
      meterLimitMin: 0,
      midLon,
      midLat,
    };
  }

  let earliestMs = horizonMs;
  let reasonType = 'clear' as MoveReasonType;
  let reasonText = 'No sweeping or time limits scheduled in the next 35 days';

  const rppZones: string[] = [];
  let permitExempt = false;
  /** Only a "Pay or Permit" (rtype 1) rule that names one of the user's zones waives the curb's meters.
   *  A plain RPP time-limit sign (rtype 0) on a metered block does NOT — e.g. Green St Polk–Van Ness, Zone K. */
  let meterExemptByRpp = false;
  let hasMeters = false;
  let meterRateCents = 0;
  let meterActiveNow = false;
  let meterLimitMin = 0;

  const updateEarliest = (ms: number, rType: MoveReasonType, rText: string) => {
    if (ms < earliestMs) {
      earliestMs = ms;
      reasonType = rType;
      reasonText = rText;
    }
  };

  // 1. Regulations
  const regs = bf.rg;
  if (regs) {
    for (let i = 0; i < regs.length; i++) {
      const reg = regs[i];
      const rtype = reg[0];
      const daysMask = reg[1];
      const startMin = reg[2];
      const endMin = reg[3];
      const limitMin = reg[4];
      const areas = reg[5];

      let userHasPermitForReg = false;
      for (let a = 0; a < areas.length; a++) {
        const zone = areas[a];
        if (!rppZones.includes(zone)) rppZones.push(zone);
        if (opts.permits.has(zone)) {
          userHasPermitForReg = true;
          permitExempt = true;
          if (rtype === 1) meterExemptByRpp = true;
        }
      }

      if (rtype === 2) {
        updateEarliest(startMs, 'no_parking', 'No parking anytime');
        continue;
      }

      if (rtype === 3 || rtype === 5) {
        const label = rtype === 5 ? 'Government permit only' : 'No parking / stopping';
        const rKey: MoveReasonType = rtype === 5 ? 'gov_permit' : 'no_parking';
        for (let d = 0; d < HORIZON_DAYS; d++) {
          const day = cal.days[d];
          if ((daysMask & day.dowBit) === 0) continue;
          const wStart = day.midnightMs + startMin * MS_PER_MIN;
          const wEnd = day.midnightMs + (endMin > startMin ? endMin : endMin + 1440) * MS_PER_MIN;
          if (wEnd <= startMs) continue;
          if (wStart <= startMs && startMs < wEnd) {
            updateEarliest(startMs, rKey, `${label} (${formatTimeMinutes(startMin)}–${formatTimeMinutes(endMin)})`);
          } else {
            updateEarliest(wStart, rKey, `${label} · ${day.shortLabel} ${formatTimeMinutes(startMin)}`);
          }
          break;
        }
        continue;
      }

      if (rtype === 4) {
        for (let d = 0; d < HORIZON_DAYS; d++) {
          const day = cal.days[d];
          if ((daysMask & day.dowBit) === 0) continue;
          if (d === 0 && endMin < startMin) {
            const tailEnd = day.midnightMs + endMin * MS_PER_MIN;
            if (startMs < tailEnd) {
              updateEarliest(startMs, 'overnight', `No overnight parking until ${formatTimeMinutes(endMin)}`);
              break;
            }
          }
          const wStart = day.midnightMs + startMin * MS_PER_MIN;
          const wEnd = day.midnightMs + (endMin > startMin ? endMin : endMin + 1440) * MS_PER_MIN;
          if (wEnd <= startMs) continue;
          if (wStart <= startMs && startMs < wEnd) {
            updateEarliest(startMs, 'overnight', `No overnight parking (${formatTimeMinutes(startMin)}–${formatTimeMinutes(endMin)})`);
          } else {
            updateEarliest(wStart, 'overnight', `No overnight parking · ${day.shortLabel} ${formatTimeMinutes(startMin)}`);
          }
          break;
        }
        continue;
      }

      if (rtype === 0) {
        if (userHasPermitForReg) continue;
        const lim = limitMin > 0 ? limitMin : 120;
        const zoneTag = areas.length > 0 ? ` (Zone ${areas.join('/')})` : '';
        const limLabel = lim >= 60 ? `${(lim / 60).toFixed(lim % 60 === 0 ? 0 : 1)}-hr limit${zoneTag}` : `${lim}-min limit${zoneTag}`;
        const rKey: MoveReasonType = areas.length > 0 ? 'rpp_limit' : 'time_limit';

        for (let d = 0; d < HORIZON_DAYS; d++) {
          const day = cal.days[d];
          if ((daysMask & day.dowBit) === 0) continue;
          const wStart = day.midnightMs + startMin * MS_PER_MIN;
          const wEnd = day.midnightMs + (endMin > startMin ? endMin : 1440) * MS_PER_MIN;
          if (wEnd <= startMs) continue;

          if (wStart <= startMs && startMs < wEnd) {
            const expire = startMs + lim * MS_PER_MIN;
            if (expire <= wEnd) {
              updateEarliest(expire, rKey, `${limLabel} · ${formatTimeMinutes(startMin)}–${formatTimeMinutes(endMin)}`);
              break;
            }
            continue;
          } else {
            const expire = Math.min(wStart + lim * MS_PER_MIN, wEnd);
            updateEarliest(expire, rKey, `${limLabel} starts ${day.shortLabel} ${formatTimeMinutes(startMin)}`);
            break;
          }
        }
        continue;
      }

      if (rtype === 1) {
        if (userHasPermitForReg) continue;
        hasMeters = true;
        for (let d = 0; d < HORIZON_DAYS; d++) {
          const day = cal.days[d];
          if ((daysMask & day.dowBit) === 0) continue;
          const wStart = day.midnightMs + startMin * MS_PER_MIN;
          const wEnd = day.midnightMs + (endMin > startMin ? endMin : 1440) * MS_PER_MIN;
          if (wEnd <= startMs) continue;
          const zoneTag = areas.length > 0 ? ` (free w/ Zone ${areas.join('/')})` : '';
          if (wStart <= startMs && startMs < wEnd) {
            meterActiveNow = true;
            meterLimitMin = Math.max(meterLimitMin, limitMin || 120);
            if (opts.avoidMeters) {
              updateEarliest(startMs, 'meter', `Pay or Permit${zoneTag} until ${formatTimeMinutes(endMin)}`);
            } else {
              const lim = limitMin > 0 ? Math.min(limitMin, 240) : 120;
              updateEarliest(Math.min(startMs + lim * MS_PER_MIN, wEnd), 'meter', `Pay or Permit${zoneTag}`);
            }
          } else {
            updateEarliest(wStart, 'meter', `Paid parking starts ${day.shortLabel} ${formatTimeMinutes(startMin)}${zoneTag}`);
          }
          break;
        }
      }
    }
  }

  // 2. Tow-away
  const tows = bf.tw;
  if (tows) {
    for (let i = 0; i < tows.length; i++) {
      const [daysMask, startMin, endMin] = tows[i];
      for (let d = 0; d < HORIZON_DAYS; d++) {
        const day = cal.days[d];
        if ((daysMask & day.dowBit) === 0) continue;
        const wStart = day.midnightMs + startMin * MS_PER_MIN;
        const wEnd = day.midnightMs + endMin * MS_PER_MIN;
        if (wEnd <= startMs) continue;
        if (wStart <= startMs && startMs < wEnd) {
          updateEarliest(startMs, 'tow', `Tow-away zone active until ${formatTimeMinutes(endMin)}`);
        } else {
          updateEarliest(wStart, 'tow', `Tow-away · ${day.shortLabel} ${formatTimeMinutes(startMin)}–${formatTimeMinutes(endMin)}`);
        }
        break;
      }
    }
  }

  // 3. Street Sweeping (35-day lookahead!)
  let skippedHoliday: string | undefined;
  const sweeps = bf.sw;
  if (sweeps) {
    for (let i = 0; i < sweeps.length; i++) {
      const [dayMask, startHr, endHr, weekMask, holidaysFlag] = sweeps[i];
      let firstSkipped: string | undefined;
      for (let d = 0; d < HORIZON_DAYS; d++) {
        const day = cal.days[d];
        if ((dayMask & day.dowBit) === 0) continue;
        if ((weekMask & day.weekBit) === 0) continue;
        const wStart = day.midnightMs + startHr * MS_PER_HOUR;
        const wEnd = day.midnightMs + endHr * MS_PER_HOUR;
        if (wEnd <= startMs) continue;
        if (day.isSfHoliday && holidaysFlag === 0) {
          if (!firstSkipped && day.holidayName) {
            firstSkipped = `${day.shortLabel} (${day.holidayName})`;
          }
          continue;
        }
        if (wStart <= startMs && startMs < wEnd) {
          updateEarliest(startMs, 'sweeping', `Street sweeping right now (${formatTimeMinutes(startHr * 60)}–${formatTimeMinutes(endHr * 60)})`);
        } else {
          const wkNote = weekMask !== 31 ? formatWeekMaskShort(weekMask) + ' ' : '';
          const prevEarliest = earliestMs;
          updateEarliest(
            wStart,
            'sweeping',
            `Street sweeping ${wkNote}· ${day.shortLabel}, ${formatTimeMinutes(startHr * 60)}–${formatTimeMinutes(endHr * 60)}`
          );
          if (earliestMs < prevEarliest || (earliestMs === wStart && reasonType === 'sweeping')) {
            skippedHoliday = firstSkipped;
          }
        }
        break;
      }
    }
  }

  // 4. Parking Meters
  const mts = bf.mt;
  if (mts && !meterExemptByRpp) {
    hasMeters = true;
    for (let i = 0; i < mts.length; i++) {
      const [daysMask, startMin, endMin, limitMin, rateCents] = mts[i];
      if (rateCents > meterRateCents) meterRateCents = rateCents;
      const rateStr = rateCents > 0 ? ` ($${(rateCents / 100).toFixed(2)}/hr)` : '';
      for (let d = 0; d < HORIZON_DAYS; d++) {
        const day = cal.days[d];
        if ((daysMask & day.dowBit) === 0) continue;
        const wStart = day.midnightMs + startMin * MS_PER_MIN;
        const wEnd = day.midnightMs + endMin * MS_PER_MIN;
        if (wEnd <= startMs) continue;
        if (wStart <= startMs && startMs < wEnd) {
          meterActiveNow = true;
          meterLimitMin = limitMin || 120;
          if (opts.avoidMeters) {
            updateEarliest(startMs, 'meter', `Paid meter until ${formatTimeMinutes(endMin)}${rateStr}`);
          } else {
            const lim = limitMin > 0 ? limitMin : 120;
            updateEarliest(
              Math.min(startMs + lim * MS_PER_MIN, wEnd),
              'meter',
              `Meter ${lim >= 60 ? `${lim / 60}h` : `${lim}m`} max${rateStr}`
            );
          }
        } else {
          updateEarliest(wStart, 'meter', `Meters start ${day.shortLabel} ${formatTimeMinutes(startMin)}${rateStr}`);
        }
        break;
      }
    }
  } else if (mts) {
    hasMeters = true;
  }

  const rawHours = Math.max(0, (earliestMs - startMs) / MS_PER_HOUR);
  const hours = Math.min(HORIZON_HOURS, rawHours);
  const moveByMs = earliestMs < horizonMs ? earliestMs : null;

  const hasSweeping = Boolean(bf.sw && bf.sw.length > 0);
  const noPostedSweep = moveByMs === null && !hasSweeping;
  // If no sweeping and 0/unknown census spaces, keep unmapped; if mapped spaces (sp > 0, e.g. Filbert Polk-Van Ness),
  // it's genuinely no-sweeping parking and stays top-tier clear!
  if (noPostedSweep && bf.sp <= 0) {
    return {
      id: bf.id,
      hours: 0,
      moveByMs: null,
      category: 'unmapped',
      tier: -2,
      meetsTarget: false,
      hasRules: true,
      noPostedSweep: true,
      reasonType: 'no_data',
      reasonText: 'No mapped curb spaces or sweeping schedule on file',
      rppZones,
      permitExempt,
      hasMeters,
      meterRateCents,
      meterActiveNow,
      meterLimitMin,
      midLon,
      midLat,
    };
  }

  // Sweeping-only 0-space blockfaces (ramps, 20m intersection stubs, narrow alleys, park edges not in Layer 57):
  // never advertise multi-day parking on a blockface with 0 mapped spaces and no meters/RPP.
  if (bf.sp === 0 && hours > 0.01 && !hasMeters && rppZones.length === 0) {
    return {
      id: bf.id,
      hours: 0,
      moveByMs: null,
      category: 'unmapped',
      tier: -2,
      meetsTarget: false,
      hasRules: true,
      reasonType: 'no_data',
      reasonText: 'No mapped curb spaces (stub, ramp, or no-parking) — check signs',
      rppZones,
      permitExempt,
      hasMeters,
      meterRateCents,
      meterActiveNow,
      meterLimitMin,
      midLon,
      midLat,
    };
  }

  let category: ParkingCategory;
  let tier: number;
  if (hours <= 0.01) {
    if (meterActiveNow && reasonType === 'meter') {
      category = 'metered';
      tier = 1;
    } else {
      category = 'illegal';
      tier = 0;
    }
  } else if (meterActiveNow && reasonType === 'meter') {
    category = 'metered';
    tier = 1;
  } else if (hours < 4) {
    category = 'short';
    tier = 2;
  } else if (hours < 24) {
    category = 'today';
    tier = 3;
  } else if (hours < 168) {
    category = 'days_1_6';
    tier = 4;
  } else {
    category = 'days_7_plus';
    tier = 5;
  }

  let meetsTarget = true;
  if (opts.targetEndMs !== null) {
    meetsTarget = hours > 0.01 && (moveByMs === null || moveByMs >= opts.targetEndMs - 60_000);
  }

  return {
    id: bf.id,
    hours,
    moveByMs,
    category,
    tier,
    meetsTarget,
    hasRules: true,
    noPostedSweep: noPostedSweep || undefined,
    skippedHoliday: reasonType === 'sweeping' ? skippedHoliday : undefined,
    reasonType,
    reasonText,
    rppZones,
    permitExempt,
    hasMeters,
    meterRateCents,
    meterActiveNow,
    meterLimitMin,
    midLon,
    midLat,
  };
}

/**
 * Mark rule-less sides that face the other roadway of a divided street. SF's street network
 * draws a divided road as two one-way centrelines; the census total is split across both
 * sides of each, so the median-facing side gets "spaces" it does not have. A side counts as
 * a median when another centreline of the same street runs parallel within `maxGapM` of it.
 * Returns how many sides were marked.
 */
export function markDividedRoadMedians(data: ParkingDataset, maxGapM = 14): number {
  const bfs = data.blockfaces;
  const G = 0.0006;
  const cx = (lon: number) => Math.floor((lon + 122.6) / G);
  const cy = (lat: number) => Math.floor((lat - 37.6) / G);
  const key = (x: number, y: number) => x * 100000 + y;
  const grid = new Map<number, number[]>();
  for (let i = 0; i < bfs.length; i++) {
    const c = bfs[i].c;
    const seen = new Set<number>();
    for (let j = 0; j < c.length; j += 2) {
      const k = key(cx(c[j]), cy(c[j + 1]));
      if (seen.has(k)) continue;
      seen.add(k);
      const list = grid.get(k);
      if (list) list.push(i);
      else grid.set(k, [i]);
    }
  }
  const axis = (bf: RawBlockface) => {
    const n = bf.c.length;
    return (Math.atan2((bf.c[n - 2] - bf.c[0]) * 0.79, bf.c[n - 1] - bf.c[1]) * 180) / Math.PI;
  };
  let marked = 0;
  for (const bf of bfs) {
    const ruleless = !bf.sw?.length && !bf.rg?.length && !bf.mt?.length && !bf.tw?.length;
    if (!ruleless || bf.sp <= 0) continue;
    const [mx, my] = computeBlockfaceMidpoint(bf);
    const kx = 111320 * Math.cos((my * Math.PI) / 180);
    const a = axis(bf);
    let hit = false;
    for (let ix = cx(mx) - 1; ix <= cx(mx) + 1 && !hit; ix++) {
      for (let iy = cy(my) - 1; iy <= cy(my) + 1 && !hit; iy++) {
        for (const j of grid.get(key(ix, iy)) ?? []) {
          const o = bfs[j];
          if (o.cnn === bf.cnn || o.ni !== bf.ni) continue;
          let d = Math.abs(((axis(o) - a + 540) % 360) - 180);
          d = Math.min(d, 180 - d);
          if (d > 25) continue;
          for (let k = 0; k + 3 < o.c.length; k += 2) {
            const ax = (o.c[k] - mx) * kx, ay = (o.c[k + 1] - my) * 110540;
            const vx = (o.c[k + 2] - o.c[k]) * kx, vy = (o.c[k + 3] - o.c[k + 1]) * 110540;
            const L = vx * vx + vy * vy;
            const u = L > 0 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L)) : 0;
            if (Math.hypot(ax + u * vx, ay + u * vy) < maxGapM) {
              hit = true;
              break;
            }
          }
          if (hit) break;
        }
      }
    }
    if (hit) {
      bf.md = 1;
      marked++;
    }
  }
  return marked;
}

function formatWeekMaskShort(mask: number): string {
  const names = ['1st', '2nd', '3rd', '4th', '5th'];
  const list: string[] = [];
  for (let i = 0; i < 5; i++) {
    if (mask & (1 << i)) list.push(names[i]);
  }
  return list.length === 5 ? '' : `(${list.join('/')})`;
}

export function describeAllBlockfaceRules(bf: RawBlockface, permits: Set<string>): {
  sweeping: string[];
  regulations: string[];
  meters: string[];
  tow: string[];
} {
  const sweeping: string[] = [];
  const regulations: string[] = [];
  const meters: string[] = [];
  const tow: string[] = [];

  if (bf.sw) {
    for (const [dm, fh, th, wm, hol] of bf.sw) {
      const days = formatDayMask(dm);
      const wks = wm !== 31 ? ` (${formatWeekMaskShort(wm).replace(/[()]/g, '')} wks)` : '';
      const holNote = hol === 1 ? ' · incl. holidays' : '';
      sweeping.push(`${days}, ${formatTimeMinutes(fh * 60)}–${formatTimeMinutes(th * 60)}${wks}${holNote}`);
    }
  }
  if (bf.rg) {
    for (const [rtype, dm, sm, em, lim, areas] of bf.rg) {
      const days = formatDayMask(dm);
      const hrs = `${formatTimeMinutes(sm)}–${formatTimeMinutes(em)}`;
      const exempt = areas.some((a) => permits.has(a));
      if (rtype === 2) regulations.push('No parking anytime');
      else if (rtype === 3) regulations.push(`No parking · ${days}, ${hrs}`);
      else if (rtype === 4) regulations.push(`No overnight · ${days}, ${hrs}`);
      else if (rtype === 5) regulations.push(`Government permit only · ${days}, ${hrs}`);
      else if (rtype === 1) {
        const z = areas.length ? ` (Zone ${areas.join('/')}${exempt ? ' ✓' : ''})` : '';
        regulations.push(`Pay or Permit, ${days} ${hrs}${z}`);
      } else if (rtype === 0) {
        const hStr = lim >= 60 ? `${(lim / 60).toFixed(lim % 60 === 0 ? 0 : 1)} hr` : `${lim} min`;
        const z = areas.length ? ` (Zone ${areas.join('/')}${exempt ? ' ✓' : ''})` : '';
        regulations.push(`${hStr}, ${days} ${hrs}${z}`);
      }
    }
  }
  if (bf.mt) {
    for (const [dm, sm, em, lim, rate, cnt] of bf.mt) {
      const days = formatDayMask(dm);
      const rateStr = rate > 0 ? `$${(rate / 100).toFixed(2)}/hr` : 'Metered';
      const limStr = lim >= 60 ? `${(lim / 60).toFixed(lim % 60 === 0 ? 0 : 1)}h max` : `${lim}m max`;
      meters.push(`${days}, ${formatTimeMinutes(sm)}–${formatTimeMinutes(em)} · ${limStr} · ${rateStr} (${cnt})`);
    }
  }
  if (bf.tw) {
    for (const [dm, sm, em] of bf.tw) {
      tow.push(`${formatDayMask(dm)}, ${formatTimeMinutes(sm)}–${formatTimeMinutes(em)}`);
    }
  }
  return { sweeping, regulations, meters, tow };
}

export function formatDayMask(mask: number): string {
  if (mask === 0b1111111) return 'Daily';
  if (mask === 0b0111110) return 'Mon–Fri';
  if (mask === 0b1111110) return 'Mon–Sat';
  if (mask === 0b1000001) return 'Sat–Sun';
  const order = [1, 2, 3, 4, 5, 6, 0];
  const out: string[] = [];
  for (const d of order) {
    if (mask & (1 << d)) out.push(DOW_NAMES[d]);
  }
  return out.join(', ');
}

/** Ultra-compact sweeping summary for map labels & list rows, e.g. "Tue 12-2p (1/3)" or "Thu 8-10a" */
export function formatCompactSweepLabel(bf: RawBlockface): string {
  if (!bf.sw || bf.sw.length === 0) return '';
  const [dm, fh, th, wm] = bf.sw[0];
  const day = formatDayMask(dm).replace(/, /g, '/');
  const fmtH = (h: number) => {
    const h24 = ((h % 24) + 24) % 24;
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}${h24 >= 12 ? 'p' : 'a'}`;
  };
  let wk = '';
  if (wm === 0b00101) wk = ' 1st/3rd';
  else if (wm === 0b01010) wk = ' 2nd/4th';
  else if (wm !== 31) wk = ' ' + formatWeekMaskShort(wm).replace(/[()]/g, '');
  const extra = bf.sw.length > 1 ? ` +${bf.sw.length - 1}` : '';
  return `${day} ${fmtH(fh)}–${fmtH(th)}${wk}${extra}`;
}

export function haversineMeters(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function estimateWalkMinutes(crowMeters: number): number {
  return Math.max(1, Math.round((crowMeters * 1.28) / 80));
}

export function formatDistanceShort(meters: number): string {
  const miles = meters / 1609.344;
  if (miles < 0.1) return `${Math.round(meters * 3.28084)} ft`;
  return `${miles.toFixed(2)} mi`;
}
