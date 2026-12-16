#!/bin/bash
# Weekly addon database backup + compaction.
# Restored from the pre-cleanup script, parametrized: no hardcoded paths,
# no process manager assumptions. Retention pruning already runs in-process
# (cleanupOldData); this only backs up and compacts. Run it while the
# service is stopped, or accept that VACUUM INTO reads a consistent snapshot.
# Usage: DB_PATH=/path/to/addon.db bash scripts/weekly_db_cleanup.sh
set -euo pipefail

DB="${DB_PATH:?DB_PATH must point at the addon database}"
BAK="${DB}.bak.weekly"
COMPACT="${DB}.compact"
LOG="${LOG_FILE:-/dev/stdout}"

echo "[$(date -Is)] weekly db cleanup start" >> "$LOG"
sqlite3 "$DB" ".backup '$BAK'"
sqlite3 "$DB" "PRAGMA wal_checkpoint(TRUNCATE);" || true
rm -f "$COMPACT"
sqlite3 "$DB" "VACUUM INTO '$COMPACT';"
if sqlite3 "$COMPACT" "PRAGMA integrity_check;" | grep -q '^ok$'; then
  echo "[$(date -Is)] compact ok: $(stat -c %s "$COMPACT") bytes (swap in while the service is stopped)" >> "$LOG"
else
  echo "[$(date -Is)] integrity_check failed, original preserved" >> "$LOG"
  rm -f "$COMPACT"
  exit 1
fi
echo "[$(date -Is)] weekly db cleanup done" >> "$LOG"
