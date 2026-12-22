import type { Destination, ParkedRecord, SavedPlace, SearchSession, TrailColor, TrailEffect, UserSettings } from './types';

const KEYS = {
  settings: 'curbsf_settings_v1',
  savedPlaces: 'curbsf_places_v1',
  recentDestinations: 'curbsf_recent_dest_v1',
  lastDestination: 'curbsf_last_dest_v1',
  parkedCurrent: 'curbsf_parked_current_v1',
  parkedHistory: 'curbsf_parked_history_v1',
  search: 'curbsf_search_v1',
};

/** A search left alone this long is over: the next drive starts fresh. */
export const SEARCH_EXPIRY_MS = 30 * 60_000;

export const DEFAULT_SETTINGS: UserSettings = {
  permits: [],
  theme: 'auto',
  maxWalkMin: 8,
  targetPreset: 'none',
  customTargetIso: null,
  strict72h: false,
  experimentalEnabled: false,
  minSpacesFilter: 0,
  avoidMeters: true,
  loopBudgetMin: 20,
  recheckCooldownMin: 10,
  scaleMode: 'days',
  scaleDays: 14,
  scaleWeekends: 2,
  trailColor: 'blue',
  trailEffect: 'shimmer',
  trailFadeMin: 10,
};

export const TRAIL_COLORS: readonly TrailColor[] = ['blue', 'violet', 'magenta', 'cyan'];
export const TRAIL_EFFECTS: readonly TrailEffect[] = ['glow', 'shimmer', 'flow'];
export const TRAIL_FADE_OPTIONS: readonly UserSettings['trailFadeMin'][] = [0, 5, 10, 15];
export const SCALE_DAY_OPTIONS = [7, 10, 14, 21] as const;
export const SCALE_WEEKEND_OPTIONS = [1, 2, 3, 4] as const;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function loadSettings(): UserSettings {
  const saved = readJson<Partial<UserSettings>>(KEYS.settings, {});
  const s = { ...DEFAULT_SETTINGS, ...saved };
  if (![0, 5, 10].includes(s.recheckCooldownMin)) s.recheckCooldownMin = DEFAULT_SETTINGS.recheckCooldownMin;
  // Settings saved before the colour scale existed (or hand-edited) fall back to the defaults.
  if (s.scaleMode !== 'days' && s.scaleMode !== 'weekends') s.scaleMode = DEFAULT_SETTINGS.scaleMode;
  if (!(SCALE_DAY_OPTIONS as readonly number[]).includes(s.scaleDays)) s.scaleDays = DEFAULT_SETTINGS.scaleDays;
  if (!(SCALE_WEEKEND_OPTIONS as readonly number[]).includes(s.scaleWeekends)) s.scaleWeekends = DEFAULT_SETTINGS.scaleWeekends;
  if (!TRAIL_COLORS.includes(s.trailColor)) s.trailColor = DEFAULT_SETTINGS.trailColor;
  if (!TRAIL_EFFECTS.includes(s.trailEffect)) s.trailEffect = DEFAULT_SETTINGS.trailEffect;
  // Dropped with the Wash / Fade / Hatch trial (v19): don't carry it back into storage.
  delete (s as Partial<UserSettings> & { visitedStyle?: unknown }).visitedStyle;
  if (!TRAIL_FADE_OPTIONS.includes(s.trailFadeMin)) s.trailFadeMin = DEFAULT_SETTINGS.trailFadeMin;
  return s;
}

/** The search in progress, or null when there is none or it went quiet for 30 min (then it is cleared). */
export function loadSearchSession(now = Date.now()): SearchSession | null {
  const s = readJson<SearchSession | null>(KEYS.search, null);
  if (!s || !s.active || typeof s.lastFixMs !== 'number' || !Array.isArray(s.visited)) {
    if (s) clearSearchSession();
    return null;
  }
  if (now - s.lastFixMs > SEARCH_EXPIRY_MS) {
    clearSearchSession();
    return null;
  }
  return s;
}

export function saveSearchSession(s: SearchSession): void {
  writeJson(KEYS.search, s);
}

export function clearSearchSession(): void {
  try {
    localStorage.removeItem(KEYS.search);
  } catch {
    // ignore
  }
}

export function saveSettings(settings: UserSettings): void {
  writeJson(KEYS.settings, settings);
}

export function loadSavedPlaces(): SavedPlace[] {
  return readJson<SavedPlace[]>(KEYS.savedPlaces, []);
}

export function saveSavedPlaces(places: SavedPlace[]): void {
  writeJson(KEYS.savedPlaces, places);
}

export function upsertSavedPlace(place: Omit<SavedPlace, 'id'> & { id?: string }): SavedPlace[] {
  const places = loadSavedPlaces();
  const id = place.id || `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const next: SavedPlace = { ...place, id };
  let updated: SavedPlace[];
  if (place.isHome) {
    // Only one Home at a time
    updated = places.map((p) => (p.isHome ? { ...p, isHome: false } : p));
  } else {
    updated = [...places];
  }
  const existingIdx = updated.findIndex((p) => p.id === id);
  if (existingIdx >= 0) updated[existingIdx] = next;
  else updated.unshift(next);
  saveSavedPlaces(updated);
  return updated;
}

export function removeSavedPlace(id: string): SavedPlace[] {
  const updated = loadSavedPlaces().filter((p) => p.id !== id);
  saveSavedPlaces(updated);
  return updated;
}

export function loadLastDestination(): Destination | null {
  return readJson<Destination | null>(KEYS.lastDestination, null);
}

export function saveLastDestination(dest: Destination | null): void {
  if (!dest) {
    localStorage.removeItem(KEYS.lastDestination);
    return;
  }
  writeJson(KEYS.lastDestination, dest);
  const recents = loadRecentDestinations().filter(
    (r) => !(Math.abs(r.lon - dest.lon) < 0.0002 && Math.abs(r.lat - dest.lat) < 0.0002)
  );
  recents.unshift(dest);
  writeJson(KEYS.recentDestinations, recents.slice(0, 8));
}

export function loadRecentDestinations(): Destination[] {
  return readJson<Destination[]>(KEYS.recentDestinations, []);
}

export function loadParkedCurrent(): ParkedRecord | null {
  return readJson<ParkedRecord | null>(KEYS.parkedCurrent, null);
}

export function loadParkedHistory(): ParkedRecord[] {
  return readJson<ParkedRecord[]>(KEYS.parkedHistory, []);
}

export function recordParkedCar(rec: ParkedRecord): { current: ParkedRecord; history: ParkedRecord[] } {
  writeJson(KEYS.parkedCurrent, rec);
  const hist = [rec, ...loadParkedHistory().filter((h) => h.id !== rec.id)].slice(0, 30);
  writeJson(KEYS.parkedHistory, hist);
  return { current: rec, history: hist };
}

export function clearParkedCurrent(): void {
  localStorage.removeItem(KEYS.parkedCurrent);
}

/** Generate an iOS/Android compatible .ics calendar alert 45 min before move-by time */
export function downloadMoveReminderIcs(rec: ParkedRecord): void {
  if (!rec.moveByMs) return;
  const pad = (n: number) => String(n).padStart(2, '0');
  const toIcsUtc = (ms: number) => {
    const d = new Date(ms);
    return (
      d.getUTCFullYear() +
      pad(d.getUTCMonth() + 1) +
      pad(d.getUTCDate()) +
      'T' +
      pad(d.getUTCHours()) +
      pad(d.getUTCMinutes()) +
      pad(d.getUTCSeconds()) +
      'Z'
    );
  };
  const icsText = (t: string) => t.replace(/\\/g, '\\\\').replace(/[,;]/g, (m) => `\\${m}`);
  const start = rec.moveByMs - 30 * 60_000;
  const end = rec.moveByMs;
  const title = `Move the car on ${rec.streetName}`;
  const desc = `${rec.reasonText}\\nBlock: ${rec.limits || rec.nhood}\\nhttps://maps.apple.com/?ll=${rec.lat.toFixed(5)},${rec.lon.toFixed(5)}`;
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CurbSF//SF Street Parking//EN',
    'BEGIN:VEVENT',
    `UID:${rec.id}@curbsf.local`,
    `DTSTAMP:${toIcsUtc(Date.now())}`,
    `DTSTART:${toIcsUtc(start)}`,
    `DTEND:${toIcsUtc(end)}`,
    `SUMMARY:${icsText(title)}`,
    `DESCRIPTION:${icsText(desc)}`,
    `LOCATION:${icsText(`${rec.streetName}, San Francisco, CA`)}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT30M',
    'ACTION:DISPLAY',
    `DESCRIPTION:${icsText(`Move your car on ${rec.streetName} in 30 minutes`)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `move-car-${rec.streetName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
