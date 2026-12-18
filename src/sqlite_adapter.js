const { DatabaseSync } = require('node:sqlite');

function createSqliteDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA cache_size = -8000;');
  db.exec('PRAGMA mmap_size = 67108864;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA wal_autocheckpoint = 500;');
  db.exec('PRAGMA journal_size_limit = 8388608;');

  const stmtCache = new Map();
  function prepareCached(sql) {
    let stmt = stmtCache.get(sql);
    if (!stmt) {
      if (stmtCache.size >= 200) stmtCache.clear();
      stmt = db.prepare(sql);
      stmtCache.set(sql, stmt);
    }
    return stmt;
  }

  class PreparedStatement {
    constructor(sql, params = []) {
      this.sql = sql;
      this.params = params;
    }
    bind(...args) {
      return new PreparedStatement(this.sql, args);
    }
    async first(col) {
      try {
        const stmt = prepareCached(this.sql);
        const row = stmt.get(...this.params);
        if (!row) return null;
        if (col && typeof col === 'string') return row[col] ?? null;
        return row;
      } catch (err) {
        console.error('DB first error on SQL:', this.sql, err.message);
        return null;
      }
    }
    async all() {
      try {
        const stmt = prepareCached(this.sql);
        const rows = stmt.all(...this.params);
        return { results: rows || [], success: true };
      } catch (err) {
        console.error('DB all error on SQL:', this.sql, err.message);
        return { results: [], success: false };
      }
    }
    async run() {
      try {
        const stmt = prepareCached(this.sql);
        const res = stmt.run(...this.params);
        return { success: true, meta: { changes: res.changes, last_row_id: res.lastInsertRowid } };
      } catch (err) {
        console.error('DB run error on SQL:', this.sql, err.message);
        return { success: false, meta: { changes: 0 } };
      }
    }
  }

  return {
    prepare(sql) {
      // Normalize ?1, ?2 to ? for sqlite if needed, or leave as is
      return new PreparedStatement(sql);
    },
    // Synchronous on purpose: DatabaseSync.exec is sync, and an async
    // wrapper turned the boot-time schema apply in server.js into a
    // fire-and-forget promise (unhandled rejection + race, Sonar S9383).
    // Callers that await the result keep working.
    exec(sql) {
      return db.exec(sql);
    }
  };
}

function createKvAdapter(d1) {
  return {
    async get(key) {
      const row = await d1.prepare('SELECT value FROM system_settings WHERE key = ?').bind(key).first();
      return row ? row.value : null;
    },
    async put(key, value) {
      await d1.prepare(`
        INSERT INTO system_settings (key, value, updated_at)
        VALUES (?, ?, unixepoch())
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()
      `).bind(key, String(value)).run();
    },
    async delete(key) {
      await d1.prepare('DELETE FROM system_settings WHERE key = ?').bind(key).run();
    }
  };
}

module.exports = { createSqliteDb, createKvAdapter };
