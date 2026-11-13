#!/usr/bin/env node
/**
 * Changelog Sync Script
 * Parses git log for conventional commits and populates the changelog table.
 * Run manually or via CI/CD after deploy.
 */

const { execSync } = require('child_process');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'db', 'addon.db');

// Conventional commit types we care about
const VALID_TYPES = ['feat', 'fix', 'chore', 'security', 'perf', 'docs', 'refactor', 'test', 'build', 'ci'];

// Parse conventional commit message
function parseCommit(line) {
  // Format: <hash> <type>(<scope>): <subject>
  const match = line.match(/^([a-f0-9]{7,})\s+(\w+)(?:\([^)]+\))?:\s+(.+)$/);
  if (!match) return null;
  
  const [, hash, type, subject] = match;
  if (!VALID_TYPES.includes(type)) return null;
  
  return { hash, type, subject };
}

// Get commit date
function getCommitDate(hash) {
  try {
    const date = execSync(`git show -s --format=%ct ${hash}`, { encoding: 'utf8' }).trim();
    return parseInt(date, 10);
  } catch {
    return Math.floor(Date.now() / 1000);
  }
}

// Get commit body
function getCommitBody(hash) {
  try {
    const body = execSync(`git show -s --format=%b ${hash}`, { encoding: 'utf8' }).trim();
    if (body) return body;
  } catch {}
  // Fallback: summarize changed files/lines so cards are not title-only
  try {
    const numstat = execSync(`git show --numstat --format= ${hash}`, { encoding: 'utf8' }).trim();
    const lines = numstat.split('\n').filter(Boolean);
    if (!lines.length) return null;
    let adds = 0, dels = 0;
    for (const line of lines) {
      const [a, d] = line.split('\t');
      if (a !== '-') adds += parseInt(a, 10) || 0;
      if (d !== '-') dels += parseInt(d, 10) || 0;
    }
    return `${lines.length} file${lines.length > 1 ? 's' : ''} changed, +${adds} / -${dels} lines`;
  } catch {
    return null;
  }
}

async function syncChangelog() {
  console.log('🔄 Syncing changelog from git history...');
  
  const db = new sqlite3.Database(DB_PATH);
  
  // Ensure table exists
  await new Promise((resolve, reject) => {
    db.run(`
      CREATE TABLE IF NOT EXISTS changelog (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT,
        commit_hash TEXT,
        committed_at INTEGER NOT NULL
      )
    `, (err) => {
      if (err) return reject(err);
      db.run(`CREATE INDEX IF NOT EXISTS idx_changelog_committed ON changelog(committed_at DESC)`, (err) => err ? reject(err) : resolve());
    });
  });
  
  // Get existing commit hashes to avoid duplicates
  const existingHashes = await new Promise((resolve, reject) => {
    db.all('SELECT commit_hash FROM changelog', [], (err, rows) => {
      if (err) reject(err);
      else resolve(new Set(rows.map(r => r.commit_hash)));
    });
  });
  
  // Get git log (last 100 commits)
  let gitLog;
  try {
    gitLog = execSync('git log --oneline -100', { encoding: 'utf8' }).trim().split('\n');
  } catch (e) {
    console.error('❌ Failed to get git log:', e.message);
    process.exit(1);
  }
  
  let added = 0;
  let skipped = 0;
  
  for (const line of gitLog) {
    const parsed = parseCommit(line);
    if (!parsed) {
      skipped++;
      continue;
    }
    
    if (existingHashes.has(parsed.hash)) {
      skipped++;
      continue;
    }
    
    const committedAt = getCommitDate(parsed.hash);
    const body = getCommitBody(parsed.hash);
    
    // Generate version from date (YY.MM.DD.N)
    const date = new Date(committedAt * 1000);
    const version = `${String(date.getFullYear()).slice(2)}.${String(date.getMonth() + 1).padStart(2, '0')}.${String(date.getDate()).padStart(2, '0')}.${added + 1}`;
    
    await new Promise((resolve, reject) => {
      db.run(
        `INSERT INTO changelog (version, type, title, body, commit_hash, committed_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [version, parsed.type, parsed.subject, body, parsed.hash, committedAt],
        (err) => err ? reject(err) : resolve()
      );
    });
    
    console.log(`  ✓ Added: [${parsed.type}] ${parsed.subject} (${parsed.hash.slice(0,7)})`);
    added++;
  }
  
  db.close();
  
  console.log(`\n✅ Changelog sync complete: ${added} added, ${skipped} skipped`);
  
  // Also generate JSON feed
  await generateJsonFeed();
}

async function generateJsonFeed() {
  const db = new sqlite3.Database(DB_PATH);
  
  const entries = await new Promise((resolve, reject) => {
    db.all(
      `SELECT version, type, title, body, commit_hash, committed_at FROM changelog ORDER BY committed_at DESC LIMIT 50`,
      [],
      (err, rows) => err ? reject(err) : resolve(rows)
    );
  });
  
  db.close();
  
  const feed = {
    success: true,
    generated_at: Math.floor(Date.now() / 1000),
    entries: entries.map(e => ({
      version: e.version,
      type: e.type,
      title: e.title,
      body: e.body,
      commit_hash: e.commit_hash,
      committed_at: e.committed_at
    }))
  };
  
  const fs = require('fs');
  const feedPath = path.join(__dirname, '..', 'public', 'changelog.json');
  fs.writeFileSync(feedPath, JSON.stringify(feed, null, 2));
  console.log(`📄 Generated JSON feed: ${feedPath}`);
}

// Run if executed directly
if (require.main === module) {
  syncChangelog().catch(console.error);
}

module.exports = { syncChangelog, generateJsonFeed };