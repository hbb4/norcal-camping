# Sierra Snow: Data Sources and Methodology

How every number on the dashboard is produced. Code references are to `collectors/`.

## 1. Refresh cycle

`python3 server.py` starts a full refresh immediately on launch, then:

| Job | Interval | Contents |
|---|---|---|
| Full refresh | 60 min | models, ensembles, model sounding, NWS, CDEC sensors, radiosondes, Caltrans, verification, HRRR and RRFS supercooled liquid (a new cycle of each every 6 h, cached; section 2.4) |
| Roads | 5 min | Caltrans CWWP2 only |
| Manual | Refresh button / `R` key | full refresh (`POST /api/refresh`) |

The page polls `GET /api/status` (every 1.5 s while a refresh runs, every 30 s otherwise), shows per-step progress, and reloads the dataset when a newer one is written. Every source carries `fetched_at_utc`.

**Failures never fall back to mock data.** If a source fails, the previous successful data for that source is kept and marked `stale`, with its original fetch time and the error; if there is none it is `error`. Mock data is only produced by `update_snow_data.py --mock`.

## 2. Sources

### 2.1 Numerical models

Seven models, each for 168 h. The page defaults to **NBM**; the model bar at the top switches the whole page to any one model, shown on its own.

| Page label | Source | Grid | Snowfall / SLR / snow level | Vertical profile |
|---|---|---|---|---|
| **NBM** (default) | NOAA NOMADS, native NBM GRIB2 (`nbm_client.py`, `grib2_simple.py`) | 2.5 km | NBM's own ASNOW, SNOWLR, SNOWLVL | none; profile panels use the HRRR/GFS column, labeled |
| ECMWF HRES | Open-Meteo `ecmwf_ifs` | 9 km | our method on the ECMWF IFS 0.25° column | ECMWF IFS 0.25° |
| ECMWF AIFS | Open-Meteo `ecmwf_aifs025_single` | 0.25° | our method | own, with vertical velocity |
| HRRR/GFS | Open-Meteo `gfs_seamless` | HRRR 3 km to ~47 h, then GFS | our method | own, with vertical velocity |
| ICON | Open-Meteo `icon_seamless` | 13 km | our method (no lift weighting) | own, no vertical velocity |
| UKMO | Open-Meteo `ukmo_seamless` | 10 km | our method | own, with vertical velocity (~150 h) |
| GEM | Open-Meteo `gem_seamless`: GEM regional (RDPS, 10 km) to ~84 h, then GEM global (15 km); run times from `cmc_gem_rdps_10km` and `cmc_gem_gdps_15km` (Open-Meteo's older `cmc_gem_rdps`/`cmc_gem_gdps` ids stopped updating in May 2026) | 10–15 km | our method (no lift weighting) | own, no vertical velocity |
| RRFS | Open-Meteo `ncep_rrfs_conus` | 3 km, 84 h runs every 6 h | our method | own (operational since November 2026: no hindcast, skill score or bias correction yet) |

**NBM** is read straight from NOAA: NOMADS's grib filter returns a small box around the resorts as simple-packed GRIB2 on the NBM Lambert conformal grid, decoded with the standard library. Fields at the nearest 2.5 km grid point to each tier and sensor: 2 m temperature, dew point and RH; 10 m wind, gust and direction; visibility; cloud cover; precipitation (APCP), snowfall (ASNOW), snow/liquid ratio (SNOWLR), snow level (SNOWLVL) and the probability of ≥ 0.254 mm precipitation. Hours 1–48 are hourly; after 48 h NBM's 6-hour values are used (accumulations spread evenly over the 6 hours, other fields interpolated; those hours are flagged). Every field comes from the same NBM cycle: these are NBM's gridded (GRIB2) fields, the same blend the NBH, NBS and NBE text bulletins are printed from, not those bulletins and not another model. Visibility is in the files only through +78 h (absent from the +84 h file on), so the visibility line stops there while the other fields run to +168 h; the chart marks where. One 00/06/12/18Z cycle is downloaded once (~68 small files, a few minutes) and cached in `data/cache/`; every cell in the box (9 × 8 = 72 cells, 5,200–8,600 ft) is kept, not just the nearest ones. NBM values are then moved from each cell's terrain height to the tier elevation (section 3.1); the wet bulb shown for NBM is computed from its temperature and dew point.

**Ensembles** (`ensemble-api.open-meteo.com`): GEFS (NOAA, 31 members), ECMWF ENS (51) and ICON-EPS (40), about 120 members in all, precipitation only, at each tier's coordinates and elevation. Each member's hourly liquid is multiplied by the **selected model's** hourly snow-per-liquid factor at that tier (snow fraction × SLR; for NBM, NBM's snowfall ÷ precipitation), then summed into daily, cumulative, 24 h, 48 h and 7-day totals whose 10th/25th/50th/75th/90th percentiles drive the fan chart, the day tiles and the ranges. The share of members with ≥ 0.01 in in an hour is the chance of precipitation for the Open-Meteo models (NBM uses its own probability). The summary card draws the members' 24 h, 48 h and 7-day snow totals as a kernel density (Gaussian kernel, Silverman bandwidth with a floor of 2% of the axis), summit above the axis and base below, with the selected model's value as a tick. Because snow fraction and SLR come from one deterministic model, the spread describes precipitation amount and timing uncertainty only, not snow-level or SLR uncertainty. When the selected model's run ends before 7 days (RRFS 84 h, UKMO ~150 h, ICON ~165 h), the members keep going and are converted with ECMWF HRES's snow factor at that tier after the run ends, so the range always covers 7 days (the day tiles past the run say "ensemble only"). The 7-day chart plots the running total at every hour: the ensemble's percentiles of each member's running total, and the selected model's own total, which stops where its run ends. Open-Meteo returns every model hourly; where a model writes 3- or 6-hourly output later in its run, the amount is spread evenly across those hours, so those stretches of the line are straight between the model's own time steps.

**Units gotcha:** with `precipitation_unit=inch`, Open-Meteo returns all lengths in feet (freezing level, geopotential height, visibility). Surface queries use inches/feet; the sounding query does not set it, so heights are meters.

### 2.2 NWS (`nws_client.py`)

The Sierra crest is the boundary between NWS Reno (REV) and NWS Sacramento (STO). The base points of both resorts are in REV; both summit points fall in STO's grid.

- Alerts and the Area Forecast Discussion (Key Messages / Synopsis section) come from the office covering the **base** point (REV).
- Gridded snowfall (`snowfallAmount`, mm per interval) is summed over the next 24 h, 48 h and the full grid (about 7 days; the end time is shown), at the **summit** cell (STO, 7,726 ft cell elevation at Palisades) and the **base** cell (REV, 6,283 ft).
- The NWS forecast grid and the NBM grid share the same 2.5 km cells (the NWS cell at Palisades' summit point is centered 30 m from the NBM point), so cell elevations come from the NWS grid metadata (`/gridpoints/...` → `elevation`, cached in `config/grid_terrain.json`).
- **Elevation-adjusted NWS values:** the snowfall at the ~25 NWS cells within 6 km of each tier (`fetch_cells_snowfall`, cached 2 h because each response is large) goes through the same local regression as NBM (section 3.1), using the NWS values themselves. The page shows these beside the model at each tier; they are not blended into the model numbers.
- Grid cells are resolved from coordinates at run time (`/points/{lat},{lon}`); the configured grid in older versions (REV 41,82) was wrong.

### 2.3 Observations

| Source | What | Endpoint |
|---|---|---|
| CDEC SQV (Squaw Valley Gold Coast; NRCS SNOTEL 784, 8,010 ft at 39.1899, −120.2658 per NRCS, which owns it; CDEC lists 8,200 ft) | SWE (sensor 3), snow depth (sensor 18), air temperature (sensor 4), hourly, PST | `cdec.water.ca.gov/dynamicapp/req/JSONDataServlet` |
| CDEC WC3 (Ward Creek #3, 6,750 ft) | same | same |
| Radiosonde KREV (Reno, 1,516 m) | latest 00Z/12Z sounding | `mesonet.agron.iastate.edu/json/raob.py` |
| Caltrans CWWP2 D3/D10 | chain-control checkpoints | `cwwp2.dot.ca.gov/data/d3/cc/ccStatusD03.json` |

Earlier versions read CDEC sensor 82 (not reported at SQV) and the wrong JSON key, so depth showed 0.

**Resort snow report** (`resort_scraper.py`, enabled at the user's request): the resort's mountain-report page is drawn by a MtnPowder widget. The collector reads the widget's public configuration (`https://v4.mtnfeed.com/resorts/palisades-tahoe.json`: resort ID 61 and the feed token) at run time and requests `https://mtnpowder.com/feed/v3.json` the same way the page does. One feed covers both mountains:

| | Snow and weather areas | Lift areas |
|---|---|---|
| Palisades | Base 6,200 ft, Mid-Mountain 8,000 ft, Siberia Crest 8,700 ft | Palisades Peak, Emigrant Peak, High Camp, Granite Peak, Snow King Peak, KT Peak |
| Alpine | Station 4 Base 6,950 ft, Station 5 Mid 8,120 ft, Station 6 Summit 8,543 ft | Summit Peak, Scott/Lakeview Peak, Sherwood Bowl |

Fields used: new snow 24 h / 72 h / 7 d and settled depth per area (cleared new-snow boards), storm and season totals, surface condition, patrol report text, each lift's status, trail counts, and current weather at each station (temperature, dew point, humidity, wind, gust, sky). "--" values are treated as missing. Each run's resort totals are logged to `data/archive/resort_reports.json` for verification.

### 2.4 HRRR and RRFS native fields: supercooled liquid water (`hrrr_slw.py`)

NBM and Open-Meteo carry no cloud liquid water, so the supercooled-liquid panel reads HRRR's own GRIB2 output from the NOAA archive on AWS (`https://noaa-hrrr-bdp-pds.s3.amazonaws.com`, no authentication): `hrrr.YYYYMMDD/conus/hrrr.tHHz.wrfprsfFF.grib2`, pressure levels every 25 hPa, about 430 MB per file, plus its `.idx` index of byte offsets. HRRR (Dowell et al. 2022) runs the Thompson-Eidhammer aerosol-aware microphysics (Thompson and Eidhammer 2014), which carries cloud water, rain, snow, graupel and cloud ice as separate mixing ratios.

RRFS, the Rapid Refresh Forecast System (NOAA's FV3-based 3 km model, operational since Nov 3, 2026, when it replaced the NAM), runs the same Thompson-Eidhammer aerosol-aware scheme (`imp_physics = 8` with `ltaerosol = .true.` in its operational namelist; HRRR's is `mp_physics = 28`) and goes to 84 h at 00/06/12/18Z. Its CONUS output is on HRRR's 3 km Lambert grid (its grid section matches HRRR's in every geometric field) with the same packing, so the same code and cells serve both: `https://noaa-rrfs-ops-pds.s3.amazonaws.com`, `rrfs.YYYYMMDD/HH/rrfs.tHHz.prslev.3km.fFFF.conus.grib2` (about 570 MB per file). The differences: cloud ice is ICMR (1/23) instead of CIMIXR (1/82); the terrain height is in the 2-D file `rrfs.tHHz.2dfld.3km.fFFF.conus.grib2`; and RRFS also runs a scale-aware deep-convection scheme (`imfdeepcnv = 2`), which HRRR does not. The panel's HRRR | RRFS switch shows one model's run at a time.

- **Run:** for each model, the latest complete 00/06/12/18Z cycle (the four daily runs that reach 48 h in HRRR and 84 h in RRFS; complete = the last hour's index is on AWS, for HRRR about 1 h 50 min after the cycle time), from the current hour to the end of the run.
- **Messages read for each forecast hour**, by HTTP range request:

| Field | GRIB2 code (discipline 0) | Levels | How much is read |
|---|---|---|---|
| TMP temperature | category 0, parameter 0 | 775–450 hPa every 25 hPa (14 levels) | up to the summit cells only (`nbm_archive.ArchiveReader.fetch_message`): sections 1–6, the group tables and the data to the cells, about 70% of each message (0.57 MB HRRR, 0.74 MB RRFS), one request |
| CLMR cloud water, CIMIXR (HRRR) or ICMR (RRFS) cloud ice, RWMR rain, SNMR snow, GRLE graupel (kg/kg) | 1/22, 1/82 or 1/23, 1/24, 1/25, 1/32 | same 14 levels | whole messages; the five are adjacent in the file, so one request per level |
| HGT geopotential height | 3/5 | 700 hPa | up to the cells; anchors the level heights |
| HGT terrain | 3/5, surface | | first hours of a cycle only; RRFS: from its 2dfld file |

  HRRR: about 11.8 MB per hour and 0.55 GB per cycle (Nov 24, 2026 18Z cycle: 47 hours in 70 s, 8 worker processes). RRFS's messages are larger (TMP 0.74 MB, HGT 1.7 MB): 14–17 MB per hour, 2–3.4 s each on one worker (Nov 25, 2026, 18Z Nov 24 run), so about 1.2 GB for the ~80 hours left in a new run. Every message's GRIB2 codes (discipline, category, parameter, level type and value, forecast hour) are checked against the field the index named before it is used.
- **Decoding:** grid template 3.30 (Lambert conformal, 1799 × 1059 points, 3 km, scanning mode 0x40), data template 5.3 (complex packing, second-order spatial differencing). Spatial differencing means a value depends on every point stored before it, so `grib2_complex.values_at` adds up the closed form f(n) = f(0) + n (f(1) − f(0)) + Σ (n − k + 1) d(k) group by group: constant groups in one step, the others from popcounts of bit-plane masks, without building the 1.9-million-point field. Same values as a full decode (unit tested); about 5x faster for temperature and 5–20x for the cloud fields.
- **Cells:** the HRRR grid point nearest each summit (`nbm_archive.grid_ij`): Palisades 39.1982, −120.2873 → i 251, j 636 (center 39.207, −120.298, model terrain 7,919 ft, 1.4 km away); Alpine 39.1467, −120.2450 → i 252, j 633 (39.135, −120.239, 7,542 ft, 1.4 km away). HRRR's 3 km terrain is about 1,100 ft below both summits. RRFS uses the same cells, but its terrain there is lower (smoothed more): 7,311 ft at Palisades and 7,443 ft at Alpine, about 1,700 and 1,200 ft below the summits. Each model's own terrain sets its surface.
- **Cache and timing:** raw values per hour in `data/cache/hrrr_slw_YYYYMMDDHH.json` and `rrfs_slw_YYYYMMDDHH.json`; the last 4 cycles of each are kept. While a cycle is current, a refresh makes one 1-byte request (has the next cycle finished?). A new cycle is fetched in a background thread beside the other collectors, HRRR first and then RRFS (about 70 s and 2–3 min): worker processes each download one hour over kept-alive HTTPS connections and decode it (threads in this process if worker processes cannot start). Hours that fail are retried on the next refresh; the step stops waiting after 7 minutes and keeps what it has. If the whole step fails, the previous data is kept and marked stale.
- **Standalone:** `python3 collectors/hrrr_slw.py` (HRRR) or `python3 collectors/hrrr_slw.py --model rrfs` fetches (or reads from the cache) the latest cycle at both summits and prints the hourly columns.

## 3. Query points and elevation handling

Each tier is queried at its own coordinates (`config/resorts.json`), checked against the Open-Meteo 90 m DEM:

| Resort | Tier | Lat, lon | Elevation used | DEM at point |
|---|---|---|---|---|
| Palisades | Base | 39.1970, −120.2356 | 6,200 ft | 6,214 ft (village) |
| Palisades | Mid | 39.1980, −120.2791 | 8,010 ft | 8,107 ft |
| Palisades | Summit | 39.1982, −120.2873 | 9,050 ft | 8,953 ft (Granite Chief; published 9,006 ft) |
| Alpine | Base | 39.1644, −120.2386 | 6,835 ft | 6,906 ft |
| Alpine | Mid | 39.1542, −120.2423 | 7,800 ft | 7,795 ft |
| Alpine | Summit | 39.1467, −120.2450 | 8,637 ft | 8,504 ft (Ward Peak) |

Open-Meteo selects a model grid cell near the coordinates. Its own downscaling would move **temperature and dew point** from the cell's terrain height to the `elevation` parameter with a fixed 6.5 °C/km (measured Nov 24, 2026: HRRR/GFS 6.7, ECMWF 6.5, GEM 6.6 °C/km), which runs the wrong way in an inversion. The pipeline therefore asks for the raw cell (`elevation=nan`) and does the move itself along the model's own column (section 4.1b). **Precipitation is not elevation-adjusted**, and neither is 10 m wind. Wind per tier therefore comes from the sounding: summit = pressure-level wind interpolated to summit height; base = 10 m model wind (sheltered); mid = 60% of the way from 10 m toward free-air. Gusts = wind × the model's 10 m gust factor (clamped 1.15–1.4).

Earlier versions queried all tiers at the village coordinates.

### 3.0 Blend (`config/sources.json` → `blends`)
A static blend is a selectable entry beside the single models. The Equal blend is the equal-weight mean of ECMWF HRES, ECMWF AIFS, HRRR/GFS, RRFS, ICON and UKMO; NBM is left out because it is already a blend that includes GFS and ECMWF. GEM was taken out on Nov 25, 2026: on held-out seasons at the SQV and WC3 pillows the blend without it is slightly better (storm-total error 0.62 vs 0.63 in over 379 cold site-days; 0.71 vs 0.77 in on the 95 days with AIFS); once precipitation is corrected GEM is neutral (0.53 either way), so it stays in the Elevation-adjusted blend. RRFS is in every multi-model blend at weight 1 (unfitted in the Skill blend, elevation shift but no multiplier in the Elevation-adjusted blend) and drops out after its 84 hours. Each tier is blended hour by hour from the members' own elevation-adjusted timelines:
- plain weighted mean of the members present for precipitation, snowfall, temperature, dew point, humidity, wind speed, cloud, visibility, chance of precipitation, snow fraction, freezing level, wet-bulb zero and snow level;
- accumulations (snow, Kuchera, experimental, the 7:1 field) are the mean of each member's hourly increment, so a member that ends early (UKMO ~150 h, ICON ~180 h) does not make a total jump;
- snow/liquid ratio = blended snowfall ÷ blended snow-fraction liquid, so snow = liquid × fraction × SLR still holds;
- wind direction is a speed-weighted vector mean; precipitation type follows the blended snow fraction (sleet/freezing rain when at least half the member weight flags it);
- the blend ends when less than half of the member weight remains;
- the range of the members' own snow totals (lowest to highest member) is kept every hour and drawn as a band on the accumulation chart.
Profile panels (skew-T, DGZ, freezing level) use the ECMWF IFS column, labeled. Two more blends use the same rules:
- **Short-range blend:** NBM and HRRR/GFS as major members, the other five models as minor ones: NBM weight 3 throughout; HRRR/GFS 4 through 18 h, falling linearly to 1 by 48 h, where HRRR hands over to GFS; ECMWF HRES, AIFS, ICON, UKMO and GEM 1 each (in the first 18 h NBM is 25% and HRRR/GFS 33% of the weight; after 48 h NBM is 33%). NBM enters through its own elevation-adjusted timelines, read natively from NOAA; these are the same hourly fields the NBH text bulletin prints. NBM already blends HRRR, GFS, ECMWF and others, so those count twice. Weights can vary with lead hour (`lead_weights`: piecewise-linear [hour, weight] points); whether the blend continues is decided on the nominal weights, so one heavily weighted member can't keep it alive. Profile panels use the HRRR/GFS column.
- **ECMWF pair:** ECMWF HRES (physics) and ECMWF AIFS (machine learning) at equal weight; both start from the same ECMWF analysis.
- **Elevation-adjusted blend:** the seven single models at equal weight (GEM included; RRFS with the elevation shift only), with each model's precipitation corrected before blending (`collectors/precip_shift.py`; TUNING_PLAN.md 9b). For each model, a 3×3 set of points one grid step apart around the resort is fetched with `elevation=nan`, so Open-Meteo returns the neighboring grid cells with their own terrain heights (cells over Lake Tahoe come back at 0 ft and are taken at the lake surface, 6,225 ft). At each tier, a line is fitted through the cells' hourly amounts against cell height and distance across the crest, weighted 1/distance from the tier, and evaluated at the tier height, but no more than 1,000 ft beyond the highest or lowest cell. The fit is linear in the amounts, so it is a fixed weighted sum of the cells (weights sum to 1); it is applied to the running totals, clipped at zero, so no hour is negative. The result is multiplied by one residual factor per model, fitted against the SQV and WC3 pillows over WY2023–WY2027 after the shift (ECMWF HRES 1.04, HRRR/GFS 1.12, ICON 1.17, UKMO 1.24, AIFS 1.25, GEM 1.71; bounded 0.5–2.0). Snow then follows from the corrected liquid through each model's own snow fraction and SLR; temperature and wind are unchanged. On held-out seasons the equal blend's storm-total error at the pillows falls from 0.63 to 0.53 in and the share of ≥ 0.5 in days caught rises from 69% to 83%. A model whose neighborhood can't be fetched is left out; where the cells can't support a line (fewer than 3, or less than 150 ft of relief) the tier uses the model's own cell times the residual. Re-fit: `python3 neighborhood_hindcast.py fit --apply`. The same correction is available for each single model: the refresh writes `data/models/<resort>/<model>.corrected.json` beside each model's own file, the model table shows the corrected totals under the raw ones, and the **Elevation-adjusted precip** switch under the model selector shows the selected single model corrected (NBM is already elevation-adjusted; for the blends, choose the Elevation-adjusted blend). Each model's own hindcast, held-out seasons, whole-storm error at the pillows, own cell → corrected: ECMWF HRES 0.64 → 0.51 in, UKMO 0.81 → 0.57, GEM 0.72 → 0.58, AIFS 0.74 → 0.53 (11 storms), HRRR/GFS 0.63 → 0.59, ICON 0.57 → 0.59 (ICON's own cell is already close; the correction leaves it slightly wet). The corrected versions are also kept in the per-model forecast archive as `<model>_corrected`, so they can be scored against the pillows live.
- **Skill blend (beta):** the six single models weighted by skill, weight = 1/MAE scaled to average 1: ICON 1.17, AIFS 1.12, HRRR/GFS 1.09, ECMWF HRES 0.98, GEM 0.82, UKMO 0.81. Fit (Nov 24, 2026) on Open-Meteo's Historical Forecast archive at the SQV and WC3 pillows, 12Z–12Z liquid against the snow-water gain on cold (site < 34 °F), wet (≥ 0.1 in) days from 2025-03-01, when AIFS starts (62 site-days); the five-model fit over WY2023 on (about 260 site-days each) ranks them the same way. That archive is stitched from each model's most recent run, so the weights describe short-lead skill. All six models came out too dry on these days (bias −0.15 to −0.58 in per day): the pillows sit higher than the models' grid cells, and precipitation isn't elevation-adjusted. Re-fit with `python3 blend_weights.py --hindcast --write --apply blend_skill`. A long-lead version (`--lead-day N --apply blend_skill_long`) uses Open-Meteo's Previous Runs API, i.e. each model's forecast issued N days before the window; ECMWF HRES, AIFS and UKMO have those from the 2025-26 season, GFS, ICON and GEM from 2024.

Weights stay as configured until the verification sample can rank the members: every run archives each model's next 72 h at each tier (`data/archive/models/`, 45 days), and `blend_weights.py` scores the Palisades mid tier (8,010 ft) against the SQV pillow at the same height over cold (SQV < 34 °F), wet (≥ 0.1 in) 24 h windows, one snapshot per day, and suggests weights ∝ 1/MAE per lead day. It does not edit the config.

### 3.1 NBM elevation adjustment (`nbm_downscale.py`)
A 2.5 km cell rarely sits at a tier's height. Palisades mid (8,010 ft) and summit (9,050 ft) are nearest to one cell at 7,726 ft; Alpine's base (6,835 ft) is nearest to a 7,772 ft cell. No lapse rate or snowfall-elevation rule is assumed. Instead, at every forecast hour, NBM's own relationship with terrain is fit over the cells within 7 km of the tier (Gaussian distance weights, σ = 3 km, typically 22–26 cells), and the fitted line is evaluated at the tier's own height:

value(tier) = a + b · (z_tier − z_ref) [+ c · (x_tier − x_ref)]

The nearest cell (z_ref, x_ref) only centers the fit. Until Nov 24, 2026 the nearest cell's own value was moved along the line instead, which carried that cell's local deviation to every tier it served; the fitted line did better on both checks below.

| Field | Predictors | Notes |
|---|---|---|
| Temperature, dew point | elevation | lapse clamped to −5.5 … +8 °F per 1,000 ft (dry adiabatic to strong inversion); RH recomputed |
| Snow/liquid ratio | elevation | |
| Precipitation, snowfall | elevation + distance across the crest | fit on the cumulative totals at each hour (smoother than hourly amounts), kept non-decreasing; x is toward ENE because the west slope gets more precipitation at the same height |
| Wind, gusts, cloud, visibility, chance of precipitation, snow level | not adjusted | |

Elevation beyond the neighbors' range is capped at 1,000 ft of extrapolation; Palisades' summit is 450 ft above the highest nearby cell (8,599 ft), and the page says so.

**Why this form:** in the Nov 24 06Z cycle, 7-day precipitation around Palisades barely depends on elevation (R² 0.01–0.09), while 7-day snowfall rises ~3 in per 1,000 ft (R² ≈ 0.9) through phase and snow/liquid ratio. NBM's implied snow fraction goes from ~0 at 1,500 ft below its snow level to ~1 at 1,000 ft above, and its SLR rises ~1.1 per 1,000 ft. The temperature lapse varied hour to hour (median −2.0 °F per 1,000 ft, range −4 to −1).

**Leave-one-out check** (each cell predicted from its neighbors, Nov 24 06Z): 7-day snowfall MAE 1.64 in using the nearest cell unadjusted vs 0.45 in adjusted (2.57 vs 0.46 in where the cells differ by ≥ 500 ft); temperature ~1.8 °F vs ~1.0 °F; dew point 1.4 vs 0.5 °F. Fitted line vs the earlier nearest-cell anchor: temperature 1.10 → 0.92 °F (12Z), 7-day snowfall 0.49 → 0.41 in (12Z) and 0.44 → 0.37 in (06Z). These test consistency with NBM's own field. Against observations: SNOTEL air temperature at seven sites in five archived storm cycles, MAE 1.77 °F (anchor) → 1.47 °F (fitted line).

## 4. Derived quantities

### 4.1 Model sounding (where and how)
- **Where:** one model column at the summit point of each resort (Granite Chief 39.1982, −120.2873; Ward Peak 39.1467, −120.2450). Open-Meteo returns the grid column nearest that point; for 0.25° models that column averages ~25 km of terrain.
- **What:** temperature, RH, geopotential height, vertical velocity and wind on up to 19 pressure levels, 1000–200 hPa (models with fewer native levels return fewer). Open-Meteo's vertical velocity is negative for rising air; it is flipped so positive = ascent.
- **Derived per level:** dew point (Magnus), RH w.r.t. ice, wet bulb from the psychrometric equation solved with pressure.
- **Used for:** wet-bulb zero / snow level, freezing level, DGZ, sleet/freezing-rain check, SLR, free-air wind and free-air temperature at each tier height, skew-T, crystal-habit diagram.
- **Surface-only models:** NBM has no column; its profile panels (skew-T, DGZ, freezing level, wet-bulb zero, free-air temperature) use the HRRR/GFS column and say so, while the snow level stays NBM's own. ECMWF HRES uses the ECMWF IFS 0.25° column.
- Levels below the terrain are model extrapolations; the skew-T shades everything below the base. The model's ground at the column point comes from its own surface pressure (`elevation=nan`) on the column, every hour.
- **Freezing level and wet-bulb zero** are the highest 0 °C crossing: the top of any warm layer. The lowest crossing jumped on calm nights to below-ground levels (extrapolated from the model's cold surface), e.g. HRRR/GFS at the Palisades summit 12,800 → 6,500 → 13,500 ft within hours (fixed Nov 24, 2026). When the whole column above the ground is below freezing, the level is the extrapolated one and is flagged as below the model's terrain.
- **Free-air temperature** at a tier or station is left blank when that height is below the column's ground.

### 4.1b Tier temperature: 2 m vs. free air
For the Open-Meteo models the pipeline takes the model's own grid-cell 2 m temperature and dew point (`elevation=nan`), finds the cell's height on the model column from the cell's surface pressure (log-pressure interpolation of the column's geopotential heights, every hour, so the HRRR-to-GFS handover is followed), and moves both by the column's own change between the cell height and the tier height: T_tier = T_2m,cell + T_col(z_tier) − T_col(z_cell). Wet bulb and RH are recomputed at the tier. This keeps any inversion the model has between the two heights; if an hour has no column, the fixed 6.5 °C/km is used and flagged. For the Palisades summit (9,049 ft) the cells are at 8,038 ft (HRRR), 7,127 (GEM), 7,002 (UKMO), 6,984 (ECMWF), 6,829 (AIFS) and 6,739 ft (ICON); the page lists each model's summit cell. Both forms still carry the model's own near-surface layer at the cell. The free-air temperature at the tier height doesn't: on Nov 23–24, 2026 (06Z, HRRR column) the free-air temperature at 8,000 ft was 36 °F against 35 °F at the Palisades mid-mountain station, while the 2 m value was 28 °F. But free air was badly wrong in the valley cold pool (40.5 °F vs 24 °F at the base station) and at Alpine's summit station (35 °F vs 26 °F). The page therefore shows both (solid 2 m, dashed free air) in the elevation time series, and the stations table lists the free-air temperature at each station's own height beside the 2 m value. Blending them with a coupling weight per tier, T = T_free_air + c · (T_2m − T_free_air), is a calibration item (TUNING_PLAN.md section 9; `station_bias.py` fits c from the logged station pairs).

### 4.1c Ceiling
The resort stations don't measure cloud base. The station table shows the ceiling from the nearest ceilometer, Truckee-Tahoe Airport (KTRK, 5,899 ft, about 13 km northeast of Palisades), from its latest METAR via api.weather.gov: the lowest broken, overcast or vertical-visibility layer, converted to height above sea level (airport elevation + layer height above the airport). All cloud layers are listed under the table.

### 4.2 Snow level and precipitation type
- **Wet-bulb zero (WBZ)**: lowest height where the wet bulb crosses 0 °C.
- **Snow level** = WBZ − 500 ft.
- **Snow fraction** at a tier: 1 at or above WBZ, 0 at WBZ − 1,000 ft, linear between; overridden by the tier's surface wet bulb (≤ 31 °F → snow, ≥ 36 °F → rain).
- **Sleet / freezing-rain risk**: a layer warmer than +0.5 °C, at least 1,000 ft deep, above a tier whose wet bulb is below 0 °C and whose snow fraction is below 1.
- **Chance of precipitation** = share of ensemble members with ≥ 0.01 in that hour (falls back to the model's own probability).

### 4.3 Snow/liquid ratio (SLR)
All methods use the same liquid and snow fraction; only the ratio differs.

| Method | How | Strengths | Weaknesses |
|---|---|---|---|
| **Cobb-style (used)** | For each layer between the tier and 300 hPa that is ice-saturated (RHice ≥ 95%): crystal-habit SLR f(T) of the layer's mean temperature, weighted by upward motion × layer thickness. Models without vertical velocity (ICON, GEM): weighted by thickness only. Bounded 3–30:1. After Cobb & Waldstreicher (2005), the method used in BUFKIT. | Uses where crystals actually grow and how fast air rises through the DGZ | Ignores what happens below cloud: riming (the supercooled-liquid panel shows HRRR's riming layers, section 4.8), wind fragmentation, melting; the f(T) curve here is an approximation of the published one |
| Cobb-style + wind/near-freezing adjustment (experimental) | Cobb-style × wind factor, where wind factor = 1 − 0.005 × (tier wind mph − 15), between 0.75 and 1; then capped at 9:1 if the tier wet bulb is above −1 °C and 7:1 above 0 °C | Direction of both effects is documented: wind fragments and packs crystals (e.g. Alcott & Steenburgh 2010); near 0 °C snow is wet and dense | **Coefficients are not calibrated.** They were set by hand and checked against one storm only, so they are shown for comparison and not used |
| Kuchera | 12 + (271.16 − Tmax) if Tmax ≤ 271.16 K, else 12 + 2·(271.16 − Tmax); Tmax = warmest temperature from the tier to 500 hPa; 4–25:1 | Simple, column-aware; common on model snowfall maps | Ignores lift, saturation, crystal habit and wind |
| Fixed 10:1 | | Climatological baseline | Wrong for both wet/windy and cold dendritic events |
| Open-Meteo snowfall field | API's `snowfall` = water equivalent × ~7 | Shows what the raw API says | Fixed ratio |

Habit SLR f(T) (°C → SLR): 0 → 5, −2 → 8, −4 → 10, −6 → 12, −8 → 11, −10 → 12, −12 → 18, −14 → 26, −15 → 28, −16 → 26, −18 → 18, −20 → 14, −25 → 12, −30 → 10.

**One-storm check (Nov 18–19, 2026; not a calibration).** Hindcast at SQV with the archived HRRR/GFS run: liquid 3.20 in vs 3.3–3.8 in SWE measured. The resort's new-snow boards reported 42–46 in over 7 days (storm total 45 in), implying ~11–13:1. Kuchera gave 14.6:1, unadjusted Cobb-style 15.2:1, fixed 10:1 10:1. One storm cannot set coefficients; `TUNING_PLAN.md` describes the multi-season calibration that will.

### 4.4 Dendritic growth zone (DGZ)
Heights where T = −12 °C and −18 °C, the matching pressures (log-p interpolation), mean RH (water and ice) and vertical motion sampled at bottom/middle/top. "Ice-saturated and rising": RHice ≥ 100% and vertical motion ≥ 10 cm/s. Cards summarize precipitating hours in the next 24 h (or all hours if none).

### 4.5 Forecast numbers and NWS
The 24 h, 48 h and 7-day numbers are the selected model's values at the base and summit, nothing else. Ranges and shapes come from the ensemble members. There is no blending with NWS: the NWS gridded snowfall (Reno's cell at the base point, Sacramento's cell at the summit point, since the crest is the office boundary) is listed separately under the summary and in Sources.

Chart axes (accumulation, hourly rate, wind, 7-day fan, day-tile spread bars, distribution, elevation temperatures) are computed once per refresh across every model and elevation, so switching models or elevations never rescales them. The distribution axis ends at the larger of the highest model 7-day value and the 95th percentile of ensemble members across all models; members beyond it are counted at the right edge ("4 members > 40 in") rather than stretching the axis for a few outliers.

The table next to the distribution gives the selected model and the elevation-adjusted NWS forecast at each tier for 24 h, 48 h and the NWS horizon. The hourly snowfall panel is fixed at 0–3 in/hr; hours above that are capped and marked.

NBM's moisture and crest-wind card uses NBM's surface fields (base mixing ratio from its temperature and dew point, summit 10 m wind).

### 4.7 Observations at hour 0
At the first hour (and only when the reading is under 90 minutes old), the hero temperatures, the summit wind chip, the precipitation-type table and the first point of the temperature/humidity chart use the resort's weather stations (Palisades Base 6,200 ft, Mid-Mountain 8,000 ft, Siberia Crest 8,700 ft; Alpine 6,950 / 8,120 / 8,543 ft). The model value at the tier is shown beside the reading. Every later hour is forecast. No correction from the observed difference is carried into later hours: whether and how fast such a difference persists is a calibration question (TUNING_PLAN.md, section 9).

### 4.6 Powder index
0.55 × max(24 h snow, 0.6 × 48 h snow) at the summit, minus 1.2 if summit gusts > 60 mph (0.5 if > 45); clamped 1–10. Wind can only lower it.

### 4.6b Bluebird index
How clear, calm and dry the skiing day is, 0–10, from the selected model at mid-mountain. Each hour starts from cloud cover: 0% → 10, 20% → 9.5, 50% → 7.5, 75% → 4.5, 90% → 2.5, 100% → 2 (linear between). An hour with snow or rain (≥ 0.01 in liquid, or ≥ 0.05 in/h snow) scores 0. Otherwise small, continuous adjustments: chance of precipitation (−2 × chance/100), gusts over 15 mph (−0.1 per mph, at most −3), visibility under 6 mi (−0.5 per mile, at most −2.5), cold under 20 °F (−0.1 per °F, at most −2), warmth over 20 °F (+0.02 per °F, at most +0.5); clamped 0–10. A day's index is the 9 AM–3 PM mean. Both rings follow the selected hour: the powder index uses the 24 and 48 h from it, the bluebird index the day it falls on.

### 4.8 Supercooled liquid water and riming (HRRR, RRFS)
Supercooled liquid is cloud water or drizzle that stays liquid below 0 °C. Snow falling through it collects the droplets, which freeze on contact (riming). Per hour, at each summit's cell in each model (section 2.4); the method is the same for HRRR and RRFS:

- **Level heights:** hypsometric from HGT at 700 hPa with each layer's mean temperature, z₂ − z₁ = (R_d T̄ / g) ln(p₁/p₂). Moisture is left out (no humidity field is downloaded); that changes a 25 hPa layer's depth by under 0.3%. Check, Nov 24 12Z hour 6: surface pressure derived this way at the Palisades cell 763.2 hPa, HRRR's own 763.0 hPa.
- **Model surface:** the pressure at the cell's terrain height, hypsometric from the level just below or above it. Levels below it are model extrapolations and are left out (775 hPa at both cells most hours); the chart shades them.
- **Supercooled liquid** = cloud water (CLMR) + rain water (RWMR) at levels colder than 0 °C and above the surface, in g/kg. Liquid at 0 °C or warmer is shown in gray and not counted.
- **Column total** = Σ q Δp / g from the surface to 450 hPa, kg/m² (= mm of water). Each level stands for the layer between the midpoints to its neighbors; the lowest level above ground reaches down to the surface and the 450 hPa level counts half a layer.
- **Riming layer:** supercooled liquid ≥ 0.01 g/kg with snow + graupel ≥ 0.01 g/kg in the same layer. The panel counts riming hours and the supercooled liquid inside riming layers (kg/m²). In HRRR's microphysics, snow that collects cloud water fast enough becomes graupel, so graupel colder than 0 °C marks heavy riming; the hours with graupel are counted separately.
- **Summit:** temperature and supercooled liquid interpolated in height to the summit's elevation (9,050 ft Palisades, 8,637 ft Alpine), which is above the cells' smoothed terrain.
- **Snow density:** the frozen droplets add mass with little added volume, so rimed snow is denser and its snow/liquid ratio lower than the crystal habit alone gives; Power et al. (1964) related new-snow density to crystal form and riming. None of the SLR methods in section 4.3 includes riming, so in hours with riming layers the habit-based ratios can be expected to run high. No adjustment is applied; one would need the multi-season calibration in TUNING_PLAN.md.
- **Limits:** the cloud water is a model field, not an observation. It depends on the microphysics' ice nucleation and on how well a 3 km grid resolves the orographic updraft, and it has not been compared with observations here. Pressure levels are 25 hPa (about 250–300 m) apart, so thinner layers can be missed. The thresholds (0.01 g/kg) separate "present" from trace amounts and are not calibrated. HRRR and RRFS share their microphysics, so agreement between them is not independent confirmation; their differences come from the dynamics (WRF vs. FV3), data assimilation, starting clouds and terrain.

References: Dowell, D. C., and coauthors, 2022: The High-Resolution Rapid Refresh (HRRR): An hourly updating convection-allowing forecast model. Part I: Motivation and system description. *Wea. Forecasting*, 37, 1371–1395, doi:10.1175/WAF-D-21-0151.1. · Thompson, G., and T. Eidhammer, 2014: A study of aerosol impacts on clouds and precipitation development in a large winter cyclone. *J. Atmos. Sci.*, 71, 3636–3658, doi:10.1175/JAS-D-13-0305.1. · Power, B. A., P. W. Summers, and J. d'Avignon, 1964: Snow crystal forms and riming effects as related to snowfall density and general storm conditions. *J. Atmos. Sci.*, 21, 300–305.

## 5. Verification (`verification.py`)

Each run saves the 48 h hourly forecast at each resort's sensor site (SQV, WC3) to `data/archive/` (one snapshot per 3 h, 21-day retention). When a window has passed, the forecast liquid and snow (used method, Kuchera, 10:1) are compared with the sensor's SWE and depth change over the same window (CDEC hours are PST; endpoint values are the median of readings within 2 h). Results accumulate in `data/verification_history.json`.

Each entry also carries the resort's reported new snow from the first resort report fetched within 5 days after the window ends (mid-mountain 7-day total and storm total). Those are rolling totals and can include snow outside the window; they are the best snowfall reference available (cleared boards), while the pillow SWE is the liquid reference.

Caveats: snow-pillow SWE does not capture rain that drains through the pack; sensor depth change is settled depth and understates new snowfall (typically 20–40% over 48 h), more so at wind-exposed sites.

The Nov 18 forecast was seeded from the previous pipeline: SQV forecast liquid 4.54 in vs 3.30 in measured (+38%); WC3 4.05 in vs 3.90 in (+4%).

## 6. Text on the page
All descriptive text is generated from the data by fixed rules, not written per forecast:

- Precipitation intensity: snow by snowfall rate (light < 0.5 in/hr, moderate 0.5–1, heavy ≥ 1); rain and mix by liquid rate (light < 0.10 in/hr, moderate 0.10–0.30, heavy > 0.30, AMS glossary).
- No precipitation: < 0.005 in/hr liquid; sky category from cloud cover (clear < 6%, mostly clear < 31%, partly cloudy < 56%, mostly cloudy < 94%, overcast ≥ 94%).
- High wind flag: sustained ≥ 40 mph or gust ≥ 58 mph (NWS High Wind Warning thresholds).
- Base rain risk: LOW if base > snow level + 500 ft, MODERATE if base within 500 ft above, HIGH if below.
- Lift status is the resort's (open / scheduled / closed / hold). Lifts on the configured wind-exposed list also show the peak daytime (8 AM–4 PM) summit gust forecast for the next 24 h, categorized < 45 / 45–64 / ≥ 65 mph.

## 7. Skew-T and crystal-habit diagrams
- Skew-T log-P: 45° skew, 1050–200 hPa. Dry adiabats θ = 240–440 K; pseudo-adiabats integrated from 1000 hPa. Sources: model sounding at the scrubber hour (HRRR/GFS column when NBM is selected), or the latest Reno radiosonde. The 0 °C isotherm is a thin white line. Tier elevations are drawn at their interpolated pressure.
- Crystal habit: temperature 0 to −30 °C vs. supersaturation over ice, regions after Nakaya (1954) and Libbrecht (2005), water-saturation curve = es,water/es,ice − 1. Model levels above the base between 0 and −30 °C that are ice-supersaturated are plotted.
- Supercooled liquid (Atmospheric profile section): an HRRR | RRFS switch above the stats picks the model (remembered in the browser); that model's hours across (HRRR to 48 h, RRFS to 84 h; day names shorten and hour labels thin out when the run is long for the width), log-pressure 775–450 hPa up (each level labeled with its median height). Supercooled liquid in six bins (0.01, 0.025, 0.05, 0.1, 0.25, ≥ 0.5 g/kg) on one orange ramp (OKLCH lightness 0.50–0.90, checked as an ordinal ramp against the card: monotone lightness, steps ≥ 0.06 apart, darkest step 2.9:1); liquid at 0 °C or warmer gray; riming layers hatched; DGZ band (−12 to −18 °C) with its edges; 0 °C solid and −10/−20 °C dashed isotherms (marching squares on the level grid, above the model terrain only); summit height dashed; model terrain shaded. Column total below on the same time axis, with the part inside riming layers hatched. A key above the chart draws the ramp as a stepped scale labeled at its bin edges (the open-ended top step pointed) and gives the criteria for hatched (riming layer, with the thresholds from the data), gray and unfilled cells, plus every line style, using the chart's own fills and hatch. Hover lists every field at the hour and level; a click sets the page's hour; "Hourly values" lists every hour with supercooled liquid.

### 4.9 Forecast length and the Mid-range view
Each refresh fetches every model's whole run: GFS/HRRR 384 h (16 days), ECMWF HRES and AIFS 360 h, NBM 264 h (all 11 days; hourly to 48 h, then 6-hourly), GEM 240 h, ICON 180 h, UKMO 168 h, RRFS 84 h; the ensembles likewise (ICON-EPS ends at 180 h, ECMWF ENS at 360 h, GEFS runs to 384 h). The page shows 7 days unless the Mid-range forecast switch (under the model list) is on; then the time charts, the outlook chart and the day tiles run to the end of the selected model's run, and its snow axes fit that model. "7-day" and "extended" totals always stop at 168 h. An ensemble member counts wherever it has data: past 180 h the ranges come from GEFS and ECMWF ENS (82 members), past 360 h from GEFS alone (31).

The snowfall distribution and its table use 24 h, 72 h and extended (7 days) windows; a run shorter than 7 days has no extended value.

### 4.10 Skew-T floor
The Skew-T is drawn from 200 hPa down to Lake Tahoe's surface (6,225 ft; at Palisades the base, 6,200 ft, is 25 ft lower and is the floor). Model levels below the model's own terrain are extrapolations; they are drawn (shaded) down to the floor and no further, and no wind barbs are drawn below it. Dry adiabats are labeled with their potential temperature in °C where they leave the plot; moist adiabats with their temperature at the floor.

## 8. API
- `GET /api/snow` full dataset · `GET /api/status` refresh state · `POST /api/refresh` start a refresh · `GET /api/roads` · `GET /api/resorts`
- `GET /api/runs?resort=&model=` the model's archived runs, newest first, with summit 48 h and extended totals · `GET /api/run?resort=&model=&run=YYYYMMDDHH` one archived run's full output. Each refresh archives every model and blend (and the elevation-adjusted versions, `model=<id>.corrected`) in `data/models/<resort>/runs/<model>/` as gzip JSON (~75 KB each), keyed by the model's newest run initialization; a blend is keyed by its newest member's run. The list keeps the newest run, then runs from the last 48 h, at most 6; a model that runs hourly (HRRR/GFS, and the blends that include it) keeps its two newest runs and then only 00/06/12/18Z ones. The page's run picker (right side; a Runs button above the model bar on narrow screens; ↑/↓ keys) loads them.
- **Runs a refresh missed.** A live run is caught when a refresh happens while it is the newest. After each refresh, up to two 00/06/12/18Z inits from the last 36 h that the history lacks are fetched: Open-Meteo's [Single Runs API](https://open-meteo.com/en/docs/single-runs-api) for its seven models (one request per model checks the run is whole first: at least 95% of its usual length, e.g. ECMWF 360 h at 00/12Z and 144 h at 06/18Z), and NOMADS for NBM (kept about 36 h). Each past init costs about one refresh's Open-Meteo calls. A past run's hours start 8 h after its init (when that cycle's last model, UKMO, is out), so its 48 h and extended totals cover about the window a refresh would have shown; its blends are built from that init's member runs. It has no ensemble range (the ensemble API keeps only its latest runs) and is marked `"source": "past"` in the index (dashed in the picker). HRRR's hourly runs between 00/06/12/18Z aren't in the Single Runs archive. A run a refresh caught is never replaced. `data/models/backfill_state.json` records what each init lacked; an init is retried after 3 h. `python3 update_snow_data.py --backfill-only --backfill-max 6` fills them all at once.

## 9. Other places (`add_site.py`)
A site is one config directory: `config/` for Tahoe, `sites/<id>/config/` for one made by `add_site.py`, with its data in `sites/<id>/data/`. `update_snow_data.py --site <id>` and `server.py --site <id>` use it; the Tahoe files are never touched.
- **Setup** (`collectors/site_setup.py`, once): the ski area and its lifts from OpenSkiMap's search API (OpenStreetMap ski data; Overpass lifts and then terrain as fallbacks). Base = lowest lift bottom, summit = highest lift top, mid = the terrain point at the middle height on the straight base-summit line (Open-Meteo 90 m DEM). A city is one point used for all three tiers. NWS office, time zone and the nearest airport with a ceilometer (ASOS/AWOS within 60 km) from api.weather.gov; the nearest NRCS SNOTEL pillow within 40 km (distance plus 3 km per 1,000 ft from the mid height); the nearest radiosonde in the IEM RAOB list; the NBM area = the points' box plus 0.07°.
- **Settings that follow the site** (`collectors/site_context.py`; Tahoe's values are the defaults, so Tahoe is unchanged): calendar days in local standard time (`utc_offset_h`; Tahoe −8, Utah −7); the downscaling's flat-earth origin (`center`); the NBM fetch box; the cross-range regression term and the upslope labels (`crest_normal_deg`, `upslope_deg`, `oblique_deg`; Tahoe 70°, 200–290°, 160–320°; unset elsewhere, so the regression uses height only and no upslope label is shown); the lake rule (Tahoe only: Open-Meteo cells under 3,000 ft are Lake Tahoe at 6,225 ft); the Skew-T floor (Tahoe: the lake; elsewhere the base); the radiosonde and cloud-base station; whether roads, the resort report and supercooled liquid apply.
- **Sensor:** a SNOTEL station triplet (e.g. `766:UT:SNTL`) is read from the AWDB REST API (hourly WTEQ, SNWD, TOBS) and turned into the same records as CDEC's sensors 3, 18 and 4, so the sensor panel and verification work unchanged. A resort with no sensor shows none (it never falls back to SQV).
- **Not carried over:** Caltrans chain controls, the MtnPowder resort report and lift status (Palisades and Alpine only), the Skill blend and the precipitation calibration factors (fitted at SQV and WC3; a new site's elevation-adjusted precipitation is the height shift only), and the hindcast/research scripts (Tahoe pillows). Supercooled liquid is on only for summits above 8,000 ft, because its pressure levels start at 775 hPa.
