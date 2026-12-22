import maplibregl, {
  type ExpressionSpecification,
  type GeoJSONSource,
  type LayerSpecification,
  type Map as MlMap,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { EvalResult, ParkedRecord, ParkingDataset } from './types';
import type { DetailedCruisingRoute } from './cruisingRouter';
import { CHECKED, NO_DATA, PAID, TARGET_START, UNAVAILABLE, curbRole, rampMapStops, rampX, type RampScale, type ResolvedTheme } from './ramp';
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
type Pad = { top: number; bottom: number; left: number; right: number };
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
  /** Tilted driving view: fewer, calmer duration labels toward the horizon. */
  private calmLabels = false;
  private walk: { lon: number; lat: number; meters: number; minutes: number } | null = null;
  private gps: { lon: number; lat: number; heading: number | null; accuracy: number; nav: boolean } | null = null;
  /** Curbs already checked on this drive (feature property `v` = 1). */
  private seen = new Set<number>();
  /** Feature index by blockface id, for cheap per-curb diffs. */
  private featureIdx = new Map<number, number>();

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

    this.map.on('click', (e) => {
      if (!this.ready || !this.map.getLayer('curbs-hit')) return;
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
        properties: { id: bf.id, k: 1, x: 0, w: 1, sp: 6, lbl: '', v: this.seen.has(bf.id) ? 1 : 0 },
      };
      this.featureIdx.set(bf.id, i);
    });
    this.fc = { type: 'FeatureCollection', features };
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
    // Mapped, but not for you: a calm, thin brick red. Thinner and quieter than any curb on the
    // ramp, so the ones that work still lead the eye; red, so it never reads as missing data.
    curbLine('curbs-muted', ['==', ['get', 'k'], 0], {
      'line-color': UNAVAILABLE[t],
      'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.5, 15, 1, 17, 1.8, 19, 2.5],
      'line-opacity': t === 'dark' ? 0.62 : 0.58,
    });
    curbLine('curbs-paid', ['==', ['get', 'k'], 3], {
      'line-color': PAID[t],
      'line-dasharray': [2, 1.5],
      'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 15, 1.6, 17, 2.6, 19, 3.6],
      'line-opacity': ['case', ['==', ['get', 'w'], 1], 0.75, 0.35],
    });
    // Checked curbs: drawn below the fresh ones and never the same feature (v splits them),
    // so the dashes stay crisp. Width and opacity are set in applyPaint().
    curbLine(
      'curbs-seen',
      ['all', ['==', ['get', 'k'], 4], ['==', ['get', 'v'], 1]],
      // Long dashes survive the foreshortening of the tilted driving view.
      { 'line-color': CHECKED[t], 'line-width': 1.4, 'line-opacity': 0.85, 'line-dasharray': [3, 2] }
    );
    curbLine(
      'curbs-ramp',
      ['all', ['==', ['get', 'k'], 4], ['==', ['get', 'v'], 0]],
      { 'line-color': this.rampExpr(), 'line-width': 2, 'line-opacity': 0.9 },
      { layout: { 'line-cap': 'butt', 'line-join': 'round', 'line-sort-key': ['get', 'x'] } } as Partial<LayerSpecification>
    );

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

    // Experimental cruising loop, in three phases drawn in ink only (colour stays reserved for time):
    //   0–5 min  bold solid line with arrows cut into it: drive this first
    //   5–12 min medium line, quieter arrows
    //   12+ min  thin dashes: the outer ring and the re-sweep, for later
    const phase = (n: number): ExpressionSpecification => ['==', ['get', 'ph'], n];
    const routeLine = (id: string, filter: ExpressionSpecification, paint: Record<string, unknown>, cap: 'round' | 'butt' = 'round') =>
      this.map.addLayer(
        { id, type: 'line', source: 'route', filter, layout: { 'line-cap': cap, 'line-join': 'round' }, paint } as LayerSpecification,
        below
      );
    routeLine(
      'route-p3',
      phase(2),
      {
        'line-color': ink,
        'line-width': ['interpolate', ['linear'], ['zoom'], 13, 1.2, 17, 2.4],
        'line-opacity': t === 'dark' ? 0.6 : 0.62,
        'line-dasharray': [2, 2.2],
      },
      'butt'
    );
    routeLine('route-p2-case', phase(1), {
      'line-color': BASE[t].halo,
      'line-width': ['interpolate', ['linear'], ['zoom'], 13, 3.4, 17, 7.4],
      'line-opacity': 0.7,
    });
    routeLine('route-p2', phase(1), {
      'line-color': ink,
      'line-width': ['interpolate', ['linear'], ['zoom'], 13, 1.8, 17, 4],
      'line-opacity': t === 'dark' ? 0.78 : 0.72,
    });
    routeLine('route-p1-case', phase(0), {
      'line-color': BASE[t].halo,
      'line-width': ['interpolate', ['linear'], ['zoom'], 13, 4.6, 17, 10],
      'line-opacity': 0.85,
    });
    routeLine('route-p1', phase(0), {
      'line-color': ink,
      'line-width': ['interpolate', ['linear'], ['zoom'], 13, 2.6, 17, 6.4],
    });
    this.addRouteImages(ink, BASE[t].halo);
    const arrows = (id: string, filter: ExpressionSpecification, image: string, spacing: number, size: [number, number], opacity: number) =>
      this.map.addLayer({
        id,
        type: 'symbol',
        source: 'route',
        filter,
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': spacing,
          'icon-image': image,
          'icon-size': ['interpolate', ['linear'], ['zoom'], 13, size[0], 17, size[1]],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: { 'icon-opacity': opacity },
      });
    arrows('route-arrows-p3', phase(2), 'chevron', 150, [0.4, 0.62], 0.5);
    arrows('route-arrows-p2', phase(1), 'chevron', 110, [0.45, 0.72], 0.72);
    arrows('route-arrows-p1', phase(0), 'chevron-cut', 56, [0.55, 1], 1);
    // Where each later phase begins: a small ink tick and its minute mark.
    this.map.addLayer({
      id: 'route-marks',
      type: 'symbol',
      source: 'route-marks',
      layout: {
        'icon-image': 'route-tick',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.7, 17, 1],
        'icon-allow-overlap': true,
        'text-field': ['get', 'text'],
        'text-font': LABEL_FONT,
        'text-size': 11,
        'text-anchor': 'left',
        'text-offset': [0.9, 0],
        'text-allow-overlap': true,
        'text-optional': true,
      },
      paint: { 'text-color': ink, 'text-halo-color': BASE[t].halo, 'text-halo-width': 2 },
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
    this.setRoute(this.route);
    if (this.gps) this.drawAccuracy();
  }

  private addRouteImages(ink: string, halo: string): void {
    const draw = (name: string, size: number, paint: (g: CanvasRenderingContext2D) => void) => {
      if (this.map.hasImage(name)) this.map.removeImage(name);
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const g = c.getContext('2d');
      if (!g) return;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      paint(g);
      this.map.addImage(name, g.getImageData(0, 0, size, size), { pixelRatio: 2 });
    };
    // Ink chevron that sits on the thinner later-phase lines.
    draw('chevron', 32, (g) => {
      g.strokeStyle = ink;
      g.lineWidth = 4.5;
      g.beginPath();
      g.moveTo(11, 8);
      g.lineTo(21, 16);
      g.lineTo(11, 24);
      g.stroke();
    });
    // Chevron cut into the bold first-phase line, in the map's own background tone.
    draw('chevron-cut', 24, (g) => {
      g.strokeStyle = halo;
      g.lineWidth = 3.4;
      g.beginPath();
      g.moveTo(9, 6.5);
      g.lineTo(15, 12);
      g.lineTo(9, 17.5);
      g.stroke();
    });
    draw('route-tick', 24, (g) => {
      g.fillStyle = halo;
      g.beginPath();
      g.arc(12, 12, 8, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = ink;
      g.beginPath();
      g.arc(12, 12, 5, 0, Math.PI * 2);
      g.fill();
    });
  }

  /** Fixed 0..1 expression: the scale lives in each feature's x, so changing it never restyles. */
  private rampExpr(): ExpressionSpecification {
    return ['interpolate-lab', ['linear'], ['get', 'x'], ...rampMapStops(this.theme)] as unknown as ExpressionSpecification;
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
    const width: ExpressionSpecification = exp
      ? ['interpolate', ['linear'], ['zoom'], 12, bySp(0.8, 1.4, 2), 14.5, bySp(1.4, 2.8, 4.4), 16.5, bySp(2.2, 4.2, 6.4), 19, bySp(3.4, 6, 9)]
      : ['interpolate', ['linear'], ['zoom'], 12, byX(0.8, 1.3 * k, 1.7 * k), 14.5, byX(1.4, 2.5 * k, 3.1 * k), 16.5, byX(2.3, 3.8 * k, 4.6 * k), 19, byX(3.4, 5.6 * k, 6.6 * k)];
    const targetMode = this.heat?.targetHours != null;
    // Even the shortest qualifying stay stays clearly brighter than the muted red beside it.
    const base: ExpressionSpecification = targetMode
      ? ['interpolate', ['linear'], ['get', 'x'], TARGET_START, 0.88, 0.6, 0.96]
      : ['interpolate', ['linear'], ['get', 'x'], 0, this.theme === 'dark' ? 0.72 : 0.76, 0.2, 0.86, 0.45, 0.95];
    const opacity: ExpressionSpecification = ['*', base, ['case', ['==', ['get', 'w'], 1], 1, 0.3]];
    this.map.setPaintProperty('curbs-ramp', 'line-color', this.rampExpr());
    this.map.setPaintProperty('curbs-ramp', 'line-width', width);
    this.map.setPaintProperty('curbs-ramp', 'line-opacity', opacity);
    // Checked curbs are crossed off: one flat slate, a hair heavier than the muted red so the
    // dashes still read, well under half the weight of a fresh curb at every zoom.
    const seenWidth: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 12, 0.9, 14.5, 1.5, 16.5, 2.3, 19, 3.4];
    const seenOpacity: ExpressionSpecification = ['case', ['==', ['get', 'w'], 1], this.theme === 'dark' ? 0.9 : 0.92, 0.42];
    this.map.setPaintProperty('curbs-seen', 'line-width', seenWidth);
    this.map.setPaintProperty('curbs-seen', 'line-opacity', seenOpacity);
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
   * Curbs the car has just driven past: crossed off (thin slate dashes, no label) until
   * turnover makes them worth another look. Only the changed curbs go to the map, as a diff.
   */
  public setSeen(ids: Iterable<number>): void {
    const next = new Set(ids);
    const update: { id: number; addOrUpdateProperties: { key: string; value: number }[] }[] = [];
    const flip = (id: number, v: 0 | 1) => {
      const i = this.featureIdx.get(id);
      if (i === undefined || !this.fc) return;
      (this.fc.features[i].properties as Record<string, unknown>).v = v;
      update.push({ id, addOrUpdateProperties: [{ key: 'v', value: v }] });
    };
    for (const id of this.seen) if (!next.has(id)) flip(id, 0);
    for (const id of next) if (!this.seen.has(id)) flip(id, 1);
    this.seen = next;
    // Not ready: the next style load pushes the whole collection, `v` included.
    if (!update.length || !this.ready) return;
    const src = this.map.getSource('curbs') as GeoJSONSource | undefined;
    try {
      src?.updateData({ update });
    } catch {
      this.pushCurbs();
    }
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
    if (!this.ready) return;
    const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
    const src = this.map.getSource('route') as GeoJSONSource | undefined;
    const marks = this.map.getSource('route-marks') as GeoJSONSource | undefined;
    if (!route || route.coordinates.length < 2) {
      src?.setData(empty);
      marks?.setData(empty);
      return;
    }
    const phases = route.phases.length ? route.phases : [{ startMin: 0, coordinates: route.coordinates }];
    // Later phases first, so where the loop re-sweeps an early street the bold first pass wins.
    const lines: GeoJSON.Feature[] = phases
      .map((p, i) => ({
        type: 'Feature' as const,
        properties: { ph: Math.min(2, i) },
        geometry: { type: 'LineString' as const, coordinates: p.coordinates },
      }))
      .reverse();
    src?.setData({ type: 'FeatureCollection', features: lines });
    marks?.setData({
      type: 'FeatureCollection',
      features: phases.slice(1).map((p) => ({
        type: 'Feature',
        properties: { text: `${p.startMin} min` },
        geometry: { type: 'Point', coordinates: p.coordinates[0] },
      })),
    });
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
