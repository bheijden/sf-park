import type { Destination, ParkingDataset } from './types';
import { computeBlockfaceMidpoint } from './parkingEngine';

export interface SearchSuggestion extends Destination {
  source: 'saved' | 'local' | 'online';
}

interface LocalEntry {
  key: string;
  label: string;
  sublabel: string;
  lon: number;
  lat: number;
}

/**
 * Fast offline SF street / intersection / neighborhood search index built directly
 * from sf_parking.json, paired with optional live Photon (OSM) geocoding for exact
 * San Francisco street addresses (no API key required).
 */
export class SfGeocoder {
  private entries: LocalEntry[] = [];

  buildLocalIndex(data: ParkingDataset): void {
    const seen = new Set<string>();
    const nhoodAccum = new Map<string, { lon: number; lat: number; n: number }>();
    const out: LocalEntry[] = [];

    for (const bf of data.blockfaces) {
      const name = data.names[bf.ni];
      const nhood = data.nhoods[bf.nh];
      const [lon, lat] = computeBlockfaceMidpoint(bf);

      // Accumulate neighborhood centroids
      const acc = nhoodAccum.get(nhood);
      if (acc) {
        acc.lon += lon;
        acc.lat += lat;
        acc.n += 1;
      } else {
        nhoodAccum.set(nhood, { lon, lat, n: 1 });
      }

      // Deduplicate by (streetName, limits)
      const dedupKey = `${name}|${bf.lim}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const label = bf.lim ? `${name} (${bf.lim})` : name;
      out.push({
        key: `${name} ${bf.lim} ${nhood}`.toLowerCase(),
        label,
        sublabel: nhood,
        lon,
        lat,
      });
    }

    for (const [nh, acc] of nhoodAccum.entries()) {
      out.unshift({
        key: nh.toLowerCase(),
        label: nh,
        sublabel: 'San Francisco neighborhood',
        lon: acc.lon / acc.n,
        lat: acc.lat / acc.n,
      });
    }

    this.entries = out;
  }

  searchLocal(query: string, limit = 6): SearchSuggestion[] {
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/[\s,&@/]+/)
      .filter(Boolean);
    if (tokens.length === 0) return [];

    const scored: { score: number; entry: LocalEntry }[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      let matchedAll = true;
      let score = 0;
      for (let t = 0; t < tokens.length; t++) {
        const idx = e.key.indexOf(tokens[t]);
        if (idx === -1) {
          matchedAll = false;
          break;
        }
        score += idx === 0 ? 10 : 3;
      }
      if (matchedAll) {
        // Favor neighborhoods & shorter exact matches
        if (e.sublabel === 'San Francisco neighborhood') score += 6;
        scored.push({ score, entry: e });
        if (scored.length > 80) break;
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map(({ entry }) => ({
      label: entry.label,
      sublabel: entry.sublabel,
      lon: entry.lon,
      lat: entry.lat,
      source: 'local',
    }));
  }

  async searchOnline(query: string, signal?: AbortSignal): Promise<SearchSuggestion[]> {
    const q = query.trim();
    if (q.length < 3) return [];
    // Photon (Komoot OSM) — free, no API key, CORS-friendly, bounded to SF!
    const url =
      'https://photon.komoot.io/api/?' +
      new URLSearchParams({
        q: `${q}, San Francisco`,
        lat: '37.7749',
        lon: '-122.4194',
        bbox: '-122.52,37.70,-122.35,37.82',
        limit: '5',
      }).toString();

    try {
      const resp = await fetch(url, { signal });
      if (!resp.ok) return [];
      const json = (await resp.json()) as {
        features?: Array<{
          geometry: { coordinates: [number, number] };
          properties: {
            name?: string;
            housenumber?: string;
            street?: string;
            district?: string;
            city?: string;
          };
        }>;
      };
      const out: SearchSuggestion[] = [];
      for (const f of json.features || []) {
        const [lon, lat] = f.geometry.coordinates;
        if (lon < -122.53 || lon > -122.34 || lat < 37.69 || lat > 37.83) continue;
        const p = f.properties;
        const addr = [p.housenumber, p.street].filter(Boolean).join(' ');
        const label = p.name && addr && p.name !== addr ? `${p.name} · ${addr}` : addr || p.name || q;
        const sublabel = p.district || p.city || 'San Francisco';
        out.push({ label, sublabel, lon, lat, source: 'online' });
      }
      return out;
    } catch {
      return [];
    }
  }
}
