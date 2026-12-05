#!/bin/sh
# Armadollar TEC data refresh — NAS cron wrapper.
# Cron (once daily; TEC publishes ~05:35 CT):
#   45 6 * * * /share/CACHEDEV1_DATA/armadollar-refresh/run_refresh.sh
set -u

BASE_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
LOG_DIR="$BASE_DIR/logs"
LOG_FILE="$LOG_DIR/refresh.log"

# Run Entware python from its real dir through its own loader, not /opt.
# QNAP disables Entware around 07:50 daily and the /opt symlink vanishes
# until the LegeClipper watchdog restores it; a run spanning that gap must
# not depend on /opt.
ENTWARE=/share/CACHEDEV1_DATA/.qpkg/Entware
export PYTHONHOME="$ENTWARE"
PY="$ENTWARE/lib/ld-linux-x86-64.so.2 --library-path $ENTWARE/lib $ENTWARE/bin/python3.11"

export TEC_BIN_DIR="$BASE_DIR/bin"
export TEC_BASE_DIR="$BASE_DIR"
# NAS has 8 GB (Dec 2026). LegeClipper needs ~1.5 GB plus OS cache headroom.
# Raise to 4-6GB only if 16 GB is detected.
export TEC_DUCKDB_MEMORY="${TEC_DUCKDB_MEMORY:-3GB}"
export TEC_DUCKDB_THREADS="${TEC_DUCKDB_THREADS:-2}"
export PATH="$BASE_DIR/bin:/sbin:/bin:/usr/sbin:/usr/bin"

mkdir -p "$LOG_DIR"

# Simple size-based log rotation (keep one previous generation)
if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE")" -gt 5242880 ]; then
  mv "$LOG_FILE" "$LOG_FILE.1"
fi

{
  echo "===== refresh started $(date "+%Y-%m-%d %H:%M:%S %Z") ====="
  # shellcheck disable=SC2086
  $PY "$BASE_DIR/tec_refresh.py" "$@"
  rc=$?
  echo "===== refresh exited rc=$rc $(date "+%Y-%m-%d %H:%M:%S %Z") ====="
  exit $rc
} >> "$LOG_FILE" 2>&1
