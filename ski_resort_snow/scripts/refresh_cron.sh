#!/bin/bash
# Hourly data refresh for the dashboard, so the server has fresh data when it starts.
# Writes data/live_snow_data.json and data/models/ (what the page reads); skips the round if the
# server or another run is already refreshing (data/.refresh.lock). A laptop that was asleep
# catches up at the next run. Crontab entry (crontab -e):
#   5 * * * * /bin/bash /Users/bhimes/himesblakeblake/projects/camping/ski_resort_snow/scripts/refresh_cron.sh
# To take fewer supercooled-liquid runs (each HRRR run ~0.55 GB, RRFS ~1.2 GB), set e.g.
#   export SNOW_SLW_CYCLES="0,12"
export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"
cd "$(dirname "$0")/.." || exit 1
# optional first argument: a site made by add_site.py (sites/<id>/), e.g.  refresh_cron.sh snowbird
SITE="$1"
if [ -n "$SITE" ]; then DATA="sites/$SITE/data"; ARGS="--site $SITE"; else DATA=data; ARGS=""; fi
LOG="$DATA/refresh_cron.log"
mkdir -p "$DATA"
{
  echo "=== $(date '+%Y-%m-%d %H:%M:%S %Z') refresh${SITE:+ ($SITE)}"
  python3 -u update_snow_data.py --no-embed $ARGS 2>&1 | grep -v "^$" | tail -n 25
  echo "=== $(date '+%H:%M:%S') done"
} >> "$LOG"
# keep the log short
tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
