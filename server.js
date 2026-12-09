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
const { createTelegramService } = require('./src/telegram_service.js');
const { createFuckingfastResolver } = require('./src/fuckingfast_service.js');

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
  maxBuckets: 2000,        // teto absoluto (antes: 10000 com sweep quase sempre inútil)
  buckets: new Map()
};
let rateSweepCounter = 0;
function sweepRateBuckets(now) {
  for (const [k, v] of RATE_LIMIT.buckets) {
    if (now - v.windowStart > RATE_LIMIT.windowMs) RATE_LIMIT.buckets.delete(k);
  }
  let excess = RATE_LIMIT.buckets.size - RATE_LIMIT.maxBuckets;
  if (excess > 0) {
    for (const [k] of RATE_LIMIT.buckets) {
      if (excess-- <= 0) break;
      RATE_LIMIT.buckets.delete(k);
    }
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

// Cache em memória do VPS. O worker normaliza a chave (remove o token do path
// em getEdgeCacheKey), então buscas iguais de usuários diferentes compartilham
// a mesma entrada aqui — sem precisar de Worker na Cloudflare.
//
// NÃO guardar Response.clone(): no Node/undici clone() cria um tee da stream,
// e cada match() clona de novo, prendendo a ponta não consumida no armazenamento
// (RSS cresce mesmo com poucas entradas). Guardamos bytes+headers e criamos uma
// Response nova por hit — nenhum tee fica retido no cache.
const MAX_CACHE_ENTRIES = 500;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_ENTRY_BYTES = 64 * 1024;
const MAX_CACHE_TTL_MS = 5 * 60 * 1000;
const memoryCache = new Map();
let cacheBytes = 0;

function pruneMemoryCache(now = Date.now()) {
  for (const [k, v] of memoryCache) {
    if (now > v.expiresAt) { cacheBytes -= v.bytes; memoryCache.delete(k); }
  }
  let excess = memoryCache.size - MAX_CACHE_ENTRIES;
  if (excess > 0) {
    for (const [k] of memoryCache) {
      if (excess-- <= 0) break;
      cacheBytes -= memoryCache.get(k).bytes;
      memoryCache.delete(k);
    }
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
      return new Response(new Uint8Array(item.bytes), {
        status: item.status,
        headers: item.headers
      });
    },
    async put(req, res) {
      const url = typeof req === 'string' ? req : (req.url || req);
      if (res.status === 204 || res.status === 205 || res.status === 304) return false;
      const cc = res.headers.get('cache-control') || '';
      const m = cc.match(/max-age=(\d+)/);
      const ttlMs = Math.min(m ? parseInt(m[1], 10) * 1000 : 5000, MAX_CACHE_TTL_MS);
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

// Sweep periódico independente de tráfego.
setInterval(() => pruneMemoryCache(), 60_000).unref();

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
  BOT_INTERNAL_SECRET: process.env.BOT_INTERNAL_SECRET || '',
  DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET || '',
  BITCHORD_AUTH_MODE: process.env.BITCHORD_AUTH_MODE || 'none',
  TURNSTILE_SITEKEY: process.env.TURNSTILE_SITEKEY || '',
  TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY || '',
  // Injected config for worker
  METING_MIRRORS: METING_MIRRORS.length ? METING_MIRRORS : [
    'https://api.qijieya.cn/meting/?server=netease&type=url',
    'https://api.injahow.cn/meting/?server=netease&type=url',
    'https://music.gdstudio.xyz/api.php?types=url&source=netease'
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

// Telegram MTProto: uma sessão de usuário compartilhada, canais via .env.
// Sem API ID/hash/sessão o serviço fica desabilitado e o gateway segue normal.
const telegramService = createTelegramService({
  logger,
  apiId: process.env.TELEGRAM_API_ID,
  apiHash: process.env.TELEGRAM_API_HASH,
  session: process.env.TELEGRAM_ENABLED === 'false' ? '' : (process.env.TELEGRAM_SESSION || process.env.TELEGRAM_SESSION_STRING),
  channels: process.env.TELEGRAM_CHANNELS,
  secret: process.env.TELEGRAM_STREAM_SECRET || process.env.TOKEN_SECRET,
  publicBaseUrl: process.env.PUBLIC_BASE_URL || process.env.TELEGRAM_PUBLIC_URL
});
env.TELEGRAM = telegramService;

// Mirror Telegram -> fuckingfast. Lista pré-aquecida pelo cron semanal; quando
// o trackId não está nela, baixa sob demanda e grava para a próxima requisição.
const ffastResolver = createFuckingfastResolver({ logger, telegram: telegramService });
env.FFAST = ffastResolver;

const SENSITIVE_REGEX = /\.(db|sqlite\d*|sql|bak|log|env|ini|conf|ya?ml|pem|key|pyc|sh|tar|gz|zip)($|\?)/i;

const server = http.createServer(async (req, res) => {
  const startTime = Date.now();
  const requestId = crypto.randomBytes(8).toString('hex');
  
  // Só confia em headers de proxy quando a conexão vem do proxy local.
  const directIp = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const isLoopback = directIp === '127.0.0.1' || directIp === '::1';
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  const clientIp = isLoopback
    ? (String(req.headers['x-real-ip'] || '').trim() || forwarded[forwarded.length - 1] || directIp)
    : directIp;
  const hashedIp = crypto.createHash('sha256').update(clientIp).digest('hex').slice(0, 12);

  // Rate limiting (skip for health checks)
  const rawPath = (req.url || '/').split('?')[0].toLowerCase();
  // Streams /tg/stream já são autenticados por HMAC com expiração; não devem
  // ser limitados por req/min (cada seek do player gera uma nova requisição).
  if (rawPath !== '/health' && rawPath !== '/favicon.ico' && !rawPath.startsWith('/tg/stream/')) {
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

    // Stream Telegram: rota direta (Range/206) antes do bundle do worker.
    // A URL é assinada com HMAC e expira, então não passa pelo guard de token.
    const tgStreamMatch = req.url.match(/^\/tg\/stream\/([^/?#]+)/);
    if (tgStreamMatch) {
      let streamToken;
      try { streamToken = decodeURIComponent(tgStreamMatch[1]); } catch { streamToken = ''; }
      await telegramService.handleStreamRequest(req, res, streamToken);
      logger.access({
        requestId,
        ipHash: hashedIp,
        method: req.method,
        path: '/tg/stream/*',
        status: res.statusCode,
        latencyMs: Date.now() - startTime
      });
      return;
    }

    // Base pública usada pelo worker para gerar URLs de stream assinadas.
    env.PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL ||
      process.env.TELEGRAM_PUBLIC_URL || `${protocol}://${host}`;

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

  if (telegramService.enabled) {
    telegramService.start().then(ok => {
      if (!ok) console.warn('[Telegram] conexão falhou; buscas Telegram retornarão vazias até reconexão.');
    });
  } else {
    console.warn('[Telegram] desabilitado (defina TELEGRAM_API_ID, TELEGRAM_API_HASH, TELEGRAM_SESSION e canais em .env).');
  }

  // Entrada gradual: 1 canal/grupo por hora, em ordem de prioridade.
  if (telegramService.enabled) {
    setInterval(() => {
      telegramService.joinNext()
        .then(r => {
          if (r.status === 'joined' || r.status === 'unresolved' || r.status === 'error') {
            console.log('[Telegram joinNext]', JSON.stringify(r));
          }
        })
        .catch(e => console.warn('[Telegram joinNext] falhou:', e.message));
    }, telegramService.joinIntervalMs).unref();
  }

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
  if (process.env.TRENDING_JOB_ENABLED === 'true') {
    setTimeout(() => runTrendingHealth('post-boot'), 2 * 60 * 1000).unref();
    setInterval(() => runTrendingHealth('cron-8h'), 8 * 60 * 60 * 1000).unref();
  } else {
    console.log('[Trending Health] job desligado (defina TRENDING_JOB_ENABLED=true para religar)');
  }
});

// Graceful shutdown
function shutdown() {
  console.log('Shutting down gracefully...');
  server.close(async () => {
    await telegramService.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
