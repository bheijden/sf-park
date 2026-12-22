#!/usr/bin/env python3
"""Scrape official SFMTA ArcGIS Digital Curb & Sign Inventory layers into data/raw/:
  1. Layer 57 (MTA.curb_zones_primary_pcy_cat): per-(CNN, L/R) legal parking vs No-Parking /
     Driveway / Loading / Transit curb lengths & exact NUM_SPACES -> sfmta_curb_zones_bf.json
  2. Layer 58 (signs): active In-Service Tow-Away (TANS/TANP) & No-Overnight metal signs
     with CORNER_SIDE_FACING + coordinates -> sfmta_tow_overnight_signs.json
  3. Layer 56 (MTA.curb_zones_all_policies): multi-day No Parking Some Time clearways &
     overnight bans with curb-offset midpoints -> sfmta_clearways_l56.json

Usage:
    python3 scripts/scrape_sfmta_curb.py [--force]
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import time
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
FS_BASE = "https://services.sfmta.com/arcgis/rest/services/DataSF/master/FeatureServer"
HEADERS = {"User-Agent": "sf-park-scraper/1.0"}

LAT0 = 37.7749
MX = 111320.0 * math.cos(math.radians(LAT0))
MY = 110540.0

PARKABLE_POLICIES = {"General Parking", "Residential Permit Parking"}


def to_xy(lon: float, lat: float) -> tuple[float, float]:
    return (lon * MX, lat * MY)


def pt_to_poly_signed_dist(px: float, py: float, pts: list[tuple[float, float]]) -> tuple[float, int]:
    best_d2 = 1e18
    best_side = 1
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
    return math.sqrt(best_d2), best_side


def fetch_json(url: str, retries: int = 4) -> dict:
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                if "error" in data:
                    raise RuntimeError(f"ArcGIS error: {data['error']}")
                return data
        except Exception as exc:
            if attempt == retries - 1:
                raise
            wait = 2 ** (attempt + 1)
            print(f"    retry {attempt + 1} ({exc}); sleeping {wait}s...", flush=True)
            time.sleep(wait)
    return {}


def get_count(layer: int, where: str) -> int:
    qs = urllib.parse.urlencode({"where": where, "returnCountOnly": "true", "f": "json"})
    return int(fetch_json(f"{FS_BASE}/{layer}/query?{qs}").get("count", 0))


def load_street_pts() -> dict[str, list[tuple[float, float]]]:
    st_pts: dict[str, list[tuple[float, float]]] = {}
    streets = json.loads((RAW / "streets.json").read_text())
    for s in streets:
        cnn = s.get("cnn")
        line = s.get("line")
        if cnn and line and line.get("type") == "LineString" and len(line["coordinates"]) >= 2:
            st_pts[str(cnn)] = [to_xy(p[0], p[1]) for p in line["coordinates"]]
    sweep = json.loads((RAW / "street_sweeping.json").read_text())
    for r in sweep:
        cnn = r.get("cnn")
        line = r.get("line")
        if cnn and str(cnn) not in st_pts and line and line.get("type") == "LineString" and len(line["coordinates"]) >= 2:
            st_pts[str(cnn)] = [to_xy(p[0], p[1]) for p in line["coordinates"]]
    return st_pts


def scrape_layer57(st_pts: dict[str, list[tuple[float, float]]], force: bool) -> None:
    out_path = RAW / "sfmta_curb_zones_bf.json"
    if out_path.exists() and not force:
        existing = json.loads(out_path.read_text())
        print(f"  [cached] sfmta_curb_zones_bf ({len(existing)} blockfaces)", flush=True)
        return

    t0 = time.time()
    total = get_count(57, "1=1")
    page_size = 10000
    offsets = list(range(0, total, page_size))
    print(f"Scraping Layer 57 (MTA.curb_zones_primary_pcy_cat): {total} rows in {len(offsets)} pages...", flush=True)

    def fetch_page(off: int) -> list[dict]:
        qs = urllib.parse.urlencode({
            "where": "1=1",
            "outFields": "STREET_CNN,CZ_PRIMARY_CURB_POLICY,LENGTH_FT,NUM_SPACES,BLOCKFACE_LENGTH_FT",
            "returnGeometry": "true",
            "outSR": "4326",
            "geometryPrecision": "5",
            "maxAllowableOffset": "0.0005",
            "orderByFields": "OBJECTID ASC",
            "resultOffset": str(off),
            "resultRecordCount": str(page_size),
            "f": "json",
        })
        return fetch_json(f"{FS_BASE}/57/query?{qs}").get("features", [])

    agg: dict[str, dict] = {}
    matched = 0
    skipped = 0

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futs = {pool.submit(fetch_page, off): off for off in offsets}
        done_pages = 0
        for fut in concurrent.futures.as_completed(futs):
            feats = fut.result()
            done_pages += 1
            for f in feats:
                a = f.get("attributes") or {}
                cnn = str(a.get("STREET_CNN") or "").strip()
                pts = st_pts.get(cnn)
                if not pts:
                    skipped += 1
                    continue
                geom = f.get("geometry") or {}
                paths = geom.get("paths")
                if not paths or not paths[0]:
                    skipped += 1
                    continue
                path = paths[0]
                # Use midpoint of curb-zone polyline to determine exact L/R side
                mid = path[len(path) // 2]
                if len(path) == 2:
                    mid = ((path[0][0] + path[1][0]) * 0.5, (path[0][1] + path[1][1]) * 0.5)
                d, side = pt_to_poly_signed_dist(*to_xy(mid[0], mid[1]), pts)
                if d > 35.0:
                    skipped += 1
                    continue
                rl = "L" if side > 0 else "R"
                key = f"{cnn}:{rl}"
                pol = str(a.get("CZ_PRIMARY_CURB_POLICY") or "Unknown")
                lft = float(a.get("LENGTH_FT") or 0.0)
                sp = float(a.get("NUM_SPACES") or 0.0)
                bflen = float(a.get("BLOCKFACE_LENGTH_FT") or 0.0)

                rec = agg.get(key)
                if rec is None:
                    rec = {
                        "park_len": 0.0,
                        "park_sp": 0.0,
                        "rpp_len": 0.0,
                        "nopark_len": 0.0,
                        "other_len": 0.0,
                        "total_len": 0.0,
                        "bf_len": bflen,
                        "policies": defaultdict(float),
                    }
                    agg[key] = rec
                if bflen > rec["bf_len"]:
                    rec["bf_len"] = bflen
                rec["total_len"] += lft
                rec["policies"][pol] += lft
                if pol in PARKABLE_POLICIES:
                    rec["park_len"] += lft
                    rec["park_sp"] += sp
                    if pol == "Residential Permit Parking":
                        rec["rpp_len"] += lft
                elif pol == "No Parking":
                    rec["nopark_len"] += lft
                else:
                    rec["other_len"] += lft
                matched += 1
            if done_pages % 10 == 0 or done_pages == len(offsets):
                print(f"    Layer 57 progress: {done_pages}/{len(offsets)} pages ({matched} matched, {skipped} skipped)", flush=True)

    # Round floats for compact storage
    compact = {}
    for k, rec in sorted(agg.items()):
        compact[k] = {
            "park_len": round(rec["park_len"], 1),
            "park_sp": round(rec["park_sp"], 1),
            "rpp_len": round(rec["rpp_len"], 1),
            "nopark_len": round(rec["nopark_len"], 1),
            "other_len": round(rec["other_len"], 1),
            "total_len": round(rec["total_len"], 1),
            "bf_len": round(rec["bf_len"], 1),
            "policies": {p: round(v, 1) for p, v in sorted(rec["policies"].items())},
        }

    out_path.write_text(json.dumps(compact, separators=(",", ":")), encoding="utf-8")
    sz = out_path.stat().st_size / (1024 * 1024)
    print(f"  [saved] sfmta_curb_zones_bf.json ({len(compact)} blockfaces, {sz:.2f} MB) in {time.time() - t0:.1f}s", flush=True)


def scrape_layer58_signs(force: bool) -> None:
    out_path = RAW / "sfmta_tow_overnight_signs.json"
    if out_path.exists() and not force:
        existing = json.loads(out_path.read_text())
        print(f"  [cached] sfmta_tow_overnight_signs ({len(existing)} signs)", flush=True)
        return

    t0 = time.time()
    where = (
        "STATUS_CODE='IS' AND ("
        "UPPER(LEGEND) LIKE '%TANS%' OR UPPER(LEGEND) LIKE '%TANP%' OR "
        "UPPER(LEGEND) LIKE '%TOW%' OR UPPER(LEGEND) LIKE '%NO STOP%' OR "
        "UPPER(LEGEND) LIKE '%OVERNIGHT%' OR UPPER(LEGEND) LIKE '%10PM-6AM%' OR "
        "UPPER(LEGEND) LIKE '%12AM-6AM%' OR UPPER(LEGEND) LIKE '%12MID%' OR "
        "UPPER(LEGEND) LIKE '%12MN%' OR UPPER(LEGEND) LIKE '%2AM-6AM%' OR "
        "UPPER(LEGEND) LIKE '%11PM-6AM%'"
        ")"
    )
    total = get_count(58, where)
    page_size = 10000
    print(f"Scraping Layer 58 (active TANS/TANP/Overnight signs): {total} rows...", flush=True)

    rows: list[dict] = []
    for off in range(0, total, page_size):
        qs = urllib.parse.urlencode({
            "where": where,
            "outFields": "CNN,LEGEND,SIGN_CODE,SIGN_CATEGORY,CORNER_SIDE_FACING,STREET_ADDRESS_RANGE",
            "returnGeometry": "true",
            "outSR": "4326",
            "geometryPrecision": "5",
            "orderByFields": "OBJECTID_1 ASC",
            "resultOffset": str(off),
            "resultRecordCount": str(page_size),
            "f": "json",
        })
        feats = fetch_json(f"{FS_BASE}/58/query?{qs}").get("features", [])
        for f in feats:
            a = f.get("attributes") or {}
            g = f.get("geometry") or {}
            rows.append({
                "cnn": str(a.get("CNN") or "").strip(),
                "legend": (a.get("LEGEND") or "").strip(),
                "code": (a.get("SIGN_CODE") or "").strip(),
                "cat": (a.get("SIGN_CATEGORY") or "").strip(),
                "face": (a.get("CORNER_SIDE_FACING") or "").strip(),
                "addr": (a.get("STREET_ADDRESS_RANGE") or "").strip(),
                "x": g.get("x"),
                "y": g.get("y"),
            })

    out_path.write_text(json.dumps(rows, separators=(",", ":")), encoding="utf-8")
    sz = out_path.stat().st_size / (1024 * 1024)
    print(f"  [saved] sfmta_tow_overnight_signs.json ({len(rows)} signs, {sz:.2f} MB) in {time.time() - t0:.1f}s", flush=True)


def scrape_layer56_clearways(st_pts: dict[str, list[tuple[float, float]]], force: bool) -> None:
    out_path = RAW / "sfmta_clearways_l56.json"
    if out_path.exists() and not force:
        existing = json.loads(out_path.read_text())
        print(f"  [cached] sfmta_clearways_l56 ({len(existing)} rows)", flush=True)
        return

    t0 = time.time()
    where = (
        "POLICY_CATEGORY='No Parking Some Time' AND POLICY_SUB_CATEGORY IS NULL AND ("
        "DAYS_OF_WEEK LIKE '%mon,tue,wed,thu,fri%' OR "
        "DAYS_OF_WEEK LIKE '%mon,tue,thu,fri,sat,sun%' OR "
        "DAYS_OF_WEEK LIKE '%mon,tue,wed,thu,fri,sat,sun%'"
        ")"
    )
    total = get_count(56, where)
    page_size = 10000
    print(f"Scraping Layer 56 (multi-day clearways & overnight bans): {total} rows...", flush=True)

    rows: list[dict] = []
    for off in range(0, total, page_size):
        qs = urllib.parse.urlencode({
            "where": where,
            "outFields": "STREET_CNN,DAYS_OF_WEEK,TIME_OF_DAY_START,TIME_OF_DAY_END,LENGTH_FT,BLOCKFACE_LENGTH_FT",
            "returnGeometry": "true",
            "outSR": "4326",
            "geometryPrecision": "5",
            "maxAllowableOffset": "0.0005",
            "orderByFields": "OBJECTID ASC",
            "resultOffset": str(off),
            "resultRecordCount": str(page_size),
            "f": "json",
        })
        feats = fetch_json(f"{FS_BASE}/56/query?{qs}").get("features", [])
        for f in feats:
            a = f.get("attributes") or {}
            cnn = str(a.get("STREET_CNN") or "").strip()
            pts = st_pts.get(cnn)
            if not pts:
                continue
            paths = (f.get("geometry") or {}).get("paths")
            if not paths or not paths[0]:
                continue
            path = paths[0]
            mid = path[len(path) // 2]
            if len(path) == 2:
                mid = ((path[0][0] + path[1][0]) * 0.5, (path[0][1] + path[1][1]) * 0.5)
            d, side = pt_to_poly_signed_dist(*to_xy(mid[0], mid[1]), pts)
            if d > 35.0:
                continue
            rows.append({
                "cnn": cnn,
                "rl": "L" if side > 0 else "R",
                "days": a.get("DAYS_OF_WEEK") or "",
                "start": a.get("TIME_OF_DAY_START") or "",
                "end": a.get("TIME_OF_DAY_END") or "",
                "len": round(float(a.get("LENGTH_FT") or 0.0), 1),
                "bflen": round(float(a.get("BLOCKFACE_LENGTH_FT") or 0.0), 1),
            })

    out_path.write_text(json.dumps(rows, separators=(",", ":")), encoding="utf-8")
    sz = out_path.stat().st_size / (1024 * 1024)
    print(f"  [saved] sfmta_clearways_l56.json ({len(rows)} rows, {sz:.2f} MB) in {time.time() - t0:.1f}s", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    st_pts = load_street_pts()
    print(f"Loaded {len(st_pts)} street centerlines.", flush=True)
    scrape_layer57(st_pts, args.force)
    scrape_layer58_signs(args.force)
    scrape_layer56_clearways(st_pts, args.force)
    print("All SFMTA Digital Curb & Sign Inventory layers scraped!", flush=True)


if __name__ == "__main__":
    main()
