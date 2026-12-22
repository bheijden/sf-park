import type { CruisingRoute, Destination, EvalResult, ParkingDataset, RawBlockface } from './types';
import { estimateWalkMinutes, haversineMeters } from './parkingEngine';

export interface CruisingPhase {
  label: string;        // e.g. "0–5 min · Closest core"
  startMin: number;
  endMin: number;
  cumFindProb: number;  // 0..1 estimated probability of finding a spot by end of phase
  spacesPassed: number;
  avgWalkMin: number;
  coordinates: [number, number][];
}

export interface CruisingTurnStep {
  maneuver: 'start' | 'straight' | 'right' | 'left';
  streetName: string;
  blocks: number;
  distM: number;
  validSpaces: number;
  cumMin: number;
  /** Minutes into the loop when this maneuver happens */
  startMin: number;
  /** Index into DetailedCruisingRoute.coordinates where this maneuver happens */
  coordIdx: number;
}

export interface DetailedCruisingRoute extends CruisingRoute {
  budgetMin: number;
  uniqueCurbCount: number;
  findProb5Min: number;
  findProb10Min: number;
  findProbTotal: number;
  rightTurns: number;
  leftTurns: number;
  /** Ordered street CNNs along the planned path (including connectors) for exact off-route detection */
  cnns: string[];
  phases: CruisingPhase[];
  steps: CruisingTurnStep[];
}

interface DirectedEdge {
  edgeIdx: number;
  from: number;
  to: number;
  cnn: string;
  streetName: string;
  len: number;
  ow: 0 | 1 | 2;
  isArterial: boolean;
  /** True when driving fn->tn (passenger curb = R), false when driving tn->fn (passenger curb = L) */
  forward: boolean;
  /** Passenger-side blockface (easy legal right-side parallel parking) */
  rightBf: RawBlockface | null;
  /** Opposite/driver-side blockface (legal on 1-way streets, awkward across traffic on 2-way) */
  leftBf: RawBlockface | null;
  /** Centerline coordinates ordered from `from` -> `to` */
  coords: [number, number][];
  /** Outgoing heading in degrees [0..360) leaving `from` */
  startBearing: number;
  /** Incoming heading in degrees [0..360) arriving at `to` */
  endBearing: number;
}

const MAJOR_ARTERIALS = new Set([
  'van ness ave',
  'lombard st',
  'geary blvd',
  'geary st',
  'franklin st',
  'gough st',
  'fillmore st',
  'divisadero st',
  'california st',
  'market st',
  'mission st',
  '19th ave',
  'park presidio blvd',
  'octavia st',
  'bush st',
  'pine st',
  'fell st',
  'oak st',
  'fulton st',
  'lincoln way',
  'guerrero st',
  'valencia st',
  'cesar chavez st',
  'potrero ave',
  'columbus ave',
  'embarcadero',
  'bay st',
  'broadway',
]);

/** Compute compass bearing in degrees [0..360) from p1 -> p2 */
function bearingDeg(p1: [number, number], p2: [number, number]): number {
  const latMid = ((p1[1] + p2[1]) * 0.5 * Math.PI) / 180;
  const dx = (p2[0] - p1[0]) * Math.cos(latMid);
  const dy = p2[1] - p1[1];
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

/** Signed turn angle in (-180, 180]: positive = RIGHT turn, negative = LEFT turn */
function signedTurnDeg(inBearing: number, outBearing: number): number {
  let d = ((outBearing - inBearing + 540) % 360) - 180;
  if (d <= -180) d += 360;
  return d;
}

/** Build clean street centerline coordinates from L & R offset blockfaces */
function computeCenterline(bfs: RawBlockface[]): [number, number][] {
  const b0 = bfs[0];
  const n0 = b0.c.length >> 1;
  const pts0: [number, number][] = new Array(n0);
  for (let i = 0; i < n0; i++) pts0[i] = [b0.c[i * 2], b0.c[i * 2 + 1]];

  if (bfs.length < 2) return pts0;
  const b1 = bfs[1];
  const n1 = b1.c.length >> 1;
  if (n1 !== n0) return pts0;

  // Average matching vertices of L and R sides to recover true centerline
  const out: [number, number][] = new Array(n0);
  for (let i = 0; i < n0; i++) {
    out[i] = [(pts0[i][0] + b1.c[i * 2]) * 0.5, (pts0[i][1] + b1.c[i * 2 + 1]) * 0.5];
  }
  return out;
}

/**
 * Stochastic Multi-Stage Receding-Horizon (MPC) Optimal Parking Cruising Router.
 *
 * Models real San Francisco street-parking search for 10–25 minute drives:
 *  - Respects SF one-way streets (`ow`: 0=two-way, 1=fn->tn, 2=tn->fn) and realistic intersection turn physics
 *    (right turns favored for clockwise block circling; left turns across major arterials heavily penalized; U-turns blocked).
 *  - Models curb-side visibility & legality separately for L and R sides:
 *    * Two-way street: passenger-side curb = 1.0x, opposite curb = 0.18x (so circling back down the opposite direction
 *      captures the other curb cleanly!).
 *    * One-way street: passenger-side = 1.0x, driver-side = 0.88x.
 *  - Stochastic occupancy & turnover recovery:
 *    * Each valid curb has P_find = 1 - (1 - p_open * freshness)^effectiveSpaces.
 *    * Re-checking a curb within 6 min yields near-zero reward; after 6+ min, Poisson turnover gradually restores
 *      probability so long (15–20 min) routes expand outward first, then intelligently re-sweep prime inner blocks!
 *  - Rolling 6-block lookahead beam search (MPC) builds cohesive 15–20 minute (3.5–5.0 km) cruising trajectories
 *    in ~15–25 ms in the browser, never trapped by dead ends or one-way traps.
 */
export interface DemoEdgeInfo {
  edgeIdx: number;
  cnn: string;
  streetName: string;
  ow: 0 | 1 | 2;
  coords: [number, number][];
  len: number;
}

export type TurnIntent = 'auto' | 'left' | 'straight' | 'right' | 'uturn';

export class CruisingRouter {
  private adj = new Map<number, DirectedEdge[]>();
  private edgesByIdx: DirectedEdge[] = [];
  private nodePos = new Map<number, [number, number]>();
  private deadEndNodes = new Set<number>();

  buildGraph(data: ParkingDataset): void {
    this.adj.clear();
    this.edgesByIdx = [];
    this.nodePos.clear();
    this.deadEndNodes.clear();

    const byCnn = new Map<string, RawBlockface[]>();
    for (const bf of data.blockfaces) {
      let arr = byCnn.get(bf.cnn);
      if (!arr) {
        arr = [];
        byCnn.set(bf.cnn, arr);
      }
      arr.push(bf);
    }

    let nextEdgeIdx = 0;
    const addEdge = (edge: DirectedEdge) => {
      this.edgesByIdx[edge.edgeIdx] = edge;
      let list = this.adj.get(edge.from);
      if (!list) {
        list = [];
        this.adj.set(edge.from, list);
      }
      list.push(edge);
    };

    for (const [cnn, bfs] of byCnn.entries()) {
      const ref = bfs[0];
      const center = computeCenterline(bfs);
      if (center.length < 2) continue;

      const bfL = bfs.find((b) => b.rl === 'L') || null;
      const bfR = bfs.find((b) => b.rl === 'R') || null;
      const streetName = data.names[ref.ni] || 'Unnamed St';
      const isArterial = MAJOR_ARTERIALS.has(streetName.toLowerCase());
      const len = Math.max(18, ref.len);

      const pStart = center[0];
      const pEnd = center[center.length - 1];
      if (!this.nodePos.has(ref.fn)) this.nodePos.set(ref.fn, pStart);
      if (!this.nodePos.has(ref.tn)) this.nodePos.set(ref.tn, pEnd);

      // Driving fn -> tn: passenger (right) curb is R, driver (left) curb is L
      if (ref.ow === 0 || ref.ow === 1) {
        addEdge({
          edgeIdx: nextEdgeIdx++,
          from: ref.fn,
          to: ref.tn,
          cnn,
          streetName,
          len,
          ow: ref.ow,
          isArterial,
          forward: true,
          rightBf: bfR,
          leftBf: bfL,
          coords: center,
          startBearing: bearingDeg(center[0], center[1]),
          endBearing: bearingDeg(center[center.length - 2], center[center.length - 1]),
        });
      }

      // Driving tn -> fn: passenger (right) curb is L, driver (left) curb is R
      if (ref.ow === 0 || ref.ow === 2) {
        const rev = [...center].reverse();
        addEdge({
          edgeIdx: nextEdgeIdx++,
          from: ref.tn,
          to: ref.fn,
          cnn,
          streetName,
          len,
          ow: ref.ow,
          isArterial,
          forward: false,
          rightBf: bfL,
          leftBf: bfR,
          coords: rev,
          startBearing: bearingDeg(rev[0], rev[1]),
          endBearing: bearingDeg(rev[rev.length - 2], rev[rev.length - 1]),
        });
      }
    }

    // Identify 1-way dead-end cul-de-sac nodes (out-degree <= 1)
    for (const [nodeId, outs] of this.adj.entries()) {
      if (outs.length <= 1) this.deadEndNodes.add(nodeId);
    }
  }

  public planCruisingPath(params: {
    startLon: number;
    startLat: number;
    dest: Destination;
    evals: EvalResult[];
    maxWalkMin: number;
    minSpacesFilter: number;
    targetActive: boolean;
    /** Target cruising budget in minutes (default 18 min ≈ 3.8–4.8 km realistic SF search) */
    budgetMinutes?: number;
    /** Optional legacy distance cap in meters (ignored if budgetMinutes provided) */
    budgetMeters?: number;
    /** Optional current car heading in degrees [0..360) for smooth alignment */
    driverHeading?: number | null;
    /** Optional map of blockfaceId -> epoch ms already passed by live GPS so we skip recently checked curbs */
    recentlyVisitedBfMs?: Map<number, number>;
    /** Target duration hours (used to reward extra buffer beyond target) */
    targetHours?: number;
    /**
     * Seconds before a curb already checked is worth another look (turnover). Default 420.
     * `Infinity` = never send the driver past a checked curb again in this search.
     */
    recheckCooldownSec?: number;
  }): DetailedCruisingRoute | null {
    const {
      startLon,
      startLat,
      dest,
      evals,
      maxWalkMin,
      minSpacesFilter,
      targetActive,
      driverHeading = null,
      recentlyVisitedBfMs,
      targetHours = 0,
    } = params;
    const cooldownSec = params.recheckCooldownSec !== undefined && params.recheckCooldownSec >= 0 ? params.recheckCooldownSec : 420;
    const neverRecheck = !Number.isFinite(cooldownSec);

    const budgetMin = params.budgetMinutes ?? (params.budgetMeters ? Math.max(5, Math.round(params.budgetMeters / 230)) : 18);
    const budgetSec = budgetMin * 60;

    // 1. Locate starting intersection node near driver GPS (or destination)
    let startNode = -1;
    let bestStartDist = Infinity;
    for (const [nodeId, [lon, lat]] of this.nodePos.entries()) {
      const outs = this.adj.get(nodeId);
      if (!outs || outs.length === 0) continue;
      if (Math.abs(lon - startLon) > 0.02 || Math.abs(lat - startLat) > 0.02) continue;
      const d = haversineMeters(startLon, startLat, lon, lat);
      // Slightly prefer non-dead-end intersections
      const effD = this.deadEndNodes.has(nodeId) ? d + 35 : d;
      if (effD < bestStartDist) {
        bestStartDist = effD;
        startNode = nodeId;
      }
    }
    if (startNode === -1) return null;

    // 1b. Live replans (MPC): when the car is rolling along a block, the plan starts with the rest
    // of that block, so the route begins under the car instead of at an intersection behind it.
    let currentEdge: DirectedEdge | null = null;
    if (driverHeading !== null) {
      const kx = 111320 * Math.cos((startLat * Math.PI) / 180);
      let bestD = 30;
      for (const [nodeId, [lon, lat]] of this.nodePos.entries()) {
        if (Math.abs(lon - startLon) > 0.004 || Math.abs(lat - startLat) > 0.003) continue;
        for (const edge of this.adj.get(nodeId) ?? []) {
          const pts = edge.coords;
          for (let i = 0; i + 1 < pts.length; i++) {
            const ax = (pts[i][0] - startLon) * kx, ay = (pts[i][1] - startLat) * 110540;
            const bx = (pts[i + 1][0] - startLon) * kx, by = (pts[i + 1][1] - startLat) * 110540;
            const vx = bx - ax, vy = by - ay;
            const L = vx * vx + vy * vy;
            if (L < 1) continue;
            const u = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L));
            const d = Math.hypot(ax + u * vx, ay + u * vy);
            if (d >= bestD) continue;
            const segBearing = bearingDeg(pts[i], pts[i + 1]);
            if (Math.abs(signedTurnDeg(driverHeading, segBearing)) > 40) continue;
            bestD = d;
            currentEdge = edge;
          }
        }
      }
    }

    // 2. Precompute per-blockface static quality & space count within generous neighborhood radius
    const maxWalkMeters = (maxWalkMin * 80) / 1.28;
    const hardRadiusMeters = Math.max(maxWalkMeters + 1200, bestStartDist + 1400);

    interface BfValue {
      spaces: number;
      walkMin: number;
      distM: number;
      quality: number; // combined walk * duration * supply-density quality (0..2.5)
    }

    const bfCache = new Map<number, BfValue | null>();
    const getBfValue = (bf: RawBlockface | null): BfValue | null => {
      if (!bf) return null;
      if (bfCache.has(bf.id)) return bfCache.get(bf.id)!;

      const ev = evals[bf.id];
      // Strictly require legal, non-metered (tier >= 2) qualifying curbs matching the map's green/orange ramp!
      if (!ev || ev.tier < 2 || ev.hours < 1) {
        bfCache.set(bf.id, null);
        return null;
      }
      if (targetActive && !ev.meetsTarget) {
        bfCache.set(bf.id, null);
        return null;
      }
      const spaces = bf.sp > 0 ? bf.sp : bf.sp === 0 ? 0 : Math.max(3, Math.round(bf.len / 14));
      if (spaces <= 0 || spaces < minSpacesFilter) {
        bfCache.set(bf.id, null);
        return null;
      }

      const distM = haversineMeters(ev.midLon, ev.midLat, dest.lon, dest.lat);
      if (distM > hardRadiusMeters) {
        bfCache.set(bf.id, null);
        return null;
      }
      const walkMin = estimateWalkMinutes(distM);

      // Smooth multi-objective walk preference: strongly prefers curbs near dest,
      // gently tapers outside maxWalkMin so when inner curbs are red/exhausted, the planner
      // smoothly goes deeper into valid Permit zones instead of looping in red streets!
      let walkWeight: number;
      if (distM <= maxWalkMeters) {
        const frac = distM / Math.max(1, maxWalkMeters);
        walkWeight = 1.0 - 0.35 * frac * frac;
      } else {
        const excessM = distM - maxWalkMeters;
        walkWeight = 0.65 * Math.exp(-excessM / 450);
      }

      // Duration utility: strongly prefer multi-day/permit stays over 2-hr limits when no target is set
      const bonusH = targetActive ? Math.max(0, ev.hours - targetHours) : ev.hours;
      const durWeight = targetActive
        ? 0.78 + 0.32 * Math.min(1, Math.log2(1 + bonusH / 16) / 4.2)
        : 0.35 + 0.85 * Math.min(1, Math.log2(1 + bonusH / 4) / 6.0);

      // Curb supply density: prefer generous residential blocks over driveway-choked 2-spot blocks
      const density = spaces / Math.max(30, bf.len);
      const densityWeight = 0.72 + Math.min(0.65, density * 5.2);

      const val: BfValue = {
        spaces,
        walkMin,
        distM,
        quality: walkWeight * durWeight * densityWeight,
      };
      bfCache.set(bf.id, val);
      return val;
    };

    // Realistic SF peak-evening per-space vacancy probability (~0.85% per space -> ~50% after 80 spaces, ~85% after 220 spaces, ~93% after 310 spaces)
    const P_SPACE_OPEN = 0.0085;
    // Turnover recovery: no reward within the cooldown; gradually recovers over the next ~18 min.
    // With "Never", a checked curb is worth nothing for the rest of the search.
    const freshnessFactor = (lastSeenSec: number | undefined, nowSec: number): number => {
      if (lastSeenSec === undefined) return 1.0;
      if (neverRecheck) return 0;
      const dt = nowSec - lastSeenSec;
      if (dt < cooldownSec) return 0.01;
      return 0.62 * (1 - Math.exp(-(dt - cooldownSec) / 1050));
    };

    const edgeTravelSec = (
      edge: DirectedEdge,
      inBearing: number | null,
      prevStreetName: string | null,
      hasValidSpots: boolean
    ): { sec: number; turnType: 'start' | 'straight' | 'right' | 'left' } => {
      const speedMs = hasValidSpots ? 4.0 : 6.5;
      let sec = edge.len / speedMs + 4.5;
      if (inBearing === null) return { sec, turnType: 'start' };

      const turn = signedTurnDeg(inBearing, edge.startBearing);
      const absTurn = Math.abs(turn);
      // Treat gentle bends or divided-median jogs along the same named street as straight
      if (absTurn <= 35 || (prevStreetName !== null && prevStreetName === edge.streetName && absTurn <= 85)) {
        return { sec, turnType: 'straight' };
      } else if (turn > 0 && absTurn <= 142) {
        sec += 4.0;
        return { sec, turnType: 'right' };
      } else if (turn < 0 && absTurn <= 142) {
        sec += edge.isArterial ? 22.0 : 11.0;
        return { sec, turnType: 'left' };
      } else {
        sec += 45.0;
        return { sec, turnType: 'left' };
      }
    };

    /** Evaluate stochastic parking gain & find probability for traversing `edge` at time `nowSec` */
    const evalEdgePass = (
      edge: DirectedEdge,
      nowSec: number,
      visitedAt: Map<number, number>
    ): {
      probFind: number;
      weightedValue: number;
      freshSpaces: number;
      bfsHit: { id: number; weight: number; spaces: number; walkMin: number; fresh: number }[];
    } => {
      let missProb = 1.0;
      let weightedValue = 0;
      let freshSpaces = 0;
      const bfsHit: { id: number; weight: number; spaces: number; walkMin: number; fresh: number }[] = [];

      // Driving a street lets you visually scan both sides (especially on residential SF streets):
      // passenger side = 1.0x; opposite side = 0.88x on one-way, 0.70x on two-way (so both sides count as checked!)
      const rightSideWeight = 1.0;
      const leftSideWeight = edge.ow === 0 ? 0.7 : 0.88;

      const sides: [RawBlockface | null, number][] = [
        [edge.rightBf, rightSideWeight],
        [edge.leftBf, leftSideWeight],
      ];

      for (const [bf, sideW] of sides) {
        const val = getBfValue(bf);
        if (!val || !bf) continue;
        // Track visitation per (bf.id) when sideW >= 0.5 (full inspection); partial opposite-side glimpse doesn't burn the curb!
        const lastSec = visitedAt.get(bf.id);
        const fresh = freshnessFactor(lastSec, nowSec);
        const effSpaces = val.spaces * sideW * fresh;
        if (effSpaces <= 0.05) continue;

        const pFindSide = 1 - Math.pow(1 - P_SPACE_OPEN, effSpaces);
        missProb *= 1 - pFindSide;
        weightedValue += pFindSide * val.quality * (1.0 + 0.12 * Math.min(1, val.spaces / 16));
        if (sideW >= 0.5 && fresh > 0.25) {
          freshSpaces += Math.round(val.spaces * fresh);
        }
        if (sideW >= 0.5) {
          bfsHit.push({ id: bf.id, weight: sideW, spaces: val.spaces, walkMin: val.walkMin, fresh });
        }
      }

      return {
        probFind: 1 - missProb,
        weightedValue,
        freshSpaces,
        bfsHit,
      };
    };

    // 3. Seed visited timestamps with curbs the driver already passed recently via live GPS
    const globalVisited = new Map<number, number>();
    if (recentlyVisitedBfMs) {
      const nowEpoch = Date.now();
      // Past cooldown + ~30 min a curb has fully recovered, so older visits carry no signal.
      const keepSec = neverRecheck ? Infinity : cooldownSec + 1800;
      for (const [bfId, seenEpoch] of recentlyVisitedBfMs.entries()) {
        const ageSec = Math.max(0, (nowEpoch - seenEpoch) / 1000);
        if (ageSec < keepSec) {
          globalVisited.set(bfId, -ageSec);
        }
      }
    }

    // 4. Helper: Fast Dijkstra bridge to nearest RICH cluster of fresh qualifying curbs
    // (searches generously up to 900 nodes / 480s so starting in a large red zone always routes
    // straight into the closest valid Permit/green cluster instead of circling in red streets!)
    const findBridgeToFreshCurb = (fromNode: number, nowSec: number): DirectedEdge[] | null => {
      const dist = new Map<number, number>();
      const parentEdge = new Map<number, DirectedEdge>();
      const visitedNodes = new Set<number>();
      dist.set(fromNode, 0);
      const frontier: number[] = [fromNode];
      let bestTargetEdge: DirectedEdge | null = null;
      let bestTargetRatio = 0;

      while (frontier.length > 0 && visitedNodes.size < 900) {
        let minIdx = 0;
        let minD = dist.get(frontier[0])!;
        for (let i = 1; i < frontier.length; i++) {
          const d = dist.get(frontier[i])!;
          if (d < minD) {
            minD = d;
            minIdx = i;
          }
        }
        const u = frontier.splice(minIdx, 1)[0];
        if (visitedNodes.has(u)) continue;
        visitedNodes.add(u);
        if (minD > 480) break;

        const outs = this.adj.get(u);
        if (!outs) continue;
        for (const edge of outs) {
          const nextPos = this.nodePos.get(edge.to);
          if (nextPos && haversineMeters(nextPos[0], nextPos[1], dest.lon, dest.lat) > hardRadiusMeters + 300) continue;
          const pass = evalEdgePass(edge, nowSec + minD, globalVisited);
          const reusePen = (edgeUseCount.get(edge.edgeIdx) || 0) * 18.0;
          const stepCost = edge.len / 6.5 + 5.0 + reusePen;
          const nd = minD + stepCost;
          if (pass.freshSpaces >= 4 && u !== fromNode && !this.deadEndNodes.has(edge.to)) {
            // 2-hop cluster score: strongly favor bridging into a rich contiguous neighborhood of
            // fresh qualifying curbs (e.g. deep Permit K) over detouring into a 1-block island
            // surrounded by red streets!
            let clusterVal = 0;
            const seenBfs = new Set<number>(pass.bfsHit.map((h) => h.id));
            for (const nxt of this.adj.get(edge.to) ?? []) {
              if (nxt.to === edge.from) continue;
              const np = evalEdgePass(nxt, nowSec + nd, globalVisited);
              if (np.freshSpaces > 0) {
                const novel = np.bfsHit.some((h) => !seenBfs.has(h.id));
                if (novel) {
                  clusterVal += np.weightedValue * 0.65;
                  for (const h of np.bfsHit) seenBfs.add(h.id);
                }
              }
              for (const nxt2 of this.adj.get(nxt.to) ?? []) {
                if (nxt2.to === nxt.from) continue;
                const np2 = evalEdgePass(nxt2, nowSec + nd + 20, globalVisited);
                if (np2.freshSpaces > 0 && np2.bfsHit.some((h) => !seenBfs.has(h.id))) {
                  clusterVal += np2.weightedValue * 0.3;
                  for (const h of np2.bfsHit) seenBfs.add(h.id);
                }
              }
            }
            const totalVal = pass.weightedValue + Math.min(pass.weightedValue * 4.0, clusterVal);
            // Penalize isolated 1-block islands (clusterVal == 0) when a real multi-block zone is reachable
            const islandPenalty = clusterVal < 0.01 ? 0.35 : 1.0;
            const ratio = (totalVal * islandPenalty) / (nd + 22);
            if (ratio > bestTargetRatio) {
              bestTargetRatio = ratio;
              bestTargetEdge = edge;
            }
          }
          if (nd < (dist.get(edge.to) ?? Infinity)) {
            dist.set(edge.to, nd);
            parentEdge.set(edge.to, edge);
            frontier.push(edge.to);
          }
        }
      }

      if (!bestTargetEdge) return null;
      const path: DirectedEdge[] = [bestTargetEdge];
      let cur = bestTargetEdge.from;
      let guard = 0;
      while (cur !== fromNode && guard < 60) {
        const pe = parentEdge.get(cur);
        if (!pe) return null;
        path.push(pe);
        cur = pe.from;
        guard++;
      }
      return cur === fromNode ? path.reverse() : null;
    };

    // 5. Rolling Receding-Horizon Beam Search (MPC) + Dijkstra cluster bridging for full 15–20 min routes!
    const LOOKAHEAD_H = 6;
    const BEAM_WIDTH = 18;
    const GAMMA = 0.88;
    const COMMIT_STEPS = 2;

    let curNode = startNode;
    let prevNode = -1;
    let curBearing: number | null = driverHeading;
    let curStreetName: string | null = null;
    let curSec = 0;
    let survivalProb = 1.0;

    const chosenEdges: {
      edge: DirectedEdge;
      turnType: 'start' | 'straight' | 'right' | 'left';
      startSec: number;
      endSec: number;
      cumFindProb: number;
      freshSpaces: number;
      bfsHit: { id: number; spaces: number; walkMin: number; fresh: number }[];
    }[] = [];

    const edgeUseCount = new Map<number, number>();
    let safetyIter = 0;

    /** Drive `edge` in the plan. False once the budget is spent. */
    const commitEdge = (edge: DirectedEdge, turnOverride?: 'start'): boolean => {
      const pass = evalEdgePass(edge, curSec, globalVisited);
      const travel = edgeTravelSec(edge, curBearing, curStreetName, pass.bfsHit.length > 0);
      const dt = travel.sec;
      const turnType = turnOverride ?? travel.turnType;
      if (curSec + dt > budgetSec + 35 && chosenEdges.length >= 6) {
        curSec = budgetSec;
        return false;
      }

      survivalProb *= 1 - pass.probFind;
      const cumFindProb = 1 - survivalProb;

      for (const h of pass.bfsHit) {
        globalVisited.set(h.id, curSec);
      }
      edgeUseCount.set(edge.edgeIdx, (edgeUseCount.get(edge.edgeIdx) || 0) + 1);

      chosenEdges.push({
        edge,
        turnType,
        startSec: curSec,
        endSec: curSec + dt,
        cumFindProb,
        freshSpaces: pass.freshSpaces,
        bfsHit: pass.bfsHit.map((h) => ({ id: h.id, spaces: h.spaces, walkMin: h.walkMin, fresh: h.fresh })),
      });

      prevNode = curNode;
      curNode = edge.to;
      curBearing = edge.endBearing;
      curStreetName = edge.streetName;
      curSec += dt;
      return true;
    };

    // The car is already rolling along this block: finish it first.
    if (currentEdge) {
      curNode = currentEdge.from;
      curBearing = null;
      commitEdge(currentEdge, 'start');
    }

    while (curSec < budgetSec && safetyIter < 85) {
      safetyIter++;

      interface PlanState {
        node: number;
        prevNode: number;
        bearing: number | null;
        streetName: string | null;
        sec: number;
        score: number;
        freshSpaces: number;
        edges: DirectedEdge[];
        localVisited: Map<number, number>;
      }

      let beam: PlanState[] = [
        {
          node: curNode,
          prevNode,
          bearing: curBearing,
          streetName: curStreetName,
          sec: curSec,
          score: 0,
          freshSpaces: 0,
          edges: [],
          localVisited: new Map(),
        },
      ];

      let bestPlan: PlanState | null = null;

      for (let depth = 0; depth < LOOKAHEAD_H; depth++) {
        const discount = Math.pow(GAMMA, depth);
        const candidates: PlanState[] = [];

        for (const st of beam) {
          const outs = this.adj.get(st.node);
          if (!outs || outs.length === 0) continue;

          for (const edge of outs) {
            if (edge.to === st.prevNode && outs.length > 1) continue;
            if (st.bearing !== null && outs.length > 1) {
              const absT = Math.abs(signedTurnDeg(st.bearing, edge.startBearing));
              if (absT > 145) continue;
            }

            if (this.deadEndNodes.has(edge.to) && edge.to !== st.prevNode) {
              const rVal = getBfValue(edge.rightBf);
              const lVal = getBfValue(edge.leftBf);
              if ((rVal?.spaces || 0) + (lVal?.spaces || 0) < 6) continue;
            }

            const nextPos = this.nodePos.get(edge.to);
            if (nextPos) {
              const dDest = haversineMeters(nextPos[0], nextPos[1], dest.lon, dest.lat);
              if (dDest > hardRadiusMeters + 120) continue;
            }

            const mergedGet = (id: number): number | undefined =>
              st.localVisited.has(id) ? st.localVisited.get(id) : globalVisited.get(id);

            const lookupProxy = { get: mergedGet } as Map<number, number>;
            const pass = evalEdgePass(edge, st.sec, lookupProxy);
            const hasValid = pass.bfsHit.length > 0;
            const { sec: dt, turnType } = edgeTravelSec(edge, st.bearing, st.streetName, hasValid);
            const nextSec = st.sec + dt;
            if (nextSec > budgetSec + 45 && depth > 0) continue;

            // Scale by 300 so score units stay well-calibrated against turn & reuse penalties
            let stepScore = (pass.weightedValue * 300) / (dt + 4.0);

            const priorUses = edgeUseCount.get(edge.edgeIdx) || 0;
            if (pass.freshSpaces === 0) {
              // Strong penalty for dead-heading through red/unusable/already-checked blocks
              stepScore -= dt * (edge.isArterial ? 0.14 : 0.08);
              if (priorUses >= 1) stepScore -= 3.2 * priorUses;
            } else if (priorUses >= 2) {
              stepScore -= 0.8 * priorUses;
            }
            if (turnType === 'left') {
              stepScore -= edge.isArterial ? 0.55 : 0.14;
            }

            // NOTE: Walk proximity is ALREADY inside `walkWeight` of every valid curb!
            // Never give an artificial reward for driving through 0-space red blocks toward `dest`
            // (that used to pull the car OUT of deep Permit K back into red streets!).
            if (depth === 0 && curSec === 0 && driverHeading !== null && pass.freshSpaces > 0) {
              const align = Math.abs(signedTurnDeg(driverHeading, edge.startBearing));
              if (align < 40) stepScore += 0.6;
              else if (align > 120) stepScore -= 0.8;
            }

            const nextVisited = new Map(st.localVisited);
            for (const h of pass.bfsHit) {
              nextVisited.set(h.id, st.sec);
            }

            candidates.push({
              node: edge.to,
              prevNode: st.node,
              bearing: edge.endBearing,
              streetName: edge.streetName,
              sec: nextSec,
              score: st.score + discount * stepScore,
              freshSpaces: st.freshSpaces + pass.freshSpaces,
              edges: [...st.edges, edge],
              localVisited: nextVisited,
            });
          }
        }

        if (candidates.length === 0) break;
        candidates.sort((a, b) => b.score - a.score);

        const pruned: PlanState[] = [];
        const perNode = new Map<number, number>();
        for (const c of candidates) {
          const cnt = perNode.get(c.node) || 0;
          if (cnt >= 2) continue;
          perNode.set(c.node, cnt + 1);
          pruned.push(c);
          if (pruned.length >= BEAM_WIDTH) break;
        }
        beam = pruned;
        bestPlan = beam[0];
      }

      // If local 6-block lookahead found < 5 fresh spaces, jump cleanly via exact Dijkstra bridge
      // directly into the nearest rich cluster of fresh qualifying curbs!
      // NEVER commit a 0-space red-zone loop if no fresh curbs exist anywhere reachable.
      let edgesToCommit: DirectedEdge[] = [];
      if (!bestPlan || bestPlan.freshSpaces < 5) {
        const bridge = findBridgeToFreshCurb(curNode, curSec);
        if (bridge && bridge.length > 0) {
          edgesToCommit = bridge;
        } else if (bestPlan && bestPlan.freshSpaces > 0 && bestPlan.edges.length > 0) {
          edgesToCommit = bestPlan.edges.slice(0, COMMIT_STEPS);
        } else {
          break;
        }
      } else {
        edgesToCommit = bestPlan.edges.slice(0, Math.min(COMMIT_STEPS, bestPlan.edges.length));
      }

      for (const edge of edgesToCommit) {
        if (!commitEdge(edge)) break;
      }
    }

    // Trim any trailing 0-space dead-head red edges off the end of the planned path
    while (chosenEdges.length > 1 && chosenEdges[chosenEdges.length - 1].freshSpaces === 0) {
      chosenEdges.pop();
    }

    if (chosenEdges.length < 2) return null;

    // 5. Assemble continuous centerline coordinates, 3-phase breakdown, turn-by-turn cues & stats
    const coordinates: [number, number][] = [];
    const uniqueBfSet = new Set<number>();
    let totalDistanceM = 0;
    let totalValidSpaces = 0;
    let walkSum = 0;
    let walkCnt = 0;
    let rightTurns = 0;
    let leftTurns = 0;
    let findProb5Min = 0;
    let findProb10Min = 0;

    // Phase definitions: 0-5m (Core), 5-12m (Mid sweep), 12m+ (Outer & turnover re-sweep)
    const phaseBuckets: {
      label: string;
      startMin: number;
      endMin: number;
      coords: [number, number][];
      spaces: number;
      walkSum: number;
      walkCnt: number;
      endProb: number;
    }[] = [
      { label: '0–5 min · Closest core', startMin: 0, endMin: 5, coords: [], spaces: 0, walkSum: 0, walkCnt: 0, endProb: 0 },
      { label: '5–12 min · Expanded ring', startMin: 5, endMin: 12, coords: [], spaces: 0, walkSum: 0, walkCnt: 0, endProb: 0 },
      { label: `12–${budgetMin} min · Outer & re-sweep`, startMin: 12, endMin: budgetMin, coords: [], spaces: 0, walkSum: 0, walkCnt: 0, endProb: 0 },
    ];

    const steps: CruisingTurnStep[] = [];

    for (const item of chosenEdges) {
      const { edge, turnType, endSec, cumFindProb, freshSpaces, bfsHit } = item;
      totalDistanceM += edge.len;
      totalValidSpaces += freshSpaces;
      if (turnType === 'right') rightTurns++;
      else if (turnType === 'left') leftTurns++;

      if (endSec <= 315) findProb5Min = cumFindProb;
      if (endSec <= 615) findProb10Min = cumFindProb;

      const pIdx = item.startSec < 300 ? 0 : item.startSec < 720 ? 1 : 2;
      const pb = phaseBuckets[pIdx];
      pb.spaces += freshSpaces;
      pb.endProb = cumFindProb;

      for (const h of bfsHit) {
        // Curbs already checked (and not yet turned over) are driven past, not counted.
        if (h.fresh <= 0.25) continue;
        if (!uniqueBfSet.has(h.id)) {
          uniqueBfSet.add(h.id);
          walkSum += h.walkMin;
          walkCnt++;
        }
        pb.walkSum += h.walkMin;
        pb.walkCnt++;
      }

      // Append coordinates cleanly without duplicates
      const first = edge.coords[0];
      const tail = coordinates[coordinates.length - 1];
      const edgeStartIdx = tail && tail[0] === first[0] && tail[1] === first[1] ? coordinates.length - 1 : coordinates.length;
      for (const pt of edge.coords) {
        if (coordinates.length === 0 || coordinates[coordinates.length - 1][0] !== pt[0] || coordinates[coordinates.length - 1][1] !== pt[1]) {
          coordinates.push(pt);
        }
        if (pb.coords.length === 0 || pb.coords[pb.coords.length - 1][0] !== pt[0] || pb.coords[pb.coords.length - 1][1] !== pt[1]) {
          pb.coords.push(pt);
        }
      }

      // Collapse consecutive straight blocks along the same street into one clean driver cue!
      const lastStep = steps[steps.length - 1];
      if (lastStep && lastStep.streetName === edge.streetName && turnType === 'straight') {
        lastStep.blocks += 1;
        lastStep.distM += Math.round(edge.len);
        lastStep.validSpaces += freshSpaces;
        lastStep.cumMin = Math.round((endSec / 60) * 10) / 10;
      } else {
        steps.push({
          maneuver: turnType,
          streetName: edge.streetName,
          blocks: 1,
          distM: Math.round(edge.len),
          validSpaces: freshSpaces,
          cumMin: Math.round((endSec / 60) * 10) / 10,
          startMin: Math.round((item.startSec / 60) * 10) / 10,
          coordIdx: edgeStartIdx,
        });
      }
    }

    const finalProb = chosenEdges[chosenEdges.length - 1].cumFindProb;
    if (findProb5Min === 0) findProb5Min = finalProb;
    if (findProb10Min === 0) findProb10Min = finalProb;

    const phases: CruisingPhase[] = phaseBuckets
      .filter((pb) => pb.coords.length >= 2)
      .map((pb) => ({
        label: pb.label,
        startMin: pb.startMin,
        endMin: pb.endMin,
        cumFindProb: Math.round(pb.endProb * 100) / 100,
        spacesPassed: pb.spaces,
        avgWalkMin: pb.walkCnt > 0 ? Math.round(pb.walkSum / pb.walkCnt) : maxWalkMin,
        coordinates: pb.coords,
      }));

    return {
      coordinates,
      blockfaceIds: [...uniqueBfSet],
      totalDistanceM: Math.round(totalDistanceM),
      estimatedDriveMin: Math.max(1, Math.round(curSec / 60)),
      totalValidSpaces,
      validBlockCount: uniqueBfSet.size,
      avgWalkMin: walkCnt > 0 ? Math.round(walkSum / walkCnt) : maxWalkMin,
      budgetMin,
      uniqueCurbCount: uniqueBfSet.size,
      findProb5Min: Math.round(findProb5Min * 100) / 100,
      findProb10Min: Math.round(findProb10Min * 100) / 100,
      findProbTotal: Math.round(finalProb * 100) / 100,
      rightTurns,
      leftTurns,
      cnns: [...new Set(chosenEdges.map((e) => e.edge.cnn))],
      phases,
      steps,
    };
  }

  /** Snap any (lon, lat) map tap to the nearest drivable DirectedEdge (respecting one-way streets). */
  public snapToEdge(
    lon: number,
    lat: number,
    preferredHeading: number | null = null
  ): { edge: DemoEdgeInfo; segIdx: number; u: number; lon: number; lat: number; heading: number } | null {
    const kx = 111320 * Math.cos((lat * Math.PI) / 180);
    let bestEdge: DirectedEdge | null = null;
    let bestScore = Infinity;
    let bestSeg = 0;
    let bestU = 0;
    let bestLon = lon;
    let bestLat = lat;
    let bestHeading = 0;

    for (const [nodeId, [nLon, nLat]] of this.nodePos.entries()) {
      if (Math.abs(nLon - lon) > 0.008 || Math.abs(nLat - lat) > 0.006) continue;
      for (const edge of this.adj.get(nodeId) ?? []) {
        const pts = edge.coords;
        for (let i = 0; i + 1 < pts.length; i++) {
          const ax = (pts[i][0] - lon) * kx, ay = (pts[i][1] - lat) * 110540;
          const bx = (pts[i + 1][0] - lon) * kx, by = (pts[i + 1][1] - lat) * 110540;
          const vx = bx - ax, vy = by - ay;
          const L = vx * vx + vy * vy;
          if (L < 0.5) continue;
          const u = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L));
          const d = Math.hypot(ax + u * vx, ay + u * vy);
          const segB = bearingDeg(pts[i], pts[i + 1]);
          const hPen = preferredHeading !== null ? Math.abs(signedTurnDeg(preferredHeading, segB)) * 0.15 : 0;
          const score = d + hPen;
          if (score < bestScore) {
            bestScore = score;
            bestEdge = edge;
            bestSeg = i;
            bestU = u;
            bestLon = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * u;
            bestLat = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u;
            bestHeading = segB;
          }
        }
      }
    }
    if (!bestEdge || bestScore > 220) return null;
    return {
      edge: {
        edgeIdx: bestEdge.edgeIdx,
        cnn: bestEdge.cnn,
        streetName: bestEdge.streetName,
        ow: bestEdge.ow,
        coords: bestEdge.coords,
        len: bestEdge.len,
      },
      segIdx: bestSeg,
      u: bestU,
      lon: bestLon,
      lat: bestLat,
      heading: bestHeading,
    };
  }

  /** Return the opposite-direction DirectedEdge on the same two-way block (for U-turn / driving backward). */
  public getReverseEdge(edgeIdx: number): DemoEdgeInfo | null {
    const cur = this.edgesByIdx[edgeIdx];
    if (!cur) return null;
    for (const cand of this.adj.get(cur.to) ?? []) {
      if (cand.cnn === cur.cnn && cand.to === cur.from) {
        return {
          edgeIdx: cand.edgeIdx,
          cnn: cand.cnn,
          streetName: cand.streetName,
          ow: cand.ow,
          coords: cand.coords,
          len: cand.len,
        };
      }
    }
    return null;
  }

  /**
   * Choose the next DirectedEdge at intersection `curEdge.to` given a driver's turn intent
   * ('left' | 'straight' | 'right' | 'uturn' | 'auto'). In 'auto' mode, follows the active
   * MPC route if it leaves this intersection.
   */
  public chooseNextEdge(
    curEdgeIdx: number,
    intent: TurnIntent,
    activeRouteCoords: [number, number][] | null
  ): { edge: DemoEdgeInfo | null; matchedIntent: boolean; note?: string } {
    const cur = this.edgesByIdx[curEdgeIdx];
    if (!cur) return { edge: null, matchedIntent: false };
    const outs = this.adj.get(cur.to) ?? [];
    if (outs.length === 0) return { edge: null, matchedIntent: false, note: 'Dead end' };

    const toInfo = (e: DirectedEdge): DemoEdgeInfo => ({
      edgeIdx: e.edgeIdx,
      cnn: e.cnn,
      streetName: e.streetName,
      ow: e.ow,
      coords: e.coords,
      len: e.len,
    });

    const nonBack = outs.filter((e) => e.to !== cur.from);
    const pool = nonBack.length > 0 ? nonBack : outs;

    if (intent === 'uturn') {
      const rev = outs.find((e) => e.cnn === cur.cnn && e.to === cur.from);
      if (rev) return { edge: toInfo(rev), matchedIntent: true };
      // One-way: sharpest legal turn available
      const sharpest = [...pool].sort(
        (a, b) => Math.abs(signedTurnDeg(cur.endBearing, b.startBearing)) - Math.abs(signedTurnDeg(cur.endBearing, a.startBearing))
      )[0];
      return { edge: toInfo(sharpest), matchedIntent: false, note: 'One-way — turned instead of U-turn' };
    }

    if (intent === 'left') {
      const lefts = pool.filter((e) => {
        const t = signedTurnDeg(cur.endBearing, e.startBearing);
        return t <= -28 && t >= -152;
      });
      if (lefts.length > 0) {
        lefts.sort((a, b) => Math.abs(signedTurnDeg(cur.endBearing, a.startBearing) + 90) - Math.abs(signedTurnDeg(cur.endBearing, b.startBearing) + 90));
        return { edge: toInfo(lefts[0]), matchedIntent: true };
      }
      // Fall through to auto/straight with note
    }

    if (intent === 'right') {
      const rights = pool.filter((e) => {
        const t = signedTurnDeg(cur.endBearing, e.startBearing);
        return t >= 28 && t <= 152;
      });
      if (rights.length > 0) {
        rights.sort((a, b) => Math.abs(signedTurnDeg(cur.endBearing, a.startBearing) - 90) - Math.abs(signedTurnDeg(cur.endBearing, b.startBearing) - 90));
        return { edge: toInfo(rights[0]), matchedIntent: true };
      }
    }

    if (intent === 'straight') {
      const straights = pool.filter((e) => Math.abs(signedTurnDeg(cur.endBearing, e.startBearing)) <= 42);
      if (straights.length > 0) {
        straights.sort((a, b) => {
          const sa = (a.streetName === cur.streetName ? -20 : 0) + Math.abs(signedTurnDeg(cur.endBearing, a.startBearing));
          const sb = (b.streetName === cur.streetName ? -20 : 0) + Math.abs(signedTurnDeg(cur.endBearing, b.startBearing));
          return sa - sb;
        });
        return { edge: toInfo(straights[0]), matchedIntent: true };
      }
    }

    // 'auto' (or fallback when requested turn isn't legal here): follow activeRouteCoords if it passes through cur.to
    const note =
      intent === 'left'
        ? 'No legal left turn here'
        : intent === 'right'
          ? 'No legal right turn here'
          : intent === 'straight'
            ? 'No straight road here'
            : undefined;

    if (activeRouteCoords && activeRouteCoords.length >= 2) {
      const endPt = cur.coords[cur.coords.length - 1];
      let bestRouteMatch: DirectedEdge | null = null;
      let bestScore = Infinity;
      for (let i = 0; i < activeRouteCoords.length - 1; i++) {
        if (haversineMeters(endPt[0], endPt[1], activeRouteCoords[i][0], activeRouteCoords[i][1]) > 14) continue;
        const nextPt = activeRouteCoords[i + 1];
        const routeB = bearingDeg(activeRouteCoords[i], nextPt);
        for (const e of pool) {
          const diff = Math.abs(signedTurnDeg(routeB, e.startBearing));
          if (diff < 30 && diff < bestScore) {
            bestScore = diff;
            bestRouteMatch = e;
          }
        }
        if (bestRouteMatch) break;
      }
      if (bestRouteMatch) {
        return { edge: toInfo(bestRouteMatch), matchedIntent: intent === 'auto', note };
      }
    }

    // Final fallback: straightest available outgoing road
    const fallback = [...pool].sort(
      (a, b) => Math.abs(signedTurnDeg(cur.endBearing, a.startBearing)) - Math.abs(signedTurnDeg(cur.endBearing, b.startBearing))
    )[0];
    return { edge: toInfo(fallback), matchedIntent: intent === 'auto', note };
  }
}
