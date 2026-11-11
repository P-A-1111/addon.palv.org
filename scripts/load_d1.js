const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');

const dbPath = 'db/addon.db';
if (!fs.existsSync('db')) fs.mkdirSync('db', { recursive: true });
if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA busy_timeout = 5000;');

const sql = fs.readFileSync('d1_backup.sql', 'utf8');
db.exec(sql);

// Purge activities older than 30 days to keep db compact and fast
const thirtyDaysAgo = Math.floor(Date.now() / 1000) - (86400 * 30);
try {
  const res = db.prepare('DELETE FROM user_activity WHERE timestamp < ?').run(thirtyDaysAgo);
  console.log(`Cleaned old activity records: ${res.changes} rows purged`);
} catch (e) {
  console.warn('No user_activity table or purge error:', e.message);
}

db.exec('VACUUM;');

console.log('--- db/addon.db Summary ---');
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
for (const t of tables) {
  if (t.name.startsWith('sqlite_') || t.name.startsWith('_cf_')) continue;
  const count = db.prepare(`SELECT count(*) as count FROM "${t.name}"`).get();
  console.log(`  Table "${t.name}": ${count.count} rows`);
}

