#!/usr/bin/env node
'use strict';
/**
 * Changelog sync: parse conventional commits from git log into the
 * changelog table. Restored from the pre-cleanup script, rewritten on
 * node:sqlite (no npm dependency) and execFileSync (no shell strings).
 * Usage: DB_PATH=/path/to/addon.db node scripts/sync_changelog.js
 */

const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'addon.db');
const VALID_TYPES = new Set(['feat', 'fix', 'chore', 'security', 'perf', 'docs', 'refactor', 'test', 'build', 'ci']);

function git(args) {
  return execFileSync('/usr/bin/git', args, { encoding: 'utf8', cwd: path.join(__dirname, '..') }).trim();
}

function parseCommit(line) {
  const match = line.match(/^([a-f0-9]{7,}) (\w+)(?:\([^)]+\))?: (.+)$/);
  if (!match) return null;
  const [, hash, type, subject] = match;
  if (!VALID_TYPES.has(type)) return null;
  return { hash, type, subject };
}

function main() {
  const db = new DatabaseSync(DB_PATH);
  db.exec(`CREATE TABLE IF NOT EXISTS changelog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version TEXT,
    type TEXT,
    title TEXT NOT NULL,
    body TEXT,
    commit_hash TEXT UNIQUE,
    committed_at INTEGER NOT NULL
  )`);
  const insert = db.prepare(
    'INSERT OR IGNORE INTO changelog (version, type, title, body, commit_hash, committed_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const log = git(['log', '--format=%H %ct %s', '-n', '200']);
  let added = 0;
  for (const line of log.split('\n')) {
    const m = line.match(/^([a-f0-9]{40}) (\d+) (.+)$/);
    if (!m) continue;
    const parsed = parseCommit(m[1].slice(0, 7) + ' ' + m[3]);
    if (!parsed) continue;
    const body = git(['show', '-s', '--format=%b', m[1]]) || null;
    const info = insert.run(null, parsed.type, parsed.subject, body, m[1], Number(m[2]));
    if (Number(info.changes) > 0) added++;
  }
  db.close();
  console.log(`changelog sync: ${added} new entr${added === 1 ? 'y' : 'ies'}`);
}

main();
