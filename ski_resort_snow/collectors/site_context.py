"""Settings that depend on where the dashboard is. One site = one config directory with resorts.json, roads.json,
sources.json and (for every site but the original) site.json; the aggregator loads it when it starts.

TAHOE holds the values the code was written for (Palisades and Alpine), so a run with no site.json, the tests
and the research scripts behave as before. A site.json replaces them all: keys it leaves out take GENERIC's
values (no lake, no mountain-range orientation, no roads), never Tahoe's.
"""

import json
from pathlib import Path
from typing import Any, Dict

TAHOE: Dict[str, Any] = {
    "id": "tahoe", "name": "Sierra Snow", "title": "Sierra Snow · Palisades & Alpine", "kind": "resort",
    "timezone": "America/Los_Angeles",
    "utc_offset_h": -8,              # calendar days in local standard time (no daylight time, like the snow sensors)
    "center": {"lat": 39.17, "lon": -120.25},   # origin of the flat-earth distances in the downscaling
    "crest_normal_deg": 70.0,        # mountain-range normal (Sierra crest runs ~340/160 deg); None: no cross-range term
    "upslope_deg": [200, 290],       # wind directions labeled upslope / oblique; None: no label
    "oblique_deg": [160, 320],
    "lake_ft": 6225,                 # Open-Meteo reports Lake Tahoe cells at ~0 ft; cells below lake_max_ft are the lake
    "lake_max_ft": 3000,
    "skewt_floor_ft": 6225,          # nothing is drawn below this on the Skew-T (Lake Tahoe's surface)
    "nbm_box": {"toplat": 39.26, "bottomlat": 39.10, "leftlon": -120.36, "rightlon": -120.14},
    "radiosondes": ["KREV"],         # observed soundings (Iowa Environmental Mesonet RAOB ids)
    "ceiling_station": "KTRK",       # cloud ceiling under the station table
    "nws_offices": {"REV": "Reno", "STO": "Sacramento"},
    "roads": True,                   # Caltrans chain controls (config/roads.json)
    "resort_report": True,           # the MtnPowder resort report (Palisades and Alpine only)
    "slw": True,                     # HRRR/RRFS supercooled liquid at the summits
    "precip_calibrated_at": "SQV and WC3 SNOTEL pillows",
    "map": {"zoom": 10, "towns": "tahoe"},
}

GENERIC: Dict[str, Any] = {
    "id": "site", "name": "Snow", "title": "Snow", "kind": "resort", "timezone": "UTC", "utc_offset_h": 0,
    "center": None, "crest_normal_deg": None, "upslope_deg": None, "oblique_deg": None,
    "lake_ft": None, "lake_max_ft": None, "skewt_floor_ft": None, "nbm_box": None,
    "radiosondes": [], "ceiling_station": None, "nws_offices": {}, "roads": False, "resort_report": False,
    "slw": False, "precip_calibrated_at": None, "map": {"zoom": 11, "towns": None},
}

SITE: Dict[str, Any] = dict(TAHOE)


def load(config_dir: Path) -> Dict[str, Any]:
    """Make the site in config_dir current (its site.json, or Tahoe's settings when there is none)."""
    path = Path(config_dir) / "site.json"
    SITE.clear()
    if path.exists():
        SITE.update(GENERIC)
        SITE.update(json.loads(path.read_text()))
    else:
        SITE.update(TAHOE)
    return SITE


def get(key: str, default: Any = None) -> Any:
    v = SITE.get(key, default)
    return default if v is None else v
