#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const defaultDb = fs.existsSync('/home/addon.palv.org/data/addon.db')
  ? '/home/addon.palv.org/data/addon.db'
  : (fs.existsSync(path.join(__dirname, '..', 'data', 'addon.db'))
      ? path.join(__dirname, '..', 'data', 'addon.db')
      : path.join(__dirname, '..', 'db', 'addon.db'));

const dbPath = process.argv[2] || process.env.DB_PATH || defaultDb;

if (!fs.existsSync(dbPath)) {
  console.error(`Database file not found: ${dbPath}`);
  process.exit(1);
}

const beforeSize = fs.statSync(dbPath).size;
console.log(`[DB Optimizer] Starting optimization on: ${dbPath}`);
console.log(`[DB Optimizer] Initial size: ${(beforeSize / (1024 * 1024)).toFixed(2)} MB`);

const db = new DatabaseSync(dbPath);

// 1. Pragmas
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA cache_size = -20000;');
db.exec('PRAGMA mmap_size = 268435456;');
db.exec('PRAGMA temp_store = MEMORY;');

// 2. Integrity Check
const integrity = db.prepare('PRAGMA integrity_check;').all();
const integrityStatus = integrity.map(r => Object.values(r)[0]).join(', ');
console.log(`[DB Optimizer] Integrity check: ${integrityStatus}`);
if (integrityStatus !== 'ok') {
  console.error('[DB Optimizer] Integrity check failed! Aborting maintenance.');
  process.exit(1);
}

// 3. Stale data cleanup
const now = Math.floor(Date.now() / 1000);

// Cleanup expired trending tracks
const expiredTrending = db.prepare('DELETE FROM trending_tracks WHERE expires_at < ?;').run(now);
console.log(`[DB Optimizer] Purged expired trending tracks: ${expiredTrending.changes}`);

// Retention: keep last 90 days of activity logs (or keep all if under 100k)
const daysRetention = 90;
const cutoffTimestamp = now - (daysRetention * 86400);
const totalActivity = db.prepare('SELECT count(*) as count FROM user_activity;').get().count;
console.log(`[DB Optimizer] Current user_activity count: ${totalActivity}`);

let purgedLogs = 0;
if (totalActivity > 50000) {
  const res = db.prepare('DELETE FROM user_activity WHERE timestamp < ?;').run(cutoffTimestamp);
  purgedLogs = res.changes;
  console.log(`[DB Optimizer] Purged activity logs older than ${daysRetention} days: ${purgedLogs}`);
}

// 4. Vacuum and optimize
console.log('[DB Optimizer] Running WAL checkpoint & VACUUM...');
db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
db.exec('VACUUM;');
db.exec('PRAGMA optimize;');

db.close();

const afterSize = fs.statSync(dbPath).size;
const saved = beforeSize - afterSize;
console.log(`[DB Optimizer] Completed successfully.`);
console.log(`[DB Optimizer] Final size: ${(afterSize / (1024 * 1024)).toFixed(2)} MB (saved ${(saved / 1024).toFixed(1)} KB)`);
