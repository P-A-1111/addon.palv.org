#!/bin/bash
# Limpeza semanal do banco do addon.palv.org.
# Retenção: busca/ping 24h, streams 7d. Nunca apaga users/bans/tokens.
set -e
DB=/home/addon.palv.org/data/addon.db
BAK=/home/addon.palv.org/data/addon.db.bak.weekly
COMPACT=/home/addon.palv.org/data/addon.compact.db
LOG=/home/addon.palv.org/logs/db_cleanup.log
PM2=/usr/bin/pm2

echo "[$(date -Is)] inicio" >> "$LOG"
cd /home/addon.palv.org/repo
DB_PATH="$DB" node scripts/sync_changelog.js >> "$LOG" 2>&1 || true
sqlite3 "$DB" ".backup '$BAK'"

for spec in "search ping|86400" "stream|604800"; do
  actions="${spec%%|*}"; secs="${spec##*|}"
  where=""
  for a in $actions; do
    [ -n "$where" ] && where="$where OR "
    where="${where}action='$a'"
  done
  for i in $(seq 1 200); do
    n=$(sqlite3 "$DB" "DELETE FROM user_activity WHERE id IN (SELECT id FROM user_activity WHERE ($where) AND timestamp < unixepoch()-$secs ORDER BY id LIMIT 5000); SELECT changes();")
    [ "${n:-0}" -eq 0 ] && break
  done
done

sqlite3 "$DB" "DELETE FROM trending_tracks WHERE expires_at < unixepoch();" || true
sqlite3 "$DB" "PRAGMA wal_checkpoint(TRUNCATE);" || true

$PM2 stop addon-palv >/dev/null 2>&1 || true
sqlite3 "$DB" "VACUUM INTO '$COMPACT';"
if sqlite3 "$COMPACT" "PRAGMA integrity_check;" | grep -q '^ok$'; then
  mv "$DB" "$DB.preweekly"
  mv "$COMPACT" "$DB"
  rm -f "$DB-wal" "$DB-shm"
  chown ubuntu:ubuntu "$DB"
  echo "[$(date -Is)] compact ok: $(stat -c %s "$DB") bytes" >> "$LOG"
else
  echo "[$(date -Is)] FALHA no integrity_check - original preservado" >> "$LOG"
  rm -f "$COMPACT"
fi
$PM2 start addon-palv >/dev/null 2>&1 || true
echo "[$(date -Is)] fim: $(sqlite3 "$DB" 'SELECT COUNT(*) FROM user_activity;') linhas" >> "$LOG"
