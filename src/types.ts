export interface RawBlockface {
  id: number;
  cnn: string;
  rl: 'L' | 'R';
  bs: string;        // N, NE, E, SE, S, SW, W, NW
  ni: number;        // index into names[]
  nh: number;        // index into nhoods[]
  lim: string;       // cross-street limits
  len: number;       // length in meters
  c: number[];       // flat [lon0, lat0, lon1, lat1, ...]
  fn: number;        // from-node id
  tn: number;        // to-node id
  ow: 0 | 1 | 2;     // 0=two-way, 1=fn->tn, 2=tn->fn
  sp: number;        // estimated parking spaces on this side (-1 unknown)
  /** Street sweeping: [dayMask, startHr, endHr, weekMask, holidaysFlag] */
  sw?: [number, number, number, number, number][];
  /** Regulations: [type, daysMask, startMin, endMin, limitMin, rppAreas[]]
   *  type: 0=TimeLimited, 1=PayOrPermit, 2=NoParkingAnytime, 3=LimitedNoParking, 4=NoOvernight, 5=GovPermit */
  rg?: [number, number, number, number, number, string[]][];
  /** Meters: [daysMask, startMin, endMin, limitMin, rateCents, count] */
  mt?: [number, number, number, number, number, number][];
  /** Tow-away: [daysMask, startMin, endMin] */
  tw?: [number, number, number][];
  /** Set at load: this side faces the other roadway of a divided street (a median, not a curb) */
  md?: 1;
}

export interface ParkingDataset {
  meta: {
    built_at: string;
    scraped_at: string;
    blockface_count: number;
    rpp_areas: string[];
    node_count: number;
  };
  names: string[];
  nhoods: string[];
  blockfaces: RawBlockface[];
}

export type ParkingCategory =
  | 'unmapped'    // -2: 0 spaces (alley/driveway/median) or no rules & unknown supply
  | 'unregulated' // -1: positive spaces but no sweeping/RPP/meter data in DataSF
  | 'illegal'     //  0: cannot park now (tow, sweeping, no parking, gov permit)
  | 'metered'     //  1: paid meter active now
  | 'short'       //  2: < 4 hours
  | 'today'       //  3: 4h - 24h (move today / tomorrow morning)
  | 'days_1_6'    //  4: 1 - 6 days
  | 'days_7_plus';//  5: 7+ days (verified)

export type MoveReasonType =
  | 'no_data'
  | 'no_parking'
  | 'tow'
  | 'sweeping'
  | 'rpp_limit'
  | 'time_limit'
  | 'meter'
  | 'overnight'
  | 'gov_permit'
  | 'clear';

export interface EvalResult {
  id: number;
  /** Total hours legally parkable from startTime (up to 35-day horizon). 0 if illegal/unmapped. */
  hours: number;
  /** Epoch ms when the car must move (null if clear for full 35-day horizon or unmapped). */
  moveByMs: number | null;
  category: ParkingCategory;
  /** Numeric tier: -2 unmapped, -1 unregulated, 0 illegal, 1 metered, 2 short, 3 today, 4 1-6d, 5 7d+ */
  tier: number;
  /** Whether this blockface satisfies the user's targetEnd deadline */
  meetsTarget: boolean;
  /** True if SFMTA/DataSF has at least one sweeping, regulation, meter, or tow rule here */
  hasRules: boolean;
  /** True when the curb has mapped spaces (sp > 0) and no scheduled street sweeping in SF data */
  noPostedSweep?: boolean;
  /** If an SF sweeping holiday was skipped before the next sweep (e.g. "Fri Jan 1 (New Year's Day)") */
  skippedHoliday?: string;
  reasonType: MoveReasonType;
  reasonText: string;
  rppZones: string[];
  permitExempt: boolean;
  hasMeters: boolean;
  meterRateCents: number;
  meterActiveNow: boolean;
  meterLimitMin: number;
  midLon: number;
  midLat: number;
}

export interface Destination {
  label: string;
  sublabel?: string;
  lon: number;
  lat: number;
  savedId?: string;
}

export interface SavedPlace {
  id: string;
  label: string;
  sublabel?: string;
  lon: number;
  lat: number;
  isHome?: boolean;
}

export interface ParkedRecord {
  id: string;
  blockfaceId: number;
  streetName: string;
  limits: string;
  side: string;
  nhood: string;
  lon: number;
  lat: number;
  parkedAtMs: number;
  moveByMs: number | null;
  reasonText: string;
  reasonType?: MoveReasonType;
  rppZones: string[];
  note?: string;
  /** No street sweeping on file for this curb when the car was parked */
  noSweep?: boolean;
}

export interface UserSettings {
  permits: string[];
  theme: 'auto' | 'dark' | 'light';
  maxWalkMin: number;
  targetPreset: string;          // 'none' | 'tomorrow_9am' | 'next_mon_9am' | 'plus_24h' | 'plus_3d' | 'plus_7d' | 'custom'
  customTargetIso: string | null;
  strict72h: boolean;
  experimentalEnabled: boolean;
  minSpacesFilter: number;
  avoidMeters: boolean;
  /** Cruising loop length in minutes (10, 15 or 20) */
  loopBudgetMin: number;
  /** Minutes before a checked curb is worth another pass in a search; 0 = never in this search */
  recheckCooldownMin: 5 | 10 | 0;
  /** What saturates the colour ramp to full green: a fixed number of days, or N weekends (the car gets used on weekends) */
  scaleMode: 'days' | 'weekends';
  /** Days to full green in 'days' mode (7, 10, 14 or 21) */
  scaleDays: number;
  /** Weekends to survive for full green in 'weekends' mode (1–4); ends the Monday 8 AM after */
  scaleWeekends: number;
  /** Hue of the driven-street trail (Settings → Experimental, and live in the Demo dock) */
  trailColor: TrailColor;
  /** Finish of the driven-street trail: steady, breathing, or with glints gliding along it */
  trailEffect: TrailEffect;
  /**
   * How long the driven-street trail stays on the map, in minutes. It holds full strength
   * for the first ~half, then eases out toward the end (see trailOpacityFactor). 0 = Off: the
   * trail stays full strength until Reset / End. Display only; the router uses recheckCooldownMin.
   */
  trailFadeMin: 0 | 5 | 10 | 15;
}

/**
 * The driven trail is a luminous glaze over the road bed and the inner edge of both curbs; the
 * curbs themselves never change. Its hue is a cool jewel tone, because the curb ramp (red →
 * orange → yellow → green) holds no blue, violet, magenta or cyan, so it can't be read as time.
 */
export type TrailColor = 'blue' | 'violet' | 'magenta' | 'cyan';

/**
 * Trail finish:
 *   glow     steady halo, glaze and glossy centre highlight; no animation
 *   shimmer  the highlight and halo breathe slowly (~2.8 s)
 *   flow     bright glints glide along every driven block
 */
export type TrailEffect = 'glow' | 'shimmer' | 'flow';

/** A single breadcrumb sample along the live driven trail: [lon, lat, tsMs, roadWidthM, breakFlag]. */
export type TrailSample = [number, number, number, number, 0 | 1];

/** A live parking search: the cruising loop re-plans from the car and skips curbs it already checked. */
export interface SearchSession {
  active: true;
  startedAtMs: number;
  /** Last GPS fix or tap in the search; 30 min of silence ends it */
  lastFixMs: number;
  /** [blockfaceId, epoch ms the car drove past it] */
  visited: [number, number][];
  /** Continuous driven breadcrumb trail behind the car arrow (display only, decoupled from visited blocks). */
  trail?: TrailSample[];
}

export interface CruisingRoute {
  coordinates: [number, number][];
  blockfaceIds: number[];
  totalDistanceM: number;
  estimatedDriveMin: number;
  totalValidSpaces: number;
  validBlockCount: number;
  avgWalkMin: number;
}
