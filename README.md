# CurbSF — San Francisco Street Parking Heatmap & Driving Copilot

Zero-backend, mobile-first static PWA built for finding multi-day street parking in San Francisco. Runs completely client-side (ready for GitHub Pages) and caches data offline for instant launch from an iPhone or Android Home Screen.

## What's Inside

- **Live SF Curb Heatmap (29,002 offset Left/Right blockfaces)** — Color-coded by exact legal stay duration computed in San Francisco local time (`America/Los_Angeles`) from:
  - SF Public Works Street Sweeping Schedules (including 1st–5th week-of-month rules & SF sweeping holidays)
  - SFMTA Parking Regulations (all 32 RPP zones `A`–`Z`, `AA`–`EE`, `HV`, time limits, weekend rollover, no-parking, no-overnight, pay-or-permit)
  - SFMTA Parking Meters & Operating Schedules (free overnight / metered day hours & rates)
  - SFMTA Tow-Away Zones
- **"Park Until" Target Filter** — Quick shortcuts (`Next Mon 9 AM`, `Tomorrow 9 AM`, `+24h`, `+3d`, `+7d`, or custom date/time) dim every curb that won't last until your deadline, plus an optional arrival-time simulator.
- **Destination & Walking Radius** — Search offline by SF street/intersection/neighborhood or online by exact address (or long-press anywhere on the map), save **Home** & favorites locally, and see concentric walk-time rings + ranked best curbs nearby.
- **Live GPS Driving Mode** — Real-time car puck, accuracy ring, heading cone, and Heading-Up compass rotation while circling.
- **Local Memory & Parked Car Tracker** — Persists your RPP permit(s), saved places, active parked spot with move-by countdown, parking history, and 1-tap `.ics` calendar alert download (all in `localStorage`, no login).
- **Experimental Lab (Parking Supply & Optimal Cruising Loop)** — Uses SFMTA's On-Street Parking Census (~263k spaces) and SF's one-way street graph to scale curb thickness by spot count, filter out parking-spot-poor curbs, and compute a one-way-respecting cruising loop maximizing valid spots near your destination.

## Refreshing SF Data

Raw DataSF snapshots are cached in `data/raw/` (gitignored) and compiled into `public/data/sf_parking.json` (~1.0 MB gzipped):

```bash
npm run scrape       # Download latest DataSF snapshots into data/raw/
npm run build-data   # Compile public/data/sf_parking.json
```

## Development & GitHub Pages Deploy

```bash
npm install
npm run dev          # Local dev server
npm run build        # Outputs zero-backend static bundle to dist/
```

To deploy on GitHub Pages, publish the contents of `dist/` (all paths are relative via `base: './'`).
