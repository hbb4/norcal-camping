#!/usr/bin/env python3
"""Update Ski Resort Snow Data & Highway Road Conditions.

Runs the multi-source aggregation engine across all configured resorts (Palisades Tahoe
and Alpine Meadows) and Caltrans District 3/10 highway corridors, writing the unified
payload to data/live_snow_data.json and embedding it into dashboard.html.

Usage:
    python3 update_snow_data.py
    python3 update_snow_data.py --mock
    python3 update_snow_data.py --output custom_data.json
    python3 update_snow_data.py --no-embed     # leave dashboard.html alone (the scheduled job)
    python3 update_snow_data.py --backfill-only --backfill-max 6   # fill the run picker's missed runs now
    python3 update_snow_data.py --site snowbird  # a site made by add_site.py (sites/<id>/config -> sites/<id>/data)

After each refresh, up to two 00/06/12/18Z runs from the last 36 h that the run history lacks are
fetched (Open-Meteo Single Runs API, NOMADS for NBM).

Only one refresh runs at a time (this script, the cron job and the server share data/.refresh.lock);
if another is running, this one exits without fetching.
"""

import sys
import os
import argparse
import json
import re
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR.parent))
sys.path.insert(0, str(BASE_DIR))

from collectors.aggregator import SnowAggregator, BACKFILL_MAX, BACKFILL_WINDOW_H
from collectors.refresh_lock import refresh_lock
from data.mock_live_data import generate_mock_live_snow_dataset


def site_dirs(site):
    """(config dir, data dir): Tahoe's config/ and data/, or sites/<id>/config and sites/<id>/data."""
    if not site:
        return BASE_DIR / "config", BASE_DIR / "data"
    root = BASE_DIR / "sites" / site
    if not (root / "config" / "resorts.json").exists():
        raise SystemExit(f"No site {site!r}: run  python3 add_site.py \"<name>\"  first (sites/ has: "
                         f"{', '.join(sorted(d.name for d in (BASE_DIR / 'sites').glob('*') if d.is_dir())) or 'none'})")
    return root / "config", root / "data"


def main():
    parser = argparse.ArgumentParser(description="Fetch and aggregate live ski resort snow totals, forecasts, and Caltrans road conditions.")
    parser.add_argument("--mock", action="store_true", help="Use realistic offline storm and road condition simulation")
    parser.add_argument("--output", type=str, default=None,
                        help="Output path for consolidated JSON (default: data/live_snow_data.json, or the site's)")
    parser.add_argument("--site", type=str, default=None, help="a site made by add_site.py (sites/<id>/); default: Tahoe")
    parser.add_argument("--no-slw", action="store_true", help="skip the HRRR/RRFS supercooled-liquid downloads this run")
    parser.add_argument("--no-embed", action="store_true", help="don't embed the data in dashboard.html (for the scheduled job)")
    parser.add_argument("--backfill-max", type=int, default=BACKFILL_MAX,
                        help=f"past 00/06/12/18Z inits from the last {BACKFILL_WINDOW_H} h to fetch for the run picker when "
                             f"a refresh missed them (default {BACKFILL_MAX}; 0 = none)")
    parser.add_argument("--backfill-only", action="store_true", help="only fetch missing past runs (no refresh)")
    args = parser.parse_args()
    args.config_dir, args.data_dir = site_dirs(args.site)
    if args.site:
        args.no_embed = True        # dashboard.html carries Tahoe's data only
    args.output = args.output or str(args.data_dir / "live_snow_data.json")
    with refresh_lock(args.data_dir) as got:
        if not got:
            print("Another refresh (the server or the scheduled job) is running; skipping this one.")
            return
        if args.backfill_only:
            with open(args.output, "r", encoding="utf-8") as f:
                _backfill(SnowAggregator(config_dir=args.config_dir, data_dir=args.data_dir), json.load(f), args.backfill_max)
            return
        _run(args)


def _run(args):

    print("❄️  Starting Sierra Crest Snow Intelligence & Highway Ingestion Pipeline...")
    output_path = Path(args.output)

    aggregator = SnowAggregator(config_dir=args.config_dir, data_dir=args.data_dir)
    if args.no_slw:
        aggregator.site["slw"] = False

    try:
        data = aggregator.run_aggregation(force_mock=args.mock)
    except Exception as e:
        print(f"Pipeline failed ({type(e).__name__}: {e}). Existing data was left unchanged.")
        sys.exit(1)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = output_path.with_suffix(output_path.suffix + ".tmp")      # written whole, then swapped in: readers never see half a file
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, output_path)

    # Embed data into dashboard.html for seamless offline file:// viewing
    dashboard_html_path = BASE_DIR / "dashboard.html"
    if dashboard_html_path.exists() and not args.no_embed:
        with open(dashboard_html_path, "r", encoding="utf-8") as f:
            html_content = f.read()

        json_str = json.dumps(data)
        script_tag = f"<script>window.__INITIAL_SNOW_DATA__ = {json_str};</script>"

        if "window.__INITIAL_SNOW_DATA__" in html_content:
            html_content = re.sub(
                r"<script>window\.__INITIAL_SNOW_DATA__\s*=\s*\{.*?\};</script>",
                lambda _: script_tag,
                html_content,
                flags=re.DOTALL
            )
        else:
            html_content = html_content.replace("</head>", f"  {script_tag}\n</head>")

        with open(dashboard_html_path, "w", encoding="utf-8") as f:
            f.write(html_content)

    print(f"✅ Updated consolidated snow data saved to: {output_path}")
    if not args.no_embed:
        print(f"✅ Embedded latest telemetry into: {dashboard_html_path}")

    print("\n" + "=" * 78)
    site = (data.get("metadata") or {}).get("site") or {}
    print(f"🏔️  {(site.get('name') or 'Sierra Snow').upper()} SNOW TOTALS & FORECAST CONSENSUS SUMMARY"
          if site.get("id") not in (None, "tahoe") else "🏔️  SIERRA SNOW TOTALS & FORECAST CONSENSUS SUMMARY")
    print("=" * 78)

    for r_id, r_info in data.get("resorts", {}).items():
        c = r_info.get("consensus_forecast", {})
        elev = r_info.get("elevations", {})
        src = r_info.get("sources", {})
        om = src.get("open_meteo", {})
        summit = om.get("summit", {})
        cd = src.get("cdec_snotel", {})
        m = cd.get("measurements", {})
        rng = lambda d: f"{d.get('expected')} in (p10-p90 {d.get('min')}-{d.get('max')})" if d.get("min") is not None else f"{d.get('expected')} in"
        print(f"\n{r_info.get('name')}  (base {elev.get('base_ft'):,} / mid {elev.get('mid_ft'):,} / summit {elev.get('summit_ft'):,} ft)")
        print(f"   Sources: " + ", ".join(f"{k} {v.get('status')}" for k, v in src.items()))
        fmt = lambda b: f"{b.get('value')} in (p10-p90 {b.get('p10')}-{b.get('p90')})"
        for t in ("summit", "base"):
            tb = c.get(t) or {}
            print(f"   {t.title():6s} ({tb.get('elevation_ft')} ft) 24 h {fmt(tb.get('24h', {}))} · 48 h {fmt(tb.get('48h', {}))} · 7 d {fmt(tb.get('7d', {}))}")
        print(f"   Model: {c.get('source')} · NWS gridded (separate): {c.get('nws_gridded')}")
        print(f"   Summit liquid 48 h: {summit.get('liquid_48h_inches')} in · 7 d {summit.get('liquid_7d_inches')} in")
        print(f"   Peak summit gust 48 h: {om.get('peak_gust_summit_mph')} mph ({c.get('wind_hold_risk', {}).get('status')})")
        net = "SNOTEL" if (cd.get("station_id") or "").count(":") == 2 else "CDEC"
        if cd.get("status") != "unavailable":
            print(f"   {net} {cd.get('station_id')}: depth {m.get('snow_depth_current_inches')} in, 24 h {m.get('snow_depth_24h_gain_inches')} in, SWE {m.get('swe_current_inches')} in")

    if not (data.get("road_conditions") or {}).get("segments"):
        print("\n" + "=" * 78)
        print("To open the dashboard with live refresh:")
        print(f"    python3 server.py{' --site ' + args.site + ' --port 8090' if args.site else ''} --open")
        print("=" * 78 + "\n")
        if not args.mock:
            _backfill(aggregator, data, args.backfill_max)
        return
    print("\n" + "=" * 78)
    print("🚗 CALTRANS SIERRA HIGHWAY CHAIN CONTROLS & ROAD CLOSURES")
    print("=" * 78)
    rc = data.get("road_conditions") or {}
    segments = rc.get("segments", [])
    print(f"   Caltrans feed: {'live' if rc.get('is_live_feed') else rc.get('status', 'unavailable')}, fetched {rc.get('fetched_at_utc')}")
    for seg in segments:
        code = seg.get("status", "R-0")
        label = seg.get("status_label", "")
        name = seg.get("name", "")
        chk = seg.get("checkpoint", "")
        print(f"   • [{code}] {name}: {label}")
        print(f"     Checkpoint: {chk}")

    print("\n" + "=" * 78)
    print("To open the dashboard with live refresh:")
    print("    python3 server.py --open")
    print("=" * 78 + "\n")
    if not args.mock:
        _backfill(aggregator, data, args.backfill_max)


def _backfill(aggregator, data, max_inits):
    """Past 00/06/12/18Z runs the run history lacks (after the data is written, so it never delays it)."""
    if max_inits <= 0:
        return
    print(f"Past runs for the run picker (up to {max_inits} inits)...")
    try:
        got = aggregator.backfill_runs(data, progress=lambda step, state: print(f"   {step}: {state}") if state != "running" else None,
                                       max_inits=max_inits)
    except Exception as e:
        print(f"   past runs failed ({type(e).__name__}: {e})")
        return
    for init, keys in got.items():
        print(f"   {init[4:6]}/{init[6:8]} {init[8:]}Z: {len(keys)} model runs added")
    if not got:
        print("   none missing (or not yet available)")


if __name__ == "__main__":
    main()
