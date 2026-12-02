"""Set up a new location (ski resort or city) for the dashboard: find its points and data sources.

Everything comes from public, keyless services, looked up once when the site is created:
  place        OpenSkiMap's ski-area search (OpenStreetMap ski data), else OpenStreetMap Nominatim, then
               Open-Meteo geocoding
  base/summit  the ski area's lifts: OpenSkiMap (lift ends with heights), else OpenStreetMap lifts around the
               place via the Overpass API (heights from Open-Meteo's elevation API, Copernicus 90 m DEM).
               With no lifts mapped: the highest terrain within 4 km is the summit, the place is the base.
  mid          the lift end (or terrain point on the base-summit line) nearest the middle height
  NWS          api.weather.gov/points: forecast office, time zone, nearest ASOS/AWOS stations (US only)
  snow sensor  nearest NRCS SNOTEL pillow (AWDB station list), preferring one within 40 km
  soundings    nearest radiosonde sites (Iowa Environmental Mesonet RAOB network)
  NBM box      the tiers' bounding box plus a margin (NBM's 2.5 km cells around the points)

A city is one point: base, mid and summit are the same place (the page then shows one elevation).
"""

import json
import math
import re
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

try:
    from . import http_ssl  # noqa: F401
except ImportError:
    import http_ssl  # noqa: F401

USER_AGENT = "SierraSnowDashboard/3.0 (location setup)"
M_TO_FT = 3.28084
OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter",
            "https://overpass.private.coffee/api/interpreter"]
AWDB = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1"


def _get(url: str, timeout: int = 40, data: Optional[bytes] = None) -> Any:
    req = urllib.request.Request(url, data=data, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p = math.radians
    a = math.sin(p(lat2 - lat1) / 2) ** 2 + math.cos(p(lat1)) * math.cos(p(lat2)) * math.sin(p(lon2 - lon1) / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(a))


# ---------------------------------------------------------------------- place
def geocode(name: str, kind: str = "resort") -> Optional[Dict[str, Any]]:
    """Best match for a name: a mapped ski area first (for a resort), then any place."""
    tries = ([f"{name} ski area", f"{name} ski resort", name] if kind == "resort" else [name])
    words = [w for w in "".join(c.lower() if c.isalnum() else " " for c in name.split(",")[0]).split() if len(w) >= 3]
    for q in tries:
        try:
            res = _get("https://nominatim.openstreetmap.org/search?" + urllib.parse.urlencode(
                {"q": q, "format": "jsonv2", "limit": 8, "addressdetails": 1, "countrycodes": "us"}))
        except Exception:
            res = []
        time.sleep(1.1)   # Nominatim asks for at most one request a second
        # the match's own name must carry the name asked for ("Snowbird ski area" returns Granite Peak, on Snowbird Avenue)
        res = [r for r in res if all(w in (r.get("name") or "").lower() for w in words)]
        if kind == "resort":
            res = sorted(res, key=lambda r: (r.get("type") not in ("winter_sports",), r.get("category") not in ("landuse", "leisure", "natural")))
        for r in res:
            a = r.get("address") or {}
            return {"name": r.get("name") or name, "lat": float(r["lat"]), "lon": float(r["lon"]),
                    "state": a.get("state"), "country": (a.get("country_code") or "").upper(),
                    "source": f"OpenStreetMap Nominatim ({r.get('category')}/{r.get('type')})"}
    try:
        res = _get("https://geocoding-api.open-meteo.com/v1/search?" + urllib.parse.urlencode(
            {"name": name, "count": 5, "language": "en", "format": "json"})).get("results") or []
    except Exception:
        res = []
    for r in res:
        return {"name": r["name"], "lat": r["latitude"], "lon": r["longitude"], "state": r.get("admin1"),
                "country": r.get("country_code"), "source": "Open-Meteo geocoding"}
    return None


def openskimap(name: str, near: Optional[Tuple[float, float]] = None) -> Optional[Dict[str, Any]]:
    """The ski area called `name` (nearest to `near` when given) and its lifts, from OpenSkiMap's search API:
    {"name", "lat", "lon", "lifts": [{name, kind, ends: [(lat, lon), (lat, lon)], z_ft: [z, z]}], "stats"}."""
    try:
        feats = _get("https://api.openskimap.org/search?" + urllib.parse.urlencode({"query": name}), timeout=40)
    except Exception:
        return None
    areas = []
    for f in feats:
        p, g = f.get("properties") or {}, f.get("geometry") or {}
        if p.get("type") != "skiArea" or "downhill" not in (p.get("activities") or []):
            continue
        ring = (g.get("coordinates") or [[]])[0] if g.get("type") == "Polygon" else \
               ((g.get("coordinates") or [[[]]])[0][0] if g.get("type") == "MultiPolygon" else ([g.get("coordinates")] if g.get("type") == "Point" else []))
        if not ring:
            continue
        lon_c, lat_c = sum(c[0] for c in ring) / len(ring), sum(c[1] for c in ring) / len(ring)
        us = any((pl or {}).get("iso3166_1Alpha2") == "US" for pl in p.get("places") or [])
        areas.append({"name": p.get("name"), "id": p.get("id"), "lat": lat_c, "lon": lon_c, "us": us,
                      "bbox": (min(c[1] for c in ring), max(c[1] for c in ring), min(c[0] for c in ring), max(c[0] for c in ring)),
                      "stats": p.get("statistics") or {}, "exact": (p.get("name") or "").lower() == name.lower()})
    if not areas:
        return None
    if near:
        area = min(areas, key=lambda a: km(near[0], near[1], a["lat"], a["lon"]))
        if km(near[0], near[1], area["lat"], area["lon"]) > 30:
            return None
    else:
        area = sorted(areas, key=lambda a: (not a["exact"], not a["us"]))[0]
    s, n_, w, e = area["bbox"]
    pad = 0.01
    lifts = []
    for f in feats:
        p, g = f.get("properties") or {}, f.get("geometry") or {}
        if p.get("type") != "lift" or g.get("type") != "LineString" or p.get("liftType") in ("magic_carpet", "zip_line"):
            continue
        a, b = g["coordinates"][0], g["coordinates"][-1]
        if not all(s - pad <= c[1] <= n_ + pad and w - pad <= c[0] <= e + pad for c in (a, b)):
            continue
        if len(a) < 3 or len(b) < 3:
            continue
        lifts.append({"name": p.get("name") or "(unnamed lift)", "kind": p.get("liftType"),
                      "ends": [(a[1], a[0]), (b[1], b[0])], "z_ft": [a[2] * M_TO_FT, b[2] * M_TO_FT]})
    return {"name": area["name"], "lat": area["lat"], "lon": area["lon"], "lifts": lifts, "stats": area["stats"]}


def elevations_ft(points: List[Tuple[float, float]]) -> List[Optional[float]]:
    """Terrain height (ft) at each point, Open-Meteo elevation API (90 m DEM), 100 points a request."""
    out: List[Optional[float]] = []
    for i in range(0, len(points), 100):
        chunk = points[i:i + 100]
        d = _get("https://api.open-meteo.com/v1/elevation?" + urllib.parse.urlencode(
            {"latitude": ",".join(f"{a:.5f}" for a, _ in chunk), "longitude": ",".join(f"{b:.5f}" for _, b in chunk)}))
        out += [None if v is None else v * M_TO_FT for v in d.get("elevation", [])]
    return out


def lifts_near(lat: float, lon: float, radius_m: int = 6000, log=print) -> List[Dict[str, Any]]:
    """OpenStreetMap lifts within radius: [{name, kind, ends: [(lat, lon), (lat, lon)]}]."""
    q = (f'[out:json][timeout:60];way(around:{radius_m},{lat:.5f},{lon:.5f})["aerialway"]'
         f'["aerialway"!~"zip_line|goods|pylon|station"];out geom tags;')
    for k, url in enumerate(OVERPASS):
        for attempt in range(2 if k == 0 else 1):
            try:
                d = _get(url, timeout=35, data=urllib.parse.urlencode({"data": q}).encode())
                lifts = []
                for w in d.get("elements", []):
                    g = w.get("geometry") or []
                    if len(g) >= 2:
                        lifts.append({"name": (w.get("tags") or {}).get("name") or "(unnamed lift)",
                                      "kind": (w.get("tags") or {}).get("aerialway"),
                                      "ends": [(g[0]["lat"], g[0]["lon"]), (g[-1]["lat"], g[-1]["lon"])]})
                return lifts
            except Exception as e:
                log(f"   Overpass {urllib.parse.urlparse(url).netloc}: {type(e).__name__}")
                time.sleep(3)
    return []


def resort_tiers(lat: float, lon: float, log=print, lifts: Optional[List[Dict[str, Any]]] = None,
                 source: str = "OpenStreetMap lifts") -> Dict[str, Any]:
    """Base, mid and summit points of a ski area around (lat, lon): lifts given (OpenSkiMap), else Overpass."""
    if not lifts:
        lifts, source = lifts_near(lat, lon, log=log), "OpenStreetMap lifts (Overpass)"
    if lifts:
        ends = [p for l in lifts for p in l["ends"]]
        z = [v for l in lifts for v in l["z_ft"]] if all(l.get("z_ft") for l in lifts) else elevations_ft(ends)
        info = []
        for i, l in enumerate(lifts):
            (a, b), (za, zb) = l["ends"], (z[2 * i], z[2 * i + 1])
            if za is None or zb is None:
                continue
            lo, hi = ((a, za), (b, zb)) if za <= zb else ((b, zb), (a, za))
            info.append({"name": l["name"], "kind": l["kind"], "bottom": lo, "top": hi})
        if info:
            top = max(info, key=lambda x: x["top"][1])
            # base: the lowest lift bottom within 4 km of the place (a far-off lower lift is another area)
            near = [x for x in info if km(lat, lon, *x["bottom"][0]) <= 4.0] or info
            bot = min(near, key=lambda x: x["bottom"][1])
            b, t = bot["bottom"][0], top["top"][0]
            return {"method": f"{source}: {len(info)} lifts, lowest bottom = base, highest top = summit, "
                              "mid = middle height on the base-summit line",
                    "base": _tier(bot["bottom"], f"{bot['name']} (bottom)"),
                    "mid": _mid_on_line(b, t, (top["top"][1] + bot["bottom"][1]) / 2),
                    "summit": _tier(top["top"], f"{top['name']} (top)"),
                    "lifts": len(info)}
    # no lifts mapped: highest terrain within 4 km
    log("   no lifts found in OpenStreetMap; using the highest terrain within 4 km as the summit")
    grid = [(lat + i * 0.006, lon + j * 0.006 / math.cos(math.radians(lat))) for i in range(-6, 7) for j in range(-6, 7)]
    grid = [p for p in grid if km(lat, lon, *p) <= 4.0]
    z = elevations_ft([(lat, lon)] + grid)
    base_z, zs = z[0], z[1:]
    k = max(range(len(grid)), key=lambda i: zs[i] if zs[i] is not None else -1e9)
    s = (grid[k], zs[k])
    line = [(lat + (s[0][0] - lat) * f / 10, lon + (s[0][1] - lon) * f / 10) for f in range(1, 10)]
    zl = elevations_ft(line)
    mid_z = (base_z + s[1]) / 2
    m = min(range(len(line)), key=lambda i: abs((zl[i] or 0) - mid_z))
    return {"method": "no lifts mapped: place = base, highest terrain within 4 km = summit (90 m DEM)",
            "base": _tier(((lat, lon), base_z), "the place given"), "mid": _tier((line[m], zl[m]), "terrain between base and summit"),
            "summit": _tier(s, "highest terrain within 4 km"), "lifts": 0}


def _mid_on_line(b: Tuple[float, float], t: Tuple[float, float], z_mid: float) -> Dict[str, Any]:
    """The terrain point on the straight base-summit line whose height is nearest z_mid (the slope between them)."""
    line = [(b[0] + (t[0] - b[0]) * f / 20, b[1] + (t[1] - b[1]) * f / 20) for f in range(2, 19)]
    zl = elevations_ft(line)
    m = min(range(len(line)), key=lambda i: abs((zl[i] if zl[i] is not None else 1e9) - z_mid))
    return _tier((line[m], zl[m]), "slope between base and summit (middle height)")


def _tier(pz, name: str) -> Dict[str, Any]:
    (a, b), z = pz
    return {"latitude": round(a, 5), "longitude": round(b, 5), "feet": round(z), "meters": round(z / M_TO_FT), "name": name,
            "location_note": f"{name}, DEM {round(z):,} ft"}


def point_tiers(lat: float, lon: float) -> Dict[str, Any]:
    z = elevations_ft([(lat, lon)])[0]
    t = _tier(((lat, lon), z), "the place given")
    return {"method": "one point (city): base, mid and summit are the same place", "base": t, "mid": dict(t), "summit": dict(t), "lifts": 0}


# ---------------------------------------------------------------------- sources
def nws_info(lat: float, lon: float) -> Dict[str, Any]:
    """Forecast office, time zone and the nearest observation stations (US only)."""
    p = _get(f"https://api.weather.gov/points/{lat:.4f},{lon:.4f}")["properties"]
    out = {"office": p.get("cwa") or p.get("gridId"), "grid": [p.get("gridId"), p.get("gridX"), p.get("gridY")],
           "office_name": None,
           "timezone": p.get("timeZone"), "radar": p.get("radarStation"),
           "place": ((p.get("relativeLocation") or {}).get("properties") or {}).get("city")}
    try:
        out["office_name"] = _get(f"https://api.weather.gov/offices/{out['office']}").get("name")
    except Exception:
        pass
    try:
        st = _get(p["observationStations"]).get("features", [])
        asos = []
        for f in st[:12]:
            q = f.get("properties") or {}
            lo, la = f["geometry"]["coordinates"]
            el = (q.get("elevation") or {}).get("value")
            asos.append({"id": q.get("stationIdentifier"), "name": q.get("name"), "lat": la, "lon": lo,
                         "elevation_ft": round(el * M_TO_FT) if el is not None else None, "km": round(km(lat, lon, la, lo), 1)})
        out["stations"] = sorted(asos, key=lambda s: s["km"])[:6]
    except Exception:
        out["stations"] = []
    return out


def snotel_near(lat: float, lon: float, want_ft: Optional[float] = None, max_km: float = 40.0) -> List[Dict[str, Any]]:
    """Nearest NRCS SNOTEL sites (closest first; within max_km, a site near want_ft breaks near-ties)."""
    st = _get(f"{AWDB}/stations?" + urllib.parse.urlencode({"stationTriplets": "*:*:SNTL", "returnForecastPointMetadata": "false",
                                                             "returnReservoirMetadata": "false", "returnStationElements": "false"}), timeout=90)
    out = []
    for s in st:
        if not s.get("latitude") or (s.get("endDate") or "2100") < datetime.now().strftime("%Y-%m-%d"):
            continue
        d = km(lat, lon, s["latitude"], s["longitude"])
        if d <= max_km:
            out.append({"triplet": s["stationTriplet"], "name": s.get("name"), "lat": s["latitude"], "lon": s["longitude"],
                        "elevation_ft": round(s.get("elevation") or 0), "km": round(d, 1), "data_tz": s.get("dataTimeZone")})
    score = lambda s: s["km"] + (abs(s["elevation_ft"] - want_ft) / 1000.0 * 3 if want_ft else 0)   # 1,000 ft ~ 3 km
    return sorted(out, key=score)[:5]


def raob_near(lat: float, lon: float, n: int = 2) -> List[Dict[str, Any]]:
    d = _get("https://mesonet.agron.iastate.edu/geojson/network/RAOB.geojson", timeout=60)
    out = []
    for f in d.get("features", []):
        p = f.get("properties") or {}
        if not p.get("online", True) or p.get("archive_end"):
            continue
        lo, la = f["geometry"]["coordinates"]
        name = re.sub(r"\s+I$", "", re.sub(r"\s+[A-Z]{2}/[A-Z]{2}$", "", (p.get("sname") or p.get("sid") or "").strip())).replace("_", " ").strip()
        name = " ".join(w if w[:1].isupper() else w.capitalize() for w in name.split())
        out.append({"id": p.get("sid"), "name": name, "lat": la, "lon": lo, "elevation_m": p.get("elevation"),
                    "km": round(km(lat, lon, la, lo))})
    return sorted(out, key=lambda s: s["km"])[:n]


def nbm_box(tiers: Dict[str, Any], margin: float = 0.07) -> Dict[str, float]:
    lats = [t["latitude"] for t in tiers.values()]
    lons = [t["longitude"] for t in tiers.values()]
    return {"toplat": round(max(lats) + margin, 3), "bottomlat": round(min(lats) - margin, 3),
            "leftlon": round(min(lons) - margin, 3), "rightlon": round(max(lons) + margin, 3)}


def std_offset_h(tz: Optional[str]) -> float:
    """The time zone's standard-time offset from UTC (calendar days use standard time all season)."""
    try:
        from zoneinfo import ZoneInfo
        return datetime(2026, 1, 15, 12, tzinfo=ZoneInfo(tz)).utcoffset().total_seconds() / 3600
    except Exception:
        return 0.0


def slug(name: str) -> str:
    s = "".join(c.lower() if c.isalnum() else "_" for c in name)
    while "__" in s:
        s = s.replace("__", "_")
    return s.strip("_")[:40] or "site"


def build_site(name: str, kind: str = "resort", lat: Optional[float] = None, lon: Optional[float] = None,
               base: Optional[Tuple[float, float]] = None, summit: Optional[Tuple[float, float]] = None, log=print) -> Dict[str, Any]:
    """Discover everything for one location; returns {"site", "resorts", "roads"} config documents."""
    area = None
    if kind == "resort":
        log(f"Looking up the ski area {name!r} (OpenSkiMap)...")
        area = openskimap(name, (lat, lon) if lat is not None and lon is not None else None)
        if area:
            log(f"   {area['name']}: {len(area['lifts'])} lifts mapped, center {area['lat']:.4f}, {area['lon']:.4f}")
            if lat is None or lon is None:
                lat, lon = area["lat"], area["lon"]
    if lat is None or lon is None:
        log(f"Looking up {name}...")
        g = geocode(name, kind)
        if not g:
            raise SystemExit(f"Could not find {name!r}; pass --lat and --lon.")
        lat, lon = g["lat"], g["lon"]
        log(f"   {g['name']} at {lat:.4f}, {lon:.4f} ({g['source']})")
    log("Elevations (base, mid, summit)...")
    if kind == "city":
        tiers = point_tiers(lat, lon)
    else:
        tiers = resort_tiers(lat, lon, log=log, lifts=(area or {}).get("lifts"), source="OpenSkiMap lifts")
        if base or summit:   # explicit points win; mid is redone between them
            z = elevations_ft([p for p in (base, summit) if p])
            zi = iter(z)
            if base:
                tiers["base"] = _tier((base, next(zi)), "base given")
            if summit:
                tiers["summit"] = _tier((summit, next(zi)), "summit given")
            b, s = tiers["base"], tiers["summit"]
            line = [(b["latitude"] + (s["latitude"] - b["latitude"]) * f / 10, b["longitude"] + (s["longitude"] - b["longitude"]) * f / 10) for f in range(1, 10)]
            zl = elevations_ft(line)
            m = min(range(9), key=lambda i: abs((zl[i] or 0) - (b["feet"] + s["feet"]) / 2))
            tiers["mid"] = _tier((line[m], zl[m]), "terrain between base and summit")
            tiers["method"] += "; base/summit given"
    for t in ("base", "mid", "summit"):
        x = tiers[t]
        log(f"   {t:6s} {x['feet']:>6,} ft  {x['latitude']:.4f}, {x['longitude']:.4f}  {x['name']}")
    log("NWS office and stations...")
    try:
        nws = nws_info(tiers["base"]["latitude"], tiers["base"]["longitude"])
        log(f"   office {nws['office']}, time zone {nws['timezone']}, stations " + ", ".join(f"{s['id']} ({s['km']} km)" for s in nws["stations"][:3]))
    except Exception as e:
        nws = {"office": None, "timezone": None, "stations": [], "error": f"{type(e).__name__}: {e}"}
        log(f"   NWS lookup failed ({e}); outside the US the NWS, NBM and HRRR panels stay empty")
    log("SNOTEL snow sensor...")
    try:
        sn = snotel_near(tiers["mid"]["latitude"], tiers["mid"]["longitude"], tiers["mid"]["feet"])
        log("   " + (", ".join(f"{s['name']} {s['triplet']} {s['elevation_ft']:,} ft, {s['km']} km" for s in sn[:3]) or "none within 40 km"))
    except Exception as e:
        sn = []
        log(f"   SNOTEL lookup failed ({e})")
    log("Radiosondes...")
    try:
        ra = raob_near(lat, lon)
        log("   " + ", ".join(f"{s['id']} {s['name']} ({s['km']} km)" for s in ra))
    except Exception as e:
        ra = []
        log(f"   radiosonde lookup failed ({e})")
    sid = slug(name)
    short = name.split(",")[0].strip()
    sensor = sn[0] if sn else None
    resort = {
        "id": sid, "name": name, "short_name": short[:18], "slug": sid.replace("_", "-"), "kind": kind,
        "region": nws.get("place") or "", "coordinates": {"latitude": tiers["base"]["latitude"], "longitude": tiers["base"]["longitude"]},
        "elevations": {t: tiers[t] for t in ("base", "mid", "summit")},
        "stats": {"vertical_drop_ft": max(0, tiers["summit"]["feet"] - tiers["base"]["feet"])},
        "snow_sensor": ({"source": "snotel", "station_id": sensor["triplet"], "station_name": sensor["name"], "elevation_ft": sensor["elevation_ft"],
                         "latitude": sensor["lat"], "longitude": sensor["lon"], "distance_km": sensor["km"],
                         "location_note": f"NRCS SNOTEL {sensor['triplet']}, {sensor['km']} km from the mid point"} if sensor else None),
        "priority_lifts": [], "wind_hold_vulnerable_lifts": [], "key_lifts": [],
    }
    us = bool(nws.get("office"))
    tz = nws.get("timezone") or "UTC"
    # cloud base: an airport (ASOS/AWOS, ICAO id); road and mesonet sensors have no ceilometer
    ceil = next((x for x in nws.get("stations", []) if x.get("km") is not None and x["km"] <= 60
                 and len(x.get("id") or "") == 4 and (x["id"][0] in "KP")), None)
    site = {
        "id": sid, "name": short, "title": f"Snow · {short}", "kind": kind, "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "timezone": tz, "utc_offset_h": std_offset_h(tz), "tier_method": tiers["method"],
        "center": {"lat": round(sum(tiers[t]["latitude"] for t in ("base", "mid", "summit")) / 3, 4),
                   "lon": round(sum(tiers[t]["longitude"] for t in ("base", "mid", "summit")) / 3, 4)},
        # mountain-range orientation (cross-range regression term, upslope labels): not inferred; set by hand
        # if wanted, e.g. "crest_normal_deg": 90, "upslope_deg": [225, 315], "oblique_deg": [190, 350]
        "crest_normal_deg": None, "upslope_deg": None, "oblique_deg": None,
        "lake_ft": None, "lake_max_ft": None,
        "skewt_floor_ft": tiers["base"]["feet"],
        # the NBM area: the tiers, and the snow sensor when it is within 12 km (farther out it has no NBM point)
        "nbm_box": nbm_box({**{t: tiers[t] for t in ("base", "mid", "summit")},
                            **({"sensor": {"latitude": sensor["lat"], "longitude": sensor["lon"]}} if sensor and sensor["km"] <= 12 else {})}) if us else None,
        "radiosondes": ra[:1],
        "ceiling_station": {"id": ceil["id"], "name": ceil["name"], "km": ceil["km"]} if ceil else None,
        "nws": {k: nws.get(k) for k in ("office", "office_name", "grid", "radar", "error") if nws.get(k) is not None},
        "nws_offices": {nws["office"]: (nws.get("office_name") or nws["office"]).split(",")[0]} if us else {},
        "roads": False, "resort_report": False,
        # HRRR/RRFS supercooled liquid: CONUS, and summits above ~8,000 ft (its levels start at 775 hPa)
        "slw": bool(us and kind == "resort" and tiers["summit"]["feet"] >= 8000),
        "precip_calibrated_at": None,
        "map": {"zoom": 12 if kind == "resort" else 10, "towns": None},
        "stations": nws.get("stations", []), "snotel_candidates": sn, "radiosonde_candidates": ra,
    }
    return {"site": site, "resorts": {"active_resorts": [sid], "resorts": [resort]}, "roads": {"monitored_routes": []}}
