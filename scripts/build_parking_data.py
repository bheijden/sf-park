#!/usr/bin/env python3
"""Compile raw DataSF snapshots in data/raw/ into a compact static bundle
for the SF Street Park client-side PWA (public/data/sf_parking.json).

Also emits public/data/rpp_areas.json (list of all valid SF RPP zones)
and data/build_report.json (diagnostics & join coverage stats).

Schema of public/data/sf_parking.json:
{
  "meta": { "built_at", "scraped_at", "blockface_count", "rpp_areas", ... },
  "names": [ "MARKET ST", ... ],
  "nhoods": [ "Mission", ... ],
  "blockfaces": [
    {
      "id": 0,                  // stable integer id
      "cnn": "8753101",         // SF Centerline Network Number
      "rl": "L",                // L or R side of centerline
      "bs": "SE",               // compass blockside (N, NE, E, SE, S, SW, W, NW)
      "ni": 12,                 // index into names[]
      "nh": 4,                  // index into nhoods[]
      "lim": "18th - 19th St",  // cross street limits
      "len": 142,               // length in meters
      "c": [-122.421,37.761,...], // flat [lon,lat,...] offset to curb side (5 dec)
      "fn": 101,                // from-node index (for directed road graph)
      "tn": 102,                // to-node index
      "ow": 0,                  // 0=two-way, 1=fn->tn, 2=tn->fn
      "sp": 14,                 // estimated parking spaces on this side (-1 unknown)
      "sw": [[dayMask, startHr, endHr, weekMask, holidays], ...],
      "rg": [[type, daysMask, startMin, endMin, limitMin, rppAreas], ...],
      "mt": [[daysMask, startMin, endMin, limitMin, rateCents, count, rppExempt], ...],
      "tw": [[daysMask, startMin, endMin], ...]
    }
  ]
}
"""

from __future__ import annotations

import json
import math
import re
import time
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT_DIR = ROOT / "public" / "data"

LAT0 = 37.7749
MX = 111320.0 * math.cos(math.radians(LAT0))
MY = 110540.0

EXCLUDED_LAYERS = {
    "FREEWAYS",
    "PAPER_FWYS",
    "PAPER_WATER",
    "PAPER",
    "STREETS_PEDESTRI",
    "UPROW",
}

NON_SFMTA_LAYERS = {
    "PARKS",
    "PARKS_NPS_PRESIDIO",
    "PARKS_NPS_FTMASON",
    "PARKS_NPS",
    "PRIVATE",
}

WEEKDAY_MAP = {
    "Sun": 0, "Su": 0, "Sunday": 0,
    "Mon": 1, "Mo": 1, "M": 1, "Monday": 1,
    "Tues": 2, "Tu": 2, "Tue": 2, "Tuesday": 2,
    "Wed": 3, "We": 3, "W": 3, "Wednesday": 3,
    "Thu": 4, "Th": 4, "Thur": 4, "Thurs": 4, "Thursday": 4,
    "Fri": 5, "Fr": 5, "F": 5, "Friday": 5,
    "Sat": 6, "Sa": 6, "Saturday": 6,
}

BLOCKSIDE_SHORT = {
    "North": "N", "South": "S", "East": "E", "West": "W",
    "NorthEast": "NE", "NorthWest": "NW", "SouthEast": "SE", "SouthWest": "SW",
}


def to_xy(lon: float, lat: float) -> tuple[float, float]:
    return (lon * MX, lat * MY)


def to_lonlat(x: float, y: float) -> tuple[float, float]:
    return (round(x / MX, 5), round(y / MY, 5))


def simplify_dp(pts: list[tuple[float, float]], eps: float = 1.8) -> list[tuple[float, float]]:
    if len(pts) <= 2:
        return pts
    ax, ay = pts[0]
    bx, by = pts[-1]
    vx, vy = bx - ax, by - ay
    l2 = vx * vx + vy * vy
    max_d = -1.0
    max_i = 0
    for i in range(1, len(pts) - 1):
        px, py = pts[i]
        if l2 < 1e-6:
            d = math.hypot(px - ax, py - ay)
        else:
            t = max(0.0, min(1.0, ((px - ax) * vx + (py - ay) * vy) / l2))
            d = math.hypot(px - (ax + t * vx), py - (ay + t * vy))
        if d > max_d:
            max_d = d
            max_i = i
    if max_d > eps:
        left = simplify_dp(pts[: max_i + 1], eps)
        right = simplify_dp(pts[max_i:], eps)
        return left[:-1] + right
    return [pts[0], pts[-1]]


def offset_polyline(pts: list[tuple[float, float]], side: int, offset_m: float = 3.8) -> list[tuple[float, float]]:
    """Offset a polyline in meters (+1 = left of direction, -1 = right).
    Also trims 4m off each end so lines don't overlap in intersections."""
    if len(pts) < 2:
        return pts

    # Trim ends slightly for cleaner visual intersection separation
    trimmed = list(pts)
    total_len = sum(
        math.hypot(trimmed[i + 1][0] - trimmed[i][0], trimmed[i + 1][1] - trimmed[i][1])
        for i in range(len(trimmed) - 1)
    )
    trim = min(4.5, total_len * 0.12)
    if trim > 0.5 and len(trimmed) >= 2:
        # Trim start
        dx, dy = trimmed[1][0] - trimmed[0][0], trimmed[1][1] - trimmed[0][1]
        seg_l = math.hypot(dx, dy)
        if seg_l > trim * 1.2:
            trimmed[0] = (trimmed[0][0] + dx * (trim / seg_l), trimmed[0][1] + dy * (trim / seg_l))
        # Trim end
        dx, dy = trimmed[-1][0] - trimmed[-2][0], trimmed[-1][1] - trimmed[-2][1]
        seg_l = math.hypot(dx, dy)
        if seg_l > trim * 1.2:
            trimmed[-1] = (trimmed[-1][0] - dx * (trim / seg_l), trimmed[-1][1] - dy * (trim / seg_l))

    out: list[tuple[float, float]] = []
    n = len(trimmed)
    for i in range(n):
        nx, ny = 0.0, 0.0
        cnt = 0
        if i > 0:
            vx, vy = trimmed[i][0] - trimmed[i - 1][0], trimmed[i][1] - trimmed[i - 1][1]
            l = math.hypot(vx, vy)
            if l > 1e-4:
                nx += (-vy / l) * side
                ny += (vx / l) * side
                cnt += 1
        if i < n - 1:
            vx, vy = trimmed[i + 1][0] - trimmed[i][0], trimmed[i + 1][1] - trimmed[i][1]
            l = math.hypot(vx, vy)
            if l > 1e-4:
                nx += (-vy / l) * side
                ny += (vx / l) * side
                cnt += 1
        if cnt > 0:
            nl = math.hypot(nx, ny)
            if nl > 1e-4:
                nx, ny = nx / nl, ny / nl
        out.append((trimmed[i][0] + nx * offset_m, trimmed[i][1] + ny * offset_m))
    return out


def compass_from_normal(nx: float, ny: float) -> str:
    ang = math.degrees(math.atan2(ny, nx))  # 0=E, 90=N, 180=W, -90=S
    dirs = ["E", "NE", "N", "NW", "W", "SW", "S", "SE"]
    idx = int(((ang + 360.0 + 22.5) % 360.0) // 45.0)
    return dirs[idx]


def pt_to_poly_signed_dist(px: float, py: float, pts: list[tuple[float, float]]) -> tuple[float, int, tuple[float, float]]:
    best_d2 = 1e18
    best_side = 1
    best_dir = (1.0, 0.0)
    for i in range(len(pts) - 1):
        ax, ay = pts[i]
        bx, by = pts[i + 1]
        vx, vy = bx - ax, by - ay
        l2 = vx * vx + vy * vy
        if l2 < 1e-6:
            continue
        t = max(0.0, min(1.0, ((px - ax) * vx + (py - ay) * vy) / l2))
        cx, cy = ax + t * vx, ay + t * vy
        d2 = (px - cx) ** 2 + (py - cy) ** 2
        if d2 < best_d2:
            best_d2 = d2
            cross = vx * (py - ay) - vy * (px - ax)
            best_side = 1 if cross >= 0 else -1
            L = math.sqrt(l2)
            best_dir = (vx / L, vy / L)
    return math.sqrt(best_d2), best_side, best_dir


def sample_polyline(pts: list[tuple[float, float]], step: float = 18.0) -> list[tuple[float, float, float, float]]:
    out = []
    for i in range(len(pts) - 1):
        ax, ay = pts[i]
        bx, by = pts[i + 1]
        vx, vy = bx - ax, by - ay
        L = math.hypot(vx, vy)
        if L < 1e-3:
            continue
        ux, uy = vx / L, vy / L
        n = max(1, int(L // step) + 1)
        for k in range(n):
            t = (k + 0.5) / n
            out.append((ax + t * vx, ay + t * vy, ux, uy))
    return out


def parse_days_mask(days_str: str | None) -> int:
    """Bitmask: bit 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat."""
    if not days_str:
        return 0b1111111  # every day
    s = days_str.strip().upper().replace(" ", "")
    if s in ("M-SU", "M-SUN", "ALL", "DAILY", "SU-SA"):
        return 0b1111111
    if s in ("M-SA", "M-S", "M-SAT"):
        return 0b1111110  # Mon-Sat
    if s in ("M-F", "MON-FRI"):
        return 0b0111110  # Mon-Fri
    if s in ("SA-SU", "SAT-SUN"):
        return 0b1000001
    mask = 0
    for tok in re.split(r"[,/&]+", s):
        if tok in ("SU", "SUN"):
            mask |= 1 << 0
        elif tok in ("M", "MO", "MON"):
            mask |= 1 << 1
        elif tok in ("TU", "TUE", "TUES"):
            mask |= 1 << 2
        elif tok in ("W", "WE", "WED"):
            mask |= 1 << 3
        elif tok in ("TH", "THU", "THUR", "THURS"):
            mask |= 1 << 4
        elif tok in ("F", "FR", "FRI"):
            mask |= 1 << 5
        elif tok in ("SA", "SAT"):
            mask |= 1 << 6
    return mask or 0b1111111


def parse_hhmm_minutes(val: str | None) -> int | None:
    if val is None:
        return None
    s = str(val).strip()
    if not s:
        return None
    if ":" in s:
        parts = s.split(":")
        try:
            h, m = int(parts[0]), int(parts[1])
            return h * 60 + m
        except ValueError:
            return None
    try:
        n = int(float(s))
        if n == 2400:
            return 1440
        h, m = divmod(n, 100)
        return h * 60 + m
    except ValueError:
        return None


def parse_ampm_time(tok: str) -> int | None:
    """Parse sign time tokens like '4PM', '12MID', '12MN', '6:30AM', '3P', '12NOON' -> minutes 0..1440."""
    t = tok.strip().upper().replace(" ", "")
    if t in ("12MID", "12MIDNIGHT", "12MN", "MIDNIGHT", "12AM", "12A"):
        return 0
    if t in ("12NOON", "12NN", "NOON", "12PM", "12P"):
        return 720
    m = re.match(r"^(\d{1,2})(?::(\d{2}))?(AM|PM|A|P)$", t)
    if not m:
        return None
    h = int(m.group(1))
    mins = int(m.group(2) or 0)
    ap = m.group(3)
    if ap in ("AM", "A"):
        if h == 12:
            h = 0
    else:
        if h != 12:
            h += 12
    return h * 60 + mins


SIGN_SKIP_PATS = (
    "STCL", "TANSAT", "TANP ANY", "NO STOPPING ANY", "COMMERCIAL", "CSV",
    "ZIPCAR", "GETAROUND", "CITY CAR", "TAXI", "BUS ", "FIRE LANE",
    "OVER 22", "7' HIGH", "6 WHEEL", "PHOTO ENFORCED", "BIKE", "SPECIFIC DTS",
    "PLO ", "CAR SHARE", "SHUTTLE", "30 MIN", "LOADING", "H/C", "ACCESSIBLE",
    "DRIVEWAY", "HYDRANT", "POLICE", "GOVT", "CONSUL", "DIPLOMAT", "SCHOOL",
    "SCHL", "MOTORCYCLE", "MUNI", "ZSGH", "EMERGENCY", "CALENDAR", "PZ ",
    "PERMIT", "MUST TURN", "2ND FRIDAY", "1ST ", "3RD ",
)

FACE_TO_COMPASS = {
    "NORTH": "N", "SOUTH": "S", "EAST": "E", "WEST": "W",
    "NORTHEAST": "NE", "NORTHWEST": "NW", "SOUTHEAST": "SE", "SOUTHWEST": "SW",
}
COMPASS_ORDER = ["E", "NE", "N", "NW", "W", "SW", "S", "SE"]


def compass_compatible(bs_a: str, bs_b: str) -> bool:
    if not bs_a or not bs_b:
        return False
    if bs_a == bs_b:
        return True
    try:
        ia, ib = COMPASS_ORDER.index(bs_a), COMPASS_ORDER.index(bs_b)
    except ValueError:
        return False
    diff = abs(ia - ib)
    return min(diff, 8 - diff) <= 1


def extract_face_compass(face: str) -> str | None:
    u = face.upper()
    if "CENTER ISLAND" in u or "MEDIAN" in u:
        return "MEDIAN"
    for word, code in (
        ("NORTHEAST", "NE"), ("NORTHWEST", "NW"), ("SOUTHEAST", "SE"), ("SOUTHWEST", "SW"),
        ("NORTH", "N"), ("SOUTH", "S"), ("EAST", "E"), ("WEST", "W"),
    ):
        if f"{word} SIDE" in u or u == word:
            return code
    return None


def parse_sign_tow_or_overnight(legend: str) -> list[tuple[str, int, int, int]]:
    """Parse Layer 58 passenger-car tow-away / overnight signs.
    Returns list of (kind: 'tow'|'overnight', days_mask, start_min, end_min).
    """
    u = re.sub(r"\s+", " ", legend.upper()).strip()
    if not u or any(p in u for p in SIGN_SKIP_PATS):
        return []

    # Handle compound signs like "3 HR PRK 7AM-6PM EXC SAT & SUN/NPRK 10PM-6AM EVERYDAY"
    parts = [u]
    if "/NPRK " in u:
        parts = ["NPRK " + u.split("/NPRK ", 1)[1]]

    out: list[tuple[str, int, int, int]] = []
    for part in parts:
        is_tow_prefix = any(k in part for k in ("TANS ", "TANP ", "NO STOPPING", "NO PARKING", "NPRK "))
        if not is_tow_prefix:
            continue

        # Parse days
        if any(k in part for k in ("EXC SAT & SUN", "EXCEPT SAT & SUN", "EX SAT & SUN", "MON-FRI", "M-F")):
            dmask = 0b0111110  # Mon-Fri
        elif any(k in part for k in ("MON-SAT", "M-SA", "EXC SUN")):
            dmask = 0b1111110  # Mon-Sat
        elif "MONDAY & THURSDAY" in part or "MON & THU" in part:
            dmask = (1 << 1) | (1 << 4)
        elif any(k in part for k in ("EVERYDAY", "DAILY", "ALL DAYS")):
            dmask = 0b1111111
        else:
            continue

        # Extract one or two time ranges like "7AM-9AM/4PM-6PM", "4PM-6PM", "10PM-6AM", "12MID- 6AM", "3P-8P"
        time_pat = r"(\d{1,2}(?::\d{2})?(?:AM|PM|MIDNIGHT|MID|MN|NOON|NN|A|P))\s*-\s*(\d{1,2}(?::\d{2})?(?:AM|PM|MIDNIGHT|MID|MN|NOON|NN|A|P))"
        matches = re.findall(time_pat, part)
        if not matches:
            continue

        for s_tok, e_tok in matches:
            sm = parse_ampm_time(s_tok)
            em = parse_ampm_time(e_tok)
            if sm is None or em is None or sm == em:
                continue
            # Classify overnight (any window crossing midnight or early-AM <=8am) vs daytime rush-hour tow-away
            is_overnight = (sm > em) or (sm == 0 and em <= 8 * 60) or (sm <= 3 * 60 and em <= 8 * 60)
            kind = "overnight" if is_overnight else "tow"
            out.append((kind, dmask, sm, em))
    return out


def clean_rpp_areas(row: dict) -> list[str]:
    areas = []
    for k in ("rpparea1", "rpparea2", "rpparea3"):
        v = row.get(k)
        if v:
            v = str(v).strip().upper()
            if v and v != "0" and v not in areas:
                areas.append(v)
    return areas


def format_street_name(name: str) -> str:
    if not name:
        return "Unnamed St"
    return " ".join(w.capitalize() if not re.match(r"^\d+(ST|ND|RD|TH)$", w) else w.lower() for w in name.strip().split())


def main() -> None:
    t0 = time.time()
    print("Loading raw DataSF snapshots...", flush=True)
    sweep = json.loads((RAW / "street_sweeping.json").read_text())
    regs = json.loads((RAW / "parking_regulations.json").read_text())
    meters = json.loads((RAW / "parking_meters.json").read_text())
    tow = json.loads((RAW / "meter_tow_policies.json").read_text())
    mop = json.loads((RAW / "meter_op_summary.json").read_text())
    census = json.loads((RAW / "parking_census.json").read_text())
    streets = json.loads((RAW / "streets.json").read_text())
    manifest = json.loads((RAW / "manifest.json").read_text())

    # Optional SFMTA Digital Curb & Sign Inventory snapshots (from scrape_sfmta_curb.py)
    curb_zones_bf: dict[str, dict] = {}
    cz_path = RAW / "sfmta_curb_zones_bf.json"
    if cz_path.exists():
        curb_zones_bf = json.loads(cz_path.read_text())
        print(f"Loaded SFMTA Digital Curb Layer 57 ({len(curb_zones_bf)} blockfaces).", flush=True)

    tow_signs: list[dict] = []
    signs_path = RAW / "sfmta_tow_overnight_signs.json"
    if signs_path.exists():
        tow_signs = json.loads(signs_path.read_text())
        print(f"Loaded SFMTA Sign Inventory Layer 58 ({len(tow_signs)} active tow/overnight signs).", flush=True)

    clearways_l56: list[dict] = []
    cw_path = RAW / "sfmta_clearways_l56.json"
    if cw_path.exists():
        clearways_l56 = json.loads(cw_path.read_text())
        print(f"Loaded SFMTA Digital Curb Layer 56 clearways ({len(clearways_l56)} rows).", flush=True)

    # 1. Index active drivable streets & build spatial grid
    street_by_cnn: dict[str, dict] = {}
    street_pts: dict[str, list[tuple[float, float]]] = {}
    grid: dict[tuple[int, int], set[str]] = defaultdict(set)

    # Also collect CNNs that appear in street sweeping or meters so we don't accidentally drop valid parking streets
    parking_cnns = {r.get("cnn") for r in sweep if r.get("cnn")} | {
        m.get("street_seg_ctrln_id") for m in meters if m.get("street_seg_ctrln_id")
    }

    for s in streets:
        cnn = s.get("cnn")
        line = s.get("line")
        if not cnn or not line or line.get("type") != "LineString":
            continue
        layer = s.get("layer", "")
        if layer in EXCLUDED_LAYERS and cnn not in parking_cnns:
            continue
        coords = line["coordinates"]
        if len(coords) < 2:
            continue
        pts = [to_xy(p[0], p[1]) for p in coords]
        length = sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1))
        if length < 6.0:
            continue
        street_by_cnn[cnn] = s
        street_pts[cnn] = pts
        for x, y in pts:
            gx, gy = int(x // 100), int(y // 100)
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    grid[(gx + dx, gy + dy)].add(cnn)

    # Recover any CNNs present in street_sweeping.json whose CNN was retired/missing from active streets.json
    recovered_sw_cnns = 0
    for row in sweep:
        cnn = row.get("cnn")
        line = row.get("line")
        if not cnn or cnn in street_by_cnn or not line or line.get("type") != "LineString":
            continue
        coords = line.get("coordinates", [])
        if len(coords) < 2:
            continue
        pts = [to_xy(p[0], p[1]) for p in coords]
        street_by_cnn[cnn] = {
            "cnn": cnn,
            "streetname": row.get("corridor") or "Unnamed St",
            "nhood": "San Francisco",
            "oneway": "B",
            "layer": "STREETS",
            "line": line,
        }
        street_pts[cnn] = pts
        for x, y in pts:
            gx, gy = int(x // 100), int(y // 100)
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    grid[(gx + dx, gy + dy)].add(cnn)
        recovered_sw_cnns += 1

    print(f"Indexed {len(street_by_cnn)} drivable street segments (recovered {recovered_sw_cnns} sweeping-only CNNs).", flush=True)

    # 2. Index street sweeping per (cnn, rl)
    sweep_by_bf: dict[tuple[str, str], list[list[int]]] = defaultdict(list)
    sweep_meta_by_bf: dict[tuple[str, str], dict] = {}
    # Track blocks that have an explicit weekday=='Holiday' row with holidays=='1'
    # so we propagate hol=1 onto their matching normal-weekday sweeping hours!
    holiday_sweep_hours: set[tuple[str, str, int, int]] = set()
    holiday_sweep_bfs: set[tuple[str, str]] = set()

    for row in sweep:
        cnn = row.get("cnn")
        rl = row.get("cnnrightleft")
        if cnn not in street_by_cnn or rl not in ("L", "R"):
            continue
        key = (cnn, rl)
        if key not in sweep_meta_by_bf:
            raw_lim = re.sub(r"\s+", " ", (row.get("limits") or "").replace("  -  ", " – ")).strip()
            raw_lim = raw_lim.replace(" - ", " – ")
            sweep_meta_by_bf[key] = {
                "bs": BLOCKSIDE_SHORT.get(row.get("blockside", ""), ""),
                "lim": raw_lim,
                "corridor": row.get("corridor") or "",
            }
        wd = row.get("weekday")
        if wd == "Holiday":
            if str(row.get("holidays", "0")) == "1":
                try:
                    holiday_sweep_hours.add((cnn, rl, int(row.get("fromhour", 0)), int(row.get("tohour", 0))))
                except ValueError:
                    pass
                holiday_sweep_bfs.add(key)
            continue
        day_idx = WEEKDAY_MAP.get(wd)
        if day_idx is None:
            continue
        try:
            fh = int(row.get("fromhour", 0))
            th = int(row.get("tohour", 0))
        except ValueError:
            continue
        wmask = 0
        for wi in range(1, 6):
            if str(row.get(f"week{wi}", "0")) == "1":
                wmask |= 1 << (wi - 1)
        if wmask == 0:
            wmask = 0b11111
        hol = 1 if str(row.get("holidays", "0")) == "1" else 0
        tup = [1 << day_idx, fh, th, wmask, hol]
        if tup not in sweep_by_bf[key]:
            sweep_by_bf[key].append(tup)

    # Propagate Holiday-row sweeping flag onto matching weekday sweeping entries
    hol_propagated = 0
    for key, entries in sweep_by_bf.items():
        if key not in holiday_sweep_bfs:
            continue
        for ent in entries:
            if ent[4] == 0 and (key[0], key[1], ent[1], ent[2]) in holiday_sweep_hours:
                ent[4] = 1
                hol_propagated += 1

    # Merge identical sweeping hours/weeks/holidays on the same blockface into a combined dayMask
    for key, entries in list(sweep_by_bf.items()):
        merged: dict[tuple[int, int, int, int], int] = {}
        for dm, fh, th, wm, hol in entries:
            k = (fh, th, wm, hol)
            merged[k] = merged.get(k, 0) | dm
        sweep_by_bf[key] = [[dm, fh, th, wm, hol] for (fh, th, wm, hol), dm in sorted(merged.items())]

    print(f"Indexed sweeping for {len(sweep_by_bf)} blockfaces (propagated holiday flag on {hol_propagated} entries).", flush=True)

    # 3. Spatially match parking regulations -> (cnn, rl)
    regs_by_bf: dict[tuple[str, str], list[list]] = defaultdict(list)
    all_rpp_areas: set[str] = set()
    reg_matched_count = 0

    for row in regs:
        shape = row.get("shape")
        reg_raw = (row.get("regulation") or "").strip().lower()
        if not shape or not reg_raw:
            continue
        # Typical passenger cars are exempt from oversized-vehicle bans
        if "oversized" in reg_raw:
            continue

        if "no parking any" in reg_raw:
            rtype = 2
        elif "no stopping" in reg_raw or "limited no parking" in reg_raw:
            rtype = 3
        elif "overnight" in reg_raw:
            rtype = 4
        elif "government" in reg_raw:
            rtype = 5
        elif "pay" in reg_raw or "paid" in reg_raw:
            rtype = 1
        elif "time limit" in reg_raw:
            rtype = 0
        else:
            continue

        days_mask = parse_days_mask(row.get("days"))
        start_min = parse_hhmm_minutes(row.get("hrs_begin"))
        end_min = parse_hhmm_minutes(row.get("hrs_end"))
        if rtype == 2:
            start_min, end_min = 0, 1440
        else:
            if start_min is None or start_min == 1440:
                # '2400' as a start time (e.g. '2400-600' overnight ban) means 00:00 midnight
                start_min = 0
            if end_min is None or end_min == 0:
                end_min = 1440 if rtype != 4 else 360

        hr_lim = row.get("hrlimit")
        limit_min = 0
        if hr_lim is not None:
            try:
                limit_min = int(round(float(hr_lim) * 60))
            except ValueError:
                limit_min = 0
        if rtype == 0 and limit_min <= 0:
            limit_min = 120

        rpp = clean_rpp_areas(row)
        # Check if exceptions explicitly say RPP NOT exempt (rare)
        exc = (row.get("exceptions") or "").lower()
        if "applies to all vehicles" in exc and rtype in (2, 3, 4, 5):
            rpp = []
        for a in rpp:
            all_rpp_areas.add(a)

        lines = shape["coordinates"] if shape["type"] == "MultiLineString" else [shape["coordinates"]]
        hit_bfs: set[tuple[str, str]] = set()
        for ln in lines:
            if len(ln) < 2:
                continue
            pts = [to_xy(p[0], p[1]) for p in ln]
            for px, py, ux, uy in sample_polyline(pts, step=18.0):
                cands = grid.get((int(px // 100), int(py // 100)), ())
                best_d = 28.0
                best_key = None
                for cnn in cands:
                    d, side, (sx, sy) = pt_to_poly_signed_dist(px, py, street_pts[cnn])
                    if abs(ux * sx + uy * sy) < 0.65:
                        continue
                    if d < best_d:
                        best_d = d
                        best_key = (cnn, "L" if side > 0 else "R")
                if best_key:
                    hit_bfs.add(best_key)

        if hit_bfs:
            reg_matched_count += 1
            tup = [rtype, days_mask, start_min, end_min, limit_min, rpp]
            for key in hit_bfs:
                if tup not in regs_by_bf[key]:
                    regs_by_bf[key].append(tup)

    print(f"Matched {reg_matched_count} parking regulations across {len(regs_by_bf)} blockfaces.", flush=True)

    # 4. Index meter policies (OP & TOW) by post_id, then aggregate per (cnn, rl)
    op_by_post: dict[str, list[tuple[int, int, int, int, int]]] = defaultdict(list)
    for r in mop:
        pid = r.get("postid")
        day_idx = WEEKDAY_MAP.get(r.get("dayofweek", ""))
        if not pid or day_idx is None:
            continue
        sm = parse_hhmm_minutes(r.get("start_time"))
        em = parse_hhmm_minutes(r.get("end_time"))
        if sm is None or em is None:
            continue
        try:
            lim = int(float(r.get("min_limit") or 120))
        except ValueError:
            lim = 120
        try:
            rate = int(round(float(r.get("max_rate") or 0) * 100))
        except ValueError:
            rate = 0
        op_by_post[pid].append((day_idx, sm, em, lim, rate))

    tow_by_post: dict[str, list[tuple[int, int, int]]] = defaultdict(list)
    for r in tow:
        pid = r.get("postid")
        day_idx = WEEKDAY_MAP.get(r.get("dayofweek", ""))
        if not pid or day_idx is None:
            continue
        sm = parse_hhmm_minutes(r.get("starttime"))
        em = parse_hhmm_minutes(r.get("endtime"))
        if sm is None or em is None:
            continue
        tow_by_post[pid].append((day_idx, sm, em))

    meters_by_bf: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for m in meters:
        cnn = m.get("street_seg_ctrln_id")
        if cnn not in street_pts:
            continue
        try:
            lon, lat = float(m["longitude"]), float(m["latitude"])
        except (TypeError, ValueError):
            continue
        px, py = to_xy(lon, lat)
        d, side, _ = pt_to_poly_signed_dist(px, py, street_pts[cnn])
        if d < 35.0:
            key = (cnn, "L" if side > 0 else "R")
            meters_by_bf[key].append(m)

    meter_rules_by_bf: dict[tuple[str, str], list[list[int]]] = {}
    tow_rules_by_bf: dict[tuple[str, str], list[list[int]]] = {}
    meter_gen_count_by_bf: dict[tuple[str, str], int] = {}
    commercial_only_meter_bfs = 0

    for key, mlist in meters_by_bf.items():
        # General passenger meters are Grey, Green (short term).
        # Yellow (commercial loading), Red (6-wheel truck loading), Black (motorcycle), Brown (tour bus)
        # are NOT passenger-car meters!
        car_meters = [m for m in mlist if (m.get("cap_color") or "").lower() in ("grey", "gray", "green", "")]
        comm_meters = [m for m in mlist if (m.get("cap_color") or "").lower() in ("yellow", "red")]
        gen_count = sum(1 for m in mlist if (m.get("cap_color") or "").lower() in ("grey", "gray", ""))
        meter_gen_count_by_bf[key] = max(gen_count, len(car_meters))

        # Aggregate tow-away across ALL meters on this blockface
        tow_set: dict[tuple[int, int], int] = {}
        for m in mlist:
            pid = m.get("post_id")
            if not pid:
                continue
            for d_idx, sm, em in tow_by_post.get(pid, ()):
                tow_set[(sm, em)] = tow_set.get((sm, em), 0) | (1 << d_idx)

        if tow_set:
            tow_rules_by_bf[key] = [[dm, sm, em] for (sm, em), dm in sorted(tow_set.items())]

        # If a blockface has ONLY commercial loading meters (Yellow/Red) and NO passenger car meters,
        # emit its loading hours as No Parking (rtype=3) instead of pretending they are passenger car meters!
        if not car_meters:
            if comm_meters:
                comm_scheds: dict[int, Counter] = defaultdict(Counter)
                for m in comm_meters:
                    pid = m.get("post_id")
                    if not pid:
                        continue
                    for d_idx, sm, em, _lim, _rate in op_by_post.get(pid, ()):
                        comm_scheds[d_idx][(sm, em)] += 1
                merged_c: dict[tuple[int, int], int] = {}
                for d_idx, counter in comm_scheds.items():
                    (sm, em), _ = counter.most_common(1)[0]
                    merged_c[(sm, em)] = merged_c.get((sm, em), 0) | (1 << d_idx)
                if not merged_c:
                    merged_c[(420, 1080)] = 0b1111110  # Default Mon-Sat 7am-6pm commercial loading
                for (sm, em), dm in sorted(merged_c.items()):
                    tup = [3, dm, sm, em, 0, []]
                    if tup not in regs_by_bf[key]:
                        regs_by_bf[key].append(tup)
                commercial_only_meter_bfs += 1
            continue

        # Aggregate operating hours across car meters on this blockface (mode per day)
        day_scheds: dict[int, Counter] = defaultdict(Counter)
        day_rates: dict[int, list[int]] = defaultdict(list)

        for m in car_meters:
            pid = m.get("post_id")
            if not pid:
                continue
            for d_idx, sm, em, lim, rate in op_by_post.get(pid, ()):
                day_scheds[d_idx][(sm, em, lim)] += 1
                if rate > 0:
                    day_rates[d_idx].append(rate)

        # Merge days with identical (sm, em, lim)
        merged_m: dict[tuple[int, int, int], list] = {}
        for d_idx, counter in day_scheds.items():
            (sm, em, lim), _ = counter.most_common(1)[0]
            rate = int(round(sum(day_rates[d_idx]) / len(day_rates[d_idx]))) if day_rates[d_idx] else 0
            k = (sm, em, lim)
            if k not in merged_m:
                merged_m[k] = [0, rate]
            merged_m[k][0] |= 1 << d_idx
            merged_m[k][1] = max(merged_m[k][1], rate)

        if merged_m:
            meter_rules_by_bf[key] = [
                [dm, sm, em, lim, rate, len(car_meters)]
                for (sm, em, lim), (dm, rate) in sorted(merged_m.items())
            ]
        elif car_meters:
            # Fallback default SF meter hours (Mon-Sat 9am-6pm, 2h) if meter had no OP policy row
            meter_rules_by_bf[key] = [[0b1111110, 540, 1080, 120, 350, len(car_meters)]]

    print(
        f"Indexed meters for {len(meter_rules_by_bf)} blockfaces ({commercial_only_meter_bfs} commercial-only converted to loading/no-parking), "
        f"meter tow-away for {len(tow_rules_by_bf)}.",
        flush=True,
    )

    # 4b. Precompute compass blockside (N/NE/E/SE/S/SW/W/NW) per (cnn, rl) for sign matching
    bs_by_bf: dict[tuple[str, str], str] = {}
    for cnn, pts in street_pts.items():
        vx, vy = pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1]
        vl = math.hypot(vx, vy) or 1.0
        vx, vy = vx / vl, vy / vl
        for rl, side in (("L", 1), ("R", -1)):
            sm = sweep_meta_by_bf.get((cnn, rl))
            if sm and sm["bs"]:
                bs_by_bf[(cnn, rl)] = sm["bs"]
            else:
                bs_by_bf[(cnn, rl)] = compass_from_normal(-vy * side, vx * side)

    # 4c. Fuse SFMTA Layer 58 (In-Service Tow-Away & No-Overnight metal signs)
    l58_tow_added = 0
    l58_overnight_added = 0
    for sgn in tow_signs:
        cnn = sgn.get("cnn") or ""
        if cnn not in street_pts:
            continue
        parsed = parse_sign_tow_or_overnight(sgn.get("legend") or "")
        if not parsed:
            continue
        face_comp = extract_face_compass(sgn.get("face") or "")
        if face_comp == "MEDIAN":
            continue

        target_rl: str | None = None
        if face_comp:
            bs_l = bs_by_bf.get((cnn, "L"), "")
            bs_r = bs_by_bf.get((cnn, "R"), "")
            l_exact = (bs_l == face_comp)
            r_exact = (bs_r == face_comp)
            if l_exact and not r_exact:
                target_rl = "L"
            elif r_exact and not l_exact:
                target_rl = "R"
            else:
                l_ok = compass_compatible(bs_l, face_comp)
                r_ok = compass_compatible(bs_r, face_comp)
                if l_ok and not r_ok:
                    target_rl = "L"
                elif r_ok and not l_ok:
                    target_rl = "R"
        if target_rl is None:
            sx, sy = sgn.get("x"), sgn.get("y")
            if sx is not None and sy is not None:
                d, side, _ = pt_to_poly_signed_dist(*to_xy(float(sx), float(sy)), street_pts[cnn])
                if 2.5 <= d <= 25.0:
                    target_rl = "L" if side > 0 else "R"
        if target_rl is None:
            continue

        key = (cnn, target_rl)
        for kind, dmask, sm, em in parsed:
            if kind == "tow":
                tup = [dmask, sm, em]
                cur_tw = tow_rules_by_bf.setdefault(key, [])
                if tup not in cur_tw:
                    cur_tw.append(tup)
                    l58_tow_added += 1
            else:
                tup = [4, dmask, sm, em, 0, []]
                if tup not in regs_by_bf[key]:
                    regs_by_bf[key].append(tup)
                    l58_overnight_added += 1

    print(f"Fused Layer 58 signs: +{l58_tow_added} tow-away rules, +{l58_overnight_added} no-overnight rules.", flush=True)

    # 4d. Fuse SFMTA Layer 56 multi-day clearways & overnight bans (blockface-majority zones only)
    l56_by_bf: dict[tuple[str, str], dict[tuple[int, int, int], float]] = defaultdict(lambda: defaultdict(float))
    for r in clearways_l56:
        cnn = r.get("cnn") or ""
        rl = r.get("rl") or ""
        if cnn not in street_pts or rl not in ("L", "R"):
            continue
        dmask = parse_days_mask(r.get("days"))
        sm = parse_hhmm_minutes(r.get("start"))
        em = parse_hhmm_minutes(r.get("end"))
        if sm is None or em is None or sm >= em:
            continue
        # Normalize 23:59 -> 1440
        if em == 1439:
            em = 1440
        l56_by_bf[(cnn, rl)][(dmask, sm, em)] += float(r.get("len") or 0.0)

    l56_tow_added = 0
    l56_overnight_added = 0
    for key, sched_lens in l56_by_bf.items():
        cz = curb_zones_bf.get(f"{key[0]}:{key[1]}")
        park_len = cz["park_len"] if cz else 0.0
        # Skip if already 100% No Parking in Layer 57
        if cz and cz["total_len"] >= 30.0 and park_len < 14.0:
            continue
        min_len = max(40.0, 0.5 * park_len) if park_len > 0 else 60.0

        # Filter qualifying schedules
        qual = {(dm, sm, em) for (dm, sm, em), lft in sched_lens.items() if lft >= min_len}
        if not qual:
            continue

        # Merge split daily overnight pairs: (127, 1320, 1440) + (127, 0, 360) -> overnight 22:00-06:00
        merged_overnight: set[tuple[int, int, int]] = set()
        for dm, sm, em in list(qual):
            if em == 1440 and sm >= 1200:  # >= 8pm to midnight
                partner = next(((d2, s2, e2) for (d2, s2, e2) in qual if d2 == dm and s2 == 0 and e2 <= 420), None)
                if partner:
                    qual.discard((dm, sm, em))
                    qual.discard(partner)
                    merged_overnight.add((dm, sm, partner[2]))

        existing_sw = sweep_by_bf.get(key, [])
        for dm, sm, em in sorted(merged_overnight):
            tup = [4, dm, sm, em, 0, []]
            if tup not in regs_by_bf[key]:
                regs_by_bf[key].append(tup)
                l56_overnight_added += 1

        for dm, sm, em in sorted(qual):
            # Skip early-morning sweeping mirrors (e.g. 00:00-06:00, 02:00-06:00, 04:00-06:00, 05:00-07:00)
            # when the blockface already has early-morning street sweeping in yhqp-riqs
            if sm < 360 and em <= 420:
                if any(sw_e[1] <= 6 for sw_e in existing_sw):
                    continue
                # True 7-day daily overnight ban (e.g. parks/beaches 00:00-06:00, 00:00-05:00, 01:00-06:00)
                if dm == 0b1111111 and sm <= 60 and em <= 420:
                    tup = [4, dm, sm, em, 0, []]
                    if tup not in regs_by_bf[key]:
                        regs_by_bf[key].append(tup)
                        l56_overnight_added += 1
                continue
            # Weekday rush-hour / daytime tow-away clearways (e.g. Mon-Fri 16:00-18:00, 15:00-19:00, 07:00-10:00)
            if dm == 0b0111110 and (
                (360 <= sm <= 480 and em <= 600)  # AM rush (6am-10am)
                or (840 <= sm <= 1020 and em <= 1200)  # PM rush (2pm-8pm)
            ):
                tup = [dm, sm, em]
                cur_tw = tow_rules_by_bf.setdefault(key, [])
                if tup not in cur_tw:
                    cur_tw.append(tup)
                    l56_tow_added += 1

    print(f"Fused Layer 56 clearways: +{l56_tow_added} tow-away rules, +{l56_overnight_added} no-overnight rules.", flush=True)

    # 4e. Fuse SFMTA Digital Curb Layer 57 No-Parking-Anytime (100% non-parkable curbs!)
    l57_nopark_added = 0
    for key_str, cz in curb_zones_bf.items():
        cnn, rl = key_str.split(":", 1)
        key = (cnn, rl)
        if cnn not in street_pts:
            continue
        # Only mark 100% No Parking Anytime if Layer 57 mapped >= 30ft of curb,
        # legal General/RPP parking is < 14ft (< 1 car length), AND no active passenger car meters exist!
        if cz["total_len"] >= 30.0 and cz["park_len"] < 14.0 and meter_gen_count_by_bf.get(key, 0) == 0:
            # Replace stale RPP / time-limit rules on this fully red/driveway/transit curb
            if not any(r[0] == 2 for r in regs_by_bf.get(key, ())):
                regs_by_bf[key] = [[2, 0b1111111, 0, 1440, 0, []]]
                l57_nopark_added += 1

    print(f"Fused Layer 57 Digital Curb: marked {l57_nopark_added} 100%-non-parkable blockfaces as No Parking Anytime.", flush=True)

    # 5. Index On-Street Parking Census (supply per CNN)
    census_by_cnn: dict[str, int] = {}
    for r in census:
        cnn = r.get("cnn")
        if not cnn or r.get("prkg_sply") is None:
            continue
        try:
            sp = int(round(float(r["prkg_sply"])))
        except ValueError:
            continue
        if sp == 5555 or sp < 0:
            continue
        census_by_cnn[cnn] = sp

    # 6. Build node index for directed road graph (for experimental cruising loop)
    node_idx_map: dict[str, int] = {}
    def get_node_id(node_cnn: str | None, fallback_xy: tuple[float, float]) -> int:
        k = f"n:{node_cnn}" if node_cnn else f"p:{int(round(fallback_xy[0]/3))},{int(round(fallback_xy[1]/3))}"
        if k not in node_idx_map:
            node_idx_map[k] = len(node_idx_map)
        return node_idx_map[k]

    # 7. Assemble blockfaces
    names_map: dict[str, int] = {}
    names_list: list[str] = []
    nhoods_map: dict[str, int] = {}
    nhoods_list: list[str] = []

    def intern(val: str, mp: dict[str, int], lst: list[str]) -> int:
        if val not in mp:
            mp[val] = len(lst)
            lst.append(val)
        return mp[val]

    blockfaces: list[dict] = []
    bf_id = 0

    for cnn, s in sorted(street_by_cnn.items()):
        pts = street_pts[cnn]
        # Simplify centerline before offsetting
        simp = simplify_dp(pts, eps=1.8)
        seg_len = int(round(sum(
            math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
            for i in range(len(pts) - 1)
        )))

        # Street-level attributes
        st_name = format_street_name(s.get("streetname") or "")
        nhood = (s.get("nhood") or "").strip() or "San Francisco"
        ni = intern(st_name, names_map, names_list)
        nh = intern(nhood, nhoods_map, nhoods_list)

        f_st = format_street_name(s.get("f_st") or "") if s.get("f_st") else ""
        t_st = format_street_name(s.get("t_st") or "") if s.get("t_st") else ""
        default_lim = f"{f_st} – {t_st}" if (f_st and t_st) else (f_st or t_st)

        ow_str = s.get("oneway", "B")
        ow = 1 if ow_str == "F" else (2 if ow_str == "T" else 0)
        fn = get_node_id(s.get("f_node_cnn"), pts[0])
        tn = get_node_id(s.get("t_node_cnn"), pts[-1])

        # Determine supply split between L and R sides
        total_sp = census_by_cnn.get(cnn, -1)
        no_park_l = any(r[0] == 2 for r in regs_by_bf.get((cnn, "L"), ()))
        no_park_r = any(r[0] == 2 for r in regs_by_bf.get((cnn, "R"), ()))

        vx, vy = pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1]
        vl = math.hypot(vx, vy) or 1.0
        vx, vy = vx / vl, vy / vl

        for rl, side in (("L", 1), ("R", -1)):
            key = (cnn, rl)
            sw = sweep_by_bf.get(key, [])
            rg = regs_by_bf.get(key, [])
            mt = meter_rules_by_bf.get(key, [])
            tw = tow_rules_by_bf.get(key, [])

            # Include blockface if it's a normal SF street OR has any parking/sweeping/meter/census data
            if not sw and not rg and not mt and total_sp <= 0 and s.get("layer") != "STREETS":
                continue

            off_pts = offset_polyline(simp, side=side, offset_m=3.8)
            flat_coords: list[float] = []
            for x, y in off_pts:
                lon, lat = to_lonlat(x, y)
                flat_coords.append(lon)
                flat_coords.append(lat)

            sm = sweep_meta_by_bf.get(key)
            if sm and sm["bs"]:
                bs = sm["bs"]
            else:
                nx, ny = (-vy * side, vx * side)
                bs = compass_from_normal(nx, ny)
            raw_lim = sm["lim"] if sm and sm["lim"] else ""
            # Guard against truncated DataSF sweeping limits like "n Ness Ave - Fort Mason 21"
            if raw_lim and not raw_lim[0].islower() and raw_lim.lower() not in ("end – end", "nd – end"):
                lim = raw_lim
            elif default_lim:
                lim = default_lim
            else:
                lim = ""

            # Estimate parking spaces on this blockface side:
            # 1) No Parking Anytime -> 0
            # 2) Non-SFMTA park / federal (Presidio, Fort Mason) / private roads without SFMTA rules -> -1 (unmapped)
            # 3) Active passenger car meters -> physical meter count
            # 4) SFMTA Digital Curb Layer 57 (2026 curb-by-curb measurement per side!)
            # 5) Fallback to 2010 On-Street Parking Census (split across parkable sides)
            is_no_park = no_park_l if rl == "L" else no_park_r
            other_no_park = no_park_r if rl == "L" else no_park_l
            m_cnt = meter_gen_count_by_bf.get(key, 0)
            cz = curb_zones_bf.get(f"{cnn}:{rl}")
            is_non_sfmta = (s.get("layer") or "") in NON_SFMTA_LAYERS
            if is_no_park:
                sp = 0
            elif is_non_sfmta and not sw and not rg and not mt and not tw:
                sp = -1
            elif m_cnt > 0:
                sp = m_cnt
            elif cz and cz["park_len"] >= 14.0:
                sp = int(round(cz["park_sp"])) if cz["park_sp"] >= 1.0 else max(1, int(cz["park_len"] // 20.0))
            elif total_sp >= 0:
                if other_no_park:
                    sp = total_sp
                else:
                    sp = (total_sp + (1 if rl == "L" else 0)) // 2
            else:
                sp = -1

            rec: dict = {
                "id": bf_id,
                "cnn": cnn,
                "rl": rl,
                "bs": bs,
                "ni": ni,
                "nh": nh,
                "lim": lim,
                "len": seg_len,
                "c": flat_coords,
                "fn": fn,
                "tn": tn,
                "ow": ow,
                "sp": sp,
            }
            if sw:
                rec["sw"] = sw
            if rg:
                rec["rg"] = rg
            if mt:
                rec["mt"] = mt
            if tw:
                rec["tw"] = tw

            blockfaces.append(rec)
            bf_id += 1

    rpp_sorted = sorted(all_rpp_areas, key=lambda a: (len(a), a))

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    payload = {
        "meta": {
            "built_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "scraped_at": manifest.get("scraped_at"),
            "blockface_count": len(blockfaces),
            "rpp_areas": rpp_sorted,
            "node_count": len(node_idx_map),
        },
        "names": names_list,
        "nhoods": nhoods_list,
        "blockfaces": blockfaces,
    }

    out_path = OUT_DIR / "sf_parking.json"
    out_text = json.dumps(payload, separators=(",", ":"))
    out_path.write_text(out_text, encoding="utf-8")

    import gzip
    gz_bytes = gzip.compress(out_text.encode("utf-8"), compresslevel=6)
    size_mb = len(out_text) / (1024 * 1024)
    gz_mb = len(gz_bytes) / (1024 * 1024)

    stats = {
        "blockfaces": len(blockfaces),
        "with_sweeping": sum(1 for b in blockfaces if "sw" in b),
        "with_regs": sum(1 for b in blockfaces if "rg" in b),
        "with_meters": sum(1 for b in blockfaces if "mt" in b),
        "with_tow": sum(1 for b in blockfaces if "tw" in b),
        "with_supply_known": sum(1 for b in blockfaces if b["sp"] >= 0),
        "total_estimated_spaces": sum(b["sp"] for b in blockfaces if b["sp"] > 0),
        "rpp_areas": rpp_sorted,
        "raw_json_mb": round(size_mb, 2),
        "gzip_mb": round(gz_mb, 2),
        "build_seconds": round(time.time() - t0, 2),
    }
    (ROOT / "data" / "build_report.json").write_text(json.dumps(stats, indent=2), encoding="utf-8")
    print(json.dumps(stats, indent=2), flush=True)


if __name__ == "__main__":
    main()
