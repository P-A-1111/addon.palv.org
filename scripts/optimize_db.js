#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// The database lives outside the repo: pass its path as an argument or
// set DB_PATH. The local default is the gitignored development folder.
//
// The path is validated before it reaches DatabaseSync (Sonar S8706/S8707):
// no SQLite URI / connection-string parameters, a sqlite file extension,
// and the resolved real path must stay inside the repo folder or the
// directory DB_PATH points at. Arbitrary CLI paths are refused.
function resolveDbPath(raw) {
  if (typeof raw !== 'string' || raw.includes('?') || /^file:/i.test(raw)) return null;
  const resolved = path.resolve(raw);
  if (!/\.(db|sqlite3?)$/i.test(resolved)) return null;
  const roots = [path.resolve(__dirname, '..')];
  if (process.env.DB_PATH) roots.push(path.dirname(path.resolve(process.env.DB_PATH)));
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
  const real = fs.realpathSync(resolved);
  const inside = roots.some((root) => real === root || real.startsWith(root + path.sep));
  return inside ? real : null;
}

const dbPath = resolveDbPath(
  process.argv[2] || process.env.DB_PATH || path.join(__dirname, '..', 'db', 'addon.db')
);
if (!dbPath) {
  console.error('Refusing to open database: path must be an existing .db/.sqlite file inside the repo folder or the DB_PATH directory, without URI parameters.');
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
