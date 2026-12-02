#!/usr/bin/env python3
"""Set up the dashboard for a new place: a ski resort or a city, anywhere in the US.

    python3 add_site.py "Snowbird"                       # a ski resort by name (lifts from OpenStreetMap)
    python3 add_site.py "Mt. Bachelor" --lat 43.979 --lon -121.688
    python3 add_site.py "Salt Lake City" --kind city
    python3 add_site.py "Snowbird" --base 40.5810,-111.6566 --summit 40.5596,-111.6567   # set the points yourself

It looks everything up once (collectors/site_setup.py): the base, mid and summit points and their heights,
the NWS office and time zone, the nearest SNOTEL pillow, ASOS station and radiosonde site, and the NBM area,
and writes sites/<id>/config/ (site.json, resorts.json, roads.json, sources.json). Check the points it prints;
edit sites/<id>/config/resorts.json to move one. Then:

    python3 update_snow_data.py --site <id>               # first refresh (sites/<id>/data/)
    python3 server.py --site <id> --port 8090 --open      # its dashboard, beside the Tahoe one

Not carried over from Tahoe: road chain controls (Caltrans covers only the Tahoe routes), the resort's own
snow report and lift status (MtnPowder feed, Palisades only), the Skill blend and the precipitation
multipliers (both fitted at the Tahoe SNOTEL pillows; the elevation shift itself is kept), and the mountain-
range orientation (set crest_normal_deg / upslope_deg in site.json by hand if wanted).
"""

import argparse
import json
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR.parent))
sys.path.insert(0, str(BASE_DIR))

from collectors import site_setup  # noqa: E402


def latlon(text):
    a, b = (float(x) for x in text.split(","))
    return a, b


def site_sources() -> dict:
    """The Tahoe sources.json without what was fitted at the Tahoe pillows."""
    src = json.loads((BASE_DIR / "config" / "sources.json").read_text())
    out = {"blends": [b for b in src.get("blends", []) if not b.get("fitted")]}
    for b in out["blends"]:
        if b.get("precip_correction"):
            b["weights_note"] = "precipitation moved to each tier's elevation (not calibrated at this site)"
    pc = dict(src.get("precip_correction") or {})
    for k in ("fitted", "loso_members", "loso_equal_blend"):
        pc.pop(k, None)
    pc["residual"] = {}         # elevation shift only: the multipliers were fitted at SQV and WC3
    pc["note"] = "Elevation shift only; no multipliers (they need a hindcast against a pillow at this site)."
    out["precip_correction"] = pc
    return out


def main():
    ap = argparse.ArgumentParser(description="Set up the snow dashboard for a new ski resort or city (US).")
    ap.add_argument("name", help='the place, e.g. "Snowbird", "Mammoth Mountain", "Bozeman"')
    ap.add_argument("--kind", choices=["resort", "city"], default="resort", help="a city is one point (default: resort)")
    ap.add_argument("--lat", type=float, help="the place's latitude (skips the name lookup)")
    ap.add_argument("--lon", type=float, help="the place's longitude")
    ap.add_argument("--base", type=latlon, help="base point LAT,LON (instead of the lowest lift)")
    ap.add_argument("--summit", type=latlon, help="summit point LAT,LON (instead of the highest lift top)")
    ap.add_argument("--id", help="site id (default: from the name)")
    ap.add_argument("--force", action="store_true", help="replace an existing site's config")
    args = ap.parse_args()

    built = site_setup.build_site(args.name, args.kind, args.lat, args.lon, args.base, args.summit)
    sid = args.id or built["site"]["id"]
    if sid != built["site"]["id"]:
        built["site"]["id"] = sid
        r = built["resorts"]["resorts"][0]
        r["id"] = sid
        built["resorts"]["active_resorts"] = [sid]
    cfg = BASE_DIR / "sites" / sid / "config"
    if (cfg / "site.json").exists() and not args.force:
        sys.exit(f"sites/{sid} exists; use --force to replace its config (its data stays).")
    cfg.mkdir(parents=True, exist_ok=True)
    (BASE_DIR / "sites" / sid / "data").mkdir(parents=True, exist_ok=True)
    (cfg / "site.json").write_text(json.dumps(built["site"], indent=1))
    (cfg / "resorts.json").write_text(json.dumps(built["resorts"], indent=1))
    (cfg / "roads.json").write_text(json.dumps(built["roads"], indent=1))
    (cfg / "sources.json").write_text(json.dumps(site_sources(), indent=1))
    site = built["site"]
    r = built["resorts"]["resorts"][0]
    print(f"\nWrote sites/{sid}/config/")
    print(f"  points       {site['tier_method']}")
    print(f"  NWS          {site['nws'].get('office') or 'none (outside the US: no NWS, NBM or HRRR panels)'}"
          f"{' · ' + site['nws']['office_name'] if site['nws'].get('office_name') else ''} · time zone {site['timezone']}")
    sn = r.get("snow_sensor")
    print(f"  snow sensor  {sn['station_name'] + ' (' + sn['station_id'] + ', ' + str(sn['distance_km']) + ' km)' if sn else 'none within 40 km'}")
    print(f"  cloud base   {site['ceiling_station']['id'] + ' ' + site['ceiling_station']['name'] if site.get('ceiling_station') else 'none within 60 km'}")
    print(f"  sounding     {', '.join(x['id'] + ' ' + x['name'].strip() + ' (' + str(x['km']) + ' km)' for x in site['radiosondes']) or 'none'}")
    print(f"  supercooled  {'HRRR and RRFS at the summit' if site['slw'] else 'off (summit under 8,000 ft, a city, or outside CONUS)'}")
    print("\nNext:")
    print(f"  python3 update_snow_data.py --site {sid}")
    print(f"  python3 server.py --site {sid} --port 8090 --open")


if __name__ == "__main__":
    main()
