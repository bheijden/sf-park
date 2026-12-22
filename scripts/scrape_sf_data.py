#!/usr/bin/env python3
"""Scrape San Francisco street parking datasets from DataSF (Socrata SODA API).

Saves raw JSON snapshots into data/raw/ so downstream processing and app
iteration can run offline without hitting the API repeatedly.

Usage:
    python3 scripts/scrape_sf_data.py [--force]
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

RAW_DIR = Path(__file__).resolve().parent.parent / "data" / "raw"
BASE_URL = "https://data.sfgov.org/resource"
HEADERS = {"User-Agent": "sf-park-scraper/1.0"}

DATASETS: list[dict] = [
    {
        "name": "street_sweeping",
        "id": "yhqp-riqs",
        "desc": "SF Public Works Street Sweeping Schedule",
        "page_size": 20000,
        "params": {},
    },
    {
        "name": "parking_regulations",
        "id": "hi6h-neyh",
        "desc": "SFMTA Parking Regulations (RPP, time limits, no parking, etc.)",
        "page_size": 10000,
        "params": {},
    },
    {
        "name": "metered_blockfaces",
        "id": "mk27-a5x2",
        "desc": "SFMTA Blockfaces with Meters",
        "page_size": 10000,
        "params": {},
    },
    {
        "name": "parking_meters",
        "id": "8vzz-qzz9",
        "desc": "SFMTA Parking Meters Inventory",
        "page_size": 20000,
        "params": {
            "$select": ",".join([
                "post_id",
                "parking_space_id",
                "blockface_id",
                "active_meter_flag",
                "cap_color",
                "meter_type",
                "street_name",
                "street_num",
                "street_seg_ctrln_id",
                "orientation",
                "longitude",
                "latitude",
                "on_offstreet_type",
            ]),
            "$where": "on_offstreet_type = 'ON' AND active_meter_flag IN ('M', 'T')",
        },
    },
    {
        "name": "meter_tow_policies",
        "id": "qq7v-hds4",
        "desc": "SFMTA Meter Tow-Away Schedules",
        "page_size": 20000,
        "params": {
            "$select": "postid,dayofweek,starttime,endtime,scheduletype",
            "$where": "scheduletype = 'TOW'",
        },
    },
    {
        "name": "meter_op_summary",
        "id": "qq7v-hds4",
        "desc": "SFMTA Meter Operating Hours & Time Limits (grouped by post & day)",
        "page_size": 50000,
        "params": {
            "$select": "postid,dayofweek,min(case(starttime like '_:%','0'||starttime,true,starttime)) as start_time,max(case(endtime like '_:%','0'||endtime,true,endtime)) as end_time,min(timelimitminutes) as min_limit,max(hourlyrate) as max_rate",
            "$where": "scheduletype = 'OP'",
            "$group": "postid,dayofweek",
            "$order": "postid,dayofweek",
        },
    },
    {
        "name": "parking_census",
        "id": "9ivs-nf5y",
        "desc": "SFMTA On-Street Parking Census (space supply per CNN)",
        "page_size": 20000,
        "params": {
            "$select": "cnn,st_name,st_type,district,collectn,prkg_sply,year",
        },
    },
    {
        "name": "streets",
        "id": "3psu-pn9h",
        "desc": "SF Active Street Centerlines (CNN, geometry, oneway, topology)",
        "page_size": 20000,
        "params": {
            "$select": "cnn,streetname,f_st,t_st,f_node_cnn,t_node_cnn,oneway,nhood,classcode,layer,lf_fadd,lf_toadd,rt_fadd,rt_toadd,line",
            "$where": "active = true",
        },
    },
]


def fetch_json(url: str, retries: int = 3) -> list[dict]:
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            if attempt == retries - 1:
                raise
            wait = 2 ** (attempt + 1)
            print(f"    retry {attempt + 1} after error ({exc}); sleeping {wait}s...", flush=True)
            time.sleep(wait)
    return []


def scrape_dataset(spec: dict, force: bool) -> tuple[str, int, float]:
    out_path = RAW_DIR / f"{spec['name']}.json"
    if out_path.exists() and not force:
        with out_path.open() as f:
            existing = json.load(f)
        print(f"  [cached] {spec['name']:22} ({len(existing):>7} rows) -> {out_path.name}", flush=True)
        return spec["name"], len(existing), 0.0

    t0 = time.time()
    all_rows: list[dict] = []
    offset = 0
    page_size = spec["page_size"]

    while True:
        params = dict(spec["params"])
        params["$limit"] = str(page_size)
        params["$offset"] = str(offset)
        if "$order" not in params:
            params["$order"] = ":id"
        qs = urllib.parse.urlencode(params)
        url = f"{BASE_URL}/{spec['id']}.json?{qs}"
        batch = fetch_json(url)
        all_rows.extend(batch)
        if len(batch) < page_size:
            break
        offset += page_size

    out_path.write_text(json.dumps(all_rows), encoding="utf-8")
    dt = time.time() - t0
    size_mb = out_path.stat().st_size / (1024 * 1024)
    print(f"  [saved]  {spec['name']:22} ({len(all_rows):>7} rows, {size_mb:5.1f} MB) in {dt:.1f}s", flush=True)
    return spec["name"], len(all_rows), dt


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true", help="Re-download even if cached")
    args = parser.parse_args()

    RAW_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Scraping {len(DATASETS)} DataSF datasets into {RAW_DIR} ...", flush=True)

    meta = {"scraped_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "datasets": {}}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures = {pool.submit(scrape_dataset, spec, args.force): spec for spec in DATASETS}
        for fut in concurrent.futures.as_completed(futures):
            spec = futures[fut]
            name, count, dt = fut.result()
            meta["datasets"][name] = {"id": spec["id"], "desc": spec["desc"], "rows": count}

    (RAW_DIR / "manifest.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print("Done! Manifest written to data/raw/manifest.json", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
