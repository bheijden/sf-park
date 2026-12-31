import '@fontsource-variable/overpass';
import './styles.css';
import {
  buildSfCalendar,
  computeBlockfaceMidpoint,
  computeTargetPresetMs,
  markDividedRoadMedians,
  estimateWalkMinutes,
  evaluateBlockface,
  getSfDateParts,
  haversineMeters,
} from './parkingEngine';
import { MapController, TRAIL_HOLD, trailOpacityFactor, type TrailPoint } from './mapController';
import { SfGeocoder, type SearchSuggestion } from './geocoder';
import { CruisingRouter, type CruisingTurnStep, type DemoEdgeInfo, type DetailedCruisingRoute, type TurnIntent } from './cruisingRouter';
import {
  SEARCH_EXPIRY_MS,
  clearParkedCurrent,
  clearSearchSession,
  downloadMoveReminderIcs,
  loadLastDestination,
  loadParkedCurrent,
  loadParkedHistory,
  loadRecentDestinations,
  loadSavedPlaces,
  loadSearchSession,
  loadSettings,
  recordParkedCar,
  removeSavedPlace,
  saveLastDestination,
  saveSearchSession,
  saveSettings,
  SCALE_DAY_OPTIONS,
  SCALE_WEEKEND_OPTIONS,
  upsertSavedPlace,
  TRAIL_FADE_OPTIONS,
} from './storage';
import {
  NO_DATA,
  PAID,
  UNAVAILABLE,
  barPosition,
  curbRole,
  rampColor,
  rampColorX,
  rampCssGradient,
  rampStart,
  rampTicks,
  scaleCeilingHours,
  weekendEndMs,
  type CurbRole,
  type RampScale,
  type ResolvedTheme,
} from './ramp';
import { agoRelative, durationHtml, durationShort, exactDate, inRelative, toLocalInputValue, untilPhrase } from './time';
import { describeCurbRules } from './rules';
import type { Destination, EvalResult, ParkedRecord, ParkingDataset, RawBlockface, SavedPlace, SearchSession, UserSettings } from './types';

// ------------------------------------------------------------------ icons
const svg = (d: string, size = 18, extra = '') =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;
const I = {
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'),
  close: svg('<path d="M17 7L7 17M7 7l10 10"/>', 16),
  sliders: svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  permit: svg('<rect x="5" y="4" width="14" height="16" rx="3"/><path d="M10 16V8h2.6a2.4 2.4 0 0 1 0 4.8H10"/>', 16),
  clock: svg('<circle cx="12" cy="12" r="8"/><path d="M12 8v4.2l2.6 1.6"/>', 16),
  walk: svg('<circle cx="13" cy="4.6" r="1.6"/><path d="M10.5 20l1.8-5.2-2.3-2.3 1-4.3 3 2.4 2.5.9M7.5 11.5l2.5-3.3M14.3 14.8L16 20"/>', 16),
  star: svg('<path d="M12 4.5l2.3 4.6 5.1.8-3.7 3.6.9 5.1-4.6-2.4-4.6 2.4.9-5.1L4.6 9.9l5.1-.8z"/>', 17),
  starOn: svg('<path d="M12 4.5l2.3 4.6 5.1.8-3.7 3.6.9 5.1-4.6-2.4-4.6 2.4.9-5.1L4.6 9.9l5.1-.8z" fill="currentColor"/>', 17),
  home: svg('<path d="M4.5 11L12 4.8l7.5 6.2M6.5 9.5V19h11V9.5"/>', 17),
  work: svg('<rect x="3.5" y="7" width="17" height="12.5" rx="2.2"/><path d="M9 7V5.2A1.2 1.2 0 0 1 10.2 4h3.6A1.2 1.2 0 0 1 15 5.2V7"/>', 16),
  pin: svg('<path d="M12 20.5s-6-5.2-6-10a6 6 0 0 1 12 0c0 4.8-6 10-6 10z"/><circle cx="12" cy="10.4" r="2"/>', 17),
  recent: svg('<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 5v3.5H8"/><path d="M12 8.5V12l2.5 1.5"/>', 17),
  chevron: svg('<path d="M7 14l5-5 5 5"/>', 16, 'class="chev"'),
  check: svg('<path d="M5.5 12.5l4.2 4L18.5 8"/>', 18),
  nav: svg('<path d="M20 4L4 10.5l7 2.5 2.5 7z"/>', 17),
  car: svg('<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M10 16V8h2.6a2.4 2.4 0 0 1 0 4.8H10"/>', 17),
  turnRight: svg('<path d="M7.5 20v-7.5a4 4 0 0 1 4-4H18"/><path d="M14.5 5L18 8.5 14.5 12"/>', 22),
  turnLeft: svg('<path d="M16.5 20v-7.5a4 4 0 0 0-4-4H6"/><path d="M9.5 5L6 8.5 9.5 12"/>', 22),
  straight: svg('<path d="M12 20V5"/><path d="M7.5 9.5L12 5l4.5 4.5"/>', 22),
  uturn: svg('<path d="M16 19v-8a4 4 0 0 0-8 0v7"/><path d="M5 15l3 3 3-3"/>', 16),
  replan: svg('<path d="M19 12a7 7 0 1 1-2.05-4.95"/><path d="M19.5 4.5V8H16"/>', 16),
  stop: svg('<rect x="7" y="7" width="10" height="10" rx="2"/>', 16),
  loop: svg('<path d="M17 4.5l2.5 2.5L17 9.5"/><path d="M19.5 7H9a5 5 0 0 0 0 10h1M7 19.5L4.5 17 7 14.5"/><path d="M4.5 17H15a5 5 0 0 0 1.5-.2"/>', 17),
};

const SIDE: Record<string, string> = {
  N: 'north side', S: 'south side', E: 'east side', W: 'west side',
  NE: 'northeast side', NW: 'northwest side', SE: 'southeast side', SW: 'southwest side',
};
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WALK_M_PER_MIN = 80 / 1.28;

const RAD = Math.PI / 180;
/** Initial compass bearing from a to b, degrees [0, 360). */
function bearingDeg(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const y = Math.sin((lon2 - lon1) * RAD) * Math.cos(lat2 * RAD);
  const x = Math.cos(lat1 * RAD) * Math.sin(lat2 * RAD) - Math.sin(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos((lon2 - lon1) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}
/** Signed smallest turn from a to b, degrees (-180, 180]. */
const angleDiff = (a: number, b: number) => ((b - a + 540) % 360) - 180;

// ------------------------------------------------------------------ state
let dataset: ParkingDataset | null = null;
let midpoints: [number, number][] = [];
let evals: EvalResult[] = [];
let settings: UserSettings = loadSettings();
let savedPlaces: SavedPlace[] = loadSavedPlaces();
let destination: Destination | null = loadLastDestination();
let parked: ParkedRecord | null = loadParkedCurrent();
let history: ParkedRecord[] = loadParkedHistory();
let zones = new Map<string, { lon: number; lat: number; nhood: string }>();

type View = 'home' | 'curb' | 'car' | 'search';
/** `mini` is the driving bar: just the colour key, the rest of the screen is road. */
type Size = 'mini' | 'peek' | 'half' | 'fit' | 'full';
let view: View = 'home';
let size: Size = 'peek';
let selectedId: number | null = null;
let route: DetailedCruisingRoute | null = null;
/** Loop Details panel in the sheet head: opt-in, closed by default. */
let loopOpen = false;
/** Index into route.coordinates the car has reached; only moves forward along one plan. */
let loopProgress = 0;
/** Sheet size to return to when Loop Details close (opening them folds the sheet to the bar). */
let sizeBeforeLoop: Size | null = null;
let simulatedStartMs: number | null = null;

// Live GPS. `following` = camera locked to the car; `headingUp` = driving view (road ahead
// up, tilted, car low on screen, slim sheet, screen kept awake). Dragging the map while
// driving detaches the camera but keeps the driving view, so one tap brings it back.
let gpsWatch: number | null = null;
let following = false;
let headingUp = false;
let gps: { lon: number; lat: number; heading: number | null; accuracy: number; speed: number; moving: boolean; at: number } | null = null;
/** Last position we measured movement from; course and speed come from real displacement, not jitter. */
let gpsAnchor: { lon: number; lat: number; t: number } | null = null;
let derivedSpeed = 0;
let lastFixT = 0;
let detachedAt = 0;
let autoCollapsed = false;
let lastListAt = 0;
let lastPlanAt = 0;
/**
 * Blockface id → epoch ms when the car last drove past it. Fed to the cruising router.
 * Outside a search it is a short rolling memory; in a search it holds every curb checked
 * since Start (or Reset) and is persisted, so a reload mid-drive keeps them.
 */
const sessionVisitedBfMs = new Map<number, number>();
/** Continuous real-time driven trail behind the car arrow (decoupled from block-level visited flips). */
let trailPoints: TrailPoint[] = [];
let liveTrailTip: TrailPoint | null = null;
const TRAIL_MAX_POINTS = 1500;
/** The live parking search (MPC): Start → record curbs, re-plan from the car → End / I parked here / 30 min idle. */
let search: Omit<SearchSession, 'visited' | 'trail' | 'active'> | null = null;
{
  const saved = loadSearchSession();
  if (saved) {
    search = { startedAtMs: saved.startedAtMs, lastFixMs: saved.lastFixMs };
    for (const [id, at] of saved.visited) sessionVisitedBfMs.set(id, at);
    if (Array.isArray(saved.trail)) {
      trailPoints = saved.trail.map(([lon, lat, ts, rw, brk]) => ({
        lon,
        lat,
        ts,
        rw,
        ...(brk ? { brk: true } : {}),
      }));
    }
  }
}
/** The loop on screen was planned from live GPS (else from the destination). */
let routeFromGps = false;
/** A curb was checked off since the last plan; re-plan as soon as the throttle allows. */
let replanDue = false;
const FOLLOW_ZOOM = 16.2;
const DRIVE_ZOOM = 16.5;
const DRIVE_PITCH = 45;
const MOVING_MS = 1.5; // m/s; below this the GPS course is noise (red light, double-parked)
const SNAP_ROAD_M = 16; // strict single-road snap radius (avoids bleeding onto parallel alleys)
const TRAIL_TICK_MS = 15_000; // repaint cadence while some of the trail is actually fading
const VISITED_KEEP_MS = 20 * 60_000; // outside a search, passed curbs are forgotten after this (≥ longest trail fade)

/** Per-blockface longitudinal progress during the current drive, preventing intersection corner false-positives. */
const curbProgress = new Map<number, { minT: number; maxT: number; lastAt: number }>();
/** The single street CNN the car is currently snapped onto (used for instant off-route detection). */
let currentSnappedCnn: string | null = null;

/** Interactive Demo Driver: place car anywhere, steer next turn (or reverse/U-turn), and control speed. */
const DEMO_SPEEDS_MPH = [0, 5, 10, 15, 25, 40] as const;
interface DemoState {
  timer: number;
  pickingStart: boolean;
  speedIdx: number; // index into DEMO_SPEEDS_MPH
  nextTurn: TurnIntent;
  reversing: boolean; // backing up on a one-way street
  edge: DemoEdgeInfo | null;
  segIdx: number;
  u: number;
  lon: number;
  lat: number;
  heading: number;
  simEpoch: number;
}
let demo: DemoState | null = null;

const geocoder = new SfGeocoder();
const router = new CruisingRouter();
let mapCtrl: MapController;

// ------------------------------------------------------------------ dom
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const boot = $('boot');
const bootNote = $('boot-note');
const sheet = $('sheet');
const sheetHead = $('sheet-head');
const sheetBody = $('sheet-body');
const gaugeEl = $('gauge');
const picker = $('picker');
const scrim = $('scrim');
const toastEl = $('toast');
const simPill = $('sim-pill');
const demoPill = $('demo-pill');
const btnLocate = $('btn-locate');
const btnHeading = $('btn-heading');
const btnLoop = $('btn-loop');
const loopStrip = $('loop-strip');
const safeProbe = $('safe-probe');

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let toastTimer = 0;
function toast(msg: string, ms = 2200): void {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.add('hidden'), ms);
}

// ------------------------------------------------------------------ time & theme
const nowMs = () => simulatedStartMs ?? Date.now();
const targetMs = () => computeTargetPresetMs(settings.targetPreset, nowMs(), settings.customTargetIso);
const targetHours = () => {
  const t = targetMs();
  return t === null ? null : Math.max(0, (t - nowMs()) / 3_600_000);
};
const walkMeters = () => settings.maxWalkMin * WALK_M_PER_MIN;

const darkMq = window.matchMedia('(prefers-color-scheme: dark)');
const theme = (): ResolvedTheme => (settings.theme === 'auto' ? (darkMq.matches ? 'dark' : 'light') : settings.theme);

function applyTheme(): void {
  const t = theme();
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#1A1D20' : '#F4F5F3');
  mapCtrl?.setTheme(t);
}

/** Where the ramp value of a curb sits: absolute stay, or buffer beyond the target. */
function rampValue(ev: EvalResult): number {
  const th = targetHours();
  return th === null ? ev.hours : Math.max(0, ev.hours - th);
}

/** Stay (from now) that saturates the ramp: N days, or through N weekends (Settings → Color scale). */
const ceilingHours = () => scaleCeilingHours(settings, nowMs());

/** The scale every swatch is read against. `absolute` ignores the target (your parked car). */
function rampScale(absolute = false): RampScale {
  return { ceilingHours: ceilingHours(), targetHours: absolute ? null : targetHours() };
}

/** How this curb is drawn on the map; the sheet uses the same answer so the two always agree. */
function roleOf(ev: EvalResult): CurbRole {
  const sp = dataset?.blockfaces[ev.id]?.sp ?? -1;
  return curbRole(ev, sp, targetHours(), settings.experimentalEnabled ? settings.minSpacesFilter : 0);
}

/** Is this curb an option right now (coloured on the ramp)? */
const isOption = (ev: EvalResult): boolean => roleOf(ev) === 4;

function curbColor(ev: EvalResult): string {
  const t = theme();
  switch (roleOf(ev)) {
    case 4: return rampColor(t, ev.hours, rampScale());
    case 3: return PAID[t];
    case 0: return UNAVAILABLE[t];
    default: return NO_DATA[t];
  }
}

/** A curb with spaces and no street sweeping on file: say so instead of a misleading "5w+". */
const isNoSweep = (ev: EvalResult) => !!ev.noPostedSweep && ev.moveByMs === null && ev.hours > 0.01;
const durLabel = (ev: EvalResult) => (isNoSweep(ev) ? 'No sweep' : durationShort(ev.hours));

function targetShort(): string {
  const t = targetMs();
  if (t === null) return '';
  const p = getSfDateParts(t);
  const n = getSfDateParts(nowMs());
  if (p.year === n.year && p.month === n.month && p.day === n.day) {
    const h = p.hour % 12 === 0 ? 12 : p.hour % 12;
    return `${h} ${p.hour >= 12 ? 'PM' : 'AM'}`;
  }
  // A week or more out, a weekday name would read as "this week"; use the date.
  if (t - nowMs() >= 6 * 86_400_000) return `${MONTHS[p.month - 1]} ${p.day}`;
  return DOW[p.dow];
}

function untilLabel(): string {
  const t = targetMs();
  if (t === null) return 'Park until';
  switch (settings.targetPreset) {
    case 'tomorrow_9am': return 'Tomorrow 9 AM';
    case 'next_mon_9am': return 'Monday 9 AM';
    case 'plus_24h': return '24 hours';
    case 'plus_3d': return '3 days';
    case 'plus_7d': return '1 week';
    default: {
      const p = getSfDateParts(t);
      const h = p.hour % 12 === 0 ? 12 : p.hour % 12;
      const m = p.minute ? `:${String(p.minute).padStart(2, '0')}` : '';
      return `${DOW[p.dow]} ${h}${m} ${p.hour >= 12 ? 'PM' : 'AM'}`;
    }
  }
}

/** The same deadline in a form that fits a third of the filter plate. */
function untilChipLabel(): string {
  if (!destination) return untilLabel();
  switch (settings.targetPreset) {
    case 'tomorrow_9am': return 'Tmrw 9 AM';
    case 'next_mon_9am': return 'Mon 9 AM';
    case 'plus_24h': return '24 hrs';
    default: return untilLabel();
  }
}

function shortStreetLimits(lim: string): string {
  return lim
    .replace(/\b(St|Ave|Avenue|Street|Blvd|Way|Ter|Pl|Dr|Ct|Ln|Rd|Aly)\b\.?/g, '')
    .replace(/\s+–\s+/g, ' – ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function directionsUrl(lat: number, lon: number, mode: 'd' | 'w'): string {
  const ios = /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;
  if (ios) return `https://maps.apple.com/?daddr=${lat.toFixed(6)},${lon.toFixed(6)}&dirflg=${mode}`;
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lon.toFixed(6)}&travelmode=${mode === 'd' ? 'driving' : 'walking'}`;
}

// ------------------------------------------------------------------ evaluation
function recompute(): void {
  if (!dataset) return;
  const cal = buildSfCalendar(nowMs());
  const opts = { permits: new Set(settings.permits), targetEndMs: targetMs(), avoidMeters: settings.avoidMeters };
  const bfs = dataset.blockfaces;
  if (evals.length !== bfs.length) evals = new Array(bfs.length);
  for (let i = 0; i < bfs.length; i++) {
    evals[i] = evaluateBlockface(bfs[i], cal, opts, midpoints[i][0], midpoints[i][1]);
  }
  pushMap();
  if (route && settings.experimentalEnabled && destination) planLoop(false);
  if (!settings.experimentalEnabled && (route || search)) {
    if (search) endSearch(null);
    route = null;
    loopOpen = false;
    mapCtrl.setRoute(null);
  }
  syncLoopButton();
}

function pushMap(): void {
  mapCtrl.updateHeatmap(evals, {
    targetHours: targetHours(),
    ceilingHours: ceilingHours(),
    experimental: settings.experimentalEnabled,
    minSpaces: settings.minSpacesFilter,
    dest: destination,
    walkMeters: walkMeters(),
  });
}

function refresh(): void {
  recompute();
  render();
}

interface Ranked {
  bf: RawBlockface;
  ev: EvalResult;
  walkMin: number;
}

function reference(): { lon: number; lat: number; kind: 'dest' | 'gps' | 'map' } {
  if (destination) return { lon: destination.lon, lat: destination.lat, kind: 'dest' };
  if (gps && following) return { lon: gps.lon, lat: gps.lat, kind: 'gps' };
  const c = mapCtrl.map.getCenter();
  return { lon: c.lng, lat: c.lat, kind: 'map' };
}

function bestCurbs(limit = 20): Ranked[] {
  if (!dataset) return [];
  const ref = reference();
  const maxM = walkMeters();
  const dLat = (maxM * 1.2) / 110540;
  const dLon = (maxM * 1.2) / 88000;
  const out: (Ranked & { score: number })[] = [];
  for (let i = 0; i < evals.length; i++) {
    const ev = evals[i];
    if (!ev || ev.tier < 2 || ev.hours < 1 || !isOption(ev)) continue;
    if (Math.abs(ev.midLat - ref.lat) > dLat || Math.abs(ev.midLon - ref.lon) > dLon) continue;
    const bf = dataset.blockfaces[i];
    if (settings.experimentalEnabled && settings.minSpacesFilter > 0 && bf.sp >= 0 && bf.sp < settings.minSpacesFilter) continue;
    const d = haversineMeters(ref.lon, ref.lat, ev.midLon, ev.midLat);
    if (d > maxM) continue;
    const walk = 100 * (1 - d / (maxM * 1.15));
    const dur = Math.min(72, Math.log2(1 + rampValue(ev) / 6) * 14) + (targetHours() !== null ? 18 : 0);
    const sp = bf.sp > 0 ? bf.sp : 6;
    const supply = settings.experimentalEnabled ? Math.min(34, sp * 1.7) : Math.min(12, sp * 0.55);
    out.push({ bf, ev, walkMin: estimateWalkMinutes(d), score: walk + dur + supply });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

// ------------------------------------------------------------------ gauge (legend + instrument)
/** What the full-green end of the scale means, in words. */
function scalePhrase(): string {
  if (settings.scaleMode === 'days') return `${settings.scaleDays} days`;
  const n = settings.scaleWeekends;
  return `${n === 1 ? 'the' : n} weekend${n === 1 ? '' : 's'}`;
}

/**
 * The legend, and the instrument: a muted red key, then the ramp from orange to full green.
 * `marker` is a stay in hours from now (drawn on the bar), or which key to light up.
 * `absolute` ignores the target (your parked car is measured from now).
 */
let gaugeArgs: [number | 'muted' | 'paid' | 'nodata' | null, boolean] = [null, false];

/** Driven streets only exist on a drive: a live search, or the demo car. */
const checkedKeyWanted = () => !!search || !!demo;

function renderGauge(marker: number | 'muted' | 'paid' | 'nodata' | null = null, absolute = false): void {
  gaugeArgs = [marker, absolute];
  const t = theme();
  const scale = rampScale(absolute);
  const target = scale.targetHours !== null;
  const showPaid = (!target && settings.avoidMeters) || marker === 'paid';
  // Grey only gets a key when you tap a grey curb: then it says plainly that we have no data.
  const showNoData = marker === 'nodata';
  // Only a drive checks curbs off, so only then does the key explain the driven look.
  const showChecked = checkedKeyWanted();
  const keys = 1 + Number(showPaid) + Number(showNoData);
  const barPx = Math.max(150, (gaugeEl.clientWidth || 340) - keys * 38 - (showChecked ? 58 : 0) - 14);
  const ticks = rampTicks(scale, settings, nowMs(), target ? targetShort() : '', barPx);
  const markerHtml =
    typeof marker === 'number'
      ? `<i class="gauge-marker" style="left:${(Math.max(0, Math.min(1, barPosition(marker, scale))) * 100).toFixed(2)}%"></i>`
      : '';
  gaugeEl.innerHTML = `
    <div class="gauge-keys">
      <span class="gk ${marker === 'muted' ? 'on' : ''}"><i class="gk-unavail"></i>${target ? 'short' : 'no'}</span>
      ${showPaid ? `<span class="gk ${marker === 'paid' ? 'on' : ''}"><i class="gk-paid"></i>paid</span>` : ''}
      ${showNoData ? `<span class="gk on"><i class="gk-nodata"></i>no data</span>` : ''}
      ${showChecked ? `<span class="gk"><i class="gk-checked"></i>checked</span>` : ''}
    </div>
    <div class="gauge-scale ${markerHtml ? 'has-marker' : ''}">
      <div class="gauge-bar" style="background:${rampCssGradient(t, rampStart(scale))}"></div>
      ${markerHtml}
      <div class="gauge-ticks">${ticks.map((k) => `<span style="left:${(k.pos * 100).toFixed(2)}%">${esc(k.label)}</span>`).join('')}</div>
    </div>`;
  gaugeEl.setAttribute(
    'aria-label',
    (target
      ? `Colour key: red falls short of ${untilLabel()}, then orange just makes it, to green with ${scalePhrase()} or more`
      : `Colour key: red no parking, then orange for an hour, to green for ${scalePhrase()} or more`) +
      (showChecked ? '. Streets already driven: a shimmering purple trail over the road' : '')
  );
}

/** Add or drop the "checked" key when a search or demo starts or ends, without a full re-render. */
function syncCheckedKey(): void {
  if (!gaugeEl.firstElementChild) return; // gauge hidden in this view
  if (!!gaugeEl.querySelector('.gk-checked') !== checkedKeyWanted()) renderGauge(...gaugeArgs);
}

// ------------------------------------------------------------------ sheet rendering
function render(): void {
  if (!dataset) return;
  sheet.dataset.view = view;
  if (view === 'curb' && selectedId !== null) renderCurb(selectedId);
  else if (view === 'car' && parked) renderCar();
  else if (view === 'search') renderSearch();
  else {
    view = 'home';
    renderHome();
  }
  renderTopRail();
  renderLoopStrip();
  layoutSheet();
}

function plateHtml(): string {
  const permit = settings.permits.length ? `Zone ${settings.permits.join(', ')}` : 'Permit';
  const target = targetMs() !== null;
  return `
    <div class="plate" role="group" aria-label="Filters">
      <button class="seg ${settings.permits.length ? 'set' : ''}" data-pick="permit">${I.permit}<span>${esc(permit)}</span></button>
      <button class="seg ${target ? 'set' : ''}" data-pick="until">${I.clock}<span>${esc(untilChipLabel())}</span></button>
      ${destination ? `<button class="seg set seg-walk" data-pick="walk">${I.walk}<span>${settings.maxWalkMin} min</span></button>` : ''}
    </div>`;
}

function carRowHtml(): string {
  if (!parked) return '';
  const left = parked.moveByMs ? (parked.moveByMs - Date.now()) / 3_600_000 : null;
  const t = theme();
  const col = left === null ? rampColorX(t, 1) : left <= 0 ? UNAVAILABLE[t] : rampColor(t, left, rampScale(true));
  const end =
    left === null
      ? `<span class="car-dur">${parked.noSweep ? 'No sweep' : '5w+'}</span>`
      : left <= 0
        ? `<span class="car-dur warn">Move now</span>`
        : `<span class="car-dur">${durationShort(left)}</span><span class="car-left">left</span>`;
  return `
    <button class="car-row" id="open-car">
      <span class="car-badge">P</span>
      <span class="car-main"><span class="car-title">Your car</span><span class="car-sub">${esc(parked.streetName)}</span></span>
      <span class="car-end"><i class="car-stripe" style="background:${col}"></i>${end}</span>
    </button>`;
}

function renderHome(): void {
  renderGauge(null);
  const list = bestCurbs(20);
  const ref = reference();
  const th = targetHours();
  const where =
    ref.kind === 'dest'
      ? `Best within ${settings.maxWalkMin} min walk`
      : ref.kind === 'gps'
        ? 'Best near you'
        : 'Best in this area';

  const rows = list
    .map(({ bf, ev, walkMin }, i) => {
      const lim = bf.lim ? shortStreetLimits(bf.lim) : dataset!.nhoods[bf.nh];
      return `
      <button class="row" data-id="${bf.id}" ${i === 0 ? 'data-peek' : ''}>
        <i class="row-stripe" style="background:${curbColor(ev)}"></i>
        <span class="row-main">
          <span class="row-title">${esc(dataset!.names[bf.ni])} <span class="row-side">${SIDE[bf.bs] ?? ''}</span></span>
          <span class="row-sub">${esc(lim)}</span>
        </span>
        <span class="row-end">
          <span class="row-dur">${durLabel(ev)}</span>
          <span class="row-sub">${ref.kind === 'map' ? '' : `${walkMin} min`}</span>
        </span>
      </button>`;
    })
    .join('');

  let empty = '';
  if (list.length === 0) {
    const wider = [3, 5, 8, 10, 15].find((m) => m > settings.maxWalkMin);
    empty = `
      <div class="empty" data-peek>
        <p>${th !== null ? `Nothing here lasts until ${esc(untilLabel())}.` : 'No open curbs here right now.'}</p>
        ${destination && wider ? `<button class="text-btn" id="widen">Look within ${wider} min</button>` : ''}
        ${!destination ? `<p class="empty-hint">Search for where you're going, or press and hold the map.</p>` : ''}
      </div>`;
  }

  const loop =
    settings.experimentalEnabled && destination && !route
      ? `<button class="ghost-btn" id="plan-loop">${I.loop}<span>Plan a ${settings.loopBudgetMin} min cruising loop</span></button>`
      : '';
  const isSavedDest = !!destination && savedPlaces.some((p) => isSamePlace(p, destination));

  sheetBody.innerHTML = `
    ${carRowHtml()}
    <div class="searchbar">
      <button class="search-trigger" id="open-search" aria-label="Search destination">
        ${I.search}<span class="${destination ? '' : 'placeholder'}">${destination ? esc(destination.label) : 'Where are you going?'}</span>
      </button>
      ${destination && !isSavedDest ? `<button class="icon-btn" id="save-dest-btn" aria-label="Save place">${I.star}</button>` : ''}
      ${destination ? `<button class="icon-btn" id="clear-dest" aria-label="Clear destination">${I.close}</button>` : ''}
      <button class="icon-btn" id="open-settings" aria-label="Settings">${I.sliders}</button>
    </div>
    ${quickPlacesHtml()}
    ${plateHtml()}
    ${loop}
    <div class="results">
      ${list.length > 0 ? `<button class="results-head" id="toggle-list" aria-expanded="${size !== 'peek'}"><span>${where}</span><span class="results-count">${list.length}${I.chevron}</span></button>` : ''}
      <div class="rows">${rows}${empty}</div>
    </div>`;

  sheetBody.querySelectorAll<HTMLButtonElement>('.row').forEach((b) => b.addEventListener('click', () => selectCurb(Number(b.dataset.id), true)));
  bindPlate();
  bindQuickPlaces();
  on('#open-search', 'click', () => openSearch(null));
  on('#save-dest-btn', 'click', () => destination && openSavePlace(destination));
  on('#clear-dest', 'click', () => setDestination(null, false));
  on('#open-settings', 'click', openSettings);
  on('#open-car', 'click', openCar);
  on('#toggle-list', 'click', () => {
    size = size === 'peek' ? 'half' : 'peek';
    render();
  });
  on('#widen', 'click', () => {
    const wider = [3, 5, 8, 10, 15].find((m) => m > settings.maxWalkMin);
    if (wider) setWalk(wider);
  });
  on('#plan-loop', 'click', () => planLoop(true));
}

const homePlace = () => savedPlaces.find((p) => p.isHome) ?? null;
const workPlace = () => savedPlaces.find((p) => p.isWork) ?? null;
const isSamePlace = (a: { lon: number; lat: number } | null, b: { lon: number; lat: number } | null): boolean =>
  !!a && !!b && Math.abs(a.lon - b.lon) < 0.0002 && Math.abs(a.lat - b.lat) < 0.0002;

function quickPlacesHtml(): string {
  const home = homePlace();
  const work = workPlace();
  const atHome = isSamePlace(home, destination);
  const atWork = isSamePlace(work, destination);
  const homeBtn = home
    ? `<button class="place-chip${atHome ? ' on' : ''}" data-place="home" aria-pressed="${atHome}">${I.home}<span>Home</span></button>`
    : `<button class="place-chip unset" data-place="set-home">${I.home}<span>Set Home</span></button>`;
  const workBtn = work
    ? `<button class="place-chip${atWork ? ' on' : ''}" data-place="work" aria-pressed="${atWork}">${I.work}<span>Work</span></button>`
    : home
      ? `<button class="place-chip unset" data-place="set-work">${I.work}<span>Set Work</span></button>`
      : '';
  return `<div class="place-bar" role="group" aria-label="Favorite places">${homeBtn}${workBtn}</div>`;
}

function bindQuickPlaces(): void {
  sheetBody.querySelectorAll<HTMLButtonElement>('[data-place]').forEach((b) =>
    b.addEventListener('click', () => {
      const k = b.dataset.place;
      if (k === 'home') {
        const h = homePlace();
        if (h) setDestination({ label: 'Home', sublabel: h.sublabel || h.label, lon: h.lon, lat: h.lat, savedId: h.id }, true);
      } else if (k === 'work') {
        const w = workPlace();
        if (w) setDestination({ label: 'Work', sublabel: w.sublabel || w.label, lon: w.lon, lat: w.lat, savedId: w.id }, true);
      } else if (k === 'set-home') {
        openSearch('home');
      } else if (k === 'set-work') {
        openSearch('work');
      }
    })
  );
}

function bindPlate(): void {
  sheetBody.querySelectorAll<HTMLButtonElement>('[data-pick]').forEach((b) =>
    b.addEventListener('click', () => {
      const k = b.dataset.pick;
      if (k === 'permit') openPermits();
      else if (k === 'until') openUntil();
      else if (k === 'walk') openWalk();
    })
  );
}

function on(sel: string, ev: string, fn: (e: Event) => void, root: ParentNode = sheetBody): void {
  root.querySelector(sel)?.addEventListener(ev, fn);
}

function heroHtml(color: string, hours: number, why: string, note = '', word = ''): string {
  const dur = word
    ? `<div class="hero-dur hero-word">${esc(word)}</div>`
    : hours > 0.01
      ? `<div class="hero-dur">${durationHtml(hours)}</div>`
      : '';
  return `
    <div class="hero ${hours > 0.01 ? '' : 'hero-no'}">
      <i class="hero-stripe" style="background:${color}"></i>
      <div class="hero-text">
        ${dur}
        <div class="hero-why">${esc(why)}</div>
        ${note ? `<div class="hero-note">${note}</div>` : ''}
      </div>
    </div>`;
}

function renderCurb(id: number): void {
  const bf = dataset!.blockfaces[id];
  const ev = evals[id];
  if (!bf || !ev) return;
  const name = dataset!.names[bf.ni];
  const th = targetHours();

  // Gauge marker shows where this curb sits on the ramp (or which key it is drawn in).
  const role = roleOf(ev);
  renderGauge(role === 4 ? ev.hours : role === 3 ? 'paid' : role === 0 ? 'muted' : 'nodata');

  const sub: string[] = [SIDE[bf.bs] ? SIDE[bf.bs][0].toUpperCase() + SIDE[bf.bs].slice(1) : ''];
  if (destination) sub.push(`${estimateWalkMinutes(haversineMeters(ev.midLon, ev.midLat, destination.lon, destination.lat))} min walk`);

  let why: string;
  let hours = ev.hours;
  if (ev.tier === -2) {
    hours = 0;
    why = 'No mapped parking on this block';
  } else if (ev.tier === -1) {
    why = 'No posted rules on file';
  } else if (isNoSweep(ev)) {
    why = ev.permitExempt ? 'No street sweeping on file. Your permit covers the time limit.' : 'No street sweeping or time limit on file';
  } else why = untilPhrase(ev.reasonType, ev.hours, ev.meterActiveNow);

  let note = '';
  if (isNoSweep(ev)) {
    note = 'Check the signs. SF’s 72-hour rule still applies.';
  } else if (th !== null && ev.tier >= 0 && hours > 0.01) {
    const spare = ev.hours - th;
    note = ev.meetsTarget
      ? spare >= 1
        ? `${durationShort(spare)} to spare`
        : 'Just makes it'
      : `${durationShort(-spare)} short of ${esc(untilLabel().toLowerCase().replace(/^(monday|tomorrow)/, (m) => m[0].toUpperCase() + m.slice(1)))}`;
  } else if (ev.tier === -1) {
    note = 'Check the signs. SF allows 72 hours.';
  }

  const near = gps && haversineMeters(gps.lon, gps.lat, ev.midLon, ev.midLat) < 120;
  const canAddZone = ev.reasonType === 'rpp_limit' && !ev.permitExempt && ev.rppZones.length > 0;

  const rules = describeCurbRules(bf, new Set(settings.permits));
  const detailRows: string[] = [];
  if (ev.moveByMs && ev.tier >= 0) detailRows.push(dl('Move by', exactDate(ev.moveByMs)));
  // Why a 1st/3rd-week curb reads a week longer than expected: a holiday skipped the sweep.
  if (ev.skippedHoliday) detailRows.push(dl('Holiday skip', ev.skippedHoliday, 'No sweeping that day'));
  if (!bf.sw?.length && ev.tier !== -2) detailRows.push(dl('Sweeping', 'None scheduled in SF data', 'Check the posted signs'));
  for (const r of rules) detailRows.push(dl(r.label, r.value, r.note, r.tone));
  if (bf.sp > 0) detailRows.push(dl('Spaces', `About ${bf.sp}`));
  if (bf.lim) detailRows.push(dl('Block', bf.lim));

  sheetBody.innerHTML = `
    <div class="sheet-title-row">
      <div class="title-block">
        <h2 class="title">${esc(name)}</h2>
        <p class="subtitle">${esc(sub.filter(Boolean).join(', '))}</p>
      </div>
      <button class="icon-btn" id="close-curb" aria-label="Close">${I.close}</button>
    </div>
    ${heroHtml(curbColor(ev), hours, why, note, isNoSweep(ev) ? 'No sweep' : '')}
    ${
      hours > 0.01 || ev.tier === 1
        ? `<div class="actions">
      <a class="btn ${near ? 'btn-soft' : 'btn-ink'}" href="${directionsUrl(ev.midLat, ev.midLon, 'd')}" target="_blank" rel="noopener">${I.nav}<span>Directions</span></a>
      <button class="btn ${near ? 'btn-ink' : 'btn-soft'}" id="park-here">${I.car}<span>I parked here</span></button>
    </div>`
        : ''
    }
    ${canAddZone ? `<button class="text-btn quiet" id="add-zone">I have a Zone ${esc(ev.rppZones[0])} permit</button>` : ''}
    <details class="more" id="curb-more">
      <summary><span>Details</span>${I.chevron}</summary>
      <dl class="facts">${detailRows.join('')}</dl>
      <p class="fine">Always check the posted signs.</p>
    </details>`;

  on('#close-curb', 'click', closeCurb);
  on('#park-here', 'click', () => parkHere(bf, ev));
  on('#add-zone', 'click', () => {
    const z = ev.rppZones[0];
    if (!settings.permits.includes(z)) {
      settings.permits = [...settings.permits, z];
      saveSettings(settings);
      refresh();
      toast(`Added Zone ${z}`);
    }
  });
  sheetBody.querySelector('#curb-more')?.addEventListener('toggle', () => layoutSheet());
}

function dl(label: string, value: string, note?: string, tone?: 'ok' | 'warn'): string {
  return `<div class="fact"><dt>${esc(label)}</dt><dd>${esc(value)}${note ? `<span class="fact-note ${tone === 'ok' ? 'ok' : ''}">${esc(note)}</span>` : ''}</dd></div>`;
}

function parkHere(bf: RawBlockface, ev: EvalResult): void {
  const rec: ParkedRecord = {
    id: `pk_${Date.now()}`,
    blockfaceId: bf.id,
    streetName: dataset!.names[bf.ni],
    limits: bf.lim,
    side: bf.bs,
    nhood: dataset!.nhoods[bf.nh],
    lon: ev.midLon,
    lat: ev.midLat,
    parkedAtMs: nowMs(),
    moveByMs: ev.moveByMs,
    reasonText: untilPhrase(ev.reasonType, ev.hours, ev.meterActiveNow),
    reasonType: ev.reasonType,
    rppZones: ev.rppZones,
    noSweep: isNoSweep(ev) || undefined,
  };
  const saved = recordParkedCar(rec);
  // Parked: the search is over. Its checked curbs mean nothing for the next drive.
  if (search) endSearch(null);
  endDrive();
  parked = saved.current;
  history = saved.history;
  mapCtrl.setParkedCar(parked);
  selectedId = null;
  mapCtrl.setSelected(null);
  view = 'car';
  size = 'fit';
  render();
  toast(`Parked on ${rec.streetName}`);
}

function renderCar(): void {
  const p = parked!;
  const left = p.moveByMs ? (p.moveByMs - Date.now()) / 3_600_000 : 35 * 24;
  const t = theme();
  renderGauge(left > 0 ? left : 'muted', true);
  const why =
    left <= 0
      ? 'Time to move the car'
      : !p.moveByMs && p.noSweep
        ? 'No street sweeping on file'
        : p.reasonType
          ? untilPhrase(p.reasonType, left, false)
          : 'left';

  const hist = history.filter((h) => h.id !== p.id).slice(0, 8);
  const details: string[] = [];
  if (p.moveByMs) details.push(dl('Move by', exactDate(p.moveByMs)));
  details.push(dl('Parked', `${exactDate(p.parkedAtMs)}`, agoRelative(p.parkedAtMs, Date.now())));
  if (p.limits) details.push(dl('Block', p.limits));

  sheetBody.innerHTML = `
    <div class="sheet-title-row">
      <div class="title-block">
        <h2 class="title">Your car</h2>
        <p class="subtitle">${esc(p.streetName)}, ${SIDE[p.side] ?? ''}</p>
      </div>
      <button class="icon-btn" id="close-car" aria-label="Close">${I.close}</button>
    </div>
    ${heroHtml(left > 0 ? rampColor(t, left, rampScale(true)) : UNAVAILABLE[t], Math.max(0, left), why, '', !p.moveByMs && p.noSweep ? 'No sweep' : '')}
    <div class="actions">
      ${p.moveByMs ? `<button class="btn btn-ink" id="remind">${I.clock}<span>Add reminder</span></button>` : ''}
      <a class="btn btn-soft" href="${directionsUrl(p.lat, p.lon, 'w')}" target="_blank" rel="noopener">${I.walk}<span>Walk there</span></a>
    </div>
    <button class="text-btn quiet" id="moved">I moved the car</button>
    <details class="more" id="car-more">
      <summary><span>Details</span>${I.chevron}</summary>
      <dl class="facts">${details.join('')}</dl>
    </details>
    ${
      hist.length
        ? `<details class="more" id="car-hist">
            <summary><span>Earlier spots</span>${I.chevron}</summary>
            <div class="rows">${hist
              .map(
                (h) => `<button class="row" data-id="${h.blockfaceId}">
                  <i class="row-stripe" style="background:var(--rule-strong)"></i>
                  <span class="row-main"><span class="row-title">${esc(h.streetName)} <span class="row-side">${SIDE[h.side] ?? ''}</span></span>
                  <span class="row-sub">${esc(h.limits ? shortStreetLimits(h.limits) : h.nhood)}</span></span>
                  <span class="row-end"><span class="row-sub">${agoRelative(h.parkedAtMs, Date.now())}</span></span>
                </button>`
              )
              .join('')}</div>
          </details>`
        : ''
    }`;

  on('#close-car', 'click', () => goHome());
  on('#remind', 'click', () => {
    downloadMoveReminderIcs(p);
    toast('Reminder added to your downloads');
  });
  on('#moved', 'click', () => {
    clearParkedCurrent();
    parked = null;
    mapCtrl.setParkedCar(null);
    goHome();
    toast('Cleared your parked spot');
  });
  sheetBody.querySelectorAll<HTMLDetailsElement>('details').forEach((d) => d.addEventListener('toggle', () => layoutSheet()));
  sheetBody.querySelectorAll<HTMLButtonElement>('#car-hist .row').forEach((b) => b.addEventListener('click', () => selectCurb(Number(b.dataset.id), true)));
}

// ------------------------------------------------------------------ search
let searchAbort: AbortController | null = null;
let searchTimer = 0;
let searchQuery = '';
/** When non-null, selecting a search result saves it directly as Home or Work. */
let pickingPlaceRole: 'home' | 'work' | null = null;

function renderSearch(): void {
  gaugeEl.innerHTML = '';
  const isSaved = !!destination && savedPlaces.some((p) => isSamePlace(p, destination));
  const placeholder =
    pickingPlaceRole === 'home'
      ? 'Search your Home address'
      : pickingPlaceRole === 'work'
        ? 'Search your Work address'
        : 'Address or place';
  sheetBody.innerHTML = `
    <div class="search-top">
      <label class="search-field">${pickingPlaceRole === 'home' ? I.home : pickingPlaceRole === 'work' ? I.work : I.search}
        <input id="q" type="search" enterkeyhint="search" placeholder="${placeholder}" autocomplete="off" autocorrect="off" spellcheck="false" value="${esc(searchQuery)}" />
      </label>
      <button class="text-btn" id="cancel-search">Cancel</button>
    </div>
    ${
      !pickingPlaceRole && destination && !isSaved
        ? `<button class="list-item" id="save-dest">${I.star}<span class="li-main"><span class="li-title">Save ${esc(destination.label)}</span><span class="li-sub">As Home, Work, or a favorite</span></span></button>`
        : ''
    }
    <div id="search-results" class="search-results"></div>`;
  const input = sheetBody.querySelector<HTMLInputElement>('#q')!;
  input.addEventListener('input', () => {
    searchQuery = input.value;
    drawSearchResults(searchQuery);
    clearTimeout(searchTimer);
    searchAbort?.abort();
    if (searchQuery.trim().length >= 3) {
      const q = searchQuery;
      searchTimer = window.setTimeout(async () => {
        searchAbort = new AbortController();
        const online = await geocoder.searchOnline(q, searchAbort.signal);
        if (view === 'search' && searchQuery === q) drawSearchResults(q, online);
      }, 280);
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sheetBody.querySelector<HTMLButtonElement>('#search-results .list-item')?.click();
  });
  on('#cancel-search', 'click', () => goHome());
  on('#save-dest', 'click', () => destination && openSavePlace(destination));
  drawSearchResults(searchQuery);
}

function drawSearchResults(q: string, online: SearchSuggestion[] = []): void {
  const box = sheetBody.querySelector('#search-results');
  if (!box) return;
  type SearchItem =
    | { kind: 'place'; icon: string; title: string; sub: string; lon: number; lat: number }
    | { kind: 'pick-role'; icon: string; title: string; sub: string; role: 'home' | 'work' };
  const items: SearchItem[] = [];
  const hasCoord = (lon: number, lat: number) =>
    items.some((i) => i.kind === 'place' && Math.abs(i.lon - lon) < 0.0002 && Math.abs(i.lat - lat) < 0.0002);

  if (!q.trim()) {
    if (pickingPlaceRole) {
      const live = gpsLive();
      if (live) {
        items.push({
          kind: 'place',
          icon: I.pin,
          title: 'Current location',
          sub: 'Use where you are right now',
          lon: live.lon,
          lat: live.lat,
        });
      }
      if (destination && !hasCoord(destination.lon, destination.lat)) {
        items.push({
          kind: 'place',
          icon: I.pin,
          title: destination.label,
          sub: destination.sublabel || 'Current destination',
          lon: destination.lon,
          lat: destination.lat,
        });
      }
      for (const r of loadRecentDestinations().slice(0, 6)) {
        if (hasCoord(r.lon, r.lat)) continue;
        items.push({ kind: 'place', icon: I.recent, title: r.label, sub: r.sublabel || '', lon: r.lon, lat: r.lat });
      }
    } else {
      const home = homePlace();
      if (home) items.push({ kind: 'place', icon: I.home, title: 'Home', sub: home.sublabel || home.label, lon: home.lon, lat: home.lat });
      else items.push({ kind: 'pick-role', icon: I.home, title: 'Set Home', sub: 'One-tap parking near home', role: 'home' });

      const work = workPlace();
      if (work) items.push({ kind: 'place', icon: I.work, title: 'Work', sub: work.sublabel || work.label, lon: work.lon, lat: work.lat });
      else items.push({ kind: 'pick-role', icon: I.work, title: 'Set Work', sub: 'One-tap parking near work', role: 'work' });

      for (const p of savedPlaces.filter((x) => !x.isHome && !x.isWork)) {
        items.push({ kind: 'place', icon: I.starOn, title: p.label, sub: p.sublabel || '', lon: p.lon, lat: p.lat });
      }
      for (const r of loadRecentDestinations().slice(0, 6)) {
        if (hasCoord(r.lon, r.lat)) continue;
        items.push({ kind: 'place', icon: I.recent, title: r.label, sub: r.sublabel || '', lon: r.lon, lat: r.lat });
      }
    }
  } else {
    const merged: SearchSuggestion[] = [...online];
    for (const l of geocoder.searchLocal(q, 6)) {
      if (!merged.some((m) => Math.abs(m.lon - l.lon) < 0.0005 && Math.abs(m.lat - l.lat) < 0.0005)) merged.push(l);
    }
    for (const m of merged.slice(0, 8)) items.push({ kind: 'place', icon: I.pin, title: m.label, sub: m.sublabel || '', lon: m.lon, lat: m.lat });
  }
  box.innerHTML =
    items
      .map(
        (it, i) => `<button class="list-item" data-i="${i}">${it.icon}<span class="li-main"><span class="li-title">${esc(it.title)}</span>${it.sub ? `<span class="li-sub">${esc(it.sub)}</span>` : ''}</span></button>`
      )
      .join('') +
    (q.trim() && items.length === 0 ? `<p class="hint">No San Francisco matches for “${esc(q)}”.</p>` : '') +
    (!q.trim()
      ? `<p class="hint">${
          pickingPlaceRole
            ? `Type an address or intersection in SF to save as ${pickingPlaceRole === 'home' ? 'Home' : 'Work'}.`
            : 'Or press and hold anywhere on the map.'
        }</p>`
      : '');
  box.querySelectorAll<HTMLButtonElement>('.list-item').forEach((b) =>
    b.addEventListener('click', () => {
      const it = items[Number(b.dataset.i)];
      if (it.kind === 'pick-role') {
        openSearch(it.role);
        return;
      }
      const role = pickingPlaceRole;
      pickingPlaceRole = null;
      searchQuery = '';
      if (role) {
        const isHome = role === 'home';
        const isWork = role === 'work';
        const label = isHome ? 'Home' : 'Work';
        const addr = it.title === 'Current location' ? `${it.lat.toFixed(4)}, ${it.lon.toFixed(4)}` : it.title;
        savedPlaces = upsertSavedPlace({ label, sublabel: addr, lon: it.lon, lat: it.lat, isHome, isWork });
        const saved = isHome ? homePlace() : workPlace();
        setDestination({ label, sublabel: addr, lon: it.lon, lat: it.lat, savedId: saved?.id }, true);
        toast(`Saved as ${label}`);
      } else {
        setDestination({ label: it.title, sublabel: it.sub || undefined, lon: it.lon, lat: it.lat }, true);
      }
    })
  );
}

function openSearch(role: 'home' | 'work' | null = null): void {
  pickingPlaceRole = role;
  searchQuery = '';
  view = 'search';
  size = 'full';
  render();
  // Focus inside the same tap so iOS raises the keyboard.
  sheetBody.querySelector<HTMLInputElement>('#q')?.focus();
}

/** Where the sheet settles on the home view: a slim bar while driving. */
const restSize = (): Size => (headingUp ? 'mini' : 'peek');

function goHome(): void {
  pickingPlaceRole = null;
  view = 'home';
  size = restSize();
  selectedId = null;
  mapCtrl.setSelected(null);
  (document.activeElement as HTMLElement | null)?.blur?.();
  render();
}

function setDestination(dest: Destination | null, fly: boolean): void {
  destination = dest;
  saveLastDestination(dest);
  mapCtrl.setDestination(dest, settings.maxWalkMin, walkMeters());
  if (!dest && (route || search)) {
    if (search) endSearch(null);
    route = null;
    loopOpen = false;
    mapCtrl.setRoute(null);
  }
  syncLoopButton();
  pushMap();
  view = 'home';
  size = restSize();
  selectedId = null;
  mapCtrl.setSelected(null);
  (document.activeElement as HTMLElement | null)?.blur?.();
  render();
  // While the camera rides with the car, a new destination never pulls the map away from the road.
  if (dest && fly && !following) {
    const m = walkMeters();
    const dLat = m / 110540;
    const dLon = m / (111320 * Math.cos((dest.lat * Math.PI) / 180));
    mapCtrl.fitCoords(
      [
        [dest.lon - dLon, dest.lat - dLat],
        [dest.lon + dLon, dest.lat + dLat],
      ],
      16.4
    );
  }
  if (dest && route && settings.experimentalEnabled) planLoop(false);
}

function setWalk(min: number): void {
  settings.maxWalkMin = min;
  saveSettings(settings);
  mapCtrl.setDestination(destination, settings.maxWalkMin, walkMeters());
  pushMap();
  if (route && destination && settings.experimentalEnabled) planLoop(false);
  render();
}

// ------------------------------------------------------------------ selection
function selectCurb(id: number, fly: boolean): void {
  if (demo?.pickingStart) return;
  selectedId = id;
  mapCtrl.setSelected(id);
  view = 'curb';
  size = 'fit';
  render();
  if (fly && midpoints[id]) {
    detach();
    mapCtrl.flyTo(midpoints[id][0], midpoints[id][1], 16.6);
  }
}

function closeCurb(): void {
  goHome();
}

function openCar(): void {
  if (!parked) return;
  view = 'car';
  size = 'fit';
  selectedId = null;
  mapCtrl.setSelected(null);
  render();
  detach();
  mapCtrl.flyTo(parked.lon, parked.lat, 16.4);
}

// ------------------------------------------------------------------ cruising loop (experimental)
let lastPlanMs = 0;

function planLoop(fit: boolean): void {
  if (!destination) return;
  const live = gpsLive();
  const start = live ? live : destination;
  pruneVisited();
  lastPlanAt = Date.now();
  replanDue = false;
  const t0 = performance.now();
  const r = router.planCruisingPath({
    startLon: start.lon,
    startLat: start.lat,
    dest: destination,
    evals,
    maxWalkMin: settings.maxWalkMin,
    minSpacesFilter: settings.minSpacesFilter,
    targetActive: targetMs() !== null,
    targetHours: targetHours() ?? undefined,
    budgetMinutes: settings.loopBudgetMin,
    driverHeading: live ? live.heading : null,
    // Skip the blocks the car already drove past: nobody pulled out of them in the last few minutes.
    recentlyVisitedBfMs: sessionVisitedBfMs,
    recheckCooldownSec: cooldownSec(),
  });
  lastPlanMs = performance.now() - t0;
  route = r;
  routeFromGps = !!live;
  loopProgress = 0;
  if (!r) loopOpen = false;
  mapCtrl.setRoute(r);
  if (r && live) trimRouteToCar(live.lon, live.lat);
  syncLoopButton();
  if (!fit) {
    renderLoopStrip();
    layoutSheet();
    return;
  }
  render(); // the sheet head grows by the loop row; fit the loop above its new height
  if (!r) toast('No loop found here. Try a longer walk.');
  else if (!following) mapCtrl.fitCoords(r.coordinates, 16.6);
}

function restoreSizeAfterLoop(): void {
  if (sizeBeforeLoop && size === 'mini' && !headingUp && view === 'home') size = sizeBeforeLoop;
  sizeBeforeLoop = null;
}

function clearLoop(): void {
  if (search) {
    endSearch('Search ended');
    return;
  }
  route = null;
  loopOpen = false;
  restoreSizeAfterLoop();
  mapCtrl.setRoute(null);
  render();
}

/** Re-plan from the car as it sits now, skipping the curbs it just drove past. */
function replanFromHere(): void {
  const live = gpsLive();
  const now = Date.now();
  let recent = 0;
  const cd = cooldownSec() * 1000;
  for (const at of sessionVisitedBfMs.values()) if (now - at < cd) recent++;
  planLoop(false);
  if (!route) toast('No loop found here. Try a longer walk.');
  else if (live) toast(recent ? `New loop from here, skipping ${recent} checked curbs` : 'New loop from here');
  else {
    toast('New loop from your destination');
    if (!following) mapCtrl.fitCoords(route.coordinates, 16.6);
  }
}

function syncLoopButton(): void {
  const avail = !!dataset && settings.experimentalEnabled && !!destination;
  btnLoop.classList.toggle('hidden', !avail);
  btnLoop.classList.toggle('on', !!route || !!search);
  btnLoop.setAttribute('aria-pressed', String(!!route || !!search));
  btnLoop.setAttribute('aria-label', search ? 'End parking search' : route ? 'Clear cruising loop' : 'Plan a cruising loop');
}

// ---- live parking search (MPC): plan → drive → record → re-plan from the car
const cooldownSec = () => (settings.recheckCooldownMin === 0 ? Infinity : settings.recheckCooldownMin * 60);
const COOLDOWNS: { min: UserSettings['recheckCooldownMin']; label: string }[] = [
  { min: 5, label: '5 min' },
  { min: 10, label: '10 min' },
  { min: 0, label: 'Never' },
];
let searchSavedAt = 0;

function persistSearch(): void {
  if (!search) return;
  searchSavedAt = Date.now();
  const compactTrail = trailPoints
    .slice(-600)
    .map((p) => [Math.round(p.lon * 1e6) / 1e6, Math.round(p.lat * 1e6) / 1e6, p.ts, p.rw, p.brk ? 1 : 0] as [number, number, number, number, 0 | 1]);
  saveSearchSession({ active: true, ...search, visited: [...sessionVisitedBfMs], trail: compactTrail });
}

/** Start: driving view, live GPS, screen on; from now on every curb passed is recorded and the loop re-plans. */
function startSearch(): void {
  if (!destination || !settings.experimentalEnabled) return;
  const now = Date.now();
  search = { startedAtMs: now, lastFixMs: now };
  sessionVisitedBfMs.clear();
  trailPoints = [];
  liveTrailTip = null;
  curbProgress.clear();
  currentSnappedCnn = null;
  persistSearch();
  pushSeen();
  pushTrail();
  loopOpen = false;
  sizeBeforeLoop = null;
  if (!headingUp) setDriving(true, true);
  else {
    following = true;
    detachedAt = 0;
    syncGpsUi();
    syncWakeLock();
  }
  planLoop(false);
  render();
  toast(route ? 'Search on. Curbs you pass are checked off.' : 'Search on. Waiting for a route.', 2600);
}

/** End the search and forget its curbs. `msg` null = silent (parked, destination cleared). */
function endSearch(msg: string | null): void {
  if (demo) stopDemoDrive(false);
  search = null;
  clearSearchSession();
  sessionVisitedBfMs.clear();
  trailPoints = [];
  liveTrailTip = null;
  curbProgress.clear();
  currentSnappedCnn = null;
  pushSeen();
  pushTrail();
  route = null;
  loopOpen = false;
  restoreSizeAfterLoop();
  mapCtrl.setRoute(null);
  syncLoopButton();
  syncWakeLock();
  if (msg !== null) {
    render();
    toast(msg);
  }
}

/** Reset: every curb counts as unchecked again; re-plan from where the car is now. */
function resetSearch(): void {
  if (!search) return;
  const n = sessionVisitedBfMs.size;
  sessionVisitedBfMs.clear();
  trailPoints = [];
  liveTrailTip = null;
  curbProgress.clear();
  search.lastFixMs = Date.now();
  persistSearch();
  pushSeen();
  pushTrail();
  planLoop(false);
  toast(n ? `Cleared ${n} checked curbs. Fresh loop from here.` : 'Fresh loop from here');
}

/** A search idle for 30 min (no fix, no tap) ends by itself: tomorrow's drive starts clean. */
function searchExpired(now = Date.now()): boolean {
  if (!search || now - search.lastFixMs <= SEARCH_EXPIRY_MS) return false;
  endSearch('Search ended after 30 min idle');
  return true;
}

function setCooldown(min: UserSettings['recheckCooldownMin']): void {
  if (settings.recheckCooldownMin === min) return;
  settings.recheckCooldownMin = min;
  saveSettings(settings);
  // Router only: the trail on the map follows Trail fade, not the recheck cooldown.
  if (route) planLoop(false);
}

const MANEUVER: Record<CruisingTurnStep['maneuver'], { icon: string; verb: string }> = {
  start: { icon: I.straight, verb: 'Start on' },
  straight: { icon: I.straight, verb: 'Continue on' },
  right: { icon: I.turnRight, verb: 'Right on' },
  left: { icon: I.turnLeft, verb: 'Left on' },
};
const cueText = (st: CruisingTurnStep) => `${MANEUVER[st.maneuver].verb} ${st.streetName}`;
const pct = (p: number) => `${Math.round(p * 100)}%`;
const clockTime = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
/** Phase of the loop a moment falls in: 0 first 5 min, 1 to 12 min, 2 after. Same split as the map. */
const phaseOf = (min: number) => (min < 5 ? 0 : min < 12 ? 1 : 2);

function distLabel(m: number): string {
  const ft = m * 3.28084;
  if (ft < 1000) return `${Math.max(50, Math.round(ft / 50) * 50)} ft`;
  return `${(m / 1609.34).toFixed(1)} mi`;
}

/** Nearest point on a polyline, searching segments [from, to). */
function nearestOnLine(pts: [number, number][], lon: number, lat: number, from = 0, to = pts.length - 1): { i: number; u: number; d: number } | null {
  const kx = 111320 * Math.cos(lat * RAD);
  let best: { i: number; u: number; d: number } | null = null;
  for (let i = Math.max(0, from); i < Math.min(to, pts.length - 1); i++) {
    const ax = (pts[i][0] - lon) * kx, ay = (pts[i][1] - lat) * 110540;
    const bx = (pts[i + 1][0] - lon) * kx, by = (pts[i + 1][1] - lat) * 110540;
    const vx = bx - ax, vy = by - ay;
    const L = vx * vx + vy * vy;
    const u = L > 0 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L)) : 0;
    const d = Math.hypot(ax + u * vx, ay + u * vy);
    if (!best || d < best.d) best = { i, u, d };
  }
  return best;
}

/**
 * Where the car is along the loop and the next maneuver ahead of it. Searches just ahead
 * of the last match first, so a later re-sweep of the same street never steals the match.
 */
function loopCue(): { next: number; distM: number } | null {
  const live = gpsLive();
  if (!route || !live) return null;
  const pts = route.coordinates;
  let at = nearestOnLine(pts, live.lon, live.lat, loopProgress, loopProgress + 80);
  if (!at || at.d > 40) at = nearestOnLine(pts, live.lon, live.lat);
  if (!at || at.d > 60) return null;
  loopProgress = at.i;
  const i = at.i;
  const next = route.steps.findIndex((st, j) => j > 0 && st.coordIdx > i);
  if (next < 0) return null;
  const kx = 111320 * Math.cos(live.lat * RAD);
  const seg = (a: [number, number], b: [number, number]) => Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * 110540);
  let d = seg(pts[i], pts[i + 1]) * (1 - at.u);
  for (let k = i + 1; k < route.steps[next].coordIdx; k++) d += seg(pts[k], pts[k + 1]);
  return { next, distM: d };
}

let turnsOpen = false;
let stripRowHtml = '';
/** Markup last written for the panel; null forces a full rewrite. */
let stripPanelHtml: string | null = null;

/**
 * The loop lives in the sheet head, so it stays on screen in the slim driving bar.
 * Collapsed: one row, the next turn while driving the loop, else its length.
 * Expanded (opt-in): budget, honest odds per phase (also the key to the map's line
 * weights), Replan from here, and the next few turns.
 */
function renderLoopStrip(): void {
  const show = !!route && settings.experimentalEnabled && !!destination && view === 'home';
  loopStrip.classList.toggle('hidden', !show);
  if (!show || !route) {
    if (loopStrip.innerHTML) loopStrip.innerHTML = stripRowHtml = '';
    stripPanelHtml = null;
    return;
  }
  const r = route;
  const mi = (r.totalDistanceM / 1609.34).toFixed(1);
  const cue = loopCue();

  const step = cue ? r.steps[cue.next] : null;
  const checked = sessionVisitedBfMs.size;
  // Searching: the next turn and how much is checked off. Planning: the loop and a Start.
  const tail = search
    ? `<span class="ls-loop"> · ${checked} checked</span>`
    : `<span class="ls-loop"> · ${r.estimatedDriveMin} min loop</span>`;
  const titleText = step ? esc(cueText(step)) : search ? 'Searching' : `${r.estimatedDriveMin} min loop`;
  const meta = step
    ? `<span class="ls-meta">${distLabel(cue!.distM)}${tail}</span>`
    : search
      ? `<span class="ls-meta">${checked} curb${checked === 1 ? '' : 's'} checked</span>`
      : `<span class="ls-meta">${mi} mi</span>`;
  const actions = search
    ? `<button class="ls-end" data-act="end" aria-label="End parking search">${I.stop}<span>End</span></button>`
    : `<button class="ls-start" data-act="start" aria-label="Start parking search"><span>Start</span></button>
       <button class="ls-clear" data-act="clear" aria-label="Clear cruising loop">${I.close}</button>`;
  const rowHtml = `
    <div class="ls-row${search ? ' live' : ''}">
      <button class="ls-main" data-act="toggle" aria-expanded="${loopOpen}" aria-controls="ls-panel">
        <span class="ls-glyph">${step ? MANEUVER[step.maneuver].icon : I.loop}</span>
        <span class="ls-title">${titleText}</span>
        ${meta}
        <span class="ls-chev">${I.chevron}</span>
      </button>
      ${actions}
    </div>`;

  let panelHtml = '';
  if (loopOpen) {
    const live = !!gpsLive();
    const phases = r.phases.map((p, i) => {
      const last = i === r.phases.length - 1;
      const end = last ? Math.max(p.startMin + 1, r.estimatedDriveMin) : p.endMin;
      return `<div class="ph-row ph-${Math.min(2, i)}">
          <i class="ph-swatch" aria-hidden="true"></i>
          <span class="ph-when">${p.startMin}–${end} min</span>
          <span class="ph-sp">${p.spacesPassed} spaces</span>
          <span class="ph-pct">${pct(p.cumFindProb)}</span>
        </div>`;
    });
    const from = cue ? cue.next : 0;
    const turns = r.steps.slice(from, from + 8).map(
      (st) => `<li class="ph-${phaseOf(st.startMin)}">
          <span class="lt-glyph">${MANEUVER[st.maneuver].icon}</span>
          <span class="lt-text">${esc(cueText(st))}</span>
          <span class="lt-blocks">${st.blocks} block${st.blocks === 1 ? '' : 's'}</span>
        </li>`
    );
    const cool = COOLDOWNS.map(
      (c) =>
        `<button data-act="cool" data-cool="${c.min}" class="${settings.recheckCooldownMin === c.min ? 'on' : ''}" role="radio" aria-checked="${settings.recheckCooldownMin === c.min}">${c.label}</button>`
    ).join('');
    const sessionRow = search
      ? `<div class="ls-session">
           <span class="ls-checked"><b>${checked}</b> curb${checked === 1 ? '' : 's'} checked<span class="ls-since"> since ${esc(clockTime(search.startedAtMs))}</span></span>
           <button class="ls-reset" data-act="reset" aria-label="Reset checked curbs"><span>Reset</span></button>
         </div>`
      : `<p class="ls-hint">Start records the curbs you pass and re-plans from your car as you drive.</p>`;
    panelHtml = `
      <div class="ls-panel" id="ls-panel">
        ${sessionRow}
        <div class="ls-cool">
          <span class="ls-cool-label">Recheck a curb after</span>
          <span class="segmented" role="radiogroup" aria-label="Recheck a curb after">${cool}</span>
        </div>
        <div class="ls-controls">
          <span class="ls-budget"><span class="segmented" role="radiogroup" aria-label="Loop length">${[10, 15, 20]
            .map((m) => `<button data-act="budget" data-min="${m}" class="${settings.loopBudgetMin === m ? 'on' : ''}" role="radio" aria-checked="${settings.loopBudgetMin === m}" aria-label="${m} minutes">${m}</button>`)
            .join('')}</span><span class="ls-unit">min</span></span>
          ${!demo && !gpsLive() ? `<button class="ls-demo" data-act="demo" aria-label="Simulate a drive on this loop">Demo</button>` : ''}
          <button class="ls-replan" data-act="replan">${I.replan}<span>${live ? 'Replan from here' : 'Replan'}</span></button>
        </div>
        <div class="ph-head"><span>Chance of a space, by then</span></div>
        <div class="ph-rows">${phases.join('')}</div>
        <p class="ls-sum">~${r.totalValidSpaces} spaces across ${r.uniqueCurbCount} curbs, ${mi} mi. An estimate from mapped spaces and typical turnover.</p>
        <details class="ls-turns" ${turnsOpen ? 'open' : ''}>
          <summary><span>${cue ? 'Next turns' : 'Turn by turn'}</span>${I.chevron}</summary>
          <ol>${turns.join('')}</ol>
        </details>
      </div>`;
  }

  // Patch only what changed: the strip refreshes on every GPS fix and must not eat a tap.
  if (panelHtml !== stripPanelHtml || !loopStrip.firstElementChild) loopStrip.innerHTML = rowHtml + panelHtml;
  else if (rowHtml !== stripRowHtml) loopStrip.querySelector('.ls-row')!.outerHTML = rowHtml;
  else return;
  stripRowHtml = rowHtml;
  stripPanelHtml = panelHtml;
  // The street name is the cue: if it would clip, the loop length gives way (it is in Details).
  const title = loopStrip.querySelector<HTMLElement>('.ls-title');
  if (title && title.scrollWidth > title.clientWidth + 1) loopStrip.querySelector('.ls-loop')?.remove();
}

function bindLoopStrip(): void {
  loopStrip.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (search) search.lastFixMs = Date.now();
    if (act === 'toggle') {
      loopOpen = !loopOpen;
      // Open, the details are the content: fold the search and list away under the bar.
      if (loopOpen && (size === 'peek' || size === 'half')) {
        sizeBeforeLoop = size;
        size = 'mini';
      } else if (!loopOpen) restoreSizeAfterLoop();
      renderLoopStrip();
      layoutSheet();
    } else if (act === 'clear') clearLoop();
    else if (act === 'start') startSearch();
    else if (act === 'demo') startDemoDrive();
    else if (act === 'end') endSearch('Search ended');
    else if (act === 'reset') resetSearch();
    else if (act === 'cool') setCooldown(Number(b.dataset.cool) as UserSettings['recheckCooldownMin']);
    else if (act === 'replan') replanFromHere();
    else if (act === 'budget') {
      const m = Number(b.dataset.min);
      if (m === settings.loopBudgetMin) return;
      settings.loopBudgetMin = m;
      saveSettings(settings);
      planLoop(false);
      if (route && !following) mapCtrl.fitCoords(route.coordinates, 16.6);
    }
  });
  loopStrip.addEventListener(
    'toggle',
    (e) => {
      if (!(e.target as Element).classList.contains('ls-turns')) return;
      turnsOpen = (e.target as HTMLDetailsElement).open;
      stripPanelHtml = null; // re-sync the cached markup with the open state next time
      layoutSheet();
    },
    true
  );
}

// ------------------------------------------------------------------ top rail
function renderTopRail(): void {
  if (simulatedStartMs !== null) {
    simPill.classList.remove('hidden');
    simPill.innerHTML = `<span>Arriving ${esc(exactDate(simulatedStartMs))}</span>${I.close}`;
  } else simPill.classList.add('hidden');
}

// ------------------------------------------------------------------ sheet layout & gestures
let safeBottom = 0;
let safeTop = 0;
function measureSafe(): void {
  const cs = getComputedStyle(safeProbe);
  safeTop = parseFloat(cs.paddingTop) || 0;
  safeBottom = parseFloat(cs.paddingBottom) || 0;
  mapCtrl.topInset = safeTop;
}

/** Height of the body's content, independent of the sheet's current height. */
function contentHeight(): number {
  const last = sheetBody.lastElementChild as HTMLElement | null;
  if (!last) return 0;
  const top = sheetBody.getBoundingClientRect().top - sheetBody.scrollTop;
  const pb = parseFloat(getComputedStyle(sheetBody).paddingBottom) || 0;
  return Math.ceil(last.getBoundingClientRect().bottom - top + pb);
}

function sheetHeightFor(s: Size): number {
  const vh = window.innerHeight;
  const maxH = vh - safeTop - 10;
  const head = sheetHead.offsetHeight;
  const pad = Math.max(safeBottom, 10) + 10;
  const natural = head + contentHeight();
  let h: number;
  if (s === 'mini') h = head + Math.max(safeBottom, 6);
  else if (s === 'full') h = maxH;
  else if (s === 'peek') {
    const peek = sheetBody.querySelector<HTMLElement>('[data-peek]');
    if (peek) {
      const top = sheetBody.getBoundingClientRect().top - sheetBody.scrollTop;
      h = head + (peek.getBoundingClientRect().bottom - top) + pad;
    } else h = natural;
  } else if (s === 'half') h = Math.min(natural, Math.round(vh * 0.62));
  else h = natural;
  return Math.round(Math.min(h, maxH));
}

function layoutSheet(): void {
  sheet.dataset.size = size;
  const h = sheetHeightFor(size);
  sheet.style.height = `${h}px`;
  document.documentElement.style.setProperty('--sheet-h', `${h}px`);
  const changed = mapCtrl.bottomInset !== h;
  mapCtrl.bottomInset = h;
  if (size === 'peek' || size === 'mini') sheetBody.scrollTop = 0;
  if (!changed) return;
  // The visible map just changed shape. Riding with the car: keep it at the same spot of the
  // new view (moving with the sheet). Otherwise re-base silently so nothing on screen shifts.
  if (following && gps) followCar(340);
  else mapCtrl.syncPadding();
}

function bindSheetGestures(): void {
  let startY = 0;
  let startH = 0;
  let dragging = false;
  let lastY = 0;
  let lastT = 0;
  let vel = 0;
  const begin = (y: number) => {
    if (view === 'search') return;
    dragging = true;
    startY = lastY = y;
    lastT = performance.now();
    startH = sheet.offsetHeight;
    sheet.classList.add('dragging');
  };
  const move = (y: number) => {
    if (!dragging) return;
    const now = performance.now();
    vel = (y - lastY) / Math.max(1, now - lastT);
    lastY = y;
    lastT = now;
    const h = Math.max(120, Math.min(window.innerHeight - safeTop - 10, startH - (y - startY)));
    sheet.style.height = `${h}px`;
  };
  const end = () => {
    if (!dragging) return;
    dragging = false;
    sheet.classList.remove('dragging');
    const dy = lastY - startY;
    if (Math.abs(dy) < 6) {
      // A tap on the handle steps up: driving bar, then the best curb, then the list.
      if (view === 'home') size = size === 'mini' ? 'peek' : size === 'peek' ? 'half' : 'peek';
      layoutSheet();
      return;
    }
    const up = vel < -0.3 || (vel <= 0.3 && dy < -40);
    const down = vel > 0.3 || (vel >= -0.3 && dy > 40);
    if (view === 'home') {
      // Snap one step per drag (two on a hard fling): mini ↔ peek ↔ half.
      const steps: Size[] = ['mini', 'peek', 'half'];
      const i = Math.max(0, steps.indexOf(size));
      const n = Math.abs(vel) > 1.4 ? 2 : 1;
      if (up) size = steps[Math.min(steps.length - 1, i + n)];
      else if (down) size = steps[Math.max(0, i - n)];
    } else if (down && (view === 'curb' || view === 'car')) {
      goHome();
      return;
    }
    render();
  };
  // The loop strip and demo dock share the head: their buttons and panels are controls, not a drag handle.
  const isControl = (t: EventTarget | null) =>
    !!(t as Element | null)?.closest?.('#loop-strip button, #loop-strip .ls-panel, #demo-pill');
  sheetHead.addEventListener('touchstart', (e) => !isControl(e.target) && begin(e.touches[0].clientY), { passive: true });
  sheetHead.addEventListener('touchmove', (e) => move(e.touches[0].clientY), { passive: true });
  sheetHead.addEventListener('touchend', end);
  sheetHead.addEventListener('mousedown', (e) => {
    if (isControl(e.target)) return;
    begin(e.clientY);
    const mm = (ev: MouseEvent) => move(ev.clientY);
    const mu = () => {
      end();
      window.removeEventListener('mousemove', mm);
      window.removeEventListener('mouseup', mu);
    };
    window.addEventListener('mousemove', mm);
    window.addEventListener('mouseup', mu);
  });
}

// ------------------------------------------------------------------ pickers
function openPicker(title: string, body: string, onMount: (root: HTMLElement) => void, cls = ''): void {
  picker.className = `picker open ${cls}`;
  picker.setAttribute('aria-hidden', 'false');
  picker.innerHTML = `
    <div class="grabber" aria-hidden="true"></div>
    <div class="picker-head"><h2 class="title">${esc(title)}</h2><button class="icon-btn" id="picker-close" aria-label="Close">${I.close}</button></div>
    <div class="picker-body">${body}</div>`;
  scrim.classList.remove('hidden');
  requestAnimationFrame(() => scrim.classList.add('show'));
  picker.querySelector('#picker-close')?.addEventListener('click', closePicker);
  onMount(picker);
}

function closePicker(): void {
  picker.classList.remove('open');
  picker.setAttribute('aria-hidden', 'true');
  scrim.classList.remove('show');
  setTimeout(() => scrim.classList.add('hidden'), 220);
}

function openPermits(): void {
  if (!dataset) return;
  const selected = new Set(settings.permits);
  const cells = dataset.meta.rpp_areas
    .map((z) => {
      const nh = zones.get(z)?.nhood ?? '';
      return `<button class="zone ${selected.has(z) ? 'on' : ''}" data-zone="${z}" aria-pressed="${selected.has(z)}"><span class="zone-letter">${z}</span><span class="zone-nh">${esc(nh)}</span></button>`;
    })
    .join('');
  openPicker(
    'Permit zones',
    `<p class="lede">Curbs in your zones ignore the time limit.</p>
     <div class="zones">${cells}</div>
     <div class="picker-actions">
       <button class="btn btn-soft" id="zones-clear">None</button>
       <button class="btn btn-ink" id="zones-done">Done</button>
     </div>`,
    (root) => {
      root.querySelectorAll<HTMLButtonElement>('.zone').forEach((b) =>
        b.addEventListener('click', () => {
          const z = b.dataset.zone!;
          if (selected.has(z)) selected.delete(z);
          else selected.add(z);
          b.classList.toggle('on', selected.has(z));
          b.setAttribute('aria-pressed', String(selected.has(z)));
        })
      );
      const apply = (next: string[]) => {
        const added = next.filter((z) => !settings.permits.includes(z));
        settings.permits = next;
        saveSettings(settings);
        closePicker();
        refresh();
        if (added.length && !destination && !gps) {
          const c = zones.get(added[0]);
          if (c) {
            mapCtrl.flyTo(c.lon, c.lat, 15.2);
            toast(`Zone ${added[0]}, ${c.nhood}`);
          }
        }
      };
      root.querySelector('#zones-clear')?.addEventListener('click', () => apply([]));
      root.querySelector('#zones-done')?.addEventListener('click', () => apply([...selected]));
    },
    'picker-tall'
  );
}

function openUntil(): void {
  const now = nowMs();
  const opts: { id: string; label: string }[] = [
    { id: 'none', label: 'Any length' },
    { id: 'tomorrow_9am', label: 'Tomorrow 9 AM' },
    { id: 'next_mon_9am', label: 'Monday 9 AM' },
    { id: 'plus_24h', label: '24 hours' },
    { id: 'plus_3d', label: '3 days' },
    { id: 'plus_7d', label: '1 week' },
    { id: 'custom', label: 'Pick a time' },
  ];
  const customVal = settings.customTargetIso || toLocalInputValue(now + 48 * 3_600_000);
  const rows = opts
    .map((o) => {
      const ms = o.id === 'custom' ? (settings.targetPreset === 'custom' ? targetMs() : null) : computeTargetPresetMs(o.id, now, null);
      const hint = ms ? inRelative(ms, now) : '';
      const on = settings.targetPreset === o.id;
      return `<button class="option ${on ? 'on' : ''}" data-preset="${o.id}" role="radio" aria-checked="${on}">
        <span class="option-label">${o.label}</span><span class="option-hint">${hint}</span><span class="option-check">${I.check}</span>
      </button>`;
    })
    .join('');
  openPicker(
    'Park until',
    `<div class="options" role="radiogroup">${rows}</div>
     <div class="custom ${settings.targetPreset === 'custom' ? '' : 'hidden'}" id="custom-box">
       <input class="field" id="custom-at" type="datetime-local" value="${customVal}" />
       <button class="btn btn-ink" id="custom-apply">Use this time</button>
     </div>
     <details class="more">
       <summary><span>Arriving later?</span>${I.chevron}</summary>
       <div class="custom">
         <input class="field" id="sim-at" type="datetime-local" value="${simulatedStartMs ? toLocalInputValue(simulatedStartMs) : toLocalInputValue(Date.now() + 2 * 3_600_000)}" />
         <button class="btn btn-soft" id="sim-apply">Preview</button>
       </div>
       ${simulatedStartMs ? `<button class="text-btn" id="sim-live">Back to now</button>` : ''}
     </details>`,
    (root) => {
      root.querySelectorAll<HTMLButtonElement>('.option').forEach((b) =>
        b.addEventListener('click', () => {
          const id = b.dataset.preset!;
          if (id === 'custom') {
            root.querySelectorAll('.option').forEach((x) => x.classList.toggle('on', x === b));
            root.querySelector('#custom-box')?.classList.remove('hidden');
            return;
          }
          settings.targetPreset = id;
          saveSettings(settings);
          closePicker();
          refresh();
        })
      );
      root.querySelector('#custom-apply')?.addEventListener('click', () => {
        const v = (root.querySelector('#custom-at') as HTMLInputElement).value;
        if (!v) return;
        settings.targetPreset = 'custom';
        settings.customTargetIso = v;
        saveSettings(settings);
        closePicker();
        refresh();
      });
      root.querySelector('#sim-apply')?.addEventListener('click', () => {
        const v = (root.querySelector('#sim-at') as HTMLInputElement).value;
        const ms = v ? computeTargetPresetMs('custom', Date.now(), v) : null;
        if (!ms) return;
        simulatedStartMs = ms;
        closePicker();
        refresh();
      });
      root.querySelector('#sim-live')?.addEventListener('click', () => {
        simulatedStartMs = null;
        closePicker();
        refresh();
      });
    }
  );
}

function openWalk(): void {
  const rows = [3, 5, 8, 10, 15]
    .map((m) => {
      const mi = (m * WALK_M_PER_MIN) / 1609.34;
      const on = settings.maxWalkMin === m;
      return `<button class="option ${on ? 'on' : ''}" data-walk="${m}" role="radio" aria-checked="${on}">
        <span class="option-label">${m} min</span><span class="option-hint">${mi < 0.1 ? `${Math.round(m * WALK_M_PER_MIN * 3.28)} ft` : `${mi.toFixed(1)} mi`}</span><span class="option-check">${I.check}</span>
      </button>`;
    })
    .join('');
  openPicker('Walk at most', `<div class="options" role="radiogroup">${rows}</div>`, (root) => {
    root.querySelectorAll<HTMLButtonElement>('[data-walk]').forEach((b) =>
      b.addEventListener('click', () => {
        closePicker();
        setWalk(Number(b.dataset.walk));
      })
    );
  });
}

function openSettings(): void {
  const themes: { id: UserSettings['theme']; label: string }[] = [
    { id: 'auto', label: 'Auto' },
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
  ];
  const home = homePlace();
  const work = workPlace();
  const extras = savedPlaces
    .filter((p) => !p.isHome && !p.isWork)
    .map(
      (p) => `<div class="list-item static">${I.starOn}<span class="li-main"><span class="li-title">${esc(p.label)}</span><span class="li-sub">${esc(p.sublabel || '')}</span></span><button class="icon-btn small" data-del="${p.id}" aria-label="Remove ${esc(p.label)}">${I.close}</button></div>`
    )
    .join('');
  const homeRow = home
    ? `<div class="list-item static">${I.home}<button class="li-main li-tap" data-set-role="home"><span class="li-title">Home</span><span class="li-sub">${esc(home.sublabel || home.label)}</span></button><button class="icon-btn small" data-del="${home.id}" aria-label="Remove Home">${I.close}</button></div>`
    : `<button class="list-item" data-set-role="home">${I.home}<span class="li-main"><span class="li-title">Home</span><span class="li-sub">Not set · tap to choose</span></span></button>`;
  const workRow = work
    ? `<div class="list-item static">${I.work}<button class="li-main li-tap" data-set-role="work"><span class="li-title">Work</span><span class="li-sub">${esc(work.sublabel || work.label)}</span></button><button class="icon-btn small" data-del="${work.id}" aria-label="Remove Work">${I.close}</button></div>`
    : `<button class="list-item" data-set-role="work">${I.work}<span class="li-main"><span class="li-title">Work</span><span class="li-sub">Not set · tap to choose</span></span></button>`;
  const places = `${homeRow}${workRow}${extras}`;
  const builtAt = dataset ? new Date(dataset.meta.scraped_at) : null;
  const byDays = settings.scaleMode === 'days';
  const scaleChips: { n: number; label: string; aria: string; on: boolean }[] = byDays
    ? SCALE_DAY_OPTIONS.map((n) => ({ n, label: `${n}d`, aria: `${n} days`, on: settings.scaleDays === n }))
    : SCALE_WEEKEND_OPTIONS.map((n) => ({ n, label: `${n}`, aria: `${n} weekend${n === 1 ? '' : 's'}`, on: settings.scaleWeekends === n }));
  let scaleCaption: string;
  if (byDays) scaleCaption = `Full green at ${settings.scaleDays}+ days`;
  else {
    const p = getSfDateParts(weekendEndMs(nowMs(), settings.scaleWeekends));
    const n = settings.scaleWeekends;
    scaleCaption = `Full green past ${n} weekend${n === 1 ? '' : 's'} · ${DOW[p.dow]} ${MONTHS[p.month - 1]} ${p.day}`;
  }
  openPicker(
    'Settings',
    `<div class="group">
       <button class="setting" id="s-permits"><span class="setting-label">Permit zones</span><span class="setting-value">${settings.permits.length ? esc(settings.permits.join(', ')) : 'None'}</span></button>
       <div class="setting"><span class="setting-label">Appearance</span>
         <span class="segmented" role="radiogroup">${themes.map((t) => `<button data-theme-opt="${t.id}" class="${settings.theme === t.id ? 'on' : ''}" role="radio" aria-checked="${settings.theme === t.id}">${t.label}</button>`).join('')}</span>
       </div>
       <div class="setting"><span class="setting-text"><span class="setting-label">Free parking only</span><span class="setting-sub">Running meters count as no parking</span></span>
         <button class="switch ${settings.avoidMeters ? 'on' : ''}" id="s-meters" role="switch" aria-checked="${settings.avoidMeters}" aria-label="Free parking only"></button>
       </div>
     </div>
     <h3 class="group-title">Color scale</h3>
     <div class="group">
       <div class="setting"><span class="setting-text"><span class="setting-label">Measure in</span><span class="setting-sub">Weekends suits a car used on weekends</span></span>
         <span class="segmented" role="radiogroup" aria-label="Measure in">${(['days', 'weekends'] as const)
           .map((m) => `<button data-scale-mode="${m}" class="${settings.scaleMode === m ? 'on' : ''}" role="radio" aria-checked="${settings.scaleMode === m}">${m === 'days' ? 'Days' : 'Weekends'}</button>`)
           .join('')}</span>
       </div>
       <div class="setting setting-scale">
         <span class="setting-text"><span class="setting-label">Full green</span><span class="setting-sub">${esc(scaleCaption)}</span></span>
         <span class="segmented" role="radiogroup" aria-label="Full green at">${scaleChips
           .map((c) => `<button data-scale-n="${c.n}" class="${c.on ? 'on' : ''}" role="radio" aria-checked="${c.on}" aria-label="${c.aria}">${c.label}</button>`)
           .join('')}</span>
       </div>
       <div class="scale-preview" aria-hidden="true">
         <i class="sp-unavail"></i><i class="sp-ramp" style="background:${rampCssGradient(theme())}"></i>
       </div>
     </div>
     <h3 class="group-title">Saved places</h3>
     <div class="group">${places || `<p class="hint pad">Search for a place, then save it from the search screen.</p>`}</div>
     <details class="more group-more" ${settings.experimentalEnabled ? 'open' : ''}>
       <summary><span>Experimental</span>${I.chevron}</summary>
       <div class="group">
         <div class="setting"><span class="setting-text"><span class="setting-label">Parking supply</span><span class="setting-sub">Thicker curbs hold more cars. Adds a cruising loop you can Start as a live search: it checks off curbs you pass and re-plans as you drive.</span></span>
           <button class="switch ${settings.experimentalEnabled ? 'on' : ''}" id="s-exp" role="switch" aria-checked="${settings.experimentalEnabled}" aria-label="Parking supply"></button>
         </div>
         ${
           settings.experimentalEnabled
             ? `<div class="setting"><span class="setting-label">Hide blocks under</span>
                 <span class="segmented">${[0, 4, 8, 14].map((n) => `<button data-minsp="${n}" class="${settings.minSpacesFilter === n ? 'on' : ''}">${n === 0 ? 'Off' : `${n}`}</button>`).join('')}</span>
               </div>
               <div class="setting"><span class="setting-text"><span class="setting-label">Demo drive</span><span class="setting-sub">Pick any starting street, steer turns or reverse, and control speed</span></span>
                 <button class="btn btn-soft" id="s-demo" style="height:34px;padding:0 14px;border-radius:999px;flex:none">${demo ? 'Stop demo' : 'Start demo'}</button>
               </div>
               <div class="setting"><span class="setting-text"><span class="setting-label">Trail fade</span><span class="setting-sub">${
                 settings.trailFadeMin === 0 ? 'Stays full strength until you reset' : `Holds steady, then fades out toward ${settings.trailFadeMin} min`
               }</span></span>
                 <span class="segmented" role="radiogroup" aria-label="Trail fade">${TRAIL_FADE_OPTIONS.map((n) => {
                   const on = settings.trailFadeMin === n;
                   return `<button data-trail-fade="${n}" class="${on ? 'on' : ''}" role="radio" aria-checked="${on}" aria-label="${n === 0 ? 'Off' : `${n} minutes`}">${n === 0 ? 'Off' : `${n}m`}</button>`;
                 }).join('')}</span>
               </div>`
             : ''
         }
       </div>
     </details>
     <p class="fine about">Rules from DataSF and SFMTA${builtAt ? `, updated ${builtAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : ''}. Map © OpenStreetMap, © CARTO. Always check the posted signs.</p>`,
    (root) => {
      root.querySelector('#s-permits')?.addEventListener('click', openPermits);
      root.querySelectorAll<HTMLButtonElement>('[data-theme-opt]').forEach((b) =>
        b.addEventListener('click', () => {
          settings.theme = b.dataset.themeOpt as UserSettings['theme'];
          saveSettings(settings);
          applyTheme();
          render();
          openSettings();
        })
      );
      // The scale only moves each curb's x: re-push the map and the legend, no re-evaluation needed.
      const applyScale = () => {
        saveSettings(settings);
        pushMap();
        render();
        openSettings();
      };
      root.querySelectorAll<HTMLButtonElement>('[data-scale-mode]').forEach((b) =>
        b.addEventListener('click', () => {
          const m = b.dataset.scaleMode as UserSettings['scaleMode'];
          if (m === settings.scaleMode) return;
          settings.scaleMode = m;
          applyScale();
        })
      );
      root.querySelectorAll<HTMLButtonElement>('[data-scale-n]').forEach((b) =>
        b.addEventListener('click', () => {
          const n = Number(b.dataset.scaleN);
          if (settings.scaleMode === 'days') {
            if (n === settings.scaleDays) return;
            settings.scaleDays = n;
          } else {
            if (n === settings.scaleWeekends) return;
            settings.scaleWeekends = n;
          }
          applyScale();
        })
      );
      root.querySelector('#s-meters')?.addEventListener('click', () => {
        settings.avoidMeters = !settings.avoidMeters;
        saveSettings(settings);
        refresh();
        openSettings();
      });
      root.querySelector('#s-exp')?.addEventListener('click', () => {
        settings.experimentalEnabled = !settings.experimentalEnabled;
        saveSettings(settings);
        refresh();
        openSettings();
      });
      root.querySelectorAll<HTMLButtonElement>('[data-minsp]').forEach((b) =>
        b.addEventListener('click', () => {
          settings.minSpacesFilter = Number(b.dataset.minsp);
          saveSettings(settings);
          refresh();
          openSettings();
        })
      );
      // Display only, applied on the spot: the trail re-paints at its new strength, and the
      // fade timer re-arms (or stops, for Off).
      root.querySelectorAll<HTMLButtonElement>('[data-trail-fade]').forEach((b) =>
        b.addEventListener('click', () => {
          const n = Number(b.dataset.trailFade) as UserSettings['trailFadeMin'];
          if (n !== settings.trailFadeMin) {
            settings.trailFadeMin = n;
            saveSettings(settings);
            pushSeen();
            pushTrail();
          }
          openSettings();
        })
      );
      root.querySelector('#s-demo')?.addEventListener('click', () => {
        closePicker();
        if (demo) stopDemoDrive(true);
        else startDemoDrive();
      });
      root.querySelectorAll<HTMLButtonElement>('[data-set-role]').forEach((b) =>
        b.addEventListener('click', () => {
          const role = b.dataset.setRole as 'home' | 'work';
          closePicker();
          openSearch(role);
        })
      );
      root.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b) =>
        b.addEventListener('click', () => {
          savedPlaces = removeSavedPlace(b.dataset.del!);
          render();
          openSettings();
        })
      );
    },
    'picker-tall'
  );
}

function openSavePlace(dest: Destination): void {
  openPicker(
    'Save place',
    `<input class="field" id="place-name" type="text" value="${esc(dest.label)}" aria-label="Name" />
     <div class="picker-actions save-roles">
       <button class="btn btn-soft" id="save-home">${I.home}<span>Home</span></button>
       <button class="btn btn-soft" id="save-work">${I.work}<span>Work</span></button>
       <button class="btn btn-ink" id="save-fav">${I.star}<span>Favorite</span></button>
     </div>`,
    (root) => {
      const input = root.querySelector<HTMLInputElement>('#place-name')!;
      const save = (role: 'home' | 'work' | 'fav') => {
        const isHome = role === 'home';
        const isWork = role === 'work';
        const label = isHome ? 'Home' : isWork ? 'Work' : input.value.trim() || dest.label;
        savedPlaces = upsertSavedPlace({ label, sublabel: dest.label, lon: dest.lon, lat: dest.lat, isHome, isWork });
        if (isHome || isWork) {
          const saved = isHome ? homePlace() : workPlace();
          setDestination({ label, sublabel: dest.label, lon: dest.lon, lat: dest.lat, savedId: saved?.id }, false);
        }
        closePicker();
        render();
        toast(isHome ? 'Saved as Home' : isWork ? 'Saved as Work' : `Saved ${label}`);
      };
      root.querySelector('#save-home')?.addEventListener('click', () => save('home'));
      root.querySelector('#save-work')?.addEventListener('click', () => save('work'));
      root.querySelector('#save-fav')?.addEventListener('click', () => save('fav'));
    }
  );
}

// ------------------------------------------------------------------ GPS & driving
/** A fresh GPS fix, if live GPS or Demo Drive is on. */
function gpsLive(): NonNullable<typeof gps> | null {
  if (demo && gps) return gps;
  return gps && gpsWatch !== null && Date.now() - gps.at < 60_000 ? gps : null;
}

function syncGpsUi(): void {
  const live = gpsWatch !== null || demo !== null;
  const recenter = live && !following && gps !== null;
  btnLocate.classList.toggle('on', following);
  btnLocate.classList.toggle('recenter', recenter);
  btnLocate.setAttribute('aria-pressed', String(following));
  btnLocate.setAttribute('aria-label', recenter ? 'Recenter on your car' : following ? 'Following your location' : 'Show my location');
  btnHeading.classList.toggle('hidden', !live);
  btnHeading.classList.toggle('on', headingUp);
  btnHeading.setAttribute('aria-pressed', String(headingUp));
  document.documentElement.classList.toggle('driving', headingUp);
}

/** Ride the camera with the car: centred (follow) or low with the road ahead up (driving). */
function followCar(duration: number, zoom?: number, linear = false): void {
  if (!gps) return;
  let bearing: number | undefined;
  if (headingUp && gps.heading !== null) {
    // A 2° wobble is not worth spinning the whole map for.
    const cur = mapCtrl.map.getBearing();
    bearing = Math.abs(angleDiff(cur, gps.heading)) < 3 ? cur : gps.heading;
  }
  mapCtrl.follow(gps.lon, gps.lat, {
    driving: headingUp,
    bearing,
    pitch: headingUp ? DRIVE_PITCH : undefined,
    zoom,
    duration,
    linear,
  });
}

/** Something else asked for the camera (a curb, the car); stop riding along until Recenter. */
function detach(): void {
  if (!following) return;
  following = false;
  detachedAt = Date.now();
  syncGpsUi();
  syncWakeLock();
}

function recenter(): void {
  following = true;
  detachedAt = 0;
  autoCollapsed = false;
  syncGpsUi();
  syncWakeLock();
  if (gps) followCar(650, Math.max(mapCtrl.map.getZoom(), headingUp ? DRIVE_ZOOM - 0.6 : FOLLOW_ZOOM - 0.6));
}

function locate(): void {
  if (demo) {
    if (following && gps) followCar(500, headingUp ? DRIVE_ZOOM : FOLLOW_ZOOM);
    else recenter();
    return;
  }
  if (!navigator.geolocation) {
    toast('Location is not available in this browser');
    return;
  }
  if (gpsWatch !== null) {
    // Already on: a tap either snaps back to the car, or, when already there, resets the zoom.
    if (following && gps) followCar(500, headingUp ? DRIVE_ZOOM : FOLLOW_ZOOM);
    else recenter();
    return;
  }
  following = true;
  autoCollapsed = false;
  syncGpsUi();
  toast('Finding you');
  gpsWatch = navigator.geolocation.watchPosition(onFix, onGpsError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  syncWakeLock();
}

function onGpsError(err: GeolocationPositionError): void {
  if (err.code === 1) {
    if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
    gpsWatch = null;
    following = false;
    headingUp = false;
    syncGpsUi();
    syncWakeLock();
    toast('Location permission is off');
    return;
  }
  // A tunnel or an urban canyon: keep listening and keep the view; it locks back on by itself.
  if (!gps) toast('Still looking for GPS', 2600);
}

function onFix(pos: GeolocationPosition): void {
  // A fix after 30 quiet minutes (phone in a pocket overnight) ends yesterday's search first.
  searchExpired();
  const c = pos.coords;
  const lon = c.longitude;
  const lat = c.latitude;
  const accuracy = c.accuracy || 15;
  const t = pos.timestamp || Date.now();

  // Speed and course come from real displacement: wait until the car has moved more than
  // the GPS can wander, so a parked phone never "drives" in circles.
  let derivedCourse: number | null = null;
  if (!gpsAnchor) gpsAnchor = { lon, lat, t };
  else {
    const d = haversineMeters(gpsAnchor.lon, gpsAnchor.lat, lon, lat);
    const dt = Math.max(0.001, (t - gpsAnchor.t) / 1000);
    const minMove = Math.max(8, Math.min(25, accuracy * 0.6));
    if (d >= minMove) {
      derivedSpeed = d / Math.max(dt, 0.5);
      derivedCourse = bearingDeg(gpsAnchor.lon, gpsAnchor.lat, lon, lat);
      gpsAnchor = { lon, lat, t };
    } else if (dt >= 4) {
      derivedSpeed = d / dt;
      if (dt > 15) gpsAnchor = { lon, lat, t };
    }
  }
  const nativeSpeed = c.speed !== null && Number.isFinite(c.speed) && c.speed >= 0 ? c.speed : null;
  const speed = nativeSpeed ?? derivedSpeed;
  const moving = speed > MOVING_MS;

  // Heading: the GPS course over ground while rolling, smoothed; frozen while stopped,
  // where the reported heading is noise and the map must not spin at a red light.
  let heading = gps?.heading ?? null;
  if (moving) {
    const nativeCourse = c.heading !== null && Number.isFinite(c.heading) && nativeSpeed !== null && nativeSpeed > MOVING_MS ? c.heading : null;
    const course = nativeCourse ?? derivedCourse;
    if (course !== null) {
      if (heading === null) heading = course;
      else {
        const d = angleDiff(heading, course);
        heading = (heading + d * (Math.abs(d) > 50 ? 0.75 : 0.5) + 360) % 360; // catch up fast in a turn
      }
    }
  }

  const first = gps === null;
  const gap = lastFixT ? Math.min(1200, Math.max(250, t - lastFixT)) : 0;
  lastFixT = t;
  gps = { lon, lat, heading, accuracy, speed, moving, at: Date.now() };
  mapCtrl.setGps(lon, lat, heading, accuracy, { nav: headingUp || moving, animMs: first ? 0 : gap });

  const inSf = lon > -122.55 && lon < -122.33 && lat > 37.68 && lat < 37.84;
  if (!inSf) {
    if (following) {
      following = false;
      syncGpsUi();
      syncWakeLock();
      toast('You are outside San Francisco', 2800);
    }
    return;
  }
  if (first) syncGpsUi();

  // Immediately grow the continuous visual trail directly behind the moving arrow
  // (decoupled from the algorithm's block-level visited check in recordPassed).
  if (search || demo || moving) appendTrailFix(lon, lat, Date.now());

  // Immediately consume the planned optimal path as the arrow drives over it (no trailing white line behind the car).
  trimRouteToCar(lon, lat);

  const newCurb = moving && heading !== null ? recordPassed(lon, lat, heading) : false;
  if (search) {
    search.lastFixMs = Date.now();
    if (newCurb || Date.now() - searchSavedAt > 10_000) persistSearch();
  }

  if (following) {
    if (first) followCar(700, Math.max(mapCtrl.map.getZoom(), headingUp ? DRIVE_ZOOM : FOLLOW_ZOOM));
    else followCar(gap, undefined, true);
  } else if (detachedAt) syncWakeLock(); // lets the lock go a few minutes after you stop riding along

  // Rolling at city speed on the home sheet: fold it to the slim bar once, so the road wins.
  if (following && moving && speed > 4 && view === 'home' && size === 'peek' && !autoCollapsed) {
    autoCollapsed = true;
    size = 'mini';
    layoutSheet();
  }

  maybeReplan(newCurb);
  if (route && view === 'home') renderLoopStrip(); // the next turn moves with the car

  if (first && view === 'home') render();
  else if (following && view === 'home' && !destination && size !== 'mini' && Date.now() - lastListAt > 8000) {
    lastListAt = Date.now();
    render(); // "Best near you" moves with you
  }
}

// ---- curbs the car drove past
const GRID = 0.0005; // ~55 m × 44 m cells, wider than the pass radius, so a 3×3 look-up is enough
let bfGrid = new Map<number, number[]>();
const cellKey = (ix: number, iy: number) => ix * 8192 + iy;
const cellX = (lon: number) => Math.floor((lon + 122.6) / GRID);
const cellY = (lat: number) => Math.floor((lat - 37.6) / GRID);

function buildBfGrid(): void {
  bfGrid = new Map();
  dataset!.blockfaces.forEach((bf, i) => {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let j = 0; j < bf.c.length; j += 2) {
      a = Math.min(a, bf.c[j]);
      c = Math.max(c, bf.c[j]);
      b = Math.min(b, bf.c[j + 1]);
      d = Math.max(d, bf.c[j + 1]);
    }
    for (let ix = cellX(a); ix <= cellX(c); ix++)
      for (let iy = cellY(b); iy <= cellY(d); iy++) {
        const k = cellKey(ix, iy);
        const list = bfGrid.get(k);
        if (list) list.push(i);
        else bfGrid.set(k, [i]);
      }
  });
}

/**
 * Project a car fix onto a blockface polyline, returning perpendicular distance (m),
 * normalized longitudinal progress t in [0, 1] along the blockface, local tangent bearing (deg),
 * and signed lateral side relative to the car's heading (+1 = right/passenger side, -1 = left/driver side).
 */
function projectOntoBlockface(
  bf: RawBlockface,
  lon: number,
  lat: number,
  heading: number,
  kx: number,
  ky: number
): { dist: number; t: number; bearing: number; sideOfCar: number } {
  const p = bf.c;
  const totalLen = Math.max(1, bf.len);
  let best = Infinity;
  let bestT = 0;
  let bestBearing = 0;
  let bestCx = 0;
  let bestCy = 0;
  let cumLen = 0;
  for (let j = 0; j + 3 < p.length; j += 2) {
    const ax = (p[j] - lon) * kx, ay = (p[j + 1] - lat) * ky;
    const bx = (p[j + 2] - lon) * kx, by = (p[j + 3] - lat) * ky;
    const vx = bx - ax, vy = by - ay;
    const L2 = vx * vx + vy * vy;
    const segL = Math.sqrt(L2);
    const u = L2 > 0 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L2)) : 0;
    const cx = ax + u * vx, cy = ay + u * vy;
    const d = Math.hypot(cx, cy);
    if (d < best) {
      best = d;
      bestT = Math.max(0, Math.min(1, (cumLen + u * segL) / totalLen));
      bestBearing = (Math.atan2(vx, vy) / RAD + 360) % 360;
      bestCx = cx;
      bestCy = cy;
    }
    cumLen += segL;
  }
  // Car forward unit vector (fx, fy) in East-North meters; right-hand normal is (fy, -fx)
  const hr = heading * RAD;
  const fx = Math.sin(hr), fy = Math.cos(hr);
  const rightDot = bestCx * fy - bestCy * fx;
  return { dist: best, t: bestT, bearing: bestBearing, sideOfCar: rightDot >= 0 ? 1 : -1 };
}

/**
 * Robust single-road map-matched curb-visit tracker:
 *  1. Snaps the car to ONLY the single closest aligned road segment (CNN) within 16 m & 32 deg,
 *     respecting one-way street direction — never bleeding onto parallel alleys or cross-streets.
 *  2. Directional side awareness (matches CruisingRouter):
 *       - Two-way street (ow === 0): only checks off the passenger-side (right-hand) curb.
 *       - One-way street (ow === 1 | 2): checks off both left & right curbs.
 *  3. Longitudinal progress gate: requires driving >= min(28 m, 35% of block length) along the curb
 *     OR passing its interior [0.30, 0.70] within 14 m & 28 deg — so stopping at an intersection or
 *     turning off-route at a corner never falsely crosses off a skipped block!
 */
function recordPassed(lon: number, lat: number, heading: number): boolean {
  if (!dataset) return false;
  const now = Date.now();
  const kx = 111320 * Math.cos(lat * RAD);
  const ky = 110540;
  const cx = cellX(lon);
  const cy = cellY(lat);
  const tested = new Set<number>();

  interface Cand {
    bf: RawBlockface;
    dist: number;
    t: number;
    offAxis: number;
    sideOfCar: number;
  }
  const byCnn = new Map<string, Cand[]>();

  for (let ix = cx - 1; ix <= cx + 1; ix++)
    for (let iy = cy - 1; iy <= cy + 1; iy++) {
      for (const i of bfGrid.get(cellKey(ix, iy)) ?? []) {
        if (tested.has(i)) continue;
        tested.add(i);
        const bf = dataset.blockfaces[i];
        const proj = projectOntoBlockface(bf, lon, lat, heading, kx, ky);
        if (proj.dist > SNAP_ROAD_M) continue;
        // One-way direction check: ow===1 drives along polyline (fn->tn), ow===2 drives reverse (tn->fn)
        const dirOff = Math.abs(angleDiff(heading, proj.bearing));
        const revOff = Math.abs(angleDiff(heading, (proj.bearing + 180) % 360));
        if (bf.ow === 1 && dirOff > 45) continue;
        if (bf.ow === 2 && revOff > 45) continue;
        const offAxis = Math.min(dirOff, revOff);
        if (offAxis > 32) continue;

        let arr = byCnn.get(bf.cnn);
        if (!arr) byCnn.set(bf.cnn, (arr = []));
        arr.push({ bf, dist: proj.dist, t: proj.t, offAxis, sideOfCar: proj.sideOfCar });
      }
    }

  if (byCnn.size === 0) return false;

  // Pick the SINGLE best road segment (CNN) the car is actually driving on
  let bestCnn: string | null = null;
  let bestScore = Infinity;
  for (const [cnn, cands] of byCnn.entries()) {
    const minDist = Math.min(...cands.map((c) => c.dist));
    const minOff = Math.min(...cands.map((c) => c.offAxis));
    // Prefer interior matches over corner tips (t near 0 or 1) to eliminate cross-street corner steals
    const interiorBonus = cands.some((c) => c.t >= 0.12 && c.t <= 0.88) ? 0 : 8;
    const score = minDist + minOff * 0.25 + interiorBonus;
    if (score < bestScore) {
      bestScore = score;
      bestCnn = cnn;
    }
  }
  if (!bestCnn) return false;
  currentSnappedCnn = bestCnn;

  const matched = byCnn.get(bestCnn)!;
  let added = false;
  for (const c of matched) {
    // Driving down a street lets you scan BOTH sides with your eyes, so check off both L & R curbs.
    let prog = curbProgress.get(c.bf.id);
    // Reset stale progress if car left and returned > 90s later
    if (!prog || now - prog.lastAt > 90_000) {
      prog = { minT: c.t, maxT: c.t, lastAt: now };
      curbProgress.set(c.bf.id, prog);
    } else {
      if (c.t < prog.minT) prog.minT = c.t;
      if (c.t > prog.maxT) prog.maxT = c.t;
      prog.lastAt = now;
    }

    const coveredM = (prog.maxT - prog.minT) * Math.max(10, c.bf.len);
    const minRequiredM = Math.min(28, Math.max(10, c.bf.len * 0.35));
    const inInterior = c.t >= 0.30 && c.t <= 0.70 && c.dist <= 14 && c.offAxis <= 28;
    if (coveredM < minRequiredM && !inInterior) continue;

    if (!sessionVisitedBfMs.has(c.bf.id)) added = true;
    sessionVisitedBfMs.set(c.bf.id, now);
  }
  // If one side of this CNN crossed the progress threshold, ensure the opposite curb of the same block
  // is also marked visited (even if the car rode slightly closer to one curb).
  if (matched.some((c) => sessionVisitedBfMs.has(c.bf.id))) {
    for (const bf of dataset.blockfaces) {
      if (bf.cnn === bestCnn && !sessionVisitedBfMs.has(bf.id)) {
        sessionVisitedBfMs.set(bf.id, now);
        added = true;
      }
    }
  }
  if (added) pushSeen();
  return added;
}

function pruneVisited(): void {
  if (search) return; // a search keeps every curb it checked until Reset or End
  const now = Date.now();
  let dropped = false;
  for (const [id, at] of sessionVisitedBfMs) {
    if (now - at > VISITED_KEEP_MS) {
      sessionVisitedBfMs.delete(id);
      dropped = true;
    }
  }
  if (dropped) pushSeen();
}

/** The trail's fade window (Settings → Trail fade); Infinity = Off, full strength until Reset / End. */
const trailFadeMs = () => (settings.trailFadeMin === 0 ? Infinity : settings.trailFadeMin * 60_000);

let seenTimer = 0;
let trailTimer = 0;

/**
 * Append a real-time breadcrumb sample right behind the car arrow. Snaps cleanly to the road
 * centerline when on a street so the shiny ribbon fills the asphalt lane smoothly, and breaks
 * the stroke on >80 m teleports (e.g. placing the demo car elsewhere).
 */
function appendTrailFix(lon: number, lat: number, now: number): void {
  let px = lon;
  let py = lat;
  let rw = 9.5;
  const snap = router.snapToEdge(lon, lat);
  if (snap && haversineMeters(lon, lat, snap.lon, snap.lat) <= 18) {
    px = snap.lon;
    py = snap.lat;
    rw = mapCtrl.getRoadWidthM(snap.edge.cnn);
  }

  if (trailPoints.length === 0) {
    trailPoints.push({ lon: px, lat: py, ts: now, rw });
    liveTrailTip = null;
    pushTrail();
    return;
  }

  const last = trailPoints[trailPoints.length - 1];
  const d = haversineMeters(last.lon, last.lat, px, py);
  if (d > 80) {
    trailPoints.push({ lon: px, lat: py, ts: now, rw, brk: true });
    liveTrailTip = null;
    pushTrail();
    return;
  }
  if (d >= 2.5) {
    trailPoints.push({ lon: px, lat: py, ts: now, rw });
    if (trailPoints.length > TRAIL_MAX_POINTS) trailPoints.splice(0, trailPoints.length - TRAIL_MAX_POINTS);
    liveTrailTip = null;
    pushTrail();
  } else if (d >= 0.4) {
    liveTrailTip = { lon: px, lat: py, ts: now, rw };
    pushTrail();
  }
}

/**
 * Push the continuous driven trail to the map with per-segment late-fade (`trailOpacityFactor`).
 * Sleeps through the 45% hold window, ticks every 15s while any tail segment is fading, and
 * stops when the trail is empty or fade is Off.
 */
function pushTrail(): void {
  const now = Date.now();
  const fadeMs = trailFadeMs();
  if (Number.isFinite(fadeMs) && trailPoints.length > 0) {
    // Prune fully expired leading segments (keep 1 predecessor if the next point is still alive)
    let firstAlive = 0;
    while (firstAlive < trailPoints.length && trailOpacityFactor(now - trailPoints[firstAlive].ts, fadeMs) <= 0) {
      firstAlive++;
    }
    if (firstAlive > 1) trailPoints.splice(0, firstAlive - 1);
    else if (firstAlive === trailPoints.length) trailPoints = [];
  }

  const pts = liveTrailTip ? [...trailPoints, liveTrailTip] : trailPoints;
  mapCtrl.setTrail(pts, fadeMs, now);
  syncCheckedKey();

  clearTimeout(trailTimer);
  let wakeAt = Infinity;
  if (Number.isFinite(fadeMs)) {
    for (let i = 1; i < pts.length; i++) {
      const at = pts[i].ts;
      if (trailOpacityFactor(now - at, fadeMs) <= 0) continue;
      const holdEnd = at + TRAIL_HOLD * fadeMs;
      wakeAt = Math.min(wakeAt, now < holdEnd ? holdEnd : now + TRAIL_TICK_MS, at + fadeMs);
    }
  }
  trailTimer = Number.isFinite(wakeAt) ? window.setTimeout(pushTrail, Math.max(200, wakeAt - now + 50)) : 0;
}

function trimRouteToCar(lon: number, lat: number): void {
  if (!route || route.coordinates.length < 2) return;
  let at = nearestOnLine(route.coordinates, lon, lat, loopProgress, loopProgress + 80);
  if ((!at || at.d > 35) && loopProgress === 0) at = nearestOnLine(route.coordinates, lon, lat);
  if (at && at.d <= 35 && at.i >= loopProgress) {
    loopProgress = at.i;
    mapCtrl.setRouteTrim(at.i, at.u);
  }
}

/**
 * Push algorithm-visited curbs (used to hide redundant duration labels on checked blocks).
 * The visual trail itself is driven continuously by `pushTrail()`.
 */
function pushSeen(): void {
  const now = Date.now();
  const fadeMs = trailFadeMs();
  const trail = new Map<number, number>();
  let wakeAt = Infinity;
  for (const [id, at] of sessionVisitedBfMs) {
    const f = trailOpacityFactor(now - at, fadeMs);
    if (f <= 0) continue;
    trail.set(id, f);
    if (Number.isFinite(fadeMs)) {
      const holdEnd = at + TRAIL_HOLD * fadeMs;
      wakeAt = Math.min(wakeAt, now < holdEnd ? holdEnd : now + TRAIL_TICK_MS, at + fadeMs);
    }
  }
  mapCtrl.setSeen(trail);
  syncCheckedKey();
  clearTimeout(seenTimer);
  seenTimer = Number.isFinite(wakeAt) ? window.setTimeout(pushSeen, Math.max(200, wakeAt - now + 50)) : 0;
}

/**
 * Receding-horizon re-planning from the car. In a search:
 *  - Off-route onto a street CNN not on the planned path (or > 28 m off): re-plans promptly (~1.5 s).
 *  - On-route: re-plans when a new curb is checked off (throttled to 4 s) and every 15 s while rolling.
 */
function maybeReplan(newCurb = false): void {
  if (!settings.experimentalEnabled || !destination || !gps) return;
  const since = Date.now() - lastPlanAt;
  if (search) {
    if (newCurb) replanDue = true;
    if (!route || !routeFromGps) {
      if (since > 1500) planLoop(false);
      return;
    }
    const offRoad =
      (currentSnappedCnn !== null && !route.cnns.includes(currentSnappedCnn)) ||
      distanceToRoute(gps.lon, gps.lat) > 28;
    if (offRoad && since > 1500) {
      planLoop(false);
      return;
    }
    if (since < 4000) return;
    if (replanDue || (gps.moving && since > 15_000)) planLoop(false);
    return;
  }
  if (!route || !gps.moving) return;
  if (since < 8000) return;
  if (since > 30_000 || distanceToRoute(gps.lon, gps.lat) > 45) planLoop(false);
}

// ---- Interactive Demo Driver (choose start, steer next turn / reverse, speed up & down)
function renderDemoPill(): void {
  syncCheckedKey();
  if (!demo) {
    demoPill.classList.add('hidden');
    demoPill.innerHTML = '';
    layoutSheet();
    return;
  }
  demoPill.classList.remove('hidden');
  if (demo.pickingStart) {
    demoPill.innerHTML = `
      <div class="demo-row">
        <span class="demo-tag">Tap any street to start</span>
        <span style="display:inline-flex;gap:6px">
          <button class="demo-btn on" data-demo="here">Here</button>
          <button class="demo-btn icon" data-demo="stop" aria-label="Cancel demo">${I.close}</button>
        </span>
      </div>`;
    layoutSheet();
    return;
  }
  const mph = DEMO_SPEEDS_MPH[demo.speedIdx];
  const spdText = mph === 0 ? 'Stop' : demo.reversing ? `-${mph} mph` : `${mph} mph`;
  const nt = demo.nextTurn;
  demoPill.innerHTML = `
    <div class="demo-turns" role="group" aria-label="Next turn">
      <button class="demo-turn${nt === 'left' ? ' on' : ''}" data-demo="turn" data-turn="left" aria-pressed="${nt === 'left'}" aria-label="Next turn left">${I.turnLeft.replace(/width="22" height="22"/, 'width="16" height="16"')}<span>Left</span></button>
      <button class="demo-turn${nt === 'straight' ? ' on' : ''}" data-demo="turn" data-turn="straight" aria-pressed="${nt === 'straight'}" aria-label="Next turn straight">${I.straight.replace(/width="22" height="22"/, 'width="16" height="16"')}<span>Str</span></button>
      <button class="demo-turn${nt === 'right' ? ' on' : ''}" data-demo="turn" data-turn="right" aria-pressed="${nt === 'right'}" aria-label="Next turn right">${I.turnRight.replace(/width="22" height="22"/, 'width="16" height="16"')}<span>Right</span></button>
      <button class="demo-turn${demo.reversing || nt === 'uturn' ? ' on' : ''}" data-demo="back" aria-label="Turn around or go backward">${I.uturn}<span>Back</span></button>
    </div>
    <div class="demo-row">
      <button class="demo-btn" data-demo="place" aria-label="Tap map to move car">Place</button>
      <div class="demo-speed" role="group" aria-label="Vehicle speed">
        <button class="demo-btn spd" data-demo="slower" aria-label="Slower" ${demo.speedIdx === 0 ? 'disabled' : ''}>−</button>
        <span class="demo-mph">${spdText}</span>
        <button class="demo-btn spd" data-demo="faster" aria-label="Faster" ${demo.speedIdx >= DEMO_SPEEDS_MPH.length - 1 ? 'disabled' : ''}>+</button>
      </div>
      <button class="demo-btn icon" data-demo="stop" aria-label="Exit demo drive">${I.close}</button>
    </div>`;
  layoutSheet();
}

function advanceAlongEdge(
  pts: [number, number][],
  idx: number,
  u: number,
  stepM: number
): { lon: number; lat: number; heading: number; idx: number; u: number; finished: boolean } {
  let i = Math.min(idx, Math.max(0, pts.length - 2));
  let curU = u;
  let rem = stepM;
  while (i < pts.length - 1) {
    const a = pts[i], b = pts[i + 1];
    const segL = Math.max(0.5, haversineMeters(a[0], a[1], b[0], b[1]));
    const leftInSeg = segL * (1 - curU);
    if (rem <= leftInSeg) {
      curU += rem / segL;
      const lon = a[0] + (b[0] - a[0]) * curU;
      const lat = a[1] + (b[1] - a[1]) * curU;
      const heading = bearingDeg(a[0], a[1], b[0], b[1]);
      return { lon, lat, heading, idx: i, u: curU, finished: false };
    }
    rem -= leftInSeg;
    i++;
    curU = 0;
  }
  const last = pts[pts.length - 1];
  const prev = pts[Math.max(0, pts.length - 2)];
  return {
    lon: last[0],
    lat: last[1],
    heading: bearingDeg(prev[0], prev[1], last[0], last[1]),
    idx: Math.max(0, pts.length - 2),
    u: 1,
    finished: true,
  };
}

function retreatAlongEdge(
  pts: [number, number][],
  idx: number,
  u: number,
  stepM: number
): { lon: number; lat: number; heading: number; idx: number; u: number; reachedStart: boolean } {
  let i = Math.min(idx, Math.max(0, pts.length - 2));
  let curU = u;
  let rem = stepM;
  while (i >= 0) {
    const a = pts[i], b = pts[i + 1];
    const segL = Math.max(0.5, haversineMeters(a[0], a[1], b[0], b[1]));
    const behindInSeg = segL * curU;
    if (rem <= behindInSeg) {
      curU -= rem / segL;
      const lon = a[0] + (b[0] - a[0]) * curU;
      const lat = a[1] + (b[1] - a[1]) * curU;
      const heading = bearingDeg(b[0], b[1], a[0], a[1]);
      return { lon, lat, heading, idx: i, u: curU, reachedStart: false };
    }
    rem -= behindInSeg;
    if (i === 0) break;
    i--;
    curU = 1;
  }
  const p0 = pts[0], p1 = pts[Math.min(1, pts.length - 1)];
  return { lon: p0[0], lat: p0[1], heading: bearingDeg(p1[0], p1[1], p0[0], p0[1]), idx: 0, u: 0, reachedStart: true };
}

function feedDemoFix(lon: number, lat: number, heading: number, speedMs: number): void {
  if (!demo) return;
  demo.simEpoch += 350;
  const fakePos = {
    coords: {
      longitude: lon,
      latitude: lat,
      accuracy: 6,
      altitude: null,
      altitudeAccuracy: null,
      heading,
      speed: speedMs,
      toJSON: () => ({}),
    },
    timestamp: demo.simEpoch,
    toJSON: () => ({}),
  } as unknown as GeolocationPosition;
  onFix(fakePos);
}

function placeDemoCarAt(lon: number, lat: number, resetChecked = false): void {
  if (!demo) return;
  const snap = router.snapToEdge(lon, lat);
  if (!snap) {
    toast('Tap closer to a San Francisco street');
    return;
  }
  demo.pickingStart = false;
  demo.edge = snap.edge;
  demo.segIdx = snap.segIdx;
  demo.u = snap.u;
  demo.lon = snap.lon;
  demo.lat = snap.lat;
  demo.heading = snap.heading;
  demo.nextTurn = 'auto';
  demo.reversing = false;
  if (demo.speedIdx === 0) demo.speedIdx = 3; // 15 mph

  if (resetChecked || !search) {
    const now = Date.now();
    search = { startedAtMs: now, lastFixMs: now };
    sessionVisitedBfMs.clear();
    trailPoints = [];
    liveTrailTip = null;
    curbProgress.clear();
    currentSnappedCnn = null;
    persistSearch();
    pushSeen();
    pushTrail();
  } else if (trailPoints.length > 0) {
    // Clean stroke break when manually teleporting the demo car to another street
    trailPoints.push({ lon: snap.lon, lat: snap.lat, ts: Date.now(), rw: mapCtrl.getRoadWidthM(snap.edge.cnn), brk: true });
    liveTrailTip = null;
  }
  gps = null;
  gpsAnchor = null;
  lastFixT = 0;
  headingUp = true;
  following = true;
  detachedAt = 0;
  loopOpen = false;
  sizeBeforeLoop = null;
  if (view === 'home') size = 'mini';

  syncGpsUi();
  renderDemoPill();
  feedDemoFix(snap.lon, snap.lat, snap.heading, 0);
  planLoop(false);
  render();
  if (!demo.timer) demo.timer = window.setInterval(stepDemoDrive, 250);
  toast(`Driving from ${snap.edge.streetName}. Use ← ↑ → ↺ to steer.`, 2800);
}

function reverseDemoCar(): void {
  if (!demo || !demo.edge) return;
  const cur = demo.edge;
  const rev = router.getReverseEdge(cur.edgeIdx);
  if (rev) {
    // Two-way street: immediately flip to the opposite-direction edge at the exact mirrored spot!
    const segCount = cur.coords.length - 1;
    const newSeg = Math.max(0, Math.min(segCount - 1, segCount - 1 - demo.segIdx));
    const newU = Math.max(0, Math.min(1, 1 - demo.u));
    const a = rev.coords[newSeg], b = rev.coords[newSeg + 1];
    demo.edge = rev;
    demo.segIdx = newSeg;
    demo.u = newU;
    demo.lon = a[0] + (b[0] - a[0]) * newU;
    demo.lat = a[1] + (b[1] - a[1]) * newU;
    demo.heading = bearingDeg(a[0], a[1], b[0], b[1]);
    demo.reversing = false;
    demo.nextTurn = 'auto';
    if (demo.speedIdx === 0) demo.speedIdx = 2; // 10 mph
    renderDemoPill();
    feedDemoFix(demo.lon, demo.lat, demo.heading, DEMO_SPEEDS_MPH[demo.speedIdx] * 0.44704);
    planLoop(false);
    toast(`Turned around on ${rev.streetName}`, 1800);
  } else {
    // One-way street: toggle backing up along the block
    demo.reversing = !demo.reversing;
    demo.nextTurn = 'auto';
    if (demo.reversing && demo.speedIdx === 0) demo.speedIdx = 2;
    renderDemoPill();
    toast(demo.reversing ? `Reversing on one-way ${cur.streetName}` : `Driving forward on ${cur.streetName}`, 2000);
  }
}

function stepDemoDrive(): void {
  if (!demo || demo.pickingStart || !demo.edge) return;
  const mph = DEMO_SPEEDS_MPH[demo.speedIdx];
  const speedMs = mph * 0.44704;
  if (mph === 0) {
    feedDemoFix(demo.lon, demo.lat, demo.heading, 0);
    return;
  }
  const stepM = speedMs * 0.25; // 250ms tick

  if (demo.reversing) {
    const ret = retreatAlongEdge(demo.edge.coords, demo.segIdx, demo.u, stepM);
    demo.lon = ret.lon;
    demo.lat = ret.lat;
    demo.heading = ret.heading;
    demo.segIdx = ret.idx;
    demo.u = ret.u;
    feedDemoFix(ret.lon, ret.lat, ret.heading, speedMs);
    if (ret.reachedStart) {
      demo.reversing = false;
      demo.speedIdx = 0;
      renderDemoPill();
      toast('Reached intersection — pick a turn or increase speed', 2200);
    }
    return;
  }

  const adv = advanceAlongEdge(demo.edge.coords, demo.segIdx, demo.u, stepM);
  demo.lon = adv.lon;
  demo.lat = adv.lat;
  demo.heading = adv.heading;
  demo.segIdx = adv.idx;
  demo.u = adv.u;
  feedDemoFix(adv.lon, adv.lat, adv.heading, speedMs);

  if (adv.finished) {
    const intent = demo.nextTurn;
    const picked = router.chooseNextEdge(demo.edge.edgeIdx, intent, route?.coordinates ?? null);
    demo.nextTurn = 'auto';
    if (picked.edge) {
      demo.edge = picked.edge;
      demo.segIdx = 0;
      demo.u = 0;
      const p0 = picked.edge.coords[0], p1 = picked.edge.coords[1];
      demo.lon = p0[0];
      demo.lat = p0[1];
      demo.heading = bearingDeg(p0[0], p0[1], p1[0], p1[1]);
      renderDemoPill();
      if (picked.note) toast(picked.note, 2000);
      else if (intent !== 'auto') toast(`Turned onto ${picked.edge.streetName}`, 1500);
    } else {
      demo.speedIdx = 0;
      renderDemoPill();
      toast('Dead end — tap Back or Place to continue', 2400);
    }
  }
}

function startDemoDrive(): void {
  if (!dataset) return;
  if (demo) stopDemoDrive(false);
  if (gpsWatch !== null) {
    navigator.geolocation.clearWatch(gpsWatch);
    gpsWatch = null;
  }
  if (!settings.experimentalEnabled) {
    settings.experimentalEnabled = true;
    saveSettings(settings);
    recompute();
  }
  if (!destination) {
    destination = { label: '2415 Van Ness Ave', sublabel: 'Pacific Heights', lon: -122.4242, lat: 37.7980 };
    saveLastDestination(destination);
    mapCtrl.setDestination(destination, settings.maxWalkMin, walkMeters());
    pushMap();
  }
  if (!route) planLoop(false);

  demo = {
    timer: 0,
    pickingStart: true,
    speedIdx: 3, // 15 mph default
    nextTurn: 'auto',
    reversing: false,
    edge: null,
    segIdx: 0,
    u: 0,
    lon: destination.lon,
    lat: destination.lat,
    heading: 0,
    simEpoch: Date.now(),
  };
  loopOpen = false;
  if (view !== 'home') goHome();
  else {
    size = 'mini';
    render();
  }
  renderDemoPill();
  toast('Tap any street on the map to place the car, or tap Here', 3200);
}

function stopDemoDrive(showToast = true): void {
  if (!demo) return;
  clearInterval(demo.timer);
  demo = null;
  renderDemoPill();
  endDrive();
  if (showToast) toast('Demo drive ended');
}

function distanceToRoute(lon: number, lat: number): number {
  return route ? (nearestOnLine(route.coordinates, lon, lat)?.d ?? Infinity) : Infinity;
}

// ---- driving view
function setDriving(on: boolean, quiet = false): void {
  headingUp = on;
  if (on) {
    if (gpsWatch === null) locate();
    following = true;
    detachedAt = 0;
    if (view === 'home' && (size === 'peek' || size === 'half')) size = 'mini';
    syncGpsUi();
    render();
    followCar(700, Math.max(mapCtrl.map.getZoom(), DRIVE_ZOOM));
    syncWakeLock().then(() => quiet || toast(wakeLock ? 'Driving view. Screen stays on.' : 'Driving view'));
  } else {
    if (size === 'mini') size = 'peek';
    syncGpsUi();
    render();
    mapCtrl.flatten();
    syncWakeLock();
  }
}

/** Parked: the drive is over. The dot stays; the camera and the screen are yours again. */
function endDrive(): void {
  const wasDriving = headingUp;
  headingUp = false;
  following = false;
  detachedAt = 0;
  syncGpsUi();
  if (wasDriving) mapCtrl.flatten();
  syncWakeLock();
}

// ---- screen wake lock: the phone must not dim or lock mid-circle
let wakeLock: WakeLockSentinel | null = null;
let wakeBusy = false;
async function syncWakeLock(): Promise<void> {
  const recentlyDetached = detachedAt > 0 && Date.now() - detachedAt < 3 * 60_000;
  const want = gpsWatch !== null && (following || headingUp || recentlyDetached || !!search) && document.visibilityState === 'visible';
  if (wakeBusy) return;
  wakeBusy = true;
  try {
    if (want && !wakeLock && 'wakeLock' in navigator) {
      const lock = await navigator.wakeLock.request('screen');
      wakeLock = lock;
      lock.addEventListener('release', () => {
        if (wakeLock === lock) wakeLock = null;
      });
    } else if (!want && wakeLock) {
      const lock = wakeLock;
      wakeLock = null;
      await lock.release();
    }
  } catch {
    // Unsupported, denied, or low battery mode: the app works the same, the screen may dim.
    wakeLock = null;
  } finally {
    wakeBusy = false;
  }
}

// ------------------------------------------------------------------ boot
function computeZones(): void {
  if (!dataset) return;
  const acc = new Map<string, { lon: number; lat: number; n: number; nh: Map<string, number> }>();
  dataset.blockfaces.forEach((bf, i) => {
    if (!bf.rg) return;
    const seen = new Set<string>();
    for (const r of bf.rg) for (const z of r[5]) seen.add(z);
    for (const z of seen) {
      let a = acc.get(z);
      if (!a) acc.set(z, (a = { lon: 0, lat: 0, n: 0, nh: new Map() }));
      a.lon += midpoints[i][0];
      a.lat += midpoints[i][1];
      a.n++;
      const nh = dataset!.nhoods[bf.nh];
      a.nh.set(nh, (a.nh.get(nh) || 0) + 1);
    }
  });
  zones = new Map();
  for (const [z, a] of acc) {
    let top = '';
    let best = 0;
    for (const [nh, c] of a.nh) if (c > best) [top, best] = [nh, c];
    zones.set(z, { lon: a.lon / a.n, lat: a.lat / a.n, nhood: top });
  }
}

/** Reloaded mid-search (Safari evicted the tab): pick up the same search, checked curbs and all. */
function resumeSearch(): void {
  if (!search) return;
  if (searchExpired() || !destination || !settings.experimentalEnabled) {
    if (search) endSearch(null);
    return;
  }
  pushSeen();
  pushTrail();
  setDriving(true, true);
  planLoop(false);
  render();
  const n = sessionVisitedBfMs.size;
  toast(`Search resumed · ${n} curb${n === 1 ? '' : 's'} checked`, 2600);
}

let moveTimer = 0;
async function init(): Promise<void> {
  if (location.search.includes('debug')) {
    (window as unknown as { __curbsf: unknown }).__curbsf = {
      select: (id: number) => selectCurb(id, true),
      evals: () => evals,
      find: (pred: (ev: EvalResult, bf: RawBlockface) => boolean) => {
        const ref = reference();
        let best = -1;
        let bestD = Infinity;
        evals.forEach((ev, i) => {
          if (!pred(ev, dataset!.blockfaces[i])) return;
          const d = haversineMeters(ref.lon, ref.lat, ev.midLon, ev.midLat);
          if (d < bestD) [best, bestD] = [i, d];
        });
        return best;
      },
      // Live-driving probes for the headless drive test.
      drive: () => ({
        following,
        headingUp,
        size,
        view,
        gps,
        bearing: mapCtrl.map.getBearing(),
        pitch: mapCtrl.map.getPitch(),
        zoom: mapCtrl.map.getZoom(),
        padding: mapCtrl.map.getPadding(),
        carScreen: gps ? mapCtrl.map.project([gps.lon, gps.lat]) : null,
        sheetH: mapCtrl.bottomInset,
        visited: [...sessionVisitedBfMs.keys()],
        visitedNames: [...new Set([...sessionVisitedBfMs.keys()].map((id) => dataset!.names[dataset!.blockfaces[id].ni]))],
        wake: !!wakeLock,
        route: route ? { n: route.coordinates.length, min: route.estimatedDriveMin, coords: route.coordinates } : null,
        cue: route ? loopCue() : null,
        progress: loopProgress,
        btn: btnLocate.className,
      }),
      planLoop: (budget?: number) => {
        if (budget) settings.loopBudgetMin = budget;
        planLoop(false);
        return lastPlanMs;
      },
      loop: () =>
        route && {
          ms: lastPlanMs,
          budgetMin: route.budgetMin,
          min: route.estimatedDriveMin,
          mi: +(route.totalDistanceM / 1609.34).toFixed(2),
          p5: route.findProb5Min,
          p10: route.findProb10Min,
          pTotal: route.findProbTotal,
          spaces: route.totalValidSpaces,
          curbs: route.uniqueCurbCount,
          phases: route.phases.map((p) => ({ from: p.startMin, to: p.endMin, p: p.cumFindProb, sp: p.spacesPassed, n: p.coordinates.length })),
          steps: route.steps.map((st) => `${st.startMin}m ${st.maneuver} ${st.streetName} x${st.blocks} @${st.coordIdx}`),
        },
      noSweepCount: () => evals.filter((e) => e && isNoSweep(e)).length,
      curb: (i: number) => {
        const bf = dataset!.blockfaces[i];
        return { name: dataset!.names[bf.ni], lim: bf.lim, rl: bf.rl, bs: bf.bs, sp: bf.sp, tw: bf.tw ?? null, mt: bf.mt ?? null, rg: bf.rg ?? null };
      },
      search: () => ({
        active: !!search,
        startedAtMs: search?.startedAtMs ?? null,
        lastFixMs: search?.lastFixMs ?? null,
        checked: sessionVisitedBfMs.size,
        stored: localStorage.getItem('curbsf_search_v1'),
        cooldownMin: settings.recheckCooldownMin,
        routeFromGps,
        lastPlanAt,
        planMs: lastPlanMs,
        routeBfs: route ? route.blockfaceIds : [],
        routeHead: route ? route.coordinates.slice(0, 3) : null,
      }),
      // Age the search's last activity (auto-expiry test) without waiting 30 real minutes.
      ageSearch: (ms: number) => {
        if (search) search.lastFixMs -= ms;
        persistSearch();
      },
      map: () => mapCtrl.map,
      midpoint: (id: number) => midpoints[id],
    };
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});

  mapCtrl = new MapController($('map'), theme(), {
    onSelectCurb: (id) => selectCurb(id, false),
    onEmptyTap: () => {
      if (view === 'curb' || view === 'car') goHome();
    },
    onLongPress: (lon, lat) => {
      let label = 'Dropped pin';
      let sub = '';
      if (dataset) {
        let best = -1;
        let bestD = 160;
        for (let i = 0; i < midpoints.length; i++) {
          const [mx, my] = midpoints[i];
          if (Math.abs(mx - lon) > 0.003 || Math.abs(my - lat) > 0.003) continue;
          const d = haversineMeters(lon, lat, mx, my);
          if (d < bestD) [best, bestD] = [i, d];
        }
        if (best >= 0) {
          label = dataset.names[dataset.blockfaces[best].ni];
          sub = dataset.nhoods[dataset.blockfaces[best].nh];
        }
      }
      setDestination({ label, sublabel: sub || undefined, lon, lat }, false);
      toast(`Going to ${label}`);
    },
    // Peeking at another block: the camera lets go, the GPS button turns into Recenter.
    onUserPan: () => detach(),
    onMoveEnd: () => {
      if (view !== 'home' || destination || following) return;
      clearTimeout(moveTimer);
      moveTimer = window.setTimeout(() => view === 'home' && render(), 200);
    },
  });

  measureSafe();
  applyTheme();
  bindSheetGestures();
  btnLocate.addEventListener('click', locate);
  btnHeading.addEventListener('click', () => setDriving(!headingUp));
  btnLoop.addEventListener('click', () => (route ? clearLoop() : planLoop(true)));
  bindLoopStrip();
  // The OS drops a wake lock whenever the page is hidden; take it back on return.
  document.addEventListener('visibilitychange', () => syncWakeLock());
  scrim.addEventListener('click', closePicker);
  // Allow tapping any street on the map to place the Demo car when picking a starting position
  mapCtrl.map.on('click', (e) => {
    if (!demo?.pickingStart) return;
    if (e.originalEvent?.target !== mapCtrl.map.getCanvas()) return;
    placeDemoCarAt(e.lngLat.lng, e.lngLat.lat, !demo.edge);
  });

  demoPill.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
  demoPill.addEventListener('mousedown', (e) => e.stopPropagation());
  demoPill.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = (e.target as Element).closest<HTMLElement>('[data-demo]');
    if (!b || !demo) return;
    const act = b.dataset.demo;
    if (act === 'here') {
      const pt = route?.coordinates[0] ?? (destination ? [destination.lon, destination.lat] : null);
      if (pt) placeDemoCarAt(pt[0], pt[1], true);
    } else if (act === 'place') {
      demo.pickingStart = true;
      detach();
      mapCtrl.flatten();
      renderDemoPill();
      toast('Tap any street on the map to move the car', 2600);
    } else if (act === 'slower') {
      demo.speedIdx = Math.max(0, demo.speedIdx - 1);
      renderDemoPill();
    } else if (act === 'faster') {
      demo.speedIdx = Math.min(DEMO_SPEEDS_MPH.length - 1, demo.speedIdx + 1);
      renderDemoPill();
    } else if (act === 'turn') {
      const t = b.dataset.turn as TurnIntent;
      demo.nextTurn = demo.nextTurn === t ? 'auto' : t;
      demo.reversing = false;
      renderDemoPill();
    } else if (act === 'back') {
      reverseDemoCar();
    } else if (act === 'stop') {
      if (search) endSearch('Demo drive ended');
      else stopDemoDrive(true);
    }
  });

  // Desktop keyboard controls while Demo Drive is rolling (Arrow keys = steer/back, +/- = speed, Space = stop/go)
  window.addEventListener('keydown', (e) => {
    if (!demo || demo.pickingStart) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      demo.nextTurn = demo.nextTurn === 'left' ? 'auto' : 'left';
      demo.reversing = false;
      renderDemoPill();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      demo.nextTurn = demo.nextTurn === 'straight' ? 'auto' : 'straight';
      demo.reversing = false;
      renderDemoPill();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      demo.nextTurn = demo.nextTurn === 'right' ? 'auto' : 'right';
      demo.reversing = false;
      renderDemoPill();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      reverseDemoCar();
    } else if (e.key === '+' || e.key === '=') {
      demo.speedIdx = Math.min(DEMO_SPEEDS_MPH.length - 1, demo.speedIdx + 1);
      renderDemoPill();
    } else if (e.key === '-') {
      demo.speedIdx = Math.max(0, demo.speedIdx - 1);
      renderDemoPill();
    } else if (e.key === ' ') {
      e.preventDefault();
      demo.speedIdx = demo.speedIdx === 0 ? 3 : 0;
      renderDemoPill();
    }
  });
  simPill.addEventListener('click', () => {
    simulatedStartMs = null;
    refresh();
    toast('Back to now');
  });
  darkMq.addEventListener('change', () => {
    if (settings.theme === 'auto') {
      applyTheme();
      render();
    }
  });
  window.addEventListener('resize', () => {
    measureSafe();
    layoutSheet();
  });

  try {
    const resp = await fetch('./data/sf_parking.json');
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    dataset = (await resp.json()) as ParkingDataset;
    markDividedRoadMedians(dataset);
    midpoints = dataset.blockfaces.map(computeBlockfaceMidpoint);
    mapCtrl.setDataset(dataset);
    geocoder.buildLocalIndex(dataset);
    router.buildGraph(dataset);
    buildBfGrid();
    computeZones();

    if (!destination) {
      const home = savedPlaces.find((p) => p.isHome);
      if (home) destination = { label: 'Home', sublabel: home.sublabel, lon: home.lon, lat: home.lat, savedId: home.id };
    }
    mapCtrl.setParkedCar(parked);
    recompute();
    render();
    if (destination) {
      mapCtrl.setDestination(destination, settings.maxWalkMin, walkMeters());
      pushMap();
      const m = walkMeters();
      const dLat = m / 110540;
      const dLon = m / (111320 * Math.cos((destination.lat * Math.PI) / 180));
      mapCtrl.fitCoords(
        [
          [destination.lon - dLon, destination.lat - dLat],
          [destination.lon + dLon, destination.lat + dLat],
        ],
        16.4,
        0
      );
    } else if (settings.permits.length && zones.get(settings.permits[0])) {
      const z = zones.get(settings.permits[0])!;
      mapCtrl.flyTo(z.lon, z.lat, 15, undefined, 0);
    }

    // Wait for non-blocking main stylesheet (if still loading) before revealing the app — zero FOUC
    const pendingCss = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][media="print"]')];
    if (pendingCss.length) {
      await Promise.race([
        Promise.all(
          pendingCss.map(
            (lnk) =>
              new Promise<void>((res) => {
                if (lnk.media === 'all' || lnk.sheet) {
                  lnk.media = 'all';
                  res();
                  return;
                }
                lnk.addEventListener('load', () => { lnk.media = 'all'; res(); }, { once: true });
                lnk.addEventListener('error', () => res(), { once: true });
              })
          )
        ),
        new Promise<void>((res) => setTimeout(res, 4000)),
      ]);
      measureSafe();
      layoutSheet();
    }

    boot.classList.add('done');
    setTimeout(() => boot.remove(), 600);
    resumeSearch();

    window.setInterval(() => {
      if (searchExpired() && view === 'home') render();
      if (simulatedStartMs !== null) return;
      recompute();
      if (view !== 'search') render();
    }, 60_000);
  } catch (err) {
    bootNote.textContent = `Could not load the curb rules (${String(err)}). Check your connection and reopen.`;
  }
}

init();
