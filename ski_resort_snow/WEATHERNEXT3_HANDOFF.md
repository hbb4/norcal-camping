# WeatherNext 3 as a dashboard source: handoff

Status (2026-11-30): **tabled.** Investigated only; no code, no BigQuery jobs, no data pulled for
this project. This note is what a later session needs to pick it up.

## Summary

WeatherNext 3 (WN3, Google DeepMind / Google Research) is a 64-member AI ensemble with
15-day runs at 00/06/12/18Z and 48-hour runs every other hour. For this dashboard it supplies
one useful thing: **hourly liquid precipitation to 15 days** (`total_precipitation_1hr`,
0.1° grid, ensemble mean and p10/p25/p50/p75/p90). Nearly everything else the dashboard uses
is absent from the affordable products. The proposed use is a precipitation member of the
Extended / long-lead blends and its own model chip, with snow from another model's
snow fraction and SLR.

Cost is driven by the number of runs queried, not the number of variables. The four 15-day
runs a day need about 24 GiB a month of BigQuery processing at most, inside the free 1 TiB.

## What WN3 has, against what the dashboard needs

| Dashboard need | WN3 |
|---|---|
| Hourly precipitation | `total_precipitation_1hr` (native), `imerg_tp_1hr` (IMERG-calibrated), `experimental_tp_1hr` (satellite-radar, PARDIG). 0.1°, metres per hour, six statistics each |
| Snowfall, precipitation type, SLR, freezing level | Not output |
| Tier temperatures, Skew-T, ridge wind | Pressure levels (13 levels, 0.25°, 6-hourly inits) exist only in the full 64-member GCS store: Requester Pays, whole-globe chunks, about 1.7 GB uncompressed per variable per lead. Impractical |
| Visibility, gusts, cloud base, SLW | Not output |
| Cloud cover, 2 m temperature and dew point, 10 m and 100 m wind | 0.1° statistics; no cell heights, so they can't be matched to tiers. `station_head_temperature_2m` / `station_head_dewpoint_temperature_2m` are on a separate 0.05° table |
| Extended ranges (24 h / 72 h / Extended) | Not from the statistics: summed hourly percentiles are not percentiles of a period total. Only the mean sums correctly |

Horizons: 360 h from 00/06/12/18Z, 48 h from the other hourly inits (2026 onward). Hourly
output for all statistics products.

Publication delay (Google's dissemination targets): BigQuery and Earth Engine about
init + 8 h 10 min for 15-day runs, init + 7 h 25 min for 48-hour runs. WN3 would always be the
oldest run in a blend, which favors days 3–15.

## Proposed design (not built)

1. **Reader** `collectors/weathernext3_client.py`: one BigQuery query per 15-day run against
   the 0.1° table, filtered on `init_time` (literal) and the `geography` of the cells around
   both resorts (their 3×3 neighborhoods overlap). Columns: `forecast.time`,
   `forecast.hours`, `total_precipitation_1hr_mean` (plus p10/p50/p90 if an hourly band is
   wanted). Convert metres to inches. Wait for an 8-hour minimum init age; a run listed in
   GCS is not proof it is in BigQuery.
2. **Snow**: WN3 liquid × each tier's hourly snow factor (snow fraction × SLR) from ECMWF HRES,
   the way ensemble tails past a short model's end already borrow `TAIL_REF_MODEL`
   (`open_meteo_client.py`, `_ensemble_summary`, `_snow_factor`). Label it as such.
3. **Elevation shift**: `collectors/precip_shift.py` needs a height per cell; WN3 has no
   orography field. Either estimate each 0.1° cell's height from a DEM (mean over a sub-grid
   of points), or skip the shift and use only the fitted residual multiplier. Decide from the
   hindcast.
4. **Blends**: Extended and long-lead blends first (`config/sources.json`); hold out of the
   Short-range blend. A model chip with the 15-day view under the Mid-range toggle.
5. **Credits**: data one hour old or more is CC BY 4.0; real-time / future data is under
   Google's experimental real-time terms (internal use allowed, revocable). Add a WN3 credit.

## Hindcast first

Score WN3 before adding it, with `neighborhood_hindcast.py` at the SQV and WC3 pillows:

- BigQuery holds 2026 onward only. Usable: Jan 1–Apr 30 2026 and Nov 2026 onward.
  2024–25 is only in GCS whole-globe chunks (about 78 MB per chunk for temperature), so the
  existing three-season comparison isn't available; the multiplier fit will be rough.
- Daily batching (one query per UTC day for that day's four 15-day runs) is far cheaper than
  one query per run. Expect about 0.5 GiB per day at most, about 75 GiB for 150 days.
- Score `imerg_tp_1hr_mean` and `experimental_tp_1hr_mean` alongside the native field; they
  add little cost. Satellite and radar precipitation are often weak over the Sierra.
- Promote only if WN3 competes with ECMWF and ICON at days 3–10 after correction.

## Cost

BigQuery on-demand: first 1 TiB a month free per billing account, then $6.25/TiB.

| Scenario | Processing per month | Cost |
|---|---|---|
| Four 15-day runs a day, precipitation statistics | ≤ 24 GiB | $0 within the free tier; about $0.15 beyond it |
| All 24 runs a day | ≤ 145 GiB | about $0.90 beyond the free tier |
| One-time hindcast, Jan–Apr 2026 + Nov 2026 | ≤ 75 GiB total | $0 within the free tier |

These come from serving_quant's measured bills (`../../serving_quant/docs/ai_weather_model_integration_runbook.md`,
"Real BigQuery pilot results"): all six precipitation statistics for 9 cells at 5 cities,
one 15-day run, billed 202 MiB; a single temperature column on the 0.05° table billed
224 MiB. Tahoe is one location, so its reads should cost no more. Extra statistic columns
add tens of MiB; another table (0.05°) is another query.

Constraints:

- The free 1 TiB is **account-wide and shared with serving_quant**, whose collectors run
  with strict $0 overrun limits. Any reader here must go through serving_quant's guard
  (`src/utils/weathernext3_budget.py`: audits completed jobs, reserves running caps, keeps a
  10 GiB margin) and set `maximumBytesBilled` on every job.
- BigQuery's dry-run bound for a one-day precipitation read is about 123 GiB even though
  about 0.2 GiB is billed (clustering prunes after the estimate). The cap has to cover the
  bound, so a failed prune could bill up to about $0.75 per query beyond the free tier.
- No billable query without the user's approval. Long pulls: give the user the command.

## Access routes

- **BigQuery** (recommended): Analytics Hub listing linked into serving_quant's project
  (`serving-quant-us.weathernext3_provider`). Tables `weathernext_3_0_0_0p1deg` (surface)
  and `weathernext_3_0_0_0p05deg` (station head); partitioned by `init_time`, clustered by
  `geography`. This Mac has gcloud, application default credentials and serving_quant's
  `.venv-ai-weather` (this project's Python has no `google-cloud-bigquery`).
- **Earth Engine**: `projects/gcp-public-data-weathernext/assets/weathernext_3_0_0_0p1deg`,
  one image per lead per init, 114 bands. Free for an individual's noncommercial use on a
  project registered as noncommercial (not serving_quant's). Still needs the WeatherNext
  allowlist. Noncommercial usage limits were not documented on the pages read.
- **GCS statistics Zarr** (`gs://weathernext3_statistics_spatial/...`): not Requester Pays,
  so downloads are free, but each lead is a whole-globe chunk: gigabytes per run for a few
  numbers.
- **GCS full ensemble** (`gs://weathernext3_spatial/...`): Requester Pays, whole-globe
  chunks. Not viable.

## Sources

- Google: [models and variables](https://developers.google.com/weathernext/guides/models),
  [GCS layout](https://developers.google.com/weathernext/guides/gcs),
  [access](https://developers.google.com/weathernext/guides/access-forecast),
  BigQuery and Earth Engine guides under the same path, dissemination schedule.
- serving_quant: `docs/ai_weather_model_integration_runbook.md`,
  `docs/weathernext3_rain_collection_20261105.md`, `docs/weathernext3_rain_archive.md`,
  `docs/snow_event_forecasts.md` (notes the missing snow fields),
  `src/utils/weathernext3_bigquery.py`, `src/utils/weathernext3_budget.py`,
  `ops/weathernext3/rain_setup_20261105.json` (full 0.1° field list).
