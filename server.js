/**
 * Standalone High-Performance Server for BitChord Addon Gateway
 * Replaces Cloudflare Worker with native Node.js (v22+) + native SQLite WAL mode.
 * Zero npm dependencies. Ready for OpenLiteSpeed reverse proxy and systemd.
 *
 * ponytail: node:http + node:sqlite handles 15k+ req/sec; upgrade to cluster mode if CPU saturates.
 */
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

// Load .env file (Node 20+ supports --env-file flag, this is fallback)
function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf8');
    for (const line of content.split('\n')) {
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
}
loadEnvFile();

// Validate required secrets at boot
const REQUIRED_SECRETS = ['TOKEN_SECRET', 'ADMIN_PASSWORD'];
for (const secret of REQUIRED_SECRETS) {
  const minLen = secret === 'TOKEN_SECRET' ? 32 : 8;
  if (!process.env[secret] || process.env[secret].length < minLen) {
    console.error(`[FATAL] ${secret} must be set in environment/.env and be at least ${minLen} chars`);
    process.exit(1);
  }
}

// Structured logger
function createLogger() {
  return {
    info: (msg, meta = {}) => console.log(JSON.stringify({ level: 'info', time: new Date().toISOString(), msg, ...meta })),
    warn: (msg, meta = {}) => console.warn(JSON.stringify({ level: 'warn', time: new Date().toISOString(), msg, ...meta })),
    error: (msg, meta = {}) => console.error(JSON.stringify({ level: 'error', time: new Date().toISOString(), msg, ...meta })),
    access: (meta = {}) => console.log(JSON.stringify({ level: 'access', time: new Date().toISOString(), ...meta }))
  };
}
const logger = createLogger();

// Rate limiter: token bucket per IP (in-memory, resets on restart)
const RATE_LIMIT = {
  windowMs: 60_000,        // 1 minute window
  maxRequests: 120,        // 120 req/min per IP (adjust as needed)
  buckets: new Map()
};
function checkRateLimit(ip) {
  const now = Date.now();
  const bucket = RATE_LIMIT.buckets.get(ip) || { count: 0, windowStart: now };
  if (now - bucket.windowStart > RATE_LIMIT.windowMs) {
    bucket.count = 0;
    bucket.windowStart = now;
  }
  bucket.count++;
  RATE_LIMIT.buckets.set(ip, bucket);
  // Cleanup old buckets periodically
  if (RATE_LIMIT.buckets.size > 10000) {
    for (const [k, v] of RATE_LIMIT.buckets.entries()) {
      if (now - v.windowStart > RATE_LIMIT.windowMs * 2) RATE_LIMIT.buckets.delete(k);
    }
  }
  return bucket.count <= RATE_LIMIT.maxRequests;
}

// Cache em memória do VPS. O worker normaliza a chave (remove o token do path
// em getEdgeCacheKey), então buscas iguais de usuários diferentes compartilham
// a mesma entrada aqui — sem precisar de Worker na Cloudflare.
// 5000 entradas ~ 100-150 MB: bem abaixo do limite de 512 MB do PM2.
const MAX_CACHE_ENTRIES = 5000;
const memoryCache = new Map();
globalThis.caches = {
  default: {
    async delete(req) {
      if (!req) { memoryCache.clear(); return true; }
      const url = typeof req === 'string' ? req : (req.url || req);
      return memoryCache.delete(url);
    },
    async match(req) {
      const url = typeof req === 'string' ? req : (req.url || req);
      const item = memoryCache.get(url);
      if (!item) return null;
      if (Date.now() > item.expiresAt) { memoryCache.delete(url); return null; }
      return item.response.clone();
    },
    async put(req, res) {
      const url = typeof req === 'string' ? req : (req.url || req);
      const cc = res.headers.get('cache-control') || '';
      const match = cc.match(/max-age=(\d+)/);
      const maxAge = match ? parseInt(match[1], 10) : 5;
      memoryCache.set(url, { expiresAt: Date.now() + (maxAge * 1000), response: res.clone() });
      if (memoryCache.size > MAX_CACHE_ENTRIES) {
        const now = Date.now();
        // 1) expirados, 2) mais antigos (Map mantém ordem de inserção).
        for (const [k, v] of memoryCache) { if (now > v.expiresAt) memoryCache.delete(k); }
        let excess = memoryCache.size - MAX_CACHE_ENTRIES;
        if (excess > 0) {
          for (const [k] of memoryCache) {
            if (excess-- <= 0) break;
            memoryCache.delete(k);
          }
        }
      }
    }
  }
};

const { createSqliteD1, createKvAdapter } = require('./src/sqlite_d1_adapter.js');
const workerModule = require('./dist/worker_bundle.js');
const worker = workerModule.default || workerModule;

const PORT = parseInt(process.env.PORT || '3300', 10);
const HOST = process.env.HOST || '127.0.0.1';
const defaultDbPath = fs.existsSync('/home/addon.palv.org/data/addon.db')
  ? '/home/addon.palv.org/data/addon.db'
  : path.join(__dirname, 'db', 'addon.db');

const DB_PATH = process.env.DB_PATH || defaultDbPath;
const dbDir = path.dirname(DB_PATH);
if (!fs.existsSync(dbDir)) { fs.mkdirSync(dbDir, { recursive: true }); }

const db = createSqliteD1(DB_PATH);
const kv = createKvAdapter(db);

// Parse comma-separated env vars
const METING_MIRRORS = (process.env.METING_MIRRORS || '').split(',').map(s => s.trim()).filter(Boolean);
const DMCA_BLOCKLIST = new Set((process.env.DMCA_IDS || '').split(',').map(s => s.trim()).filter(Boolean));

const env = {
  DB: db,
  BITCHORD_KV: kv,
  TOKEN_SECRET: process.env.TOKEN_SECRET,
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID || '',
  DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET || '',
  BITCHORD_AUTH_MODE: process.env.BITCHORD_AUTH_MODE || 'none',
  TURNSTILE_SITEKEY: process.env.TURNSTILE_SITEKEY || '',
  TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY || '',
  // Injected config for worker
  METING_MIRRORS: METING_MIRRORS.length ? METING_MIRRORS : [
    'https://music-api.gdstudio.xyz/api.php?types=url&source=netease',
    'https://api.qijieya.cn/meting/?server=netease&type=url',
    'https://api.injahow.cn/meting/?server=netease&type=url'
  ],
  DMCA_BLOCKLIST,
  // Randomized generic UA to avoid fingerprinting upstream
  GENERIC_UA: (() => {
    const browsers = ['Chrome/120.0.0.0', 'Chrome/119.0.0.0', 'Firefox/121.0', 'Safari/537.36'];
    const os = ['Windows NT 10.0; Win64; x64', 'Macintosh; Intel Mac OS X 10_15_7', 'X11; Linux x86_64'];
    const ua = `Mozilla/5.0 (${os[Math.floor(Math.random() * os.length)]}) AppleWebKit/537.36 (KHTML, like Gecko) ${browsers[Math.floor(Math.random() * browsers.length)]} Safari/537.36`;
    const domains = ['example.com', 'example.org', 'example.net', 'test.local', 'localhost'];
    return `${ua} (+https://${domains[Math.floor(Math.random() * domains.length)]})`;
  })()
};

const SENSITIVE_REGEX = /\.(db|sqlite\d*|sql|bak|log|env|ini|conf|ya?ml|pem|key|pyc|sh|tar|gz|zip)($|\?)/i;

const server = http.createServer(async (req, res) => {
  const startTime = Date.now();
  const requestId = crypto.randomBytes(8).toString('hex');
  
  // Pass real client IP from reverse proxy
  const clientIp = req.headers['x-real-ip'] || req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '127.0.0.1';
  const hashedIp = crypto.createHash('sha256').update(clientIp).digest('hex').slice(0, 12);

  // Rate limiting (skip for health checks)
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

  // Security headers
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

    let protocol = req.headers['x-forwarded-proto'] || 'http';
    if (Array.isArray(protocol)) protocol = protocol[0];
    if (typeof protocol === 'string' && protocol.includes(',')) protocol = protocol.split(',')[0].trim();
    protocol = (protocol || 'http').replace(/[^a-z]/gi, '');

    let host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
    if (Array.isArray(host)) host = host[0];
    if (typeof host === 'string' && host.includes(',')) host = host.split(',')[0].trim();

    const fullUrl = `${protocol}://${host}${req.url}`;

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value !== undefined) {
        if (Array.isArray(value)) {
          for (const v of value) headers.append(key, v);
        } else {
          headers.set(key, value);
        }
      }
    }
    headers.set('cf-connecting-ip', clientIp);
    headers.set('x-forwarded-for', clientIp);
    headers.set('x-request-id', requestId);

    const init = { method: req.method, headers };

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = [];
      for await (const chunk of req) { chunks.push(chunk); }
      init.body = Buffer.concat(chunks);
    }

    const request = new Request(fullUrl, init);
    const response = await worker.fetch(request, env);

    res.statusCode = response.status;
    response.headers.forEach((val, key) => {
      if (key.toLowerCase() !== 'content-encoding') { res.setHeader(key, val); }
    });

    const cc = response.headers.get('cache-control') || '';
    // O LiteSpeed cacheia GET por padrão se não receber uma diretiva explícita.
    // Respostas privadas/no-store (admin, /api/changelog, manifest de token)
    // precisam de no-cache, senão ficam stale mesmo com Cache-Control: no-store.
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

    // Structured access log
    logger.access({
      requestId,
      ipHash: hashedIp,
      method: req.method,
      path: rawPath,
      status: response.status,
      latencyMs: Date.now() - startTime,
      ua: req.headers['user-agent']?.slice(0, 100) || 'unknown'
    });

  } catch (err) {
    logger.error('Server error', { requestId, ipHash: hashedIp, path: rawPath, error: err.message, stack: err.stack });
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
  console.log(`[BitChord Gateway] Running on http://${HOST}:${PORT}`);
  console.log(`[BitChord Gateway] SQLite Database: ${DB_PATH} (WAL mode enabled)`);

  // Trending cache health check: run 2min after boot, then every 8h.
  // Native Node runtime (PM2), so we invoke the worker's scheduled handler ourselves.
  const runTrendingHealth = (reason) => {
    if (typeof worker.scheduled !== 'function') return;
    const ctx = {
      waitUntil: (p) => { Promise.resolve(p).catch(() => {}); },
      passThroughOnException: () => {}
    };
    console.log(`[Trending Health] Starting (${reason})`);
    Promise.resolve()
      .then(() => worker.scheduled({ cron: '0 */8 * * *', scheduledTime: Date.now() }, env, ctx))
      .catch((e) => console.error('[Trending Health] Failed:', e?.message || e));
  };
  setTimeout(() => runTrendingHealth('post-boot'), 2 * 60 * 1000).unref();
  setInterval(() => runTrendingHealth('cron-8h'), 8 * 60 * 60 * 1000).unref();
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('Shutting down gracefully...');
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  console.log('Shutting down gracefully...');
  server.close(() => process.exit(0));
});
