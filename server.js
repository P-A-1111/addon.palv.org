/**
 * Standalone server for the palv BitChord addon gateway.
 * Node.js 22+ with native SQLite (WAL). Zero runtime npm dependencies.
 * Run `npm run build` first; this file serves dist/worker_bundle.js.
 */
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

// Load .env next to this file (real environment variables win).
function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex > 0) {
      const key = trimmed.slice(0, eqIndex).trim();
      const value = trimmed.slice(eqIndex + 1).trim().replace(/^["']|["']$/g, '');
      if (!process.env[key]) process.env[key] = value;
    }
  }
}
loadEnvFile();

// Validate required secrets at boot.
for (const [name, minLen] of [['TOKEN_SECRET', 32], ['ADMIN_PASSWORD', 8]]) {
  if (!process.env[name] || process.env[name].length < minLen) {
    console.error(`[FATAL] ${name} must be set in the environment/.env and be at least ${minLen} chars`);
    process.exit(1);
  }
}

// Structured operational logger. No tokens, mirrors or secrets are logged.
const logger = {
  info: (msg, meta = {}) => console.log(JSON.stringify({ level: 'info', time: new Date().toISOString(), msg, ...meta })),
  warn: (msg, meta = {}) => console.warn(JSON.stringify({ level: 'warn', time: new Date().toISOString(), msg, ...meta })),
  error: (msg, meta = {}) => console.error(JSON.stringify({ level: 'error', time: new Date().toISOString(), msg, ...meta })),
  access: (meta = {}) => console.log(JSON.stringify({ level: 'access', time: new Date().toISOString(), ...meta }))
};

// Rate limiter: fixed window per IP (in-memory, resets on restart).
const RATE_LIMIT = { windowMs: 60_000, maxRequests: 120, maxBuckets: 2000, buckets: new Map() };
let rateSweepCounter = 0;
function sweepRateBuckets(now) {
  for (const [k, v] of RATE_LIMIT.buckets) {
    if (now - v.windowStart > RATE_LIMIT.windowMs) RATE_LIMIT.buckets.delete(k);
  }
  let excess = RATE_LIMIT.buckets.size - RATE_LIMIT.maxBuckets;
  for (const [k] of RATE_LIMIT.buckets) {
    if (excess-- <= 0) break;
    RATE_LIMIT.buckets.delete(k);
  }
}
function checkRateLimit(ip) {
  const now = Date.now();
  const bucket = RATE_LIMIT.buckets.get(ip) || { count: 0, windowStart: now };
  if (now - bucket.windowStart > RATE_LIMIT.windowMs) {
    bucket.count = 0;
    bucket.windowStart = now;
  }
  bucket.count++;
  RATE_LIMIT.buckets.set(ip, bucket);
  if (++rateSweepCounter % 256 === 0) sweepRateBuckets(now);
  return bucket.count <= RATE_LIMIT.maxRequests;
}

// In-memory edge cache. The worker normalizes cache keys (token stripped),
// so identical searches from different users share one entry.
//
// Never store Response.clone(): on Node/undici clone() tees the stream and
// each match() clones again, pinning the unconsumed side in memory. Store
// bytes + headers and build a fresh Response per hit.
const MAX_CACHE_ENTRIES = 2500;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_BYTES = 64 * 1024;
const MAX_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const memoryCache = new Map();
let cacheBytes = 0;

function pruneMemoryCache(now = Date.now()) {
  for (const [k, v] of memoryCache) {
    if (now > v.expiresAt) { cacheBytes -= v.bytes; memoryCache.delete(k); }
  }
  let excess = memoryCache.size - MAX_CACHE_ENTRIES;
  for (const [k] of memoryCache) {
    if (excess-- <= 0) break;
    cacheBytes -= memoryCache.get(k).bytes;
    memoryCache.delete(k);
  }
  while (cacheBytes > MAX_CACHE_BYTES && memoryCache.size > 0) {
    const k = memoryCache.keys().next().value;
    cacheBytes -= memoryCache.get(k).bytes;
    memoryCache.delete(k);
  }
}

globalThis.caches = {
  default: {
    async delete(req) {
      if (!req) { memoryCache.clear(); cacheBytes = 0; return true; }
      const url = typeof req === 'string' ? req : (req.url || req);
      const item = memoryCache.get(url);
      if (!item) return false;
      cacheBytes -= item.bytes;
      return memoryCache.delete(url);
    },
    async match(req) {
      const url = typeof req === 'string' ? req : (req.url || req);
      const item = memoryCache.get(url);
      if (!item) return null;
      if (Date.now() > item.expiresAt) {
        cacheBytes -= item.bytes;
        memoryCache.delete(url);
        return null;
      }
      return new Response(item.body, { status: item.status, headers: item.headers });
    },
    async put(req, res) {
      const url = typeof req === 'string' ? req : (req.url || req);
      if (res.status === 204 || res.status === 205 || res.status === 304) return false;
      const cc = res.headers.get('cache-control') || '';
      if (cc.includes('private') || cc.includes('no-store')) return false;
      const m = cc.match(/max-age=(\d+)/);
      const ttlMs = Math.min(m ? Number.parseInt(m[1], 10) * 1000 : 5000, MAX_CACHE_TTL_MS);
      let buf;
      try { buf = new Uint8Array(await res.arrayBuffer()); } catch { return false; }
      if (buf.byteLength > MAX_ENTRY_BYTES) return false;
      const now = Date.now();
      pruneMemoryCache(now);
      const old = memoryCache.get(url);
      if (old) cacheBytes -= old.bytes;
      memoryCache.set(url, {
        expiresAt: now + ttlMs,
        bytes: buf.byteLength,
        status: res.status,
        headers: res.headers,
        body: buf
      });
      cacheBytes += buf.byteLength;
      pruneMemoryCache(now);
      return true;
    }
  }
};
setInterval(() => pruneMemoryCache(), 60_000).unref();

const { createSqliteD1, createKvAdapter } = require('./src/sqlite_d1_adapter.js');
const workerModule = require('./dist/worker_bundle.js');
const { trackResponse } = require('./tracking.js');
const worker = workerModule.default || workerModule;

const PORT = Number.parseInt(process.env.PORT || '3300', 10);
const HOST = process.env.HOST || '127.0.0.1';
// The database lives outside the public repo. DB_PATH points at it in
// production; the local default is a gitignored folder for development.
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'db', 'addon.db');
const dbDir = path.dirname(DB_PATH);
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const db = createSqliteD1(DB_PATH);
// Fresh installs get their tables from schema.sql (CREATE IF NOT EXISTS
// only; existing production databases are untouched).
try {
  const schemaPath = path.join(__dirname, 'schema.sql');
  if (fs.existsSync(schemaPath)) db.exec(fs.readFileSync(schemaPath, 'utf8'));
} catch (err) {
  console.error('[addon] schema apply failed:', err instanceof Error ? err.message : 'unknown error');
}
const kv = createKvAdapter(db);

const splitList = (value) => (value || '').split(',').map(s => s.trim()).filter(Boolean);

const env = {
  DB: db,
  BITCHORD_KV: kv,
  TOKEN_SECRET: process.env.TOKEN_SECRET,
  TOKEN_SECRET_LEGACY: process.env.TOKEN_SECRET_LEGACY || '',
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID || '',
  DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET || '',
  BOT_INTERNAL_SECRET: process.env.BOT_INTERNAL_SECRET || '',
  TURNSTILE_SITEKEY: process.env.TURNSTILE_SITEKEY || '',
  TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY || '',
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL || '',
  // Meting mirrors are deployment configuration only: real endpoints live
  // in the server .env, never in this repository. Empty = NetEase stream
  // resolution has no mirror to call.
  METING_MIRRORS: splitList(process.env.METING_MIRRORS),
  CHECKPOINT_START_URL: process.env.CHECKPOINT_START_URL || '',
  ARTWORK_PROXY_URL: process.env.ARTWORK_PROXY_URL || '',
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY || '',
  ADS_TXT_LINE: process.env.ADS_TXT_LINE || '',
  DMCA_BLOCKLIST: new Set(splitList(process.env.DMCA_IDS)),
  GENERIC_UA: process.env.GENERIC_UA || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
};

// Host-header allowlist: the caller-controlled Host must never reach the
// Request URL construction (SSRF / host-header injection, Sonar S5144) or
// the manifest URLs the worker builds from url.host. Unknown hosts fall
// back to the loopback name; the status subdomain stays allowlisted so its
// redirect to /status keeps working.
const ALLOWED_HOSTS = new Map();
for (const h of ['addon.palv.org', 'status-addon.palv.org', `localhost:${PORT}`, `127.0.0.1:${PORT}`]) {
  ALLOWED_HOSTS.set(h, h);
}
try {
  const publicHost = new URL(env.PUBLIC_BASE_URL).host.toLowerCase();
  if (publicHost) ALLOWED_HOSTS.set(publicHost, publicHost);
} catch { /* PUBLIC_BASE_URL unset/invalid: static allowlist only */ }

const SENSITIVE_REGEX = /\.(db|sqlite\d*|sql|bak|log|env|ini|conf|ya?ml|pem|key|pyc|sh|tar|gz|zip)($|\?)/i;

const server = http.createServer(async (req, res) => {
  trackResponse(req, res);
  const startTime = Date.now();
  const requestId = crypto.randomBytes(8).toString('hex');

  // Only trust proxy headers when the connection comes from the local proxy.
  const directIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const isLoopback = directIp === '127.0.0.1' || directIp === '::1';
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  const clientIp = isLoopback
    ? (String(req.headers['x-real-ip'] || '').trim() || forwarded[forwarded.length - 1] || directIp)
    : directIp;
  const hashedIp = crypto.createHash('sha256').update(clientIp).digest('hex').slice(0, 12);

  const rawPath = (req.url || '/').split('?')[0].toLowerCase();
  if (rawPath !== '/health' && rawPath !== '/favicon.ico') {
    if (!checkRateLimit(clientIp)) {
      logger.warn('Rate limit exceeded', { requestId, ipHash: hashedIp, path: rawPath });
      res.statusCode = 429;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Retry-After', '60');
      res.end(JSON.stringify({ error: 'rate_limited', message: 'Too many requests, slow down' }));
      return;
    }
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Request-ID', requestId);

  try {
    if (
      SENSITIVE_REGEX.test(rawPath) ||
      rawPath.includes('/data/') ||
      rawPath.includes('/.git') ||
      rawPath.includes('/.env') ||
      rawPath.includes('..')
    ) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'forbidden', message: 'Access denied' }));
      logger.warn('Blocked sensitive path access', { requestId, ipHash: hashedIp, path: rawPath });
      return;
    }

    let protocol = isLoopback ? (req.headers['x-forwarded-proto'] || 'http') : 'http';
    if (Array.isArray(protocol)) protocol = protocol[0];
    if (typeof protocol === 'string' && protocol.includes(',')) protocol = protocol.split(',')[0].trim();
    protocol = (protocol || 'http').replace(/[^a-z]/gi, '');
    if (protocol !== 'https') protocol = 'http';

    let host = (isLoopback ? req.headers['x-forwarded-host'] : null) || req.headers.host || `localhost:${PORT}`;
    if (Array.isArray(host)) host = host[0];
    if (typeof host === 'string' && host.includes(',')) host = host.split(',')[0].trim();
    const safeHost = ALLOWED_HOSTS.get(String(host).toLowerCase()) || `localhost:${PORT}`;

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const v of value) headers.append(key, v);
      } else {
        headers.set(key, value);
      }
    }
    headers.set('host', safeHost);
    headers.set('cf-connecting-ip', clientIp);
    headers.set('x-forwarded-for', clientIp);
    headers.set('x-request-id', requestId);

    const init = { method: req.method, headers };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = [];
      let bodyBytes = 0;
      for await (const chunk of req) {
        bodyBytes += chunk.length;
        if (bodyBytes > 1024 * 1024) {
          res.statusCode = 413;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'payload_too_large', message: 'Request body too large' }));
          return;
        }
        chunks.push(chunk);
      }
      init.body = Buffer.concat(chunks);
    }

    // Origin-form paths only: absolute-form (http://evil/...) or
    // protocol-relative (//evil/...) targets would let the caller pick the
    // origin the worker sees. Raw whitespace/backslash can smuggle a host
    // past URL parsing, so reject those too.
    const rawUrl = req.url || '/';
    if (!rawUrl.startsWith('/') || rawUrl.startsWith('//') || /[\s\\]/.test(rawUrl)) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'bad_request', message: 'Invalid request target' }));
      return;
    }
    const request = new Request(new URL(rawUrl, `${protocol}://${safeHost}`), init);
    const response = await worker.fetch(request, env);

    res.statusCode = response.status;
    // Deliver every Set-Cookie as its own header. forEach would merge them
    // into one comma-joined value and corrupt cookie attributes.
    const setCookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [];
    response.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (lower === 'content-encoding' || lower === 'set-cookie') return;
      res.setHeader(key, val);
    });
    if (setCookies.length) res.setHeader('Set-Cookie', setCookies);

    const cc = response.headers.get('cache-control') || '';
    // LiteSpeed caches GET by default without an explicit directive, so
    // private/no-store responses need the no-cache hint to stay fresh.
    if (cc.includes('no-store') || cc.includes('no-cache') || cc.includes('private')) {
      res.setHeader('X-LiteSpeed-Cache-Control', 'no-cache');
    } else if (cc.includes('public')) {
      res.setHeader('X-LiteSpeed-Cache-Control', cc);
    }

    if (response.body) {
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
    }
    res.end();

    logger.access({
      requestId,
      ipHash: hashedIp,
      method: req.method,
      path: rawPath,
      status: response.status,
      latencyMs: Date.now() - startTime
    });
  } catch (err) {
    logger.error('Server error', { requestId, ipHash: hashedIp, path: rawPath, error: err instanceof Error ? err.message : 'unknown error' });
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'internal_server_error', message: 'Internal server error' }));
    } else {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[addon] Running on http://${HOST}:${PORT}`);
  console.log(`[addon] SQLite database: ${DB_PATH} (WAL mode)`);
  if (!env.METING_MIRRORS.length) {
    console.warn('[addon] METING_MIRRORS is empty: NetEase stream resolution will fail until mirrors are configured in .env');
  }

  // Retention cleanup: 2 minutes after boot, then every 8 hours.
  const runCleanup = () => {
    if (typeof worker.scheduled !== 'function') return;
    const ctx = {
      waitUntil: (p) => { Promise.resolve(p).catch(() => {}); },
      passThroughOnException: () => {}
    };
    Promise.resolve()
      .then(() => worker.scheduled({ cron: '0 */8 * * *', scheduledTime: Date.now() }, env, ctx))
      .catch((e) => console.error('[cleanup] Failed:', e?.message || e));
  };
  setTimeout(runCleanup, 2 * 60 * 1000).unref();
  setInterval(runCleanup, 8 * 60 * 60 * 1000).unref();
});

function shutdown() {
  console.log('Shutting down gracefully...');
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
