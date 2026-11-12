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

// Lightweight Edge Cache polyfill for Node.js
const memoryCache = new Map();
globalThis.caches = {
  default: {
    async delete(req) {
      if (!req) {
        memoryCache.clear();
        return true;
      }
      const url = typeof req === 'string' ? req : (req.url || req);
      return memoryCache.delete(url);
    },
    async match(req) {
      const url = typeof req === 'string' ? req : (req.url || req);
      const item = memoryCache.get(url);
      if (!item) return null;
      if (Date.now() > item.expiresAt) {
        memoryCache.delete(url);
        return null;
      }
      return item.response.clone();
    },
    async put(req, res) {
      const url = typeof req === 'string' ? req : (req.url || req);
      const cc = res.headers.get('cache-control') || '';
      const match = cc.match(/max-age=(\d+)/);
      const maxAge = match ? parseInt(match[1], 10) : 5;
      memoryCache.set(url, {
        expiresAt: Date.now() + (maxAge * 1000),
        response: res.clone()
      });
      if (memoryCache.size > 1000) {
        const now = Date.now();
        for (const [k, v] of memoryCache.entries()) {
          if (now > v.expiresAt) memoryCache.delete(k);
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

// Ensure db directory exists
const dbDir = path.dirname(DB_PATH);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = createSqliteD1(DB_PATH);
const kv = createKvAdapter(db);

const env = {
  DB: db,
  BITCHORD_KV: kv,
  TOKEN_SECRET: process.env.TOKEN_SECRET || '',
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || '',
  DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID || '1366535260938043482',
  DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET || '',
  BITCHORD_AUTH_MODE: process.env.BITCHORD_AUTH_MODE || 'none',
  TURNSTILE_SITEKEY: process.env.TURNSTILE_SITEKEY || '',
  TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY || ''
};

const SENSITIVE_REGEX = /\.(db|sqlite\d*|sql|bak|log|env|ini|conf|ya?ml|pem|key|pyc|sh|tar|gz|zip)($|\?)/i;

const server = http.createServer(async (req, res) => {
  try {
    const rawPath = (req.url || '/').split('?')[0].toLowerCase();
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

    // Pass real client IP from reverse proxy
    const clientIp = req.headers['x-real-ip'] || req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '127.0.0.1';
    headers.set('cf-connecting-ip', clientIp);
    headers.set('x-forwarded-for', clientIp);

    const init = {
      method: req.method,
      headers
    };

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }
      init.body = Buffer.concat(chunks);
    }

    const request = new Request(fullUrl, init);
    const response = await worker.fetch(request, env);

    res.statusCode = response.status;
    response.headers.forEach((val, key) => {
      // Avoid hop-by-hop header conflicts
      if (key.toLowerCase() !== 'content-encoding') {
        res.setHeader(key, val);
      }
    });

    const cc = response.headers.get('cache-control') || '';
    if (cc.includes('public') && !cc.includes('no-store')) {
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
  } catch (err) {
    console.error('Server error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'internal_server_error', message: err.message }));
    } else {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[BitChord Gateway] Running on http://${HOST}:${PORT}`);
  console.log(`[BitChord Gateway] SQLite Database: ${DB_PATH} (WAL mode enabled)`);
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
