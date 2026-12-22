import maplibregl, {
  type ExpressionSpecification,
  type GeoJSONSource,
  type LayerSpecification,
  type Map as MlMap,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { EvalResult, ParkedRecord, ParkingDataset, RawBlockface, TrailColor, TrailEffect } from './types';
import type { DetailedCruisingRoute } from './cruisingRouter';
import { NO_DATA, PAID, UNAVAILABLE, curbRole, rampMapStops, rampX, type RampScale, type ResolvedTheme } from './ramp';
import { durationShort } from './time';

const STYLE_URL: Record<ResolvedTheme, string> = {
  light: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
};

/** A quiet basemap: the city recedes so the curbs can speak. */
const BASE: Record<ResolvedTheme, Record<string, string>> = {
  dark: {
    bg: '#131618',
    park: '#141D18',
    water: '#0D1419',
    building: '#181C1F',
    buildingTop: '#1A1E21',
    roadMinor: '#1F2428',
    roadMajor: '#262C31',
    roadCase: '#131618',
    label: '#697278',
    halo: '#131618',
  },
  light: {
    bg: '#EDEEEC',
    park: '#E0E7DE',
    water: '#D2DDE3',
    building: '#E3E4E1',
    buildingTop: '#E6E7E4',
    roadMinor: '#F9F9F8',
    roadMajor: '#FFFFFF',
    roadCase: '#DCDEDB',
    label: '#878E94',
    halo: '#EDEEEC',
  },
};

const INK: Record<ResolvedTheme, string> = { dark: '#EDEFEC', light: '#1B1F22' };

/** Mix two #RRGGBB colours: t = 0 gives a, t = 1 gives b. */
function mixHex(a: string, b: string, t: number): string {
  const ch = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  let out = '#';
  for (const i of [1, 3, 5]) out += Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t).toString(16).padStart(2, '0');
  return out.toUpperCase();
}

/**
 * The planned loop, three steps of one solid ink line. Near is bold, later is slimmer and sinks
 * toward the road tone. Each step is an opaque mix rather than a line-opacity, so a stretch the
 * loop drives twice never doubles up darker. Widths keep the line inside the roadbed at driving
 * zoom (curbs ~10 px apart at z16.5), so it never covers the colour of the curbs beside it.
 * The Loop details swatches (.ph-swatch in styles.css) mirror these numbers.
 */
const ROUTE_STEP = [
  { width: 1, ink: 1 },
  { width: 0.62, ink: 0.66 },
  { width: 0.46, ink: 0.46 },
] as const;
const ROUTE_WIDTH: [zoom: number, px: number][] = [
  [13, 2.2],
  [16.5, 3.6],
  [19, 6],
];
type Pad = { top: number; bottom: number; left: number; right: number };

// ------------------------------------------------------------------ driven blocks: the road bed
type Pt = [number, number];
const COS_SF = Math.cos((37.77 * Math.PI) / 180);
const M_PER_DEG_LON = 111320 * COS_SF;
const M_PER_DEG_LAT = 110540;
/** CSS px per metre at zoom 0 at SF's latitude (MapLibre's world is 512 px wide at z0). */
const PX_PER_M_Z0 = 512 / (40075016.686 * COS_SF);
/** A block with one mapped curb gets a band this wide (m) centred on that curb. */
const LONE_CURB_BED_M = 4;
/**
 * The driven trail's hues. The curb ramp runs red → orange → yellow → green and holds no blue,
 * violet, magenta or cyan, so a cool jewel tone on the road bed can never be read as parking time,
 * where a grey one sinks into the asphalt. `color` tints the halo and the glaze; `sheen` is the
 * glossy highlight down the middle and the travelling glints. Dark uses the bright, luminous end
 * of each hue (it lifts off #1F2428); light uses the deep end with a pale-but-tinted sheen, so the
 * highlight reads as gloss on a coloured ribbon, never as a white gap splitting it in two.
 * Mirrored live to CSS as --trail-swatch / --trail-sheen (main.ts syncTrailCss).
 */
export const TRAIL_PALETTE: Record<TrailColor, Record<ResolvedTheme, { color: string; sheen: string }>> = {
  blue: { dark: { color: '#38BDF8', sheen: '#E0F7FF' }, light: { color: '#2563EB', sheen: '#BFDBFE' } },
  violet: { dark: { color: '#A855F7', sheen: '#F3E8FF' }, light: { color: '#7C3AED', sheen: '#DDD6FE' } },
  magenta: { dark: { color: '#F43F8E', sheen: '#FFE4F1' }, light: { color: '#DB2777', sheen: '#FBCFE8' } },
  cyan: { dark: { color: '#22D3EE', sheen: '#ECFEFF' }, light: { color: '#0891B2', sheen: '#A5F3FC' } },
};

/**
 * Base strength of each trail layer (multiplied by the animation's amplitude and, through the
 * colour's alpha, by the trail factor `f`). Light needs a firmer glaze for the hue to carry on
 * near-white asphalt; dark needs less, the hue glows on its own.
 */
const TRAIL_ALPHA: Record<ResolvedTheme, { halo: number; body: number; sheen: number; glint: number }> = {
  dark: { halo: 0.44, body: 0.5, sheen: 0.68, glint: 1 },
  light: { halo: 0.3, body: 0.44, sheen: 0.92, glint: 1 },
};

/** Trail layers, bottom to top; all read the `trail` source strictly BELOW all curbs. */
const TRAIL_LAYERS = ['visited-halo', 'visited-body', 'visited-sheen', 'visited-glint-a', 'visited-glint-b', 'visited-glint-c'] as const;
/**
 * Flow glints: one dash per 9 line-widths, the same pattern shifted by a third of a period on
 * each layer. Cross-fading a → b → c in turn moves the light along the street (a three-phase
 * chaser: two phases alone would only flicker back and forth, with no direction).
 */
const GLINT_DASH: Record<'a' | 'b' | 'c', number[]> = {
  a: [2, 7],
  b: [0, 3, 2, 4],
  c: [0, 6, 2, 1],
};
/** Animation timing: shimmer breathes once per period; flow moves the glints one dash period. */
const SHIMMER_MS = 2800;
const FLOW_MS = 1500;
/** ~24 fps is plenty for a soft gleam, and halves the GPU work of a 60 Hz loop. */
const TRAIL_FRAME_MS = 40;

/**
 * Trail glaze width adjustment (CSS px, both sides together) relative to the curb-to-curb centre
 * distance. The trail sits ON TOP of the curbs so corners never get sliced by a curb line; this
 * slight inset keeps the purple ribbon covering the full asphalt + the inner edge of each curb
 * while leaving the wider outer strip of both curbs pure and clearly visible on either side.
 */
const BODY_PAD_PX: [number, number][] = [
  [12, 0],
  [14, -1],
  [15, -1.5],
  [16.5, -2],
  [18, -2.5],
  [20, -3],
];
/** Tight glossy halo around the trail body so it gleams without washing over the outer curb edges. */
const HALO_PAD_PX: [number, number][] = [
  [12, 1],
  [14, 0],
  [15, -0.5],
  [16.5, -1],
  [18, -1.5],
  [20, -2],
];

export interface TrailPoint {
  lon: number;
  lat: number;
  ts: number;
  rw: number;
  brk?: boolean;
}

/** Share of the fade window the trail holds at full strength before it starts to ease out. */
export const TRAIL_HOLD = 0.45;
/**
 * The trail's strength, 1 → 0, at `ageMs` into a `fadeMs` window (Infinity = never fades).
 * Late-fade, not linear: it holds 1 for the first 45 %, then falls as 1 − s^1.5 over the rest,
 * with s the progress through that tail. Flat where the hold ends (no visible "kink"), steepest
 * at the very end, so a block you just checked stays unmistakable and only the oldest fade.
 *   u = age/fade   0    0.45  0.5   0.6   0.75  0.9   1
 *   factor         1    1     0.97  0.86  0.60  0.26  0 (expired)
 */
export function trailOpacityFactor(ageMs: number, fadeMs: number): number {
  if (!Number.isFinite(fadeMs)) return 1;
  if (fadeMs <= 0) return 0;
  const u = Math.min(1, Math.max(0, ageMs / fadeMs));
  if (u <= TRAIL_HOLD) return 1;
  const s = (u - TRAIL_HOLD) / (1 - TRAIL_HOLD);
  return Math.max(0, 1 - s ** 1.5);
}

const distM = (a: Pt, b: Pt) => Math.hypot((b[0] - a[0]) * M_PER_DEG_LON, (b[1] - a[1]) * M_PER_DEG_LAT);

function polyline(c: number[]): Pt[] {
  const pts: Pt[] = [];
  for (let j = 0; j + 1 < c.length; j += 2) pts.push([c[j], c[j + 1]]);
  return pts;
}

/** n points spread evenly by length along a polyline (n >= 2, pts.length >= 2). */
function resample(pts: Pt[], n: number): Pt[] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + distM(pts[i - 1], pts[i]));
  const total = cum[cum.length - 1];
  const out: Pt[] = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const s = (total * k) / (n - 1);
    while (j < pts.length - 2 && cum[j + 1] < s) j++;
    const seg = cum[j + 1] - cum[j];
    const f = seg > 0 ? Math.min(1, Math.max(0, (s - cum[j]) / seg)) : 0;
    out.push([pts[j][0] + (pts[j + 1][0] - pts[j][0]) * f, pts[j][1] + (pts[j + 1][1] - pts[j][1]) * f]);
  }
  return out;
}

/**
 * The road bed between a block's two facing curbs: their averaged centreline (same math as
 * computeCenterline in cruisingRouter.ts) and the mean curb-to-curb width in metres. Hardened for
 * curbs digitised in opposite directions or with different vertex counts.
 */
function streetBed(l: Pt[], r: Pt[]): { line: Pt[]; widthM: number } | null {
  if (l.length < 2 || r.length < 2) return null;
  const same = distM(l[0], r[0]) + distM(l[l.length - 1], r[r.length - 1]);
  const flipped = distM(l[0], r[r.length - 1]) + distM(l[l.length - 1], r[0]);
  const rr = flipped < same ? r.slice().reverse() : r;
  const paired = l.length === rr.length;
  const n = paired ? l.length : Math.min(48, Math.max(l.length, rr.length, 8));
  const a = paired ? l : resample(l, n);
  const b = paired ? rr : resample(rr, n);
  const line: Pt[] = new Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    line[i] = [(a[i][0] + b[i][0]) * 0.5, (a[i][1] + b[i][1]) * 0.5];
    sum += distM(a[i], b[i]);
  }
  return { line, widthM: sum / n };
}

const LABEL_FONT = ['Montserrat SemiBold', 'Open Sans Bold', 'Noto Sans Regular', 'Noto Sans CJK JP Regular'];

function calmStyle(style: StyleSpecification, theme: ResolvedTheme): StyleSpecification {
  const b = BASE[theme];
  const layers: LayerSpecification[] = [];
  for (const src of style.layers) {
    const l = JSON.parse(JSON.stringify(src)) as LayerSpecification & {
      paint?: Record<string, unknown>;
      layout?: Record<string, unknown>;
    };
    const id = l.id;
    const hide = () => {
      l.layout = { ...(l.layout || {}), visibility: 'none' };
    };
    if (l.type === 'background') {
      l.paint = { 'background-color': b.bg };
    } else if (l.type === 'fill') {
      if (id === 'water_shadow') hide();
      else if (id.startsWith('water')) l.paint = { ...l.paint, 'fill-color': b.water };
      else if (id.startsWith('park') || id === 'landcover') l.paint = { ...l.paint, 'fill-color': b.park, 'fill-opacity': 1 };
      else if (id.startsWith('landuse')) hide();
      else if (id === 'building') l.paint = { ...l.paint, 'fill-color': b.building, 'fill-outline-color': b.building };
      else if (id === 'building-top') l.paint = { ...l.paint, 'fill-color': b.buildingTop, 'fill-outline-color': b.buildingTop };
    } else if (l.type === 'line') {
      if (/rail|aeroway|boundary|path/.test(id)) hide();
      else if (id === 'waterway') l.paint = { ...l.paint, 'line-color': b.water };
      else if (/_case/.test(id)) l.paint = { ...l.paint, 'line-color': b.roadCase };
      else if (/_fill/.test(id)) {
        const major = /(sec|pri|trunk|mot)/.test(id);
        l.paint = { ...l.paint, 'line-color': major ? b.roadMajor : b.roadMinor };
      }
    } else if (l.type === 'symbol') {
      if (id === 'housenumber' || id.startsWith('poi_stadium') || id.startsWith('watername_lake') || id.startsWith('place_city_dot')) hide();
      else l.paint = { ...l.paint, 'text-color': b.label, 'text-halo-color': b.halo, 'text-halo-width': 1.4 };
    }
    layers.push(l);
  }
  return { ...style, layers };
}

const OFFLINE_STYLE = (theme: ResolvedTheme): StyleSpecification => ({
  version: 8,
  glyphs: 'https://tiles.basemaps.cartocdn.com/fonts/{fontstack}/{range}.pbf',
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': BASE[theme].bg } }],
});

function circle(lon: number, lat: number, radiusM: number, steps = 72): [number, number][] {
  const pts: [number, number][] = [];
  const dLat = radiusM / 110540;
  const dLon = radiusM / (111320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push([lon + Math.cos(a) * dLon, lat + Math.sin(a) * dLat]);
  }
  return pts;
}

export interface MapCallbacks {
  onSelectCurb: (id: number) => void;
  onEmptyTap: () => void;
  onLongPress: (lon: number, lat: number) => void;
  onUserPan: () => void;
  onMoveEnd: () => void;
}

export interface HeatOptions {
  targetHours: number | null;
  /** Stay that saturates the ramp to full green (Settings → Color scale) */
  ceilingHours: number;
  experimental: boolean;
  minSpaces: number;
  dest: { lon: number; lat: number } | null;
  walkMeters: number;
}

/**
 * Curb feature properties:
 *   k  role (see curbRole): 0 not an option (muted red), 1 unmapped, 2 no posted rules, 3 paid now, 4 on the ramp
 *   x  normalised ramp position 0..1 (see rampX): colour, width, opacity and draw order all read it
 *   w  1 if inside the walk radius (or no destination), else 0
 */
export class MapController {
  public map: MlMap;
  private theme: ResolvedTheme;
  private cb: MapCallbacks;
  private ready = false;
  private data: ParkingDataset | null = null;
  private fc: GeoJSON.FeatureCollection<GeoJSON.LineString> | null = null;
  private heat: HeatOptions | null = null;
  private evals: EvalResult[] = [];

  private selectedId: number | null = null;
  private route: DetailedCruisingRoute | null = null;
  private routeTrim: { i: number; u: number } | null = null;
  /** Tilted driving view: fewer, calmer duration labels toward the horizon. */
  private calmLabels = false;
  private walk: { lon: number; lat: number; meters: number; minutes: number } | null = null;
  private gps: { lon: number; lat: number; heading: number | null; accuracy: number; nav: boolean } | null = null;
  /** Curbs already checked on this drive (feature property `v` = 1). */
  private seen = new Map<number, number>(); // bfId -> freshness (0.22..1.0)
  /** Feature index by blockface id, for cheap per-curb diffs. */
  private featureIdx = new Map<number, number>();
  /** The driven trail's hue and finish (see TrailColor, TrailEffect). */
  private trailColor: TrailColor = 'violet';
  private trailEffect: TrailEffect = 'flow';
  /** Trail animation: rAF handle (0 = stopped) and when the last frame was painted. */
  private trailRaf = 0;
  private trailLastPaint = 0;
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly onVisibility = () => this.syncTrailAnim();
  /** Roadbed curb-to-curb width in metres per street CNN (for sizing the live trail). */
  private bedWidthByCnn = new Map<string, number>();
  /** Continuous driven breadcrumb trail behind the moving car arrow (drawn strictly BELOW curbs). */
  private trailFc: GeoJSON.FeatureCollection<GeoJSON.LineString> = { type: 'FeatureCollection', features: [] };
  private hasTrail = false;

  private destMarker: maplibregl.Marker | null = null;
  private gpsMarker: maplibregl.Marker | null = null;
  private gpsEl: HTMLElement | null = null;
  private gpsShown: { lon: number; lat: number; rot: number } | null = null;
  private gpsAnim = 0;
  private carMarker: maplibregl.Marker | null = null;

  public bottomInset = 260;
  public topInset = 24;

  constructor(container: HTMLElement, theme: ResolvedTheme, cb: MapCallbacks) {
    this.theme = theme;
    this.cb = cb;

    this.map = new maplibregl.Map({
      container,
      style: OFFLINE_STYLE(theme),
      center: [-122.4265, 37.7648],
      zoom: 14.4,
      minZoom: 11.2,
      maxZoom: 19.2,
      maxBounds: [
        [-122.56, 37.66],
        [-122.31, 37.86],
      ],
      attributionControl: false,
      pitchWithRotate: true,
      dragRotate: true,
    });
    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
    this.map.once('idle', () => {
      const a = container.querySelector('.maplibregl-ctrl-attrib');
      a?.classList.remove('maplibregl-compact-show');
      a?.removeAttribute('open');
    });
    this.loadStyle(theme);
    // A hidden page never animates; coming back picks the gleam up where the clock says.
    document.addEventListener('visibilitychange', this.onVisibility);
    this.reducedMotion.addEventListener?.('change', this.onVisibility);

    this.map.on('style.load', () => this.addOverlay());
    this.map.on('dragstart', () => this.cb.onUserPan());
    this.map.on('moveend', () => {
      this.syncPaddingIfDirty();
      this.syncLabelDensity();
      this.cb.onMoveEnd();
    });

    // Press and hold (touch) or right-click (desktop) drops the destination.
    let timer: number | null = null;
    let start: { x: number; y: number } | null = null;
    const cancel = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    this.map.on('contextmenu', (e) => {
      e.preventDefault();
      this.cb.onLongPress(e.lngLat.lng, e.lngLat.lat);
    });
    this.map.on('touchstart', (e) => {
      cancel();
      if (e.points.length !== 1) return;
      start = { x: e.point.x, y: e.point.y };
      const ll = e.lngLat;
      timer = window.setTimeout(() => {
        timer = null;
        navigator.vibrate?.(15);
        this.cb.onLongPress(ll.lng, ll.lat);
      }, 550);
    });
    this.map.on('touchmove', (e) => {
      if (!timer || !start) return;
      const dx = e.point.x - start.x;
      const dy = e.point.y - start.y;
      if (dx * dx + dy * dy > 100) cancel();
    });
    this.map.on('touchend', cancel);
    this.map.on('touchcancel', cancel);

    // Guard against iOS Safari ghost-clicks / tap-throughs from closing pickers, sheets, or buttons.
    let lastUiTouchMs = 0;
    const markUi = (ev: Event) => {
      const el = ev.target as Element | null;
      if (el?.closest?.('#sheet, #picker, #scrim, .map-buttons, .top-rail')) {
        lastUiTouchMs = performance.now();
      }
    };
    document.addEventListener('touchstart', markUi, { capture: true, passive: true });
    document.addEventListener('pointerdown', markUi, { capture: true, passive: true });
    document.addEventListener('click', markUi, { capture: true });

    this.map.on('click', (e) => {
      if (!this.ready || !this.map.getLayer('curbs-hit')) return;
      // Only handle genuine clicks that landed directly on the map canvas, never taps through UI chrome.
      if (e.originalEvent?.target !== this.map.getCanvas()) return;
      if (performance.now() - lastUiTouchMs < 450) return;
      const pk = document.getElementById('picker');
      const sc = document.getElementById('scrim');
      if (pk?.classList.contains('open') || (sc && !sc.classList.contains('hidden'))) return;
      const r = 16;
      const hits = this.map.queryRenderedFeatures(
        [
          [e.point.x - r, e.point.y - r],
          [e.point.x + r, e.point.y + r],
        ],
        { layers: ['curbs-hit'] }
      );
      // Prefer the curb closest to the tap, and prefer real options over muted ones.
      let best: { id: number; score: number } | null = null;
      for (const f of hits) {
        const id = f.properties?.id;
        if (typeof id !== 'number') continue;
        const ev = this.evals[id];
        if (!ev) continue;
        const k = f.properties?.k as number;
        const p = this.map.project([ev.midLon, ev.midLat]);
        const d = Math.hypot(p.x - e.point.x, p.y - e.point.y);
        const score = d - (k === 4 ? 30 : 0);
        if (!best || score < best.score) best = { id, score };
      }
      if (best) this.cb.onSelectCurb(best.id);
      else this.cb.onEmptyTap();
    });
    this.map.on('mouseenter', 'curbs-hit', () => (this.map.getCanvas().style.cursor = 'pointer'));
    this.map.on('mouseleave', 'curbs-hit', () => (this.map.getCanvas().style.cursor = ''));
  }

  private loadStyle(theme: ResolvedTheme): void {
    this.ready = false;
    fetch(STYLE_URL[theme])
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((style: StyleSpecification) => {
        if (theme !== this.theme) return;
        this.ready = false;
        this.map.setStyle(calmStyle(style, theme), { diff: false });
      })
      .catch(() => {
        // Offline: keep the plain background; curbs still render on top.
        if (!this.ready && this.map.isStyleLoaded()) this.addOverlay();
      });
  }

  public setTheme(theme: ResolvedTheme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.ready = false;
    this.syncTrailAnim();
    this.map.setStyle(OFFLINE_STYLE(theme), { diff: false });
    this.loadStyle(theme);
  }

  public setDataset(data: ParkingDataset): void {
    this.data = data;
    const features: GeoJSON.Feature<GeoJSON.LineString>[] = new Array(data.blockfaces.length);
    this.featureIdx.clear();
    data.blockfaces.forEach((bf, i) => {
      const coords: [number, number][] = [];
      for (let j = 0; j < bf.c.length; j += 2) coords.push([bf.c[j], bf.c[j + 1]]);
      features[i] = {
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: coords },
        properties: { id: bf.id, k: 1, x: 0, w: 1, sp: 6, lbl: '', v: this.seen.has(bf.id) ? 1 : 0, f: this.seen.get(bf.id) ?? 1 },
      };
      this.featureIdx.set(bf.id, i);
    });
    this.fc = { type: 'FeatureCollection', features };
    this.buildBeds(data.blockfaces);
  }

  /**
   * Compute each street block's curb-to-curb roadbed width (m) so the continuous live trail
   * fills the asphalt lane cleanly between its two facing curbs without ever spilling onto them.
   */
  private buildBeds(bfs: RawBlockface[]): void {
    const byCnn = new Map<string, RawBlockface[]>();
    for (const bf of bfs) {
      const g = byCnn.get(bf.cnn);
      if (g) g.push(bf);
      else byCnn.set(bf.cnn, [bf]);
    }
    this.bedWidthByCnn.clear();
    for (const [cnn, group] of byCnn.entries()) {
      const l = group.find((b) => b.rl === 'L');
      const r = group.find((b) => b.rl === 'R');
      if (l && r) {
        const bed = streetBed(polyline(l.c), polyline(r.c));
        if (bed && bed.widthM >= 2.5 && bed.widthM <= 40) {
          this.bedWidthByCnn.set(cnn, Math.round(bed.widthM * 10) / 10);
          continue;
        }
      }
      this.bedWidthByCnn.set(cnn, LONE_CURB_BED_M + 3);
    }
  }

  public getRoadWidthM(cnn: string | null): number {
    if (!cnn) return 9.5;
    return this.bedWidthByCnn.get(cnn) ?? 9.5;
  }

  // ---------------------------------------------------------------- layers
  /**
   * Where the overlay slots in: above every basemap line (roads, casings, tunnels), below the
   * labels. Positron puts a water label before its roads, so "first symbol layer" would bury
   * the curbs and the loop under the major-road fills in the light theme.
   */
  private firstSymbolId(): string | undefined {
    const layers = this.map.getStyle().layers || [];
    let lastLine = -1;
    layers.forEach((l, i) => {
      if (l.type === 'line') lastLine = i;
    });
    for (let i = lastLine + 1; i < layers.length; i++) if (layers[i].type === 'symbol') return layers[i].id;
    return undefined;
  }

  private addOverlay(): void {
    if (this.map.getSource('curbs')) {
      this.ready = true;
      // Catch up on anything (checked curbs, a new heatmap) that changed while not ready.
      this.pushCurbs();
      this.syncTrailAnim();
      return;
    }
    const t = this.theme;
    const ink = INK[t];
    const below = this.firstSymbolId();
    const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

    this.map.addSource('walk', { type: 'geojson', data: empty });
    this.map.addSource('walk-label', { type: 'geojson', data: empty });
    this.map.addSource('gps-acc', { type: 'geojson', data: empty });
    this.map.addSource('curbs', { type: 'geojson', data: this.fc || empty, tolerance: 0.2, promoteId: 'id' });
    this.map.addSource('route', { type: 'geojson', data: empty });
    this.map.addSource('route-marks', { type: 'geojson', data: empty });
    this.map.addSource('trail', { type: 'geojson', data: this.trailFc, tolerance: 0.15 });

    this.map.addLayer(
      {
        id: 'walk-line',
        type: 'line',
        source: 'walk',
        paint: { 'line-color': ink, 'line-width': 1.3, 'line-dasharray': [3, 3], 'line-opacity': t === 'dark' ? 0.42 : 0.55 },
      },
      below
    );
    this.map.addLayer(
      { id: 'gps-acc', type: 'fill', source: 'gps-acc', paint: { 'fill-color': ink, 'fill-opacity': 0.07 } },
      below
    );

    const curbLine = (id: string, filter: ExpressionSpecification, paint: Record<string, unknown>, extra: Partial<LayerSpecification> = {}) =>
      this.map.addLayer(
        {
          id,
          type: 'line',
          source: 'curbs',
          filter,
          layout: { 'line-cap': 'butt', 'line-join': 'round' },
          paint,
          ...extra,
        } as LayerSpecification,
        below
      );

    curbLine('curbs-hit', ['>=', ['get', 'k'], 0], {
      'line-color': '#000',
      'line-opacity': 0,
      'line-width': ['interpolate', ['linear'], ['zoom'], 12, 8, 16, 20],
    });
    curbLine(
      'curbs-unmapped',
      ['==', ['get', 'k'], 1],
      { 'line-color': NO_DATA[t], 'line-width': 1, 'line-opacity': t === 'dark' ? 0.35 : 0.5 },
      { minzoom: 16 }
    );
    curbLine('curbs-unreg', ['==', ['get', 'k'], 2], {
      'line-color': NO_DATA[t],
      'line-dasharray': [1, 2],
      'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 15, 1.4, 17, 2.4],
      'line-opacity': t === 'dark' ? 0.55 : 0.7,
    });
    // Mapped, but not for you: a calm, brick red, premixed over the road colour at full
    // opacity (1.0) so zero trail colour can ever bleed through from underneath.
    curbLine('curbs-muted', ['==', ['get', 'k'], 0], {
      'line-color': mixHex(BASE[t].roadMinor, UNAVAILABLE[t], t === 'dark' ? 0.65 : 0.6),
      'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 15, 1.9, 17, 3.2, 19, 4.4],
      'line-opacity': 1,
    });
    curbLine('curbs-paid', ['==', ['get', 'k'], 3], {
      'line-color': PAID[t],
      'line-dasharray': [2, 1.5],
      'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 15, 2.1, 17, 3.4, 19, 4.6],
      'line-opacity': ['case', ['==', ['get', 'w'], 1], 1, 0.35],
    });
    // Every curb on the ramp is drawn slightly wider so its pure outer colour stays clearly visible
    // along both sides of the shiny driven trail layered on top of the roadbed.
    curbLine(
      'curbs-ramp',
      ['==', ['get', 'k'], 4],
      { 'line-color': this.rampExpr(), 'line-width': 2, 'line-opacity': 1 },
      { layout: { 'line-cap': 'butt', 'line-join': 'round', 'line-sort-key': ['get', 'x'] } } as Partial<LayerSpecification>
    );

    // Driven trail sits ON TOP of the curbs (and below selection + planned loop) so turns stay
    // clean and unbroken across intersections while the wider curbs remain visible on both sides.
    this.addTrailLayers(below);

    // Selected curb: an ink casing around its own colour.
    curbLine(
      'curb-sel-case',
      ['==', ['get', 'id'], -1],
      { 'line-color': ink, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 6, 16, 11, 19, 15] },
      { layout: { 'line-cap': 'round', 'line-join': 'round' } } as Partial<LayerSpecification>
    );
    curbLine(
      'curb-sel-core',
      ['==', ['get', 'id'], -1],
      {
        'line-color': ['match', ['get', 'k'], 4, this.rampExpr(), 0, UNAVAILABLE[t], 3, PAID[t], NO_DATA[t]],
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 3, 16, 6, 19, 9],
      },
      { layout: { 'line-cap': 'round', 'line-join': 'round' } } as Partial<LayerSpecification>
    );

    // The planned loop: one solid ink line in three steps (see ROUTE_STEP). No dashes, no
    // arrows: the car's own arrow, the line thinning away from it and the turn cue in the bar
    // give the direction. Colour stays reserved for time.
    const routeW = (k: number, add = 0): ExpressionSpecification =>
      ['interpolate', ['linear'], ['zoom'], ...ROUTE_WIDTH.flatMap(([z, w]) => [z, w * k + add])] as unknown as ExpressionSpecification;
    const routeLine = (id: string, ph: number, paint: Record<string, unknown>) =>
      this.map.addLayer(
        {
          id,
          type: 'line',
          source: 'route',
          filter: ['==', ['get', 'ph'], ph],
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint,
        } as LayerSpecification,
        below
      );
    // Later steps first, so where the loop re-sweeps an early street the near step wins.
    for (const ph of [2, 1] as const) {
      const s = ROUTE_STEP[ph];
      routeLine(`route-p${ph}`, ph, { 'line-color': mixHex(BASE[t].roadMinor, ink, s.ink), 'line-width': routeW(s.width) });
    }
    // Only the next few minutes get a hairline casing, so they lift cleanly off the road.
    routeLine('route-p0-case', 0, { 'line-color': BASE[t].halo, 'line-width': routeW(1, 2), 'line-opacity': 0.9 });
    routeLine('route-p0', 0, { 'line-color': ink, 'line-width': routeW(1) });
    // Where each later step begins: just its minute, small and quiet, and only on the flat map.
    this.map.addLayer({
      id: 'route-marks',
      type: 'symbol',
      source: 'route-marks',
      minzoom: 14,
      layout: {
        'text-field': ['get', 'text'],
        'text-font': LABEL_FONT,
        'text-size': 10.5,
        'text-anchor': 'left',
        'text-offset': [0.7, 0],
        'text-padding': 4,
      },
      paint: { 'text-color': t === 'dark' ? '#A0A8AE' : '#5A636A', 'text-halo-color': BASE[t].halo, 'text-halo-width': 2 },
    });

    // Relative durations written on the curbs when close in.
    this.map.addLayer({
      id: 'curb-labels',
      type: 'symbol',
      source: 'curbs',
      minzoom: 16.2,
      filter: ['all', ['==', ['get', 'k'], 4], ['!=', ['get', 'lbl'], '']],
      layout: {
        'symbol-placement': 'line-center',
        'text-field': ['get', 'lbl'],
        'text-font': LABEL_FONT,
        'text-size': ['interpolate', ['linear'], ['zoom'], 16.2, 10, 19, 12.5],
        'text-padding': 6,
        'text-max-angle': 35,
        'text-offset': [0, -0.9],
      },
      paint: {
        'text-color': t === 'dark' ? '#B9C0C4' : '#3E464C',
        'text-halo-color': BASE[t].halo,
        'text-halo-width': 1.6,
      },
    });

    this.map.addLayer({
      id: 'walk-label',
      type: 'symbol',
      source: 'walk-label',
      layout: {
        'text-field': ['get', 'text'],
        'text-font': LABEL_FONT,
        'text-size': 11,
        'text-offset': [0, -0.2],
        'text-allow-overlap': true,
      },
      paint: { 'text-color': t === 'dark' ? '#A0A8AE' : '#5A636A', 'text-halo-color': BASE[t].halo, 'text-halo-width': 2 },
    });

    this.ready = true;
    this.applyPaint();
    this.pushCurbs();
    this.setSelected(this.selectedId);
    this.drawWalk();
    this.renderRoute();
    if (this.gps) this.drawAccuracy();
    this.syncTrailAnim();
  }

  /** Fixed 0..1 expression: the scale lives in each feature's x, so changing it never restyles. */
  private rampExpr(): ExpressionSpecification {
    return ['interpolate-lab', ['linear'], ['get', 'x'], ...rampMapStops(this.theme)] as unknown as ExpressionSpecification;
  }

  /**
   * Road-bed width: the bed's real curb-to-curb width (`rw`, metres) converted to pixels at each
   * zoom, so it fills the asphalt exactly. A floor keeps it legible zoomed out, where the curbs
   * nearly touch: there it shows as a band around them. `pad` adds px per zoom stop (same stops as
   * the floor); `scale` takes a share of the whole (the sheen and glints run down the middle).
   */
  private bedWidth(pad?: [number, number][], scale = 1): ExpressionSpecification {
    const floor: [number, number][] = [
      [12, 6],
      [14, 8],
      [15, 9],
      [16.5, 11],
      [18, 12],
      [20, 12],
    ];
    const stops = floor.flatMap(([z, min]) => {
      let e: ExpressionSpecification = ['*', ['get', 'rw'], PX_PER_M_Z0 * 2 ** z];
      const add = pad?.find(([pz]) => pz === z)?.[1] ?? 0;
      if (add) e = ['+', e, add];
      e = ['max', min, e];
      if (scale !== 1) e = ['*', scale, e];
      return [z, e];
    });
    return ['interpolate', ['exponential', 2], ['zoom'], ...stops] as unknown as ExpressionSpecification;
  }

  // ---------------------------------------------------------------- the driven trail
  /**
   * A trail colour whose alpha is the bed's trail factor `f`. This is how the late fade reaches
   * every trail layer (final opacity = line-opacity × f) while line-opacity itself stays a plain
   * number: MapLibre re-lays-out the whole source whenever a data-driven paint value changes, so
   * the animation may only ever touch constant line-opacity / line-blur. Set once per colour.
   */
  private trailRgba(hex: string): ExpressionSpecification {
    const ch = (i: number) => parseInt(hex.slice(i, i + 2), 16);
    return ['rgba', ch(1), ch(3), ch(5), ['get', 'f']];
  }

  /**
   * Each trail layer's colour: halo and body in the hue, sheen in the sheen tint. Glints are the
   * brightest thing on the trail: on dark the sheen already is near-white; on light it sits too
   * close to the pale glaze, so it's pushed halfway to white to flash clearly as it passes.
   */
  private trailLayerColor(id: (typeof TRAIL_LAYERS)[number], color: TrailColor): ExpressionSpecification {
    const pal = TRAIL_PALETTE[color][this.theme];
    if (id === 'visited-halo' || id === 'visited-body') return this.trailRgba(pal.color);
    if (id === 'visited-sheen' || this.theme === 'dark') return this.trailRgba(pal.sheen);
    return this.trailRgba(mixHex(pal.sheen, '#FFFFFF', 0.55));
  }

  /**
   * The driven trail, strictly BELOW all curbs (above the basemap roadbed) so curbs keep 100% of
   * their exact colour:
   *   halo   soft inner bloom on the road asphalt behind the opaque curbs
   *   body   the coloured glass glaze filling the road lane between the two curbs
   *   sheen  a narrow, softened highlight down the middle: the gloss that makes it read as shiny
   *   glint  a / b / c, Flow only: short bright dashes, cross-faded in turn so light travels
   */
  private addTrailLayers(below: string | undefined): void {
    const color = (id: (typeof TRAIL_LAYERS)[number]) => this.trailLayerColor(id, this.trailColor);
    const lv = this.trailLevels(null);
    const instant = { duration: 0, delay: 0 };
    const layer = (id: string, paint: Record<string, unknown>, visible = true, cap: 'butt' | 'round' = 'butt') =>
      this.map.addLayer(
        {
          id,
          type: 'line',
          source: 'trail',
          layout: { 'line-cap': cap, 'line-join': 'round', visibility: visible ? 'visible' : 'none' },
          // Animated values are set ~24×/s: no 300 ms default transition smearing them.
          paint: { ...paint, 'line-opacity-transition': instant, 'line-blur-transition': instant },
        } as LayerSpecification,
        below
      );
    layer('visited-halo', {
      'line-color': color('visited-halo'),
      'line-width': this.bedWidth(HALO_PAD_PX),
      'line-blur': lv.haloBlur,
      'line-opacity': lv.halo,
    });
    layer('visited-body', {
      'line-color': color('visited-body'),
      'line-width': this.bedWidth(BODY_PAD_PX),
      'line-opacity': lv.body,
    });
    layer('visited-sheen', {
      'line-color': color('visited-sheen'),
      'line-width': this.bedWidth(undefined, 0.38),
      'line-blur': 1.2,
      'line-opacity': lv.sheen,
    });
    (['a', 'b', 'c'] as const).forEach((k, i) =>
      layer(
        `visited-glint-${k}`,
        {
          'line-color': color(`visited-glint-${k}`),
          'line-width': this.bedWidth(undefined, 0.5),
          'line-dasharray': GLINT_DASH[k],
          'line-blur': 1.3,
          'line-opacity': lv.glint[i],
        },
        this.trailEffect === 'flow'
      )
    );
    this.trailPainted.clear();
  }

  /**
   * Layer strengths for the active finish at time `now` (ms), or its resting look for `null`
   * (Glow, Reduce Motion, a hidden page). All are multiplied by `f` through the colour's alpha.
   *   shimmer  w = ½ − ½·cos(2π·t / 2.8 s), a calm 0 → 1 → 0 breath. The sheen swells
   *            0.35 → 1.2× its base, the halo 0.55 → 1.3× with its blur 3.5 → 6.5 px.
   *   flow     φ = t / 1.5 s. Glint k (0, 1, 2) is lit by ((1 + cos 2π(φ − k/3)) / 2)³: each peaks
   *            in turn, a third of a period apart, and the cube keeps one clearly brightest at a
   *            time, so light slides 3 line-widths forward per step, one dash period per 1.5 s.
   *            The steady sheen dims to half, so the moving light is what catches the eye.
   */
  private trailLevels(now: number | null): { halo: number; haloBlur: number; body: number; sheen: number; glint: [number, number, number] } {
    const A = TRAIL_ALPHA[this.theme];
    const e = this.trailEffect;
    if (e === 'shimmer') {
      const w = now === null ? 0.6 : 0.5 - 0.5 * Math.cos((2 * Math.PI * now) / SHIMMER_MS);
      return {
        halo: Math.min(1, A.halo * (0.5 + 0.65 * w)),
        haloBlur: 2 + 2.2 * w,
        body: A.body,
        sheen: Math.min(1, A.sheen * (0.35 + 0.85 * w)),
        glint: [0, 0, 0],
      };
    }
    if (e === 'flow') {
      // At rest (Reduce Motion, hidden) one set of glints stays lit, so Flow still reads as Flow.
      const phi = now === null ? 0 : now / FLOW_MS;
      const g = (k: number) => A.glint * ((1 + Math.cos(2 * Math.PI * (phi - k / 3))) / 2) ** 3;
      return { halo: A.halo * 0.75, haloBlur: 2.8, body: A.body, sheen: A.sheen * 0.5, glint: [g(0), g(1), g(2)] };
    }
    return { halo: A.halo * 0.85, haloBlur: 3, body: A.body, sheen: A.sheen, glint: [0, 0, 0] };
  }

  /** Last value set per `layer|property`, so a frame only touches what moved. */
  private trailPainted = new Map<string, number>();

  private paintTrail(now: number | null): void {
    if (!this.ready || !this.map.getLayer('visited-body')) return;
    const lv = this.trailLevels(now);
    const set = (layer: string, prop: 'line-opacity' | 'line-blur', v: number) => {
      const key = `${layer}|${prop}`;
      const r = Math.round(v * 100) / 100;
      if (this.trailPainted.get(key) === r) return;
      this.trailPainted.set(key, r);
      this.map.setPaintProperty(layer, prop, r);
    };
    set('visited-halo', 'line-opacity', lv.halo);
    set('visited-halo', 'line-blur', lv.haloBlur);
    set('visited-body', 'line-opacity', lv.body);
    set('visited-sheen', 'line-opacity', lv.sheen);
    set('visited-glint-a', 'line-opacity', lv.glint[0]);
    set('visited-glint-b', 'line-opacity', lv.glint[1]);
    set('visited-glint-c', 'line-opacity', lv.glint[2]);
  }

  /**
   * Run the trail animation only while it can be seen and has something to animate: Shimmer or
   * Flow, at least one driven block, page visible, map ready, Reduce Motion off. Anything else
   * stops the loop and leaves the finish at rest (zero idle GPU).
   */
  private syncTrailAnim(): void {
    const want =
      this.ready &&
      this.trailEffect !== 'glow' &&
      this.hasTrail &&
      !document.hidden &&
      !this.reducedMotion.matches &&
      !!this.map.getLayer('visited-body');
    if (want && !this.trailRaf) {
      this.trailLastPaint = 0;
      this.trailRaf = requestAnimationFrame(this.trailTick);
    } else if (!want && this.trailRaf) {
      cancelAnimationFrame(this.trailRaf);
      this.trailRaf = 0;
      this.paintTrail(null);
    }
  }

  /** One animation frame, throttled to ~24 fps: paint constants only, never the GeoJSON. */
  private readonly trailTick = (now: number): void => {
    this.trailRaf = requestAnimationFrame(this.trailTick);
    if (now - this.trailLastPaint < TRAIL_FRAME_MS) return;
    this.trailLastPaint = now;
    this.paintTrail(now);
  };

  /** Switch the trail's hue and finish on the spot: paint and visibility only, no data push. */
  public setTrailStyle(color: TrailColor, effect: TrailEffect): void {
    const recolor = color !== this.trailColor;
    this.trailColor = color;
    this.trailEffect = effect;
    if (this.ready && this.map.getLayer('visited-body')) {
      if (recolor) for (const id of TRAIL_LAYERS) this.map.setPaintProperty(id, 'line-color', this.trailLayerColor(id, color));
      for (const k of ['a', 'b', 'c']) this.map.setLayoutProperty(`visited-glint-${k}`, 'visibility', effect === 'flow' ? 'visible' : 'none');
      // Restart from rest, so no stale frame of the old finish lingers.
      if (this.trailRaf) {
        cancelAnimationFrame(this.trailRaf);
        this.trailRaf = 0;
      }
      this.paintTrail(null);
    }
    this.syncTrailAnim();
  }

  /** Tear down: stop every animation, drop document listeners, free the GL context. */
  public destroy(): void {
    cancelAnimationFrame(this.trailRaf);
    this.trailRaf = 0;
    cancelAnimationFrame(this.gpsAnim);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.reducedMotion.removeEventListener?.('change', this.onVisibility);
    this.ready = false;
    this.map.remove();
  }

  private applyPaint(): void {
    if (!this.ready || !this.map.getLayer('curbs-ramp')) return;
    const exp = this.heat?.experimental ?? false;
    const k = this.theme === 'light' ? 1.15 : 1;
    // On the 0..1 ramp: orange short stays are medium-thin (still a touch heavier than the muted
    // red), full green is confident. Outside the walk ring everything quiets.
    const byX = (a: number, b: number, c: number): ExpressionSpecification => [
      'interpolate',
      ['linear'],
      ['get', 'x'],
      0,
      a,
      0.55,
      b,
      1,
      c,
    ];
    const bySp = (a: number, b: number, c: number): ExpressionSpecification => [
      'interpolate',
      ['linear'],
      ['get', 'sp'],
      0,
      a,
      10,
      b,
      24,
      c,
    ];
    const stopsAt: [number, ExpressionSpecification][] = exp
      ? [[12, bySp(1.3, 2.2, 3.1)], [14.5, bySp(2.3, 4.4, 6.6)], [16.5, bySp(3.6, 6.4, 9.4)], [19, bySp(5.4, 9.2, 13.2)]]
      : [[12, byX(1.3, 2.0 * k, 2.7 * k)], [14.5, byX(2.3, 3.9 * k, 5.0 * k)], [16.5, byX(3.8, 6.0 * k, 7.4 * k)], [19, byX(5.6, 8.8 * k, 10.6 * k)]];
    const width = ['interpolate', ['linear'], ['zoom'], ...stopsAt.flat()] as unknown as ExpressionSpecification;
    // Full opacity inside the walk radius so zero trail glow can bleed through from underneath.
    const opacity: ExpressionSpecification = ['case', ['==', ['get', 'w'], 1], 1, 0.3];
    this.map.setPaintProperty('curbs-ramp', 'line-color', this.rampExpr());
    this.map.setPaintProperty('curbs-ramp', 'line-width', width);
    this.map.setPaintProperty('curbs-ramp', 'line-opacity', opacity);
  }

  // ---------------------------------------------------------------- data
  public updateHeatmap(evals: EvalResult[], opts: HeatOptions): void {
    if (!this.data || !this.fc) return;
    this.evals = evals;
    this.heat = opts;
    const bfs = this.data.blockfaces;
    const dest = opts.dest;
    const cosLat = Math.cos(((dest?.lat ?? 37.77) * Math.PI) / 180);
    const r2 = opts.walkMeters * opts.walkMeters;
    const target = opts.targetHours;
    const scale: RampScale = { ceilingHours: opts.ceilingHours, targetHours: target };
    const minSpaces = opts.experimental ? opts.minSpaces : 0;

    for (let i = 0; i < bfs.length; i++) {
      const bf = bfs[i];
      const ev = evals[i];
      const p = this.fc.features[i].properties as Record<string, unknown>;
      const k = curbRole(ev, bf.sp, target, minSpaces);
      const x = k === 4 ? rampX(ev.hours, scale) : 0;
      let w = 1;
      if (dest) {
        const dx = (ev.midLon - dest.lon) * 111320 * cosLat;
        const dy = (ev.midLat - dest.lat) * 110540;
        w = dx * dx + dy * dy <= r2 ? 1 : 0;
      }
      p.k = k;
      p.x = Math.round(x * 1000) / 1000;
      p.w = w;
      p.sp = bf.sp >= 0 ? bf.sp : 6;
      p.lbl = ev.tier >= 0 && ev.hours > 0.01 ? (ev.noPostedSweep && ev.moveByMs === null ? 'No sweep' : durationShort(ev.hours)) : '';
    }
    this.pushCurbs();
    this.applyPaint();
  }

  private pushCurbs(): void {
    if (!this.ready || !this.fc) return;
    (this.map.getSource('curbs') as GeoJSONSource | undefined)?.setData(this.fc);
  }

  public setSelected(id: number | null): void {
    this.selectedId = id;
    if (!this.ready) return;
    const f: ExpressionSpecification = ['==', ['get', 'id'], id ?? -1];
    this.map.setFilter('curb-sel-case', f);
    this.map.setFilter('curb-sel-core', f);
    this.applyLabelFilter();
  }

  /**
   * Which curbs get their duration written on them. With a curb selected, only its own.
   * Tilted for driving, only curbs inside the walk ring: the far blocks toward the horizon
   * stay unlabeled so the road ahead reads calmly.
   */
  private applyLabelFilter(): void {
    if (!this.ready || !this.map.getLayer('curb-labels')) return;
    const hasLabel: ExpressionSpecification = ['!=', ['get', 'lbl'], ''];
    // Labels only advertise curbs you haven't checked yet.
    const fresh: ExpressionSpecification = ['==', ['get', 'v'], 0];
    let f: ExpressionSpecification;
    if (this.selectedId !== null) f = ['all', ['==', ['get', 'id'], this.selectedId], hasLabel];
    else if (this.calmLabels && this.walk) f = ['all', ['==', ['get', 'k'], 4], ['==', ['get', 'w'], 1], fresh, hasLabel];
    else f = ['all', ['==', ['get', 'k'], 4], fresh, hasLabel];
    this.map.setFilter('curb-labels', f);
    this.map.setLayoutProperty('curb-labels', 'text-padding', this.calmLabels ? 26 : 6);
    this.map.setLayerZoomRange('curb-labels', this.calmLabels ? 16.4 : 16.2, 24);
    // Driving, tilted: the bar already says what's next; minute marks would only crowd the road.
    if (this.map.getLayer('route-marks')) this.map.setLayoutProperty('route-marks', 'visibility', this.calmLabels ? 'none' : 'visible');
  }

  /** Switch label density with the camera tilt (driving view, or a two-finger tilt). */
  private syncLabelDensity(): void {
    const calm = this.map.getPitch() > 20;
    if (calm === this.calmLabels) return;
    this.calmLabels = calm;
    this.applyLabelFilter();
  }

  // ---------------------------------------------------------------- destination & walk ring
  public setDestination(dest: { lon: number; lat: number } | null, walkMinutes: number, walkMeters: number): void {
    const hadWalk = this.walk !== null;
    this.walk = dest ? { lon: dest.lon, lat: dest.lat, meters: walkMeters, minutes: walkMinutes } : null;
    if (hadWalk !== (this.walk !== null)) this.applyLabelFilter();
    if (!dest) {
      this.destMarker?.remove();
      this.destMarker = null;
    } else {
      if (!this.destMarker) {
        const el = document.createElement('div');
        el.className = 'mk-dest';
        el.innerHTML = '<span></span>';
        this.destMarker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([dest.lon, dest.lat]).addTo(this.map);
      } else this.destMarker.setLngLat([dest.lon, dest.lat]);
    }
    this.drawWalk();
  }

  private drawWalk(): void {
    if (!this.ready) return;
    const ring = this.map.getSource('walk') as GeoJSONSource | undefined;
    const label = this.map.getSource('walk-label') as GeoJSONSource | undefined;
    if (!this.walk) {
      ring?.setData({ type: 'FeatureCollection', features: [] });
      label?.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    const { lon, lat, meters, minutes } = this.walk;
    ring?.setData({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: circle(lon, lat, meters) } }],
    });
    label?.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { text: `${minutes} min walk` },
          geometry: { type: 'Point', coordinates: [lon, lat + meters / 110540] },
        },
      ],
    });
  }

  // ---------------------------------------------------------------- GPS, car, route
  /**
   * Place the location puck. `animMs` glides it from where it is drawn now, in step with a
   * follow camera of the same duration, so the car holds still on screen instead of hopping
   * once per fix. `nav` swaps the dot for a driving arrow that lies flat on the street.
   */
  public setGps(
    lon: number,
    lat: number,
    heading: number | null,
    accuracy: number,
    opts: { nav?: boolean; animMs?: number } = {}
  ): void {
    const nav = !!opts.nav && heading !== null;
    this.gps = { lon, lat, heading, accuracy, nav };
    if (!this.gpsMarker) {
      const el = document.createElement('div');
      el.className = 'mk-gps';
      el.innerHTML =
        '<i class="mk-gps-cone"></i><i class="mk-gps-dot"></i>' +
        '<svg class="mk-gps-nav" width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><path d="M15 3.5l9 22-9-5.2-9 5.2z"/></svg>';
      el.setAttribute('aria-label', 'You');
      this.gpsEl = el;
      this.gpsMarker = new maplibregl.Marker({ element: el, anchor: 'center', rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat([lon, lat])
        .addTo(this.map);
      this.gpsShown = { lon, lat, rot: heading ?? 0 };
    }
    const el = this.gpsEl!;
    el.classList.toggle('has-heading', heading !== null && Number.isFinite(heading));
    el.classList.toggle('nav', nav);

    cancelAnimationFrame(this.gpsAnim);
    const from = this.gpsShown ?? { lon, lat, rot: heading ?? 0 };
    const toRot = heading ?? from.rot;
    const dRot = ((toRot - from.rot + 540) % 360) - 180; // shortest way round
    const ms = opts.animMs ?? 0;
    const place = (k: number) => {
      const p = { lon: from.lon + (lon - from.lon) * k, lat: from.lat + (lat - from.lat) * k, rot: (from.rot + dRot * k + 360) % 360 };
      this.gpsShown = p;
      this.gpsMarker!.setLngLat([p.lon, p.lat]).setRotation(p.rot);
    };
    if (ms <= 0) place(1);
    else {
      const t0 = performance.now();
      const step = (now: number) => {
        const k = Math.min(1, (now - t0) / ms);
        place(k);
        if (k < 1) this.gpsAnim = requestAnimationFrame(step);
      };
      this.gpsAnim = requestAnimationFrame(step);
    }
    this.drawAccuracy();
  }

  private drawAccuracy(): void {
    if (!this.ready || !this.gps) return;
    const { lon, lat, accuracy, nav } = this.gps;
    // While driving the arrow says enough; a ring trailing the glide would only smear.
    (this.map.getSource('gps-acc') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: nav
        ? []
        : [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'Polygon', coordinates: [circle(lon, lat, Math.max(8, Math.min(80, accuracy || 15)), 36)] },
            },
          ],
    });
  }

  /**
   * The driven trail: bfId → trail factor `f` (1 fresh … >0 nearly gone; see trailOpacityFactor).
   * Their blocks' beds carry the glowing trail; the curbs keep their colour and only lose their
   * duration label. Curbs left off it read as fresh again. `f` is quantised to 1/20 steps (floor
   * 0.05, so a curb stays on the trail until the caller drops it), which keeps a fading trail to a
   * handful of small diffs.
   */
  public setSeen(trail: Map<number, number>): void {
    const next = new Map<number, number>();
    for (const [id, f] of trail) if (f > 0) next.set(id, Math.max(0.05, Math.round(Math.min(1, f) * 20) / 20));
    type Diff = { id: number; addOrUpdateProperties: { key: string; value: number }[] };
    const update: Diff[] = [];
    const setCurb = (id: number, v: 0 | 1, f: number) => {
      const i = this.featureIdx.get(id);
      if (i === undefined || !this.fc) return;
      const p = this.fc.features[i].properties as Record<string, unknown>;
      p.v = v;
      p.f = f;
      update.push({
        id,
        addOrUpdateProperties: [
          { key: 'v', value: v },
          { key: 'f', value: f },
        ],
      });
    };
    for (const id of this.seen.keys()) if (!next.has(id)) setCurb(id, 0, 1);
    for (const [id, f] of next) if (this.seen.get(id) !== f) setCurb(id, 1, f);
    this.seen = next;
    if (!update.length || !this.ready) return;
    try {
      (this.map.getSource('curbs') as GeoJSONSource | undefined)?.updateData({ update });
    } catch {
      this.pushCurbs();
    }
  }

  /**
   * Update the continuous driven trail behind the car arrow. Contiguous segments sharing the
   * same quantized fade factor `f` (0.05 steps) and street width merge into one smooth polyline
   * with zero joint seams; each segment fades individually along the late-fade curve.
   */
  public setTrail(points: TrailPoint[], fadeMs: number, now: number): void {
    const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
    let curCoords: Pt[] | null = null;
    let curF = -1;
    let curRw = -1;

    const flush = () => {
      if (curCoords && curCoords.length >= 2) {
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: curCoords },
          properties: { rw: curRw, f: curF },
        });
      }
      curCoords = null;
      curF = -1;
      curRw = -1;
    };

    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (b.brk || distM([a.lon, a.lat], [b.lon, b.lat]) > 90) {
        flush();
        continue;
      }
      const rawF = trailOpacityFactor(now - b.ts, fadeMs);
      if (rawF <= 0) {
        flush();
        continue;
      }
      const f = Math.max(0.05, Math.round(rawF * 20) / 20);
      // Coarse width bins keep normal SF streets in ONE continuous polyline through 90° turns
      // so corners stay smoothly rounded with zero butt-cap notches.
      const rw = b.rw <= 7 ? 7 : b.rw <= 14.5 ? 11 : 16;
      if (curCoords && curF === f && curRw === rw) {
        curCoords.push([b.lon, b.lat]);
      } else {
        flush();
        curF = f;
        curRw = rw;
        curCoords = [
          [a.lon, a.lat],
          [b.lon, b.lat],
        ];
      }
    }
    flush();

    this.trailFc = { type: 'FeatureCollection', features };
    this.hasTrail = features.length > 0;
    if (this.ready) (this.map.getSource('trail') as GeoJSONSource | undefined)?.setData(this.trailFc);
    this.syncTrailAnim();
  }

  public setParkedCar(rec: ParkedRecord | null): void {
    if (!rec) {
      this.carMarker?.remove();
      this.carMarker = null;
      return;
    }
    if (!this.carMarker) {
      const el = document.createElement('div');
      el.className = 'mk-car';
      el.textContent = 'P';
      el.setAttribute('aria-label', 'Your car');
      this.carMarker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([rec.lon, rec.lat]).addTo(this.map);
    } else this.carMarker.setLngLat([rec.lon, rec.lat]);
  }

  public setRoute(route: DetailedCruisingRoute | null): void {
    this.route = route;
    this.routeTrim = null;
    this.renderRoute();
  }

  /** Erase the driven portion of the planned optimal path right behind the moving arrow. */
  public setRouteTrim(i: number, u: number): void {
    if (!this.route) return;
    if (this.routeTrim && this.routeTrim.i === i && Math.abs(this.routeTrim.u - u) < 0.015) return;
    this.routeTrim = { i, u: Math.max(0, Math.min(1, u)) };
    this.renderRoute();
  }

  private renderRoute(): void {
    if (!this.ready) return;
    const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
    const src = this.map.getSource('route') as GeoJSONSource | undefined;
    const marks = this.map.getSource('route-marks') as GeoJSONSource | undefined;
    const route = this.route;
    if (!route || route.coordinates.length < 2) {
      src?.setData(empty);
      marks?.setData(empty);
      return;
    }
    const phases = route.phases.length ? route.phases : [{ startMin: 0, coordinates: route.coordinates }];
    const trim = this.routeTrim;
    const lines: GeoJSON.Feature[] = [];
    const markFeats: GeoJSON.Feature[] = [];

    let offset = 0;
    for (let idx = 0; idx < phases.length; idx++) {
      const p = phases[idx];
      const len = p.coordinates.length;
      const endIdx = offset + len - 1;
      let coords: [number, number][] | null = p.coordinates;

      if (trim) {
        if (trim.i >= endIdx) {
          coords = null;
        } else if (trim.i >= offset) {
          const li = trim.i - offset;
          const a = p.coordinates[li];
          const b = p.coordinates[li + 1];
          const head: [number, number] = [a[0] + (b[0] - a[0]) * trim.u, a[1] + (b[1] - a[1]) * trim.u];
          coords = [head, ...p.coordinates.slice(li + 1)];
        }
      }

      if (coords && coords.length >= 2) {
        lines.push({
          type: 'Feature',
          properties: { ph: Math.min(2, idx) },
          geometry: { type: 'LineString', coordinates: coords },
        });
        if (idx > 0 && (!trim || trim.i < offset)) {
          markFeats.push({
            type: 'Feature',
            properties: { text: `${p.startMin} min` },
            geometry: { type: 'Point', coordinates: p.coordinates[0] },
          });
        }
      }
      offset = endIdx;
    }

    // Later phases first, so where the loop re-sweeps an early street the bold first pass wins.
    lines.reverse();
    src?.setData({ type: 'FeatureCollection', features: lines });
    marks?.setData({ type: 'FeatureCollection', features: markFeats });
  }

  // ---------------------------------------------------------------- camera
  // The map's persistent padding is the part of the screen the map can actually be seen
  // through: below the status bar, above the sheet. Every camera move passes its padding
  // explicitly, so "centre" always means the centre of what the driver can see. Driving
  // adds extra top padding, which pushes the car down and the road ahead into view.

  /** Visible map area: the map's resting padding. */
  public basePadding(): Pad {
    return { top: this.topInset, bottom: this.bottomInset, left: 0, right: 0 };
  }

  /**
   * Padding for following the car. Heading-up puts the car ~65% of the way down the
   * visible map, so about two thirds of what you see is the road in front of the bumper.
   */
  public followPadding(driving: boolean): Pad {
    const h = this.map.getContainer().clientHeight;
    const visible = Math.max(0, h - this.topInset - this.bottomInset);
    return { top: this.topInset + (driving ? Math.round(visible * 0.3) : 0), bottom: this.bottomInset, left: 0, right: 0 };
  }

  /**
   * Re-base the padding on the visible area without moving anything on screen: the
   * centre jumps to whatever already sits at the new padded centre. Deferred while the
   * map is moving so it never interrupts a finger or an animation.
   */
  public syncPadding(): void {
    const want = this.basePadding();
    const cur = this.map.getPadding();
    if (cur.top === want.top && cur.bottom === want.bottom && cur.left === want.left && cur.right === want.right) {
      this.padDirty = false;
      return;
    }
    if (this.map.isMoving()) {
      this.padDirty = true;
      return;
    }
    this.padDirty = false;
    const c = this.map.getContainer();
    const at = this.map.unproject([(c.clientWidth + want.left - want.right) / 2, (c.clientHeight + want.top - want.bottom) / 2]);
    this.map.jumpTo({ center: at, padding: want });
  }

  private padDirty = false;
  public syncPaddingIfDirty(): void {
    if (this.padDirty) this.syncPadding();
  }

  /** Keep the car locked in view. Linear easing over the gap between fixes reads as continuous motion. */
  public follow(
    lon: number,
    lat: number,
    o: { driving: boolean; bearing?: number; pitch?: number; zoom?: number; duration: number; linear?: boolean }
  ): void {
    this.padDirty = false;
    this.map.easeTo({
      center: [lon, lat],
      zoom: o.zoom ?? this.map.getZoom(),
      bearing: o.bearing ?? this.map.getBearing(),
      pitch: o.pitch ?? this.map.getPitch(),
      padding: this.followPadding(o.driving),
      duration: o.duration,
      // Spread, never `easing: undefined`: MapLibre would take the undefined over its default.
      ...(o.linear ? { easing: (t: number) => t } : {}),
      essential: true,
    });
  }

  public flyTo(lon: number, lat: number, zoom = 15.6, bearing?: number, duration = 650): void {
    this.map.easeTo({
      center: [lon, lat],
      zoom: Math.max(this.map.getZoom(), zoom),
      bearing: bearing ?? this.map.getBearing(),
      padding: this.basePadding(),
      duration,
    });
  }

  /** Back to a flat, north-up map around the same spot. */
  public flatten(duration = 450): void {
    this.map.easeTo({ bearing: 0, pitch: 0, padding: this.basePadding(), duration });
  }

  public fitCoords(coords: [number, number][], maxZoom = 16.2, duration = 650): void {
    if (coords.length === 0) return;
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const [lon, lat] of coords) {
      a = Math.min(a, lon);
      b = Math.min(b, lat);
      c = Math.max(c, lon);
      d = Math.max(d, lat);
    }
    // fitBounds adds its padding to the map's own, so re-base first and pass only the margin.
    this.map.stop();
    this.syncPadding();
    this.map.fitBounds(
      [
        [a, b],
        [c, d],
      ],
      { padding: 24, maxZoom, duration, bearing: this.map.getBearing() }
    );
  }
}
