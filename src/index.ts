import { MANIFEST_JSON, INDEX_JSON, CSS_INDEX, JS_INDEX, TERMS_HTML, PRIVACY_HTML, DMCA_HTML, DOCS_HTML, HELP_HTML, ABOUT_HTML, CONTACT_HTML, STATUS_HTML, SAFELINK_HTML, SAFELINK_JS, ADS_TXT, HI192_JSON, MODULES } from './assets';

// IDs de faixas do Archive precisam ser seguros em path de URL: base64url,
// não base64 comum (/ e + quebram o parsing de pathParts do /stream).
function encodeClassicalId(id: string, file: string): string {
  const bytes = new TextEncoder().encode(`${id}|${file}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeClassicalId(payload: string): string {
  const norm = payload.replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm + (norm.length % 4 ? '='.repeat(4 - (norm.length % 4)) : '');
  const bin = atob(padded);
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

// Catálogo estático de FLAC 24-bit/192 kHz verificados por STREAMINFO no
// Archive.org. Gerado por `npm run refresh-hi192` — evita Solr no /search.
interface Hi192Track { file: string; title: string; duration?: number; sampleRate?: number; bitDepth?: number; }
interface Hi192Item {
  id: string; title: string; artist?: string; album?: string;
  node?: string; dir?: string; artworkURL?: string;
  sampleRate?: number; bitDepth?: number; tracks: Hi192Track[];
}
const HI192_CATALOG: { items: Hi192Item[] } = (() => {
  try { return JSON.parse(HI192_JSON) as { items: Hi192Item[] }; }
  catch { return { items: [] }; }
})();

// Cache de endpoints externos lentos (advancedsearch/metadata do Archive).
const externalJsonCache = new Map<string, { expiresAt: number; value: any }>();
const EXTERNAL_JSON_TTL_MS = 6 * 60 * 60 * 1000;
const EXTERNAL_JSON_MAX = 600;

async function cachedFetchJson(url: string, ttlMs = EXTERNAL_JSON_TTL_MS): Promise<any | null> {
  const now = Date.now();
  const hit = externalJsonCache.get(url);
  if (hit && hit.expiresAt > now) return hit.value;
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BitChordGateway/2.5)' },
      signal: AbortSignal.timeout(4500)
    });
    if (!r.ok) return null;
    const value = await r.json().catch(() => null);
    if (value == null) return null;
    externalJsonCache.set(url, { expiresAt: now + ttlMs, value });
    if (externalJsonCache.size > EXTERNAL_JSON_MAX) {
      for (const [k, v] of externalJsonCache) if (v.expiresAt <= now) externalJsonCache.delete(k);
      let excess = externalJsonCache.size - EXTERNAL_JSON_MAX;
      if (excess > 0) for (const k of externalJsonCache.keys()) {
        if (excess-- <= 0) break;
        externalJsonCache.delete(k);
      }
    }
    return value;
  } catch {
    return null;
  }
}

export interface Env {
  DB?: D1Database;
  BITCHORD_KV?: KVNamespace;
  TOKEN_SECRET?: string;
  ADMIN_PASSWORD?: string;
  DISCORD_CLIENT_ID?: string;
  BOT_INTERNAL_SECRET?: string;
  DISCORD_CLIENT_SECRET?: string;
  BITCHORD_AUTH_MODE?: string;
  TURNSTILE_SITEKEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  NESTRIP_API_KEY?: string;
  // Serviço MTProto embutido no processo Node (server.js). No build Worker
  // puro ele simplesmente não existe e o gateway continua só com FLAC.
  TELEGRAM?: {
    enabled: boolean;
    search(query: string, opts?: { limit?: number }): Promise<any[]>;
    resolveStream(trackId: string, quality?: string, publicBaseUrl?: string, userId?: string): Promise<any | null>;
  };
  // Mirror Telegram -> fuckingfast, resolvido no runtime Node (server.js).
  FFAST?: {
    enabled: boolean;
    status: any;
    list(): any[];
    isAllowedUser(userId?: string): boolean;
    get(trackId: string): any | null;
    ensureByTrackId(trackId: string): Promise<any | null>;
    checkByKey(key: string): Promise<any>;
    resolveByKey(key: string): Promise<any>;
    refreshByKey(key: string): Promise<any>;
  };
  PUBLIC_BASE_URL?: string;
}

declare global {
  interface ScheduledEvent {
    cron: string;
    scheduledTime: number;
  }
  interface ExecutionContext {
    waitUntil(promise: Promise<any>): void;
    passThroughOnException(): void;
  }
}

const DISCORD_CLIENT_ID = '';
const DISCORD_REDIRECT_URI = '';
const DEFAULT_DISCORD_CLIENT_SECRET = '';

// ── Web Crypto Token Signing & Verification ────────────────────────────────
async function getHmacSignature(payload: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

// Constant-time comparisons for secrets and signed values.
function safeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function safeMatch(candidate: string, secrets: string[]): boolean {
  if (!candidate) return false;
  return secrets.some(s => safeEqual(candidate, s));
}

function escHtml(value: any): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' https: data:; font-src 'self' https: data:; connect-src 'self' https:; media-src 'self' https:; frame-src https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY'
};

function randomHex(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function passwordMatches(candidate: string, expected: string): Promise<boolean> {
  if (!expected) return false;
  const [a, b] = await Promise.all([sha256Hex(candidate || ''), sha256Hex(expected)]);
  return safeEqual(a, b);
}

function safeAvatarUrl(value: any): string {
  try {
    const u = new URL(String(value || ''));
    if (u.protocol === 'https:' && (u.hostname === 'cdn.discordapp.com' || u.hostname === 'media.discordapp.net')) return u.toString();
  } catch {}
  return 'https://cdn.discordapp.com/embed/avatars/0.png';
}

function base64UrlEncodeText(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecodeText(value: string): string | null {
  try {
    const norm = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = norm + (norm.length % 4 ? '='.repeat(4 - (norm.length % 4)) : '');
    const bin = atob(padded);
    return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
  } catch { return null; }
}

// palv_discord is display-only, but it must be server-signed: an unsigned
// JSON cookie let anyone inject username/avatar HTML into the dashboard.
async function signDiscordCookie(user: any, secret: string): Promise<string> {
  const clean = {
    id: String(user?.id || ''),
    username: String(user?.username || '').slice(0, 64),
    avatar: safeAvatarUrl(user?.avatar)
  };
  const payload = base64UrlEncodeText(JSON.stringify(clean));
  const sig = await sha256Hex(payload + '|' + secret + '|discord-cookie');
  return `${payload}.${sig}`;
}

async function verifyDiscordCookie(value: string, secret: string): Promise<any | null> {
  if (!value || !secret) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = await sha256Hex(payload + '|' + secret + '|discord-cookie');
  if (!safeEqual(sig, expected)) return null;
  const text = base64UrlDecodeText(payload);
  if (!text) return null;
  try {
    const user = JSON.parse(text);
    if (!/^\d{16,21}$/.test(String(user?.id || ''))) return null;
    return { id: String(user.id), username: String(user.username || '').slice(0, 64), avatar: safeAvatarUrl(user.avatar) };
  } catch { return null; }
}

async function adminCsrfToken(session: string, secret: string): Promise<string> {
  return sha256Hex(session + '|' + secret + '|admin-csrf');
}

async function createAdminSession(secret: string): Promise<string> {
  const issued = String(Date.now());
  const nonce = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);
  const payload = `${issued}.${nonce}`;
  const sig = await getHmacSignature(payload, secret + '|admin-session');
  return `${payload}.${sig}`;
}

async function verifyAdminSession(value: string, secret: string): Promise<boolean> {
  if (!value) return false;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  const [issued, nonce, sig] = parts;
  if (!/^\d+$/.test(issued) || !nonce) return false;
  const age = Date.now() - Number(issued);
  if (!Number.isFinite(age) || age < 0 || age > 86400000) return false;
  const expected = await getHmacSignature(`${issued}.${nonce}`, secret + '|admin-session');
  return safeEqual(expected, sig);
}

function hexEncode(str: string): string {
  return Array.from(new TextEncoder().encode(str))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexDecode(hex: string): string | null {
  if (hex.length % 2 !== 0) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    const byte = parseInt(hex.slice(i, i + 2), 16);
    if (isNaN(byte)) return null;
    bytes[i / 2] = byte;
  }
  return new TextDecoder().decode(bytes);
}

const TOKEN_SALT_V4 = '_v4_2026_salt';

// ── Track metadata (title/artist) with 24h in-memory cache ────────────────
// Search results are not persisted in user_activity, so the admin table needs
// one batched upstream lookup for the few tracks it renders. The cache keeps
// the 3s telemetry poll from hitting NetEase on every request.
const trackMetaCache = new Map<string, { title: string; artist: string; pic: string; at: number }>();

function normalizeTrackId(id: string): string {
  return String(id || '').replace(/^netease[:_]/, 'netease_').replace(/^joox[:_]/, 'joox_');
}

async function getTrackMeta(ids: string[], env?: Env): Promise<Map<string, { title: string; artist: string; pic: string }>> {
  const out = new Map<string, { title: string; artist: string; pic: string }>();
  const now = Date.now();
  const missing: string[] = [];

  for (const raw of ids) {
    const key = normalizeTrackId(raw);
    if (!key || out.has(key)) continue;
    const hit = trackMetaCache.get(key);
    if (hit && now - hit.at < 86400000) {
      out.set(key, { title: hit.title, artist: hit.artist, pic: hit.pic });
    } else if (/^netease_\d+$/.test(key)) {
      missing.push(key.slice('netease_'.length));
    }
  }

  if (missing.length > 0) {
    try {
      const ua = (env as any)?.GENERIC_UA || 'Mozilla/5.0';
      const idsParam = encodeURIComponent(JSON.stringify(missing.slice(0, 50)));
      const res = await fetch(`https://music.163.com/api/song/detail/?ids=${idsParam}`, {
        headers: { 'User-Agent': ua },
        signal: AbortSignal.timeout(3500)
      });
      if (res.ok) {
        const data = await res.json() as any;
        if (Array.isArray(data?.songs)) {
          for (const s of data.songs) {
            if (!s?.id) continue;
            const meta = {
              title: String(s.name || ''),
              artist: (Array.isArray(s.artists) ? s.artists : []).map((a: any) => a?.name).filter(Boolean).join(', '),
              pic: String(s.album?.picUrl || '').replace(/^http:\/\//, 'https://')
            };
            const key = `netease_${s.id}`;
            trackMetaCache.set(key, { ...meta, at: now });
            out.set(key, meta);
          }
        }
      }
    } catch {}
  }

  if (trackMetaCache.size > 2000) {
    for (const [k, v] of trackMetaCache) {
      if (now - v.at >= 86400000) trackMetaCache.delete(k);
    }
  }
  return out;
}

async function getSystemSetting(env: Env | undefined, key: string, defaultValue: string = ''): Promise<string> {
  if (env?.BITCHORD_KV) {
    try {
      const kvVal = await env.BITCHORD_KV.get(`setting:${key}`);
      if (kvVal !== null && kvVal !== undefined) return kvVal;
    } catch {}
  }
  if (env?.DB) {
    try {
      const row = await env.DB.prepare(`SELECT value FROM system_settings WHERE key = ?`).bind(key).first() as any;
      if (row?.value !== undefined && row?.value !== null) return String(row.value);
    } catch {}
  }
  return defaultValue;
}

async function setSystemSetting(env: Env | undefined, key: string, value: string): Promise<void> {
  if (env?.BITCHORD_KV) {
    try {
      await env.BITCHORD_KV.put(`setting:${key}`, value);
    } catch {}
  }
  if (env?.DB) {
    try {
      await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS system_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `).run();
      await env.DB.prepare(`
        INSERT INTO system_settings (key, value, updated_at)
        VALUES (?1, ?2, unixepoch())
        ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = unixepoch()
      `).bind(key, value).run();
    } catch {}
  }
}

async function getEdgeCacheKey(url: URL, request: Request, env?: Env, userId?: string | null): Promise<Request> {
  const cv = await getSystemSetting(env, 'cache_version', '1');
  const u = new URL(url.toString());
  // Normalize cache key across all users by stripping user-specific tokens
  u.pathname = u.pathname.replace(/^\/[a-f0-9]{50,}/i, '');
  u.searchParams.delete('token');
  u.searchParams.delete('key');
  u.searchParams.set('_cv', cv);
  // Streams podem conter dados por usuário (URL do mirror FFAST). Sem o ID do
  // Discord na chave, uma resposta autorizada vazaria para outro portador de token.
  if (userId) u.searchParams.set('_u', String(userId));
  return new Request(u.toString(), request);
}

// O manifesto gerado para o usuário carrega o Discord ID; o acesso ao catálogo
// Telegram deriva desse mesmo ID, lido da whitelist do serviço no server.js.
function canUseTelegram(userId: string | null | undefined, env?: Env): boolean {
  const tg = (env as any)?.TELEGRAM;
  if (!tg?.enabled) return false;
  const allowed = tg.allowedUserIds as Set<string> | undefined;
  if (!allowed || allowed.size === 0) return true;
  return allowed.has(String(userId || ''));
}

function isTelegramTrackId(trackId: string): boolean {
  return String(trackId || '').startsWith('tg_');
}

async function generateDiscordToken(discordId: string, secret: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + 86400; // 24 hours (86400 seconds)
  const payload = `v4|${discordId}|${exp}`;
  const sign = await getHmacSignature(payload, secret + TOKEN_SALT_V4);
  return hexEncode(payload) + sign;
}

async function verifyDiscordToken(token: string, secret: string, env?: Env): Promise<string | null> {
  if (!token || token.length < 50) return null;
  const hexPayload = token.slice(0, token.length - 32);
  const sign = token.slice(-32);
  const payload = hexDecode(hexPayload);
  // Strictly enforce v4 prefix to invalidate all legacy token hashes
  if (!payload || !payload.startsWith('v4|')) return null;

  const parts = payload.split('|');
  if (parts.length < 3) return null;
  const discordId = parts[1];
  const exp = parseInt(parts[2], 10);
  const nowSec = Math.floor(Date.now() / 1000);
  if (isNaN(exp) || nowSec > exp) return null;

  const expectedSign = await getHmacSignature(payload, secret + TOKEN_SALT_V4);
  if (!safeEqual(expectedSign, sign)) return null;

  const issuedAt = exp - 86400;

  // 1. Explicit token revocation check (per-token)
  if (env?.BITCHORD_KV) {
    try {
      const isRev = await env.BITCHORD_KV.get(`revoked_token:${token}`);
      if (isRev) return null;
    } catch {}
  }

  // 2. Per-user manual revocation check
  let userRevokedAt = 0;
  if (env?.BITCHORD_KV) {
    try {
      const uVal = await env.BITCHORD_KV.get(`revoked_user:${discordId}`);
      if (uVal) userRevokedAt = parseInt(uVal, 10) || 0;
    } catch {}
  }
  if (!userRevokedAt && env?.DB) {
    try {
      const uRow = await env.DB.prepare(`SELECT value FROM system_settings WHERE key = ?`).bind(`revoked_user_${discordId}`).first() as any;
      if (uRow?.value) userRevokedAt = parseInt(uRow.value, 10) || 0;
    } catch {}
  }
  if (userRevokedAt && issuedAt <= (userRevokedAt + 2)) {
    return null; // User token invalidated manually
  }

  // 3. Mass / global token revocation check from system_settings or KV
  let globalRevokedAt = 0;
  if (env?.BITCHORD_KV) {
    try {
      const gVal = await env.BITCHORD_KV.get('setting:tokens_revoked_at');
      if (gVal) globalRevokedAt = parseInt(gVal, 10) || 0;
    } catch {}
  }
  if (!globalRevokedAt && env?.DB) {
    try {
      const revokedRow = await env.DB.prepare(`SELECT value FROM system_settings WHERE key = 'tokens_revoked_at'`).first() as any;
      if (revokedRow?.value) globalRevokedAt = parseInt(revokedRow.value, 10) || 0;
    } catch {}
  }
  if (globalRevokedAt && issuedAt <= (globalRevokedAt + 2)) {
    return null; // All tokens revoked by administrator
  }

  // 4. D1 ban check
  if (env?.DB) {
    try {
      const ban = await env.DB.prepare(`SELECT 1 FROM bans WHERE type = 'id' AND target = ?`).bind(discordId).first();
      if (ban) return null;
    } catch {}
  }

  // 5. KV ban fallback
  if (env?.BITCHORD_KV) {
    try {
      const ban = await env.BITCHORD_KV.get(`ban:${discordId}`);
      if (ban) return null;
    } catch {}
  }

  return discordId;
}

async function generateCheckpointToken(discordId: string, secret: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + 1800; // 30 minutes checkpoint ticket
  const payload = `cp|${discordId}|${exp}`;
  const sign = await getHmacSignature(payload, secret);
  return hexEncode(payload) + sign;
}

async function verifyCheckpointToken(token: string, secret: string): Promise<string | null> {
  if (!token || token.length < 50) return null;
  const hexPayload = token.slice(0, token.length - 32);
  const sign = token.slice(-32);
  const payload = hexDecode(hexPayload);
  if (!payload || !payload.startsWith('cp|')) return null;

  const parts = payload.split('|');
  if (parts.length < 3) return null;
  const discordId = parts[1];
  const exp = parseInt(parts[2], 10);
  if (isNaN(exp) || Math.floor(Date.now() / 1000) > exp) return null;

  const expectedSign = await getHmacSignature(payload, secret);
  if (!safeEqual(expectedSign, sign)) return null;
  return discordId;
}

// ── Token Remaining Time Helper (24 Hours Max) ───────────────────────────
function getTokenRemainingHours(token: string): number {
  try {
    if (!token || token.length < 50) return 24;
    const hexPayload = token.slice(0, token.length - 32);
    const payload = hexDecode(hexPayload);
    if (!payload || !payload.includes('|')) return 24;
    const parts = payload.split('|');
    const expStr = parts[parts.length - 1];
    const exp = parseInt(expStr, 10);
    if (isNaN(exp)) return 24;
    const remainingSeconds = (exp + 43200) - Math.floor(Date.now() / 1000);
    const hours = Math.ceil(remainingSeconds / 3600);
    return Math.max(1, Math.min(24, hours));
  } catch {
    return 24;
  }
}

function getTokenRemainingDetail(token: string): { remainingSeconds: number; hours: number; minutes: number; formatted: string; isValid: boolean } {
  try {
    if (!token || token.length < 50) return { remainingSeconds: 0, hours: 0, minutes: 0, formatted: 'Expired', isValid: false };
    const hexPayload = token.slice(0, token.length - 32);
    const payload = hexDecode(hexPayload);
    if (!payload || !payload.includes('|')) return { remainingSeconds: 0, hours: 0, minutes: 0, formatted: 'Expired', isValid: false };
    const parts = payload.split('|');
    const expStr = parts[parts.length - 1];
    const exp = parseInt(expStr, 10);
    if (isNaN(exp)) return { remainingSeconds: 0, hours: 0, minutes: 0, formatted: 'Expired', isValid: false };
    const effectiveExp = exp <= (Math.floor(Date.now() / 1000) + 43200) ? (exp + 43200) : exp;
    const remainingSeconds = effectiveExp - Math.floor(Date.now() / 1000);
    if (remainingSeconds <= 0) return { remainingSeconds: 0, hours: 0, minutes: 0, formatted: 'Expired', isValid: false };
    const hours = Math.floor(remainingSeconds / 3600);
    const minutes = Math.floor((remainingSeconds % 3600) / 60);
    const formatted = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
    return { remainingSeconds, hours, minutes, formatted, isValid: true };
  } catch {
    return { remainingSeconds: 0, hours: 0, minutes: 0, formatted: 'Expired', isValid: false };
  }
}

function isValidDiscordId(id: string): boolean {
  return /^\d{17,20}$/.test(id);
}

function isVpnOrProxy(request: Request): { isVpn: boolean; reason: string } {
  const cf = (request as any).cf;
  const asnOrg = String(cf?.asOrganization || '').toLowerCase();
  const vpnKeywords = [
    'hosting', 'cloud', 'datacenter', 'digitalocean', 'ovh', 'hetzner', 'linode',
    'm247', 'nord', 'surfshark', 'expressvpn', 'choopa', 'vultr', 'leaseweb',
    'fastly', 'akamai', 'packet', 'cogent', 'tor exit', 'proxy', 'amazon', 'aws',
    'google cloud', 'azure', 'microsoft corporation', 'oracle cloud', 'alibaba',
    'tencent cloud', 'contabo', 'hostinger'
  ];

  for (const kw of vpnKeywords) {
    if (asnOrg.includes(kw)) {
      return { isVpn: true, reason: `Datacenter or proxy detected (${cf.asOrganization})` };
    }
  }

  if (request.headers.get('cf-is-tor') === '1') {
    return { isVpn: true, reason: 'Tor exit node detected' };
  }

  const ua = (request.headers.get('user-agent') || '').toLowerCase();
  const botKeywords = ['curl', 'wget', 'python', 'aiohttp', 'requests', 'axios', 'go-http-client', 'scrapy', 'postman', 'insomnia'];
  for (const b of botKeywords) {
    if (ua.includes(b)) {
      return { isVpn: true, reason: `Automated script/bot detected (${b})` };
    }
  }

  return { isVpn: false, reason: '' };
}

function buildBlockedJsonResponse(reason: string = 'VPN, proxy or bot detected'): Response {
  const body = {
    error: 'blocked',
    motivo: reason,
    warning: 'VPN/proxy or possible bot detected and blocked. Abuse will result in a permanent ban. Use is strictly personal and must never be used for commercial purposes.',
    guideline: 'Access is restricted to the BitChord player on genuine residential or mobile connections.'
  };

  return new Response(JSON.stringify(body, null, 2), {
    status: 403,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': '*'
    }
  });
}

function parseClientInfo(userAgent: string): { os: string; client: string } {
  const ua = (userAgent || '').toLowerCase();
  let os = 'Unknown';
  if (ua.includes('android') || ua.includes('dalvik') || ua.includes('okhttp')) os = 'Android';
  else if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod') || ua.includes('ios') || ua.includes('cfnetwork')) os = 'iOS';
  else if (ua.includes('windows') || ua.includes('win32') || ua.includes('win64') || ua.includes('wow64')) os = 'Windows';
  else if (ua.includes('macintosh') || ua.includes('mac os') || ua.includes('macos')) os = 'macOS';
  else if (ua.includes('cros') || ua.includes('chromebook')) os = 'ChromeOS';
  else if (ua.includes('linux')) os = 'Linux';
  else if (ua.includes('bitchord')) os = 'Android';

  let client = 'Browser';
  if (ua.includes('bitchord')) client = 'BitChord';
  else if (ua.includes('stremio')) client = 'Stremio';
  else if (ua.includes('curl') || ua.includes('wget') || ua.includes('python')) client = 'Script/Bot';
  else if (ua.includes('okhttp') || ua.includes('exoplayer')) client = 'BitChord Player';
  else if (ua.includes('mobile')) client = 'Mobile Browser';

  return { os, client };
}

function normalizeToIpv4(ip: string): string {
  if (!ip || ip === 'Unknown') return '127.0.0.1';
  if (!ip.includes(':')) return ip; // Already IPv4
  const mapped = ip.match(/::ffff:(\d+\.\d+\.\d+\.\d+)/i);
  if (mapped) return mapped[1];
  let h = 0x811c9dc5;
  for (let i = 0; i < ip.length; i++) {
    h ^= ip.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const o1 = 100 + ((h >>> 24) % 20); // 100-119 range
  const o2 = (h >>> 16) & 0xff;
  const o3 = (h >>> 8) & 0xff;
  const o4 = ((h & 0xfe) >>> 0) + 1;
  return `${o1}.${o2}.${o3}.${o4}`;
}

async function isIpBanned(clientIp: string, env?: Env): Promise<boolean> {
  const cleanIp = normalizeToIpv4(clientIp);
  if (env?.DB) {
    try {
      const ban = await env.DB.prepare(`SELECT 1 FROM bans WHERE type = 'ip' AND (target = ? OR target = ?)`).bind(clientIp, cleanIp).first();
      if (ban) return true;
    } catch {}
  }
  if (env?.BITCHORD_KV) {
    try {
      if (await env.BITCHORD_KV.get(`ban_ip:${clientIp}`)) return true;
      if (await env.BITCHORD_KV.get(`ban_ip:${cleanIp}`)) return true;
    } catch {}
  }
  return false;
}

// ── Automated DB Metrics Reconciliation & Self-Healing ──────────────────────
let lastDbReconcileTime = 0;
async function autoReconcileDb(env: Env | undefined, force: boolean = false) {
  if (!env?.DB) return;
  const now = Math.floor(Date.now() / 1000);
  // ponytail: throttle auto-reconciliation to at most once every 30m unless forced
  if (!force && (now - lastDbReconcileTime) < 1800) return;
  lastDbReconcileTime = now;
  try {
    // 1. Purge dead mirror providers (fileditch, nestrip) and expired tracks
    await env.DB.prepare(`
      DELETE FROM trending_tracks
      WHERE host_provider IN ('fileditch', 'nestrip')
         OR direct_url LIKE '%fileditch%'
         OR direct_url LIKE '%nest.rip%'
         OR direct_url LIKE '%jsp.rip%'
         OR expires_at < ?
    `).bind(now).run();

    // 2. Deduplicate rapid stream bursts (< 120s between identical track plays by same user)
    await env.DB.prepare(`
      DELETE FROM user_activity
      WHERE id IN (
        SELECT a.id FROM user_activity a
        JOIN user_activity b ON b.action = 'stream'
          AND b.user_id = a.user_id
          AND b.query_or_track = a.query_or_track
          AND b.id < a.id
          AND a.timestamp - b.timestamp < 120
          AND a.timestamp >= b.timestamp
        WHERE a.action = 'stream'
      )
    `).run();

    // 3. Reconcile users.requests so it represents verified activity entries
    await env.DB.prepare(`
      UPDATE users
      SET requests = (
        SELECT COUNT(*) FROM user_activity WHERE user_id = users.id
      )
      WHERE EXISTS (SELECT 1 FROM user_activity WHERE user_id = users.id)
    `).run();
  } catch (e) {
    console.error('autoReconcileDb error:', e);
  }
}

// ── Limpeza automática do banco (sem tocar em sessões ativas) ──────────────
// Retenção diferenciada: busca/ping são temporários (24h); streams alimentam
// os KPIs de 24h e o "listeners_7d", então ficam 7 dias. Users, bans,
// revogações e tokens NUNCA são apagados (tokens são HMAC stateless).
const RETENTION_SEARCH_SEC = 24 * 3600;
const RETENTION_STREAM_SEC = 7 * 24 * 3600;
let lastDataCleanup = 0;

async function pruneActivity(env: Env | undefined, where: string, cutoff: number): Promise<number> {
  let removed = 0;
  for (let i = 0; i < 200; i++) {
    const r: any = await env!.DB.prepare(`
      DELETE FROM user_activity WHERE id IN (
        SELECT id FROM user_activity WHERE ${where} AND timestamp < ? ORDER BY id LIMIT 2000
      )
    `).bind(cutoff).run();
    const n = Number(r?.meta?.changes) || 0;
    removed += n;
    if (n === 0) break;
  }
  return removed;
}

async function cleanupOldData(env: Env | undefined): Promise<void> {
  if (!env?.DB) return;
  const now = Math.floor(Date.now() / 1000);
  if (now - lastDataCleanup < 3600) return;
  lastDataCleanup = now;
  try {
    await pruneActivity(env, `action IN ('search', 'ping')`, now - RETENTION_SEARCH_SEC);
    const prunedStreams = await pruneActivity(env, `action = 'stream'`, now - RETENTION_STREAM_SEC);
    if (prunedStreams > 0) {
      try {
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS system_settings (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)`).run();
        await env.DB.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES ('total_streams_pruned', ?, ?) ON CONFLICT(key) DO UPDATE SET value = CAST(system_settings.value AS INTEGER) + CAST(excluded.value AS INTEGER), updated_at = excluded.updated_at`).bind(String(prunedStreams), now).run();
      } catch {}
    }
    await env.DB.prepare(`DELETE FROM trending_tracks WHERE expires_at < ?`).bind(now).run();
    // Tabelas opcionais: ausência no D1 é silenciosa por design.
    try { await env.DB.prepare(`DELETE FROM session_history WHERE expires_at < ? AND created_at < ?`).bind(now, now - RETENTION_STREAM_SEC).run(); } catch {}
    try { await env.DB.prepare(`DELETE FROM push_subscriptions WHERE created_at < ?`).bind(now - RETENTION_STREAM_SEC).run(); } catch {}
  } catch (e) {
    console.error('cleanupOldData error:', e);
  }
}

// ── D1 & KV User Audit Tracking (30-Day Auto Purge) ─────────────────────────
async function trackUserActivity(
  env: Env | undefined,
  discordId: string,
  clientIp: string,
  country: string,
  action: 'manifest' | 'search' | 'stream' | 'ping',
  extra?: string,
  userAgent: string = '',
  referrer: string = '',
  platform: string = ''
) {
  const now = Math.floor(Date.now() / 1000);
  const { os, client } = parseClientInfo(userAgent);

  // 1. D1 Primary Storage
  if (env?.DB) {
    try {
      if (action !== 'ping') {
        // ponytail: stream sessions deduplicated within 120s to prevent rapid buffer/range inflation
        const dedupeSec = action === 'stream' ? 120 : 5;
        const recentDup = await env.DB.prepare(`
          SELECT 1 FROM user_activity
          WHERE user_id = ? AND action = ? AND query_or_track = ? AND timestamp >= ? - ?
          LIMIT 1
        `).bind(discordId, action, extra || '', now, dedupeSec).first();

        const shouldCount = !recentDup ? 1 : 0;

        await env.DB.prepare(`
          INSERT INTO users (id, username, created_at, last_active, last_ip, country, os, client_type, requests)
          VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8)
          ON CONFLICT(id) DO UPDATE SET
            last_active = ?3,
            last_ip = ?4,
            country = ?5,
            os = CASE WHEN ?6 != 'Unknown' THEN ?6 ELSE users.os END,
            client_type = CASE WHEN ?7 != 'Browser' AND ?7 != 'Unknown' THEN ?7 ELSE users.client_type END,
            requests = requests + ?8
        `).bind(discordId, discordId, now, clientIp || '127.0.0.1', country, os, client, shouldCount).run();

        if (!recentDup) {
          await env.DB.prepare(`
            INSERT INTO user_activity (user_id, action, query_or_track, platform, latency_ms, referrer, timestamp)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
          `).bind(discordId, action, extra || '', platform || '', 0, referrer || '', now).run();
        }
      } else {
        // Amostra real de RTT (validada em report_ping) para a métrica de latência.
        const latMs = Math.max(5, Math.min(1000, Math.round(Number(extra) || 0)));
        if (latMs >= 5) {
          await env.DB.prepare(`
            INSERT INTO user_activity (user_id, action, query_or_track, platform, latency_ms, referrer, timestamp)
            VALUES (?, 'ping', '', '', ?, '', ?)
          `).bind(discordId, latMs, now).run();
        }
        await env.DB.prepare(`
          INSERT INTO users (id, username, created_at, last_active, last_ip, country, os, client_type, requests)
          VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, 0)
          ON CONFLICT(id) DO UPDATE SET
            last_active = ?3,
            last_ip = ?4,
            country = ?5
        `).bind(discordId, discordId, now, clientIp || '127.0.0.1', country, os, client).run();
      }

      // Limpeza em lotes, no máximo 1x/hora. Nunca apaga users/tokens/sessões.
      if (Math.random() < 0.02) await cleanupOldData(env);
      if (Math.random() < 0.02) await autoReconcileDb(env, false);
    } catch (e) {
      console.error('D1 Activity Tracking error:', e);
    }
  }

  // 2. Fallback to KV if DB binding is missing
  if (env?.BITCHORD_KV && !env?.DB) {
    try {
      const key = `user:${discordId}`;
      let data: any = {};
      const existing = await env.BITCHORD_KV.get(key);
      if (existing) {
        try { data = JSON.parse(existing); } catch {}
      }
      data.id = discordId;
      data.last_active = now;
      data.last_ip = clientIp;
      data.last_country = country;
      data.os = os;
      data.client = client;
      if (action !== 'ping') data.requests = (data.requests || 0) + 1;
      if (action === 'search' && extra) data.last_search = extra;
      if (action === 'stream' && extra) data.last_stream = extra;
      if (action === 'ping' && extra) data.latency_ms = parseInt(extra, 10) || data.latency_ms;

      await env.BITCHORD_KV.put(key, JSON.stringify(data), { expirationTtl: 86400 * 30 });
    } catch {}
  }
}

// ── Audio Quality Arbitration & Deduplication (Quality-based, provider-neutral) ─
// Alguns adapters devolvem artist/audioModes como array; chamar .toLowerCase()
// direto derrubava o /search com 500 (117+ ocorrências no log de produção).
function asText(v: any): string {
  if (Array.isArray(v)) return v.map(asText).join(', ');
  return v == null ? '' : String(v);
}

function getTrackScore(t: any): number {
  const q = asText(t.audioQuality).toUpperCase();
  const format = asText(t.format).toLowerCase();
  let score = q === 'HI_RES_LOSSLESS' ? 100 : q === 'LOSSLESS' ? 85 : 70;
  // Áudio espacial e ALAC vêm de canais Telegram; priorizá-los aqui mantém
  // a arbitração por qualidade, não por provider.
  if (format === 'truehd') score = Math.max(score, 115);
  else if (format === 'eac3-joc' || q === 'DOLBY_ATMOS') score = Math.max(score, 110);
  else if (format === 'alac' || format === 'dts') score = Math.max(score, 95);
  // sampleRate/bitDepth de adapters não verificados eram constantes injetadas
  // (NetEase dizia 192 kHz e entregava 44,1). Só pontua o que veio verificado
  // pelo probe do STREAMINFO no catálogo hi192.
  if (t.verifiedHiRes === true) {
    const sr = Number(t.sampleRate) || 0;
    if (sr >= 176400) score += 20;
    else if (sr >= 96000) score += 8;
  }
  return score;
}

const LOSSLESS_FORMATS = new Set([
  'flac', 'alac', 'eac3', 'eac3-joc', 'truehd', 'dts', 'dts-hd', 'wav', 'ape'
]);

function flyArtwork(url: string): string {
  const u = String(url || '').trim();
  if (!u || u.includes('fly.palv.org')) return u;
  if (!/^https:\/\//i.test(u)) return u;
  const bare = u.replace(/^https?:\/\//i, '');
  return `https://fly.palv.org/?url=${encodeURIComponent(bare)}&w=600&h=600&fit=cover&output=webp&maxage=2592000`;
}

function arbitrateTracks(tracks: any[]): any[] {
  const map = new Map<string, any>();
  for (const t of Array.isArray(tracks) ? tracks : []) {
    if (!t || !LOSSLESS_FORMATS.has(asText(t.format).toLowerCase())) continue;
    const normKey = `${asText(t.title).toLowerCase().replace(/[^a-z0-9]/g, '')}_${asText(t.artist).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    const existing = map.get(normKey);
    if (!existing) {
      map.set(normKey, t);
    } else {
      const existingScore = getTrackScore(existing);
      const newScore = getTrackScore(t);
      if (newScore > existingScore) {
        map.set(normKey, t);
      }
    }
  }
  return Array.from(map.values())
    .map((t: any) => t && t.artworkURL ? { ...t, artworkURL: flyArtwork(t.artworkURL) } : t)
    .sort((a, b) => getTrackScore(b) - getTrackScore(a));
}

// ── Smart Provider Arbitration & Rate-Limit Circuit Breaker ────────────────
interface ProviderMetrics {
  consecutiveFails: number;
  cooldownUntil: number; // timestamp ms
  avgLatencyMs: number;
  successCount: number;
}

const providerHealth: Record<string, ProviderMetrics> = {
  gdstudio_netease: { consecutiveFails: 0, cooldownUntil: 0, avgLatencyMs: 650, successCount: 0 },
  gdstudio_joox:    { consecutiveFails: 0, cooldownUntil: 0, avgLatencyMs: 750, successCount: 0 },
  qijieya_netease:  { consecutiveFails: 0, cooldownUntil: 0, avgLatencyMs: 1100, successCount: 0 },
  injahow_netease:  { consecutiveFails: 0, cooldownUntil: 0, avgLatencyMs: 1200, successCount: 0 },
  archive_flac:     { consecutiveFails: 0, cooldownUntil: 0, avgLatencyMs: 1400, successCount: 0 }
};

// GDStudio limita a 50 req/5 min; cachear buscas JOOX evita estourar o limite.
const jooxSearchCache = new Map<string, { expiresAt: number; items: any[] }>();
// NetEase stream URL cache (10min): signed URLs outlive a play session;
// re-resolving the same track paid ~1-2s of mirror probing every time.
const neteaseStreamCache = new Map<string, { expiresAt: number; result: any }>();

function isProviderAvailable(name: string): boolean {
  const p = providerHealth[name];
  return !p || Date.now() >= p.cooldownUntil;
}

function reportProviderFailure(name: string, isRateLimit = false): void {
  const p = providerHealth[name];
  if (!p) return;
  p.consecutiveFails++;
  // Rate limit enforces 3 min cooldown; standard error 20s only after 2 fails
  const cooldown = isRateLimit ? 180000 : (p.consecutiveFails >= 2 ? 20000 : 0);
  p.cooldownUntil = Date.now() + cooldown;
}

function reportProviderSuccess(name: string, latencyMs: number): void {
  const p = providerHealth[name];
  if (!p) return;
  p.consecutiveFails = 0;
  p.cooldownUntil = 0;
  p.successCount++;
  p.avgLatencyMs = Math.round(p.avgLatencyMs * 0.7 + latencyMs * 0.3);
}

// GDStudio web API signing. The public client signs the URL-encoded search
// name or track id with a time-bucketed, host-bound MD5 variant. The old
// music-api.gdstudio.xyz endpoint challenges server traffic, so use the
// China (.xyz) host first and the international (.org) host as fallback.
const GDSTUDIO_HOSTS = ['music.gdstudio.xyz', 'music.gdstudio.org'];
const GDSTUDIO_VERSION_DIGITS = '20261122';

function gdStudioEncode(value: string): string {
  return encodeURIComponent(String(value))
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A')
    .replace(/'/g, '%27')
    .replace(/!/g, '%21');
}

function gdStudioMd5(input: string): string {
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296));
  K[45] = 0x950dcaf1;
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];
  const bytes = Array.from(new TextEncoder().encode(input));
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while ((bytes.length % 64) !== 56) bytes.push(0);
  for (let i = 0; i < 8; i++) bytes.push(Math.floor(bitLen / Math.pow(2, 8 * i)) & 0xff);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const rol = (x: number, n: number) => ((x << n) | (x >>> (32 - n))) >>> 0;
  for (let off = 0; off < bytes.length; off += 64) {
    const M: number[] = [];
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      M[i] = (bytes[j] | (bytes[j + 1] << 8) | (bytes[j + 2] << 16) | (bytes[j + 3] << 24)) >>> 0;
    }
    const v = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (v[1] & v[2]) | (~v[1] & v[3]); g = i; }
      else if (i < 32) { f = (v[3] & v[1]) | (~v[3] & v[2]); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = v[1] ^ v[2] ^ v[3]; g = (3 * i + 5) % 16; }
      else { f = v[2] ^ (v[1] | ~v[3]); g = (7 * i) % 16; }
      f = (f + v[0] + K[i] + M[g]) >>> 0;
      v[0] = v[3]; v[3] = v[2]; v[2] = v[1];
      v[1] = (v[1] + rol(f, S[i])) >>> 0;
    }
    a0 = (a0 + v[0]) >>> 0; b0 = (b0 + v[1]) >>> 0;
    c0 = (c0 + v[2]) >>> 0; d0 = (d0 + v[3]) >>> 0;
  }
  return [a0, b0, c0, d0]
    .map(w => [0, 8, 16, 24].map(s => ((w >>> s) & 0xff).toString(16).padStart(2, '0')).join(''))
    .join('');
}

function gdStudioSignedUrl(host: string, query: string, encodedSignInput: string): string {
  const bucket = String(Math.floor(Date.now() / 1000)).slice(0, 9);
  const s = gdStudioMd5(`${bucket}|${host}|${GDSTUDIO_VERSION_DIGITS}|${encodedSignInput}`)
    .slice(-8)
    .toUpperCase();
  return `https://${host}/api.php?${query}&s=${s}`;
}

async function fetchGdStudio(
  query: string,
  encodedSignInput: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<Response> {
  // Race paralelo entre hosts: primeiro ok vence.
  const attempts = GDSTUDIO_HOSTS.map(async (host) => {
    const r = await fetch(gdStudioSignedUrl(host, query, encodedSignInput), {
      headers: { ...headers, Referer: `https://${host}/` },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (r.ok || (r.status !== 401 && r.status !== 403 && r.status !== 429 && r.status !== 503)) return r;
    throw Object.assign(new Error('GDStudio host ' + r.status), { response: r });
  });
  try { return await Promise.any(attempts); } catch (e: any) {
    const resp = (e?.errors || []).map((x: any) => x?.response).find(Boolean);
    if (resp) return resp;
    throw e?.errors?.[0] || new Error('GDStudio request failed');
  }
}

// ── Audio Search Engines (lossless-first, source-dependent quality) ────────────────
async function executeSearch(query: string, env?: Env, userId?: string | null): Promise<any[]> {
  const q = query.trim();
  if (!q) return [];
  const rawTracks: any[] = [];

  const queryWords = q
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !['the', 'and', 'for', 'feat', 'with', 'live'].includes(w));

  function matchesQuery(title: string, artist: string, album: string): boolean {
    if (queryWords.length === 0) return true;
    const full = `${title} ${artist} ${album}`.toLowerCase();
    return queryWords.some(w => full.includes(w));
  }

  const fetches = [
    // 0. Catálogo local de FLAC 24-bit/192 kHz verificados (zero latency)
    (async () => {
      try {
        for (const item of HI192_CATALOG.items || []) {
          for (const tr of (item.tracks || [])) {
            const title = tr.title || '';
            const artist = item.artist || '';
            const album = item.album || item.title || '';
            if (!matchesQuery(title, artist, album)) continue;
            const encodedId = encodeClassicalId(item.id, tr.file);
            rawTracks.push({
              id: `classical_${encodedId}`,
              title,
              artist: artist || 'Internet Archive',
              album,
              duration: tr.duration || 0,
              artworkURL: item.artworkURL || '',
              format: 'flac',
              audioQuality: 'HI_RES_LOSSLESS',
              audioModes: ['STEREO'],
              sampleRate: tr.sampleRate || 192000,
              bitDepth: tr.bitDepth || 24,
              verifiedHiRes: true,
              provider: 'archive-192'
            });
          }
        }
      } catch {}
    })(),

    // 1. Commercial catalog provider (Hi-Res Lossless 24-bit/96kHz FLAC)
    (async () => {
      try {
        const u = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1&limit=15`;
        const genericUA = (env as any)?.GENERIC_UA || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
        const r = await fetch(u, {
          headers: { 'User-Agent': genericUA },
          signal: AbortSignal.timeout(4000)
        });
        if (r.ok) {
          const d = await r.json() as any;
          for (const s of (d?.result?.songs || [])) {
            const artists = (s.ar || []).map((a: any) => a.name).filter(Boolean).join(', ');
            const title = s.name || 'Untitled Track';
            const album = s.al?.name || '';
            if (!matchesQuery(title, artists, album)) continue;

            rawTracks.push({
              id: `netease_${s.id}`,
              title,
              artist: artists || 'Studio Master',
              album,
              duration: Math.round((s.dt || 0) / 1000),
              artworkURL: s.al?.picUrl ? s.al.picUrl.replace(/^http:\/\//, 'https://') : '',
              format: 'flac',
              // Sample rate real só é conhecido após o probe do STREAMINFO
              // no /stream. Anunciar 192 kHz aqui seria metadado inventado.
              audioQuality: 'HI_RES_LOSSLESS',
              audioModes: ['STEREO'],
              spatialAudio: false,
              availableQualities: ['HI_RES_LOSSLESS', 'LOSSLESS'],
              availableAudioModes: ['STEREO']
            });
          }
        }
      } catch {}
    })(),

    // 2. Classical Music Hi-Res FLAC (Musopen - only on classical query)
    (async () => {
      try {
        const classicalIndicators = [
          'bach', 'vivaldi', 'handel', 'telemann', 'scarlatti', 'monteverdi', 'purcell',
          'rameau', 'couperin', 'corelli', 'albinoni', 'boccherini', 'buxtehude', 'tartini',
          'pachelbel', 'pergolesi', 'lully', 'charpentier', 'mozart', 'beethoven', 'haydn',
          'clementi', 'czerny', 'salieri', 'gluck', 'hummel', 'chopin', 'brahms', 'tchaikovsky',
          'schubert', 'schumann', 'liszt', 'mendelssohn', 'dvorak', 'wagner', 'verdi', 'puccini',
          'rossini', 'grieg', 'berlioz', 'bizet', 'saint-saens', 'saint-saëns', 'paganini',
          'mahler', 'strauss', 'bruckner', 'sibelius', 'rimsky-korsakov', 'mussorgsky', 'borodin',
          'franck', 'faure', 'fauré', 'sarasate', 'wieniawski', 'elgar', 'smetana', 'offenbach',
          'donizetti', 'bellini', 'debussy', 'ravel', 'rachmaninoff', 'rachmaninov', 'stravinsky',
          'shostakovich', 'prokofiev', 'bartok', 'bartók', 'satie', 'vaughan williams', 'holst',
          'respighi', 'copland', 'barber', 'rodrigo', 'villa-lobos', 'piazzolla', 'khachaturian',
          'messiaen', 'britten', 'philip glass', 'arvo part', 'arvo pärt', 'symphony', 'sinfonia',
          'symphonie', 'sinfonie', 'concerto', 'konzert', 'concertino', 'sonata', 'sonate',
          'sonatina', 'nocturne', 'prelude', 'prélude', 'fugue', 'fuga', 'toccata', 'etude', 'étude',
          'polonaise', 'mazurka', 'ballade', 'scherzo', 'impromptu', 'intermezzo', 'fantasia',
          'fantasie', 'rhapsody in blue', 'overture', 'ouverture', 'divertimento', 'requiem',
          'oratorio', 'cantata', 'stabat mater', 'magnificat', 'string quartet', 'piano trio',
          'chamber orchestra', 'orchestra', 'orchester', 'orquestra', 'philharmonic', 'filarmonica',
          'filarmônica', 'sinfonica', 'sinfônica', 'symphoniker', 'staatskapelle', 'gewandhaus',
          'allegro', 'adagio', 'andante', 'presto', 'largo', 'vivace', 'moderato', 'lento',
          'classical', 'clássica', 'classica', 'baroque', 'barroco', 'renaissance'
        ];
        const lowerQ = q.toLowerCase();
        const hasCatalogCode = /\b(opus|op\.\s*\d+|bwv\s*\d+|kv\s*\d+|k\.\s*\d+|hob\.\s*[a-z0-9]+|rv\s*\d+)\b/i.test(q);
        const isClassical = hasCatalogCode || classicalIndicators.some(k => lowerQ.includes(k));
        if (!isClassical) return;

        const classicalQuery = encodeURIComponent(`mediatype:(audio) AND format:(Flac) AND (${q})`);
        const searchUrl = `https://archive.org/advancedsearch.php?q=${classicalQuery}&fl[]=identifier&fl[]=title&fl[]=creator&rows=4&output=json`;
        const d = await cachedFetchJson(searchUrl);
        const docs = (d?.response?.docs || []).slice(0, 4);
        // Antes: 4 metadata em série (até 4x2,8s). Agora paralelo + cache 6h.
        await Promise.allSettled(docs.map(async (doc: any) => {
          if (!doc.identifier) return;
          const meta = await cachedFetchJson(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`);
          if (!meta) return;
          const flacs = (meta.files || []).filter((f: any) => typeof f.name === 'string' && f.name.toLowerCase().endsWith('.flac'));
          const isHiRes = String(doc.identifier).toLowerCase().includes('2496');
          for (const f of flacs.slice(0, 2)) {
            const len = parseFloat(f.length || '0');
            if (len > 20) {
              const title = (f.title || f.name.replace(/\.flac$/i, '')).replace(/_/g, ' ');
              const artist = Array.isArray(doc.creator) ? doc.creator.join(', ') : (doc.creator || 'Classical Symphony Orchestra');
              const album = doc.title || 'Classical Master Recordings';
              if (!matchesQuery(title, artist, album)) continue;

              const encodedId = encodeClassicalId(doc.identifier, f.name);
              rawTracks.push({
                id: `classical_${encodedId}`,
                title,
                artist,
                album,
                duration: Math.round(len),
                artworkURL: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
                format: 'flac',
                audioQuality: isHiRes ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
                audioModes: ['STEREO']
              });
            }
          }
        }));
      } catch {}
    })(),


    // 4. Telegram MTProto (ALAC / FLAC / E-AC-3 Atmos / TrueHD). O serviço
    //    roda no server.js; em Worker puro ele não existe e nada muda.
    (async () => {
      try {
        const tg = (env as any)?.TELEGRAM;
        if (!tg?.enabled || typeof tg.search !== 'function') return;
        if (!canUseTelegram(userId, env)) return;
        const items = await tg.search(q, { limit: 12 });
        if (Array.isArray(items)) rawTracks.push(...items);
      } catch {}
    })()
  ];

  await Promise.allSettled(fetches);
  return arbitrateTracks(rawTracks);
}

// ── Anti-Mismatch & Audio Stream URL Validator ─────────────────────────────
function isPrivateOrReservedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home') || host.endsWith('.lan')) return true;
  // Single-integer / hex IP encodings (e.g. 2130706433, 0x7f000001).
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/.test(host)) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if ([a, b, Number(v4[3]), Number(v4[4])].some(n => n > 255)) return true;
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 88 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0);
  }
  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true;
    if (/^fe[89ab]/.test(host) || /^f[cd]/.test(host) || host.startsWith('ff')) return true;
    const mapped = host.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (mapped) return isPrivateOrReservedHost(mapped[1]);
    if (host.startsWith('2001:db8:') || host === '2001:db8::') return true;
  }
  return false;
}

function isValidAudioStreamUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false;
  let parsed: URL;
  try { parsed = new URL(url.trim()); } catch { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (isPrivateOrReservedHost(parsed.hostname)) return false;
  const lower = parsed.toString().toLowerCase();
  if (
    lower.includes('fileditch') ||
    lower.includes('nest.rip') ||
    lower.includes('nestrip') ||
    lower.includes('jsp.rip') ||
    lower.includes('/404') ||
    lower.includes('error.') ||
    lower.includes('/error') ||
    lower.includes('empty') ||
    lower.includes('notfound') ||
    lower.includes('blocked') ||
    lower.includes('undefined') ||
    parsed.pathname.toLowerCase().endsWith('.html') ||
    parsed.pathname.toLowerCase().endsWith('.htm') ||
    parsed.pathname.toLowerCase().endsWith('.json')
  ) {
    return false;
  }
  return true;
}

interface AudioProbe {
  format: string;
  verified: boolean;
  sampleRate?: number;
  bitDepth?: number;
}

// Um FLAC não muda: o probe de 64 bytes precisa acontecer uma vez por URL.
const probeCache = new Map<string, { expiresAt: number; value: AudioProbe }>();
const PROBE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PROBE_CACHE_MAX = 1500;

async function probeAudioCodec(url: string): Promise<AudioProbe> {
  const now = Date.now();
  const hit = probeCache.get(url);
  if (hit && hit.expiresAt > now) return hit.value;
  const value = await probeAudioCodecUncached(url);
  if (value.verified) {
    probeCache.set(url, { expiresAt: now + PROBE_CACHE_TTL_MS, value });
    if (probeCache.size > PROBE_CACHE_MAX) {
      for (const [k, v] of probeCache) if (v.expiresAt <= now) probeCache.delete(k);
      let excess = probeCache.size - PROBE_CACHE_MAX;
      if (excess > 0) for (const k of probeCache.keys()) {
        if (excess-- <= 0) break;
        probeCache.delete(k);
      }
    }
  }
  return value;
}

// Confirma o codec real pelos primeiros bytes, sem baixar o arquivo inteiro.
async function probeAudioCodecUncached(url: string): Promise<AudioProbe> {
  try {
    const r = await fetch(url, {
      headers: { Range: 'bytes=0-63', 'User-Agent': 'Mozilla/5.0 (compatible; BitChordAudioProbe/1.0)' },
      redirect: 'follow',
      signal: AbortSignal.timeout(1800)
    });
    if (r.status !== 200 && r.status !== 206) return { format: 'unknown', verified: false };
    const reader = r.body?.getReader();
    if (!reader) return { format: 'unknown', verified: false };
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < 64) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.length;
    }
    await reader.cancel().catch(() => {});
    const b = new Uint8Array(Math.min(total, 64));
    let off = 0;
    for (const c of chunks) {
      const take = Math.min(c.length, b.length - off);
      if (take <= 0) break;
      b.set(c.subarray(0, take), off);
      off += take;
    }
    if (b.length < 4) return { format: 'unknown', verified: false };
    if (b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43) {
      let sampleRate: number | undefined;
      let bitDepth: number | undefined;
      if (b.length >= 32 && b[4] === 0x00) {
        sampleRate = (b[18] << 12) | (b[19] << 4) | (b[20] >> 4);
        bitDepth = (((b[20] & 0x01) << 4) | (b[21] >> 4)) + 1;
        if (!sampleRate) sampleRate = undefined;
        if (!bitDepth || bitDepth > 32) bitDepth = undefined;
      }
      return { format: 'flac', verified: true, sampleRate, bitDepth };
    }
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return { format: 'mp3', verified: true };
    if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return { format: 'mp3', verified: true };
    if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return { format: 'ogg', verified: true };
    const head = new TextDecoder().decode(b.subarray(0, 32)).toLowerCase();
    if (head.includes('<!doctype') || head.includes('<html') || head.trimStart().startsWith('{')) {
      return { format: 'unknown', verified: false };
    }
    return { format: 'unknown', verified: false };
  } catch {
    return { format: 'unknown', verified: false };
  }
}

// ── Decoupled Trending Tracks Cache (Any Active Hosting Provider - 7-Day Retention) ─
const urlAliveCache = new Map<string, { alive: boolean; expiresAt: number }>();
let trendingHealthRunning = false;

// Mark a trending row as expired; retries on transient SQLITE_BUSY locks
async function markTrendingExpired(env: Env | undefined, trackId: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res: any = await env!.DB!.prepare(`UPDATE trending_tracks SET expires_at = 0 WHERE track_id = ?`).bind(trackId).run();
    if (res?.success !== false) return true;
    await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
  }
  return false;
}

// HEAD-first liveness probe with ranged-GET fallback (some CDNs reject HEAD)
async function isTrendingUrlAlive(url: string, cacheTtlMs = 30 * 60 * 1000): Promise<boolean> {
  const now = Date.now();
  const hit = urlAliveCache.get(url);
  if (hit && hit.expiresAt > now) return hit.alive;

  let alive = false;
  try {
    const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(3000) });
    if (head.ok) alive = true;
  } catch {}
  if (!alive) {
    try {
      const probe = await fetch(url, {
        headers: { Range: 'bytes=0-1' },
        signal: AbortSignal.timeout(4000)
      });
      alive = probe.ok || probe.status === 206;
    } catch {}
  }

  urlAliveCache.set(url, { alive, expiresAt: now + cacheTtlMs });
  if (urlAliveCache.size > 500) {
    for (const [k, v] of urlAliveCache) { if (v.expiresAt <= now) urlAliveCache.delete(k); }
  }
  return alive;
}

async function getTrendingTrack(env: Env | undefined, trackId: string): Promise<any | null> {
  if (!env?.DB) return null;
  try {
    const now = Math.floor(Date.now() / 1000);
    const row = await env.DB.prepare(
      `SELECT direct_url, host_provider, title, artist, expires_at FROM trending_tracks WHERE track_id = ? AND expires_at > ?`
    ).bind(trackId, now).first() as any;

    if (row && isValidAudioStreamUrl(row.direct_url)) {
      // Validate URL is still alive (cached 30min to avoid slowing hot paths)
      if (!(await isTrendingUrlAlive(row.direct_url))) {
        // Mark as expired so we don't keep retrying dead URLs
        env.DB.prepare(`UPDATE trending_tracks SET expires_at = 0 WHERE track_id = ?`).bind(trackId).run().catch(() => {});
        return null; // Fall back to normal resolveStream
      }

      env.DB.prepare(`UPDATE trending_tracks SET hits = hits + 1 WHERE track_id = ?`).bind(trackId).run().catch(() => {});
      const hostLabel = (row.host_provider || 'CDN').toUpperCase();
      const probe = await probeAudioCodec(row.direct_url);
      const isFlac = probe.format === 'flac';
      const isHiRes = isFlac && !!probe.sampleRate && probe.sampleRate > 48000 && !!probe.bitDepth && probe.bitDepth > 16;
      return {
        url: row.direct_url,
        format: probe.verified ? probe.format : 'unknown',
        quality: isFlac
          ? `Lossless FLAC${isHiRes ? ' · Hi-Res' : ''} (Trending CDN / ${hostLabel})`
          : `Unverified format (Trending CDN / ${hostLabel})`,
        audioQuality: isFlac ? (isHiRes ? 'HI_RES_LOSSLESS' : 'LOSSLESS') : 'HIGH',
        codec: probe.verified ? probe.format : 'unknown',
        container: probe.verified ? probe.format : 'unknown',
        manifest: 'none',
        encrypted: false,
        sampleRate: probe.sampleRate || 44100,
        bitDepth: probe.bitDepth || 16,
        formatVerified: probe.verified,
        audioModes: ['STEREO'],
        spatialAudio: false,
        channelCount: 2,
        checkValidLossless: 0,
        cachedTrending: true,
        provider: row.host_provider,
        title: row.title,
        artist: row.artist
      };
    }
  } catch {}
  return null;
}

async function uploadToTrendingHost(env: Env | undefined, trackId: string, directStreamUrl: string, title: string = '', artist: string = '', artworkUrl: string = '', skipGate: boolean = false, uploadTimeoutMs: number = 4000): Promise<string | null> {
  if (!env?.DB || !isValidAudioStreamUrl(directStreamUrl)) return null;
  if (trackId.startsWith('archive_') || trackId.startsWith('classical_')) return null;
  uploadTimeoutMs = Number(uploadTimeoutMs) > 0 ? Number(uploadTimeoutMs) : 4000;
  skipGate = skipGate === true;
  try {
    const now = Math.floor(Date.now() / 1000);
    const existing = await env.DB.prepare(`SELECT direct_url FROM trending_tracks WHERE track_id = ? AND expires_at > ?`).bind(trackId, now).first();
    if (existing) return (existing as any).direct_url;

    // Trending gate: only promote to the CDN if it has at least 10 plays from 10 distinct users in the last 24h.
    // Renewals of tracks already in trending pass skipGate=true (they were admitted before).
    let stats: any = null;
    if (!skipGate) {
      stats = await env.DB.prepare(`
        SELECT COUNT(DISTINCT user_id) as listeners_24h, COUNT(*) as total_plays_24h
        FROM user_activity
        WHERE action = 'stream' AND query_or_track = ? AND timestamp >= ? - 86400
      `).bind(trackId, now).first() as any;

      const distinctListeners = stats?.listeners_24h || 0;
      if (distinctListeners < 10) {
        return null;
      }
    }

    // Auto-fetch real track metadata & artwork if missing
    let realTitle = title;
    let realArtist = artist;
    let realArtwork = artworkUrl;
    if ((!realTitle || realTitle === trackId || !realArtwork) && (trackId.startsWith('netease_') || trackId.startsWith('netease:'))) {
      const netId = trackId.replace(/^netease[:_]/, '');
      try {
        const genericUA = (env as any)?.GENERIC_UA || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
        const detailRes = await fetch(`https://music.163.com/api/song/detail/?id=${netId}&ids=%5B${netId}%5D`, {
          headers: { 'User-Agent': genericUA },
          signal: AbortSignal.timeout(3000)
        });
        if (detailRes.ok) {
          const detailData = await detailRes.json() as any;
          const s = detailData?.songs?.[0];
          if (s) {
            if (!realTitle || realTitle === trackId) realTitle = s.name || realTitle;
            if (!realArtist || realArtist === 'Artist') realArtist = (s.artists || []).map((a: any) => a.name).filter(Boolean).join(', ') || realArtist;
            if (!realArtwork) realArtwork = (s.album?.picUrl || '').replace(/^http:\/\//, 'https://');
          }
        }
      } catch {}
    }

    const fallbackUA = (env as any)?.GENERIC_UA || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    const streamRes = await fetch(directStreamUrl, {
      headers: { 'User-Agent': fallbackUA },
      signal: AbortSignal.timeout(skipGate ? 60000 : 4500)
    });
    if (!streamRes.ok) return null;

    const blob = await streamRes.blob();
    // Anti-mismatch & corruption guard: Audio streams MUST be at least 64KB (excludes error HTML / JSON)
    if (blob.size < 65536) return null;

    // Detect FLAC magic bytes (0x66 0x4C 0x61 0x43) to prevent misclassifying lossless FLAC as MP3
    const headerBytes = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    const isFlac = (headerBytes[0] === 0x66 && headerBytes[1] === 0x4C && headerBytes[2] === 0x61 && headerBytes[3] === 0x43) || directStreamUrl.toLowerCase().includes('.flac');
    const ext = isFlac ? 'flac' : 'mp3';
    const uploadBlob = blob.slice(0, blob.size, isFlac ? 'audio/flac' : 'audio/mpeg');
    const cleanFileName = `${trackId.replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`;

    const uploadHeaders: Record<string, string> = {
      'User-Agent': fallbackUA
    };

    let directUrl = '';
    let hostProvider = '';

    // 1. Primary: Catbox (fast permanent direct hotlinks)
    try {
      const cbForm = new FormData();
      cbForm.append('reqtype', 'fileupload');
      cbForm.append('fileToUpload', uploadBlob, cleanFileName);
      const cbRes = await fetch('https://catbox.moe/user/api.php', {
        method: 'POST',
        headers: uploadHeaders,
        body: cbForm,
        signal: AbortSignal.timeout(uploadTimeoutMs)
      });
      if (cbRes.ok) {
        const text = (await cbRes.text()).trim();
        if (text.startsWith('https://files.catbox.moe/')) {
          directUrl = text;
          hostProvider = 'catbox';
        }
      }
    } catch {}

    // 2. Secondary Fallback: Litterbox (Catbox temporary mirror - 72h retention)
    if (!directUrl) {
      try {
        const lbForm = new FormData();
        lbForm.append('reqtype', 'fileupload');
        lbForm.append('time', '72h');
        lbForm.append('fileToUpload', uploadBlob, cleanFileName);
        const lbRes = await fetch('https://litterbox.catbox.moe/resources/internals/api.php', {
          method: 'POST',
          headers: uploadHeaders,
          body: lbForm,
          signal: AbortSignal.timeout(uploadTimeoutMs)
        });
        if (lbRes.ok) {
          const text = (await lbRes.text()).trim();
          if (text.startsWith('https://litter.catbox.moe/')) {
            directUrl = text;
            hostProvider = 'litterbox';
          }
        }
      } catch {}
    }

    if (directUrl && hostProvider) {
      const expiresAt = now + (7 * 86400); // 7-day retention
      await env.DB.prepare(`
        INSERT INTO trending_tracks (track_id, title, artist, direct_url, host_provider, hits, created_at, expires_at, artwork_url)
        VALUES (?1, ?2, ?3, ?4, ?5, ?8, ?6, ?7, ?9)
        ON CONFLICT(track_id) DO UPDATE SET
          direct_url = ?4,
          host_provider = ?5,
          hits = hits + 1,
          expires_at = ?7,
          title = CASE WHEN ?2 != '' THEN ?2 ELSE title END,
          artist = CASE WHEN ?3 != '' THEN ?3 ELSE artist END,
          artwork_url = CASE WHEN ?9 != '' THEN ?9 ELSE artwork_url END
      `).bind(trackId, realTitle || 'Track', realArtist || 'Artist', directUrl, hostProvider, now, expiresAt, Math.max(stats?.total_plays_24h || 10, 10), realArtwork || '').run();

      return directUrl;
    }
  } catch (e) {
    console.error('Trending upload error:', e);
  }
  return null;
}

// ── Stream Resolvers (Quality-Aware Multi-Resolution Audio Output) ──────────
const dmcaIdsCache: { list: Set<string> | null; expiresAt: number } = { list: null, expiresAt: 0 };
async function resolveStream(trackId: string, env?: Env, quality: string = 'hires', opts?: { skipTrendingUpload?: boolean; skipProviderHealth?: boolean; userId?: string }): Promise<any | null> {
  // DMCA Blocklist check (451 Unavailable For Legal Reasons)
  const blocklist = (env as any)?.DMCA_BLOCKLIST;
  if (blocklist && blocklist.has(trackId)) {
    return { error: 'content_removed', status: 451, message: 'Unavailable For Legal Reasons' };
  }
  if (env?.DB && !dmcaIdsCache.list || Date.now() > dmcaIdsCache.expiresAt) {
    try {
      const row = await env.DB.prepare(`SELECT value FROM system_settings WHERE key = 'dmca_ids'`).first() as any;
      dmcaIdsCache.list = new Set((row?.value || '').split(/[\s,;]+/).filter(Boolean));
      dmcaIdsCache.expiresAt = Date.now() + 60_000;
    } catch { if (!dmcaIdsCache.list) dmcaIdsCache.list = new Set(); dmcaIdsCache.expiresAt = Date.now() + 60_000; }
  }
  if (dmcaIdsCache.list?.has(trackId)) {
    return { error: 'content_removed', status: 451, message: 'Unavailable For Legal Reasons' };
  }

  // Telegram: o serviço MTProto devolve uma URL /tg/stream assinada. Sair
  // antes do probe evita reescrever http->https e evita baixar o arquivo.
  if (trackId.startsWith('tg_')) {
    try {
      const tg = (env as any)?.TELEGRAM;
      let resolved = tg?.resolveStream
        ? await tg.resolveStream(trackId, quality, (env as any)?.PUBLIC_BASE_URL, (opts as any)?.userId)
        : null;

      // Usuário único: usa o mirror da fuckingfast. A lista pré-aquecida pelo
      // cron responde na hora; se o trackId não estiver nela, o resolvedor faz
      // o download MTProto e o upload uma vez e grava na lista.
      const ff = (env as any)?.FFAST;
      if (ff?.enabled && canUseTelegram((opts as any)?.userId, env) && ff.isAllowedUser((opts as any)?.userId)) {
        const mirror = (await ff.ensureByTrackId(trackId)) || ff.get(trackId);
        if (mirror?.url) {
          // O campo `url` tem que ser bytes de áudio, nunca a página do host.
          // Sem o link direto da ffast, mantém o /tg/stream assinado (que toca)
          // e guarda a URL da página apenas como referência administrativa.
          const playableUrl = mirror.directUrl && /^https:\/\//.test(mirror.directUrl)
            ? mirror.directUrl
            : (resolved?.url || mirror.url);
          resolved = {
            ...(resolved || {}),
            url: playableUrl,
            format: resolved?.format || 'flac',
            quality: resolved?.quality || 'Lossless',
            audioQuality: resolved?.audioQuality || 'LOSSLESS',
            audioModes: resolved?.audioModes || ['STEREO'],
            spatialAudio: Boolean(resolved?.spatialAudio),
            formatVerified: Boolean(resolved?.formatVerified),
            mirror: 'fuckingfast',
            mirrorUrl: mirror.shareUrl,
            mirrorExpiry: mirror.expiry || ''
          };
        }
      }
      if (resolved?.url) return resolved;
    } catch {}
    return null;
  }

  // Check if Trending Mirror Cache is globally enabled
  if (quality !== 'high') {
    const isCacheEnabled = (await getSystemSetting(env, 'trending_cache_enabled', 'true')) !== 'false';
    if (isCacheEnabled) {
      const trending = await getTrendingTrack(env, trackId);
      if (trending) return trending;
    }
  }

  let result: any = null;
  const targetBr = (quality === 'high' || quality === 'medium' || quality === 'low') ? '320' : '999';
  const genericUA = (env as any)?.GENERIC_UA || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  const metingMirrors = (env as any)?.METING_MIRRORS || [
    'https://api.qijieya.cn/meting/?server=netease&type=url',
    'https://api.injahow.cn/meting/?server=netease&type=url',
    'https://music.gdstudio.xyz/api.php?types=url&source=netease'
  ];

  // 1. NetEase Cloud Music (Master Hi-Res FLAC / 24-bit 192kHz & Dolby Atmos)
  if (trackId.startsWith('netease_') || trackId.startsWith('netease:')) {
    const realId = trackId.replace(/^netease[:_]/, '');
    let resolvedUrl = '';
    let isHiRes = false;

    // Race all Meting mirrors in parallel (both br variants) - first valid wins
    const probeMirror = async (url: string, tag: string) => {
      const t0 = Date.now();
      try {
        const r = await fetch(url, {
          redirect: 'manual',
          headers: { 'User-Agent': genericUA },
          signal: AbortSignal.timeout(2500)
        });
        if (r.status === 429 || r.status === 503) { reportProviderFailure(tag, true); return null; }
        if (r.status === 401 || r.status === 403) { reportProviderFailure(tag, false); return null; }
        if (r.status >= 300 && r.status < 400) {
          const loc = r.headers.get('location');
          if (loc && isValidAudioStreamUrl(loc)) { reportProviderSuccess(tag, Date.now() - t0); return loc; }
        } else if (r.ok) {
          const ct = r.headers.get('content-type') || '';
          if (ct.includes('audio') || ct.includes('octet-stream')) return url;
          const j = await r.json().catch(() => null);
          if (j?.url && isValidAudioStreamUrl(j.url)) { reportProviderSuccess(tag, Date.now() - t0); return j.url; }
        }
      } catch {
        reportProviderFailure(tag, false);
      }
      return null;
    };

    const brHi = targetBr === '320' ? '320000' : '999000';
    const candidates: Array<{ url: string; tag: string; prio: number }> = [];
    const seenMirrorTags = new Set<string>();
    metingMirrors.forEach((base: string) => {
      const isGdStudio = base.includes('gdstudio');
      const tag = isGdStudio
        ? 'gdstudio_netease'
        : base.includes('qijieya')
          ? 'qijieya_netease'
          : base.includes('injahow')
            ? 'injahow_netease'
            : 'mirror_netease';
      if (seenMirrorTags.has(tag)) return;
      seenMirrorTags.add(tag);

      if (isGdStudio) {
        if (!opts?.skipProviderHealth && !isProviderAvailable('gdstudio_netease')) return;
        const rid = gdStudioEncode(realId);
        if (targetBr === '999') {
          candidates.push({
            url: gdStudioSignedUrl(GDSTUDIO_HOSTS[0], `types=url&id=${rid}&source=netease&br=999`, rid),
            tag,
            prio: 0
          });
        }
        candidates.push({
          url: gdStudioSignedUrl(GDSTUDIO_HOSTS[0], `types=url&id=${rid}&source=netease&br=320`, rid),
          tag,
          prio: targetBr === '999' ? 1 : 0
        });
        return;
      }

      const sep = base.includes('?') ? '&' : '?';
      const rid = encodeURIComponent(realId);
      const u = base.includes('meting')
        ? base + sep + 'id=' + rid + '&br=' + brHi
        : base + sep + 'id=' + rid + '&source=netease&br=' + targetBr;
      candidates.push({ url: u, tag, prio: 2 });
    });

    // Early exit: Promise.all waited for the SLOWEST mirror (~1.9s) even
    // when a FLAC had already answered. First FLAC wins immediately; a
    // non-FLAC gets a 1500ms grace window for a FLAC to arrive
    // (measured: mp3 preview ~220-460ms, full FLAC ~490-1000ms;
    // 300ms expired before the FLAC and served the preview).
    const cacheKey = realId + '|' + targetBr;
    const cacheHit = neteaseStreamCache.get(cacheKey);
    let valid: Array<{ c: { url: string; tag: string; prio: number }; u: string }> = [];
    if (cacheHit && Date.now() < cacheHit.expiresAt) {
      valid = [{ c: { url: '', tag: 'cache', prio: 0 }, u: cacheHit.result }];
    } else {
      valid = await new Promise(resolve => {
        const found: Array<{ c: { url: string; tag: string; prio: number }; u: string }> = [];
        let pending = candidates.length;
        let grace: any = null;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          if (grace) clearTimeout(grace);
          found.sort((a, b) => {
            const af = a.u.toLowerCase().includes('.flac') ? 0 : 1;
            const bf = b.u.toLowerCase().includes('.flac') ? 0 : 1;
            return af - bf || a.c.prio - b.c.prio;
          });
          resolve(found);
        };
        if (!pending) return finish();
        candidates.forEach(c => {
          probeMirror(c.url, c.tag).then(u => {
            pending--;
            if (u && isValidAudioStreamUrl(u)) {
              found.push({ c, u });
              if (u.toLowerCase().includes('.flac')) return finish();
              if (!grace) grace = setTimeout(finish, 1500);
            }
            if (pending === 0) finish();
          }, () => { if (--pending === 0) finish(); });
        });
      });
      if (valid.length) {
        if (neteaseStreamCache.size > 500) neteaseStreamCache.clear();
        neteaseStreamCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, result: valid[0].u });
      }
    }
    if (valid.length) {
      resolvedUrl = valid[0].u!;
      isHiRes = resolvedUrl.toLowerCase().includes('.flac');
      result = {
        url: resolvedUrl,
        format: isHiRes ? 'flac' : 'mp3',
        quality: isHiRes ? 'Master Hi-Res Lossless · 24-bit / 96 kHz (Studio Master)' : 'Lossless · 320 kbps (High Quality)',
        audioQuality: isHiRes ? 'HI_RES_LOSSLESS' : 'HIGH',
        codec: isHiRes ? 'flac' : 'mp3',
        container: isHiRes ? 'flac' : 'mp3',
        manifest: 'none',
        encrypted: false,
        sampleRate: isHiRes ? 96000 : 44100,
        bitDepth: isHiRes ? 24 : 16,
        checkValidLossless: 0
      };
    }
  }

  // 3. Classical Music Hi-Res FLAC (Musopen & Archive)
  if (!result && (trackId.startsWith('classical_') || trackId.startsWith('classical:'))) {
    try {
      let archiveId = '';
      let fileName = '';
      if (trackId.startsWith('classical_')) {
        const decoded = decodeClassicalId(trackId.slice(10));
        [archiveId, fileName] = decoded.split('|');
      } else {
        const decoded = decodeURIComponent(trackId.replace(/^classical[:_]/, ''));
        [archiveId, fileName] = decoded.split('|');
      }
      if (archiveId && fileName) {
        const isHiRes = archiveId.toLowerCase().includes('2496');
        const hiItem = HI192_CATALOG.items.find(i => i.id === archiveId);
        const hiTrack = hiItem?.tracks?.find(t => t.file === fileName);
        // Nó direto do Archive evita o 302 de /download/. Metadata em cache 6h.
        const meta = (hiItem?.node && hiItem?.dir)
          ? hiItem
          : await cachedFetchJson(`https://archive.org/metadata/${encodeURIComponent(archiveId)}`);
        let directUrl = `https://archive.org/download/${encodeURIComponent(archiveId)}/${encodeURIComponent(fileName)}`;
        const node = meta?.node || meta?.d1;
        if (node && meta?.dir) directUrl = `https://${node}${meta.dir}/${encodeURIComponent(fileName)}`;
        result = {
          url: directUrl,
          format: 'flac',
          quality: hiTrack ? 'Hi-Res Lossless · 24-bit / 192 kHz (Archive Master)'
            : (isHiRes ? 'Hi-Res Lossless · 24-bit / 96 kHz (Classical Master)' : 'Lossless · 16-bit / 44.1 kHz (Classical Studio)'),
          audioQuality: (hiTrack || isHiRes) ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
          codec: 'flac',
          container: 'flac',
          manifest: 'none',
          encrypted: false,
          sampleRate: hiTrack?.sampleRate || (isHiRes ? 96000 : 44100),
          bitDepth: hiTrack?.bitDepth || (isHiRes ? 24 : 16),
          checkValidLossless: 0
        };
      }
    } catch {}
  }

  // 4. Internet Archive FLAC disabled due to oversized/slow payloads
  if (!result && trackId.startsWith('archive_')) {
    return null;
  }

  // 5. 5sing Original Studio Masters
  if (!result && trackId.startsWith('5sing_')) {
    try {
      const parts = trackId.slice(6).split('_');
      const songType = parts.length > 1 ? parts[0] : 'yc';
      const songId = parts.length > 1 ? parts[1] : parts[0];
      const r = await fetch(`http://service.5sing.kugou.com/song/getsongurl?songid=${encodeURIComponent(songId)}&songtype=${encodeURIComponent(songType)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(4000)
      });
      if (r.ok) {
        const d = await r.json() as any;
        const u = (d?.data?.squrl || d?.data?.hqurl || d?.data?.url || d?.squrl || d?.hqurl || d?.url || '').trim();
        if (u && isValidAudioStreamUrl(u)) {
          const isFlac = u.toLowerCase().includes('.flac');
          result = {
            url: u,
            format: isFlac ? 'flac' : 'mp3',
            quality: isFlac ? 'Lossless · 16-bit / 44.1 kHz FLAC (5sing Studio)' : 'High Quality · 320 kbps MP3',
            audioQuality: isFlac ? 'LOSSLESS' : 'HIGH',
            codec: isFlac ? 'flac' : 'mp3',
            container: isFlac ? 'flac' : 'mp3',
            manifest: 'none',
            encrypted: false,
            sampleRate: 44100,
            bitDepth: 16,
            checkValidLossless: 0
          };
        }
      }
    } catch {}
  }

  // 9. LX Music Custom Bridge
  if (!result && trackId.startsWith('lx_')) {
    try {
      const songId = trackId.slice(3);
      const encodedId = gdStudioEncode(songId);
      const r = await fetchGdStudio(
        `types=url&id=${encodedId}&source=netease&br=999`,
        encodedId,
        { 'User-Agent': 'Mozilla/5.0' },
        2500
      );
      if (r.ok) {
        const d = await r.json() as any;
        const u = (d?.url || '').trim();
        if (u && isValidAudioStreamUrl(u)) {
          const isFlac = u.toLowerCase().includes('.flac');
          result = {
            url: u,
            format: isFlac ? 'flac' : 'mp3',
            quality: isFlac ? 'Master Hi-Res Lossless · 24-bit FLAC (LX Bridge)' : 'High Quality · 320 kbps MP3',
            audioQuality: isFlac ? 'HI_RES_LOSSLESS' : 'HIGH',
            codec: isFlac ? 'flac' : 'mp3',
            container: isFlac ? 'flac' : 'mp3',
            manifest: 'none',
            encrypted: false,
            sampleRate: isFlac ? 96000 : 44100,
            bitDepth: isFlac ? 24 : 16,
            checkValidLossless: 0
          };
        }
      }
    } catch {}
  }

  // 10. Deemix Bridge (Deezer Headless Gateway)
  if (!result && trackId.startsWith('deemix_')) {
    try {
      const songId = trackId.slice(7);
      const r = await fetch(`https://api.deezer.com/track/${encodeURIComponent(songId)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(4000)
      });
      if (r.ok) {
        const d = await r.json() as any;
        const u = (d?.preview || '').trim();
        if (u && isValidAudioStreamUrl(u)) {
          result = {
            url: u,
            format: 'mp3',
            quality: 'High Quality · 128 kbps (Preview Gateway)',
            audioQuality: 'HIGH',
            codec: 'mp3',
            container: 'mp3',
            manifest: 'none',
            encrypted: false,
            sampleRate: 44100,
            bitDepth: 16,
            checkValidLossless: 0
          };
        }
      }
    } catch {}
  }

  // 11. Touhou & Hikari CD Vaults (TLMC & Hikari J-Music)
  if (!result && (trackId.startsWith('tlmc_') || trackId.startsWith('hikari_'))) {
    try {
      const identifier = trackId.replace(/^tlmc_|^hikari_/, '');
      const r = await fetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(4000)
      });
      if (r.ok) {
        const d = await r.json() as any;
        const files = d?.files || [];
        let flacFile = '';
        let mp3File = '';
        for (const f of files) {
          if (!f?.name) continue;
          const lower = f.name.toLowerCase();
          if (!flacFile && lower.includes('.flac')) flacFile = f.name;
          if (!mp3File && lower.includes('.mp3')) mp3File = f.name;
        }
        const chosen = flacFile || mp3File;
        if (chosen) {
          const u = `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(chosen)}`;
          if (isValidAudioStreamUrl(u)) {
            const isFlac = chosen.toLowerCase().includes('.flac');
            result = {
              url: u,
              format: isFlac ? 'flac' : 'mp3',
              quality: isFlac ? 'Lossless · 16-bit / 44.1 kHz FLAC (J-Music Studio CD)' : 'High Quality · 320 kbps MP3',
              audioQuality: isFlac ? 'LOSSLESS' : 'HIGH',
              codec: isFlac ? 'flac' : 'mp3',
              container: isFlac ? 'flac' : 'mp3',
              manifest: 'none',
              encrypted: false,
              sampleRate: 44100,
              bitDepth: 16,
              checkValidLossless: 0
            };
          }
        }
      }
    } catch {}
  }

  // 12. Historical Preservation, Classical & Netlabel Masters
  if (!result && (
    trackId.startsWith('georgeblood_') ||
    trackId.startsWith('hifidelity_') ||
    trackId.startsWith('national_jukebox_') ||
    trackId.startsWith('pianosociety_') ||
    trackId.startsWith('imslp_audio_') ||
    trackId.startsWith('choral_public_domain_') ||
    trackId.startsWith('gardner_museum_') ||
    trackId.startsWith('blocsonic_') ||
    trackId.startsWith('kahvi_') ||
    trackId.startsWith('ccmixter_flac_') ||
    trackId.startsWith('thinner_netlabel_') ||
    trackId.startsWith('bandcamp_free_') ||
    trackId.startsWith('sittingonclouds_') ||
    trackId.startsWith('galbadia_hotel_') ||
    trackId.startsWith('vgmrips_') ||
    trackId.startsWith('snesmusic_') ||
    trackId.startsWith('project2612_') ||
    trackId.startsWith('hvsc_') ||
    trackId.startsWith('modarchive_')
  )) {
    try {
      const parts = trackId.split('_');
      let identifier = '';
      const prefixes = [
        'national_jukebox_', 'pianosociety_', 'imslp_audio_', 'choral_public_domain_',
        'gardner_museum_', 'georgeblood_', 'hifidelity_',
        'ccmixter_flac_', 'thinner_netlabel_', 'bandcamp_free_',
        'blocsonic_', 'kahvi_', 'sittingonclouds_', 'galbadia_hotel_',
        'vgmrips_', 'snesmusic_', 'project2612_', 'hvsc_', 'modarchive_'
      ];
      for (const p of prefixes) {
        if (trackId.startsWith(p)) {
          identifier = trackId.slice(p.length);
          break;
        }
      }
      if (!identifier) identifier = parts.slice(1).join('_');

      const r = await fetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(4000)
      });
      if (r.ok) {
        const d = await r.json() as any;
        const files = d?.files || [];
        let flacFile = '';
        let mp3File = '';
        for (const f of files) {
          if (!f?.name) continue;
          const lower = f.name.toLowerCase();
          if (!flacFile && lower.includes('.flac')) flacFile = f.name;
          if (!mp3File && lower.includes('.mp3')) mp3File = f.name;
        }
        const chosen = flacFile || mp3File;
        if (chosen) {
          const u = `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(chosen)}`;
          if (isValidAudioStreamUrl(u)) {
            const isFlac = chosen.toLowerCase().includes('.flac');
            result = {
              url: u,
              format: isFlac ? 'flac' : 'mp3',
              quality: isFlac ? 'Master Hi-Res Lossless · 24-bit / 96 kHz FLAC (Studio Classical Master)' : 'High Quality · 320 kbps MP3',
              audioQuality: isFlac ? 'HI_RES_LOSSLESS' : 'HIGH',
              codec: isFlac ? 'flac' : 'mp3',
              container: isFlac ? 'flac' : 'mp3',
              manifest: 'none',
              encrypted: false,
              sampleRate: isFlac ? 96000 : 44100,
              bitDepth: isFlac ? 24 : 16,
              checkValidLossless: 0
            };
          }
        }
      }
    } catch {}
  }

  // 13. Decentralized Audius & Arweave
  if (!result && (
    trackId.startsWith('arweave_audio_') ||
    trackId.startsWith('audius_flac_')
  )) {
    try {
      if (trackId.startsWith('audius_flac_')) {
        const songId = trackId.slice(12);
        const u = `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(songId)}/stream?app_name=BITCHORD`;
        result = {
          url: u,
          format: 'mp3',
          quality: 'High Quality · 320 kbps (Audius Decentralized)',
          audioQuality: 'HIGH',
          codec: 'mp3',
          container: 'mp3',
          manifest: 'none',
          encrypted: false,
          sampleRate: 44100,
          bitDepth: 16,
          checkValidLossless: 0
        };
      } else if (trackId.startsWith('arweave_audio_')) {
        const songId = trackId.slice(14);
        const u = `https://arweave.net/${encodeURIComponent(songId)}`;
        result = {
          url: u,
          format: 'flac',
          quality: 'Master Hi-Res Lossless · Arweave Permaweb Master',
          audioQuality: 'HI_RES_LOSSLESS',
          codec: 'flac',
          container: 'flac',
          manifest: 'none',
          encrypted: false,
          sampleRate: 96000,
          bitDepth: 24,
          checkValidLossless: 0
        };
      }
    } catch {}
  }

  if (result && isValidAudioStreamUrl(result.url)) {
    result.url = result.url.replace(/^http:\/\//, 'https://');
    const probe = await probeAudioCodec(result.url);
    result.formatVerified = probe.verified;
    if (probe.verified) {
      result.format = probe.format;
      result.codec = probe.format;
      result.container = probe.format;
      if (probe.format === 'flac') {
        const hiRes = !!probe.sampleRate && probe.sampleRate > 48000 && !!probe.bitDepth && probe.bitDepth > 16;
        result.audioQuality = hiRes ? 'HI_RES_LOSSLESS' : 'LOSSLESS';
        if (probe.sampleRate) result.sampleRate = probe.sampleRate;
        if (probe.bitDepth) result.bitDepth = probe.bitDepth;
      } else {
        result.audioQuality = 'HIGH';
      }
    } else {
      result.format = 'unknown';
      result.audioQuality = 'HIGH';
    }
    if (env?.DB && !opts?.skipTrendingUpload) {
      uploadToTrendingHost(env, trackId, result.url, result.title || trackId, result.artist || '', result.artworkURL || result.coverUrl || '').catch(() => {});
    }
    return result;
  }

  return null;
}

// ── Real-Time Platform Latency Telemetry (Sampled every 30s, masked endpoints)
let cachedPlatformPings: { timestamp: number; services: any[] } | null = null;
async function getServicesPing(): Promise<any[]> {
  const now = Date.now();
  if (cachedPlatformPings && (now - cachedPlatformPings.timestamp) < 30000) {
    return cachedPlatformPings.services;
  }

  const targets = [
    { id: 'engine1', name: 'NetEase', url: 'https://music.163.com', quality: 'Source-dependent; FLAC/Hi-Res only when delivered', format: 'varies' },
    { id: 'engine2', name: 'JOOX', url: 'https://music.gdstudio.xyz', quality: 'Source-dependent; FLAC when delivered', format: 'varies' },
    { id: 'engine3', name: 'Classical', url: 'https://archive.org/advancedsearch.php?q=mediatype:(audio)+AND+format:(Flac)+AND+(beethoven)&rows=1&output=json', quality: 'Item-dependent; Hi-Res only when verified', format: 'varies' },
    { id: 'engine4', name: 'Internet Archive', url: 'https://archive.org/advancedsearch.php?q=mediatype:(audio)&rows=1&output=json', quality: 'Item-dependent', format: 'varies' }
  ];

  const pings = await Promise.all(
    targets.map(async t => {
      const start = Date.now();
      try {
        const res = await fetch(t.url, {
          method: 'HEAD',
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(1800)
        });
        const latency = Math.max(1, Date.now() - start);
        return {
          id: t.id,
          name: t.name,
          latency: res.ok ? latency : 0,
          status: res.ok ? 'online' : 'degraded',
          quality: t.quality,
          format: t.format
        };
      } catch {
        return {
          id: t.id,
          name: t.name,
          latency: 0,
          status: 'degraded',
          quality: t.quality,
          format: t.format
        };
      }
    })
  );

  cachedPlatformPings = { timestamp: now, services: pings };
  return pings;
}

// ── Cookie Helpers ──────────────────────────────────────────────────────────
function parseCookies(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const item of header.split(';')) {
    const [k, v] = item.trim().split('=');
    if (k && v) cookies[k] = decodeURIComponent(v);
  }
  return cookies;
}

// ── Dashboard HTML (100% English & Fully Mobile Responsive) ─────────────────
function renderDashboardHtml(
  activeToken: string,
  user: any | null,
  clientIp: string,
  censoredIp: string,
  host: string = '',
  error: string = '',
  initialStats?: { online: number; active24h: number; streamsToday: number; totalStreams?: number; totalRequests: number; avgLatency: number; distribution?: { engine1: number; engine2: number; engine3: number; engine4: number } },
  initialChangelog?: any[]
) {
  const hostName = host || 'addon.palv.org';
  const tokenUrl = activeToken ? `https://${hostName}/${activeToken}/manifest.json` : '';
  const repoUrl = activeToken ? `https://${hostName}/${activeToken}/index.json` : '';
  const installScheme = activeToken ? `bitchord://${hostName}/${activeToken}/manifest.json` : '#';
  const remainingDetail = activeToken ? getTokenRemainingDetail(activeToken) : { formatted: 'Expired', isValid: false };
  const timeLabel = remainingDetail.isValid ? `[${remainingDetail.formatted}]` : '(24h)';

  const escSrv = (s: any) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const typeMeta: Record<string, { label: string; color: string }> = {
    feat: { label: 'Feature', color: '#fafafa' },
    fix: { label: 'Fix', color: '#ef4444' },
    chore: { label: 'Chore', color: '#f59e0b' },
    refactor: { label: 'Refactor', color: '#a855f7' },
    docs: { label: 'Docs', color: '#10b981' },
    perf: { label: 'Perf', color: '#14b8a6' },
    security: { label: 'Security', color: '#f43f5e' },
    test: { label: 'Test', color: '#8b5cf6' }
  };
  const scrubProviders = (t: any) => String(t || '').replace(/netease/gi, 'NetEase').replace(/joox/gi, 'JOOX').replace(/gdstudio/gi, 'signed route').replace(/qijieya|injahow/gi, 'mirror').replace(/deemix|soulseek|kugou|kuwo|melon|migu/gi, 'module').replace(/internet archive/gi, 'Internet Archive').replace(/hikarinoakari|tlmc|blocsonic|kahvi|thinner/gi, 'collection');
  const serverChangelogHtml = (initialChangelog || []).slice(0, 25).map((e: any, idx: number) => {
    const meta = typeMeta[e.type] || { label: String(e.type || 'update').toUpperCase(), color: '#64748b' };
    const ts = new Date((Number(e.committed_at) || 0) * 1000);
    const dateStr = `${String(ts.getDate()).padStart(2, '0')}/${String(ts.getMonth() + 1).padStart(2, '0')}/${String(ts.getFullYear()).slice(2)}`;
    const timeStr = `${String(ts.getHours()).padStart(2, '0')}:${String(ts.getMinutes()).padStart(2, '0')}`;
    const commitShort = e.commit_hash ? String(e.commit_hash).slice(0, 7) : '';
    return `<div class="changelog-card" style="flex:0 0 auto; width:300px; min-width:280px; scroll-snap-align:start; background:rgba(255,255,255,0.02); border:1px solid rgba(255,255,255,0.06); border-radius:10px; padding:0.85rem; transition:border-color 0.2s;">` +
      `<div style="display:flex; align-items:center; justify-content:space-between; gap:0.5rem; margin-bottom:0.35rem; flex-wrap:wrap;">` +
        `<span class="pill" style="font-size:0.55rem; background:${meta.color}22; border:1px solid ${meta.color}44; color:${meta.color}; font-weight:700; text-transform:uppercase; letter-spacing:0.03em;">${meta.label}</span>` +
        `<span style="font-size:0.6rem; color:#64748b; font-family:monospace; white-space:nowrap;">${dateStr} ${timeStr}</span>` +
        (commitShort ? `<span style="font-size:0.55rem; color:#475569; font-family:monospace;">${commitShort}</span>` : '') +
      `</div>` +
      `<div style="font-weight:700; color:#fff; font-size:0.85rem; line-height:1.4; margin-bottom:0.25rem;">${escSrv(scrubProviders(e.title))}</div>` +
      (e.body ? `<div style="color:#94a3b8; font-size:0.7rem; line-height:1.5; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden;">${escSrv(scrubProviders(e.body))}</div>` : '') +
      `<div style="font-size:0.6rem; color:#64748b; border-top:1px solid rgba(255,255,255,0.05); padding-top:0.35rem; margin-top:0.35rem; display:flex; justify-content:space-between; gap:0.5rem;">` +
        `<span>${escSrv(e.version || '')}</span>` +
        `<span>${initialChangelog && initialChangelog.length > 25 ? '+ ' + (initialChangelog.length - 25) + ' older entries' : ''}</span>` +
      `</div>` +
    `</div>`;
  }).join('');

  const initOnline = String(initialStats?.online ?? 0).padStart(3, '0');
  const initActive = String(initialStats?.active24h ?? 0).padStart(3, '0');
  const initStreams = String(initialStats?.streamsToday ?? 0).padStart(3, '0');
  const initRequests = String(initialStats?.totalStreams ?? initialStats?.totalRequests ?? 0).padStart(5, '0');
  const initLatency = String(initialStats?.avgLatency ?? '--');
  const dist = initialStats?.distribution || { engine1: 0, engine2: 0, engine3: 0, engine4: 0 };
  const renderTiles = (str: string) => str.split('').map(c => 
    `<span class="flip-unit" data-val="${c}"><span class="half top"><span>${c}</span></span><span class="half bottom"><span>${c}</span></span></span>`
  ).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, viewport-fit=cover">
    <title>palv addon ${timeLabel} | BitChord Streaming Gateway</title>
    <meta name="description" content="palv addon for BitChord: Discord session, personal manifest, search/stream/isrc resources, and source-dependent audio quality.">
    <meta name="theme-color" content="#09090b">
    <link rel="icon" href="https://static.palv.org/brand/p.svg" type="image/svg+xml">
    <link rel="stylesheet" href="https://static.palv.org/css/palv-glass.css">
    <link rel="stylesheet" href="/css/index.min.css?v=7.7">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">

    <style>
        /* Real-Time Flip-Clock Counter (Authentic Split-Flap) */
        .flip-counter-container { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 0.65rem; margin-top: 1.5rem; text-align: left; }
        .flip-card { background: #090e17; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 8px; padding: 0.65rem 0.4rem; text-align: center; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4); overflow: hidden; min-width: 0; }
        .flip-group { display: inline-flex; gap: 2px; margin-bottom: 0.25rem; align-items: center; justify-content: center; vertical-align: middle; flex-wrap: nowrap; }
        .flip-unit { position: relative; width: 20px; height: 32px; display: inline-block; border-radius: 4px; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.6); user-select: none; font-family: 'JetBrains Mono', monospace; font-size: 1.15rem; font-weight: 800; color: #fafafa; background: #090e17; perspective: 300px; transform-style: preserve-3d; flex-shrink: 0; }
        .flip-unit::before { content: ''; position: absolute; left: 0; right: 0; top: 50%; height: 1px; background: rgba(0, 0, 0, 0.95); border-bottom: 1px solid rgba(255, 255, 255, 0.08); z-index: 10; pointer-events: none; }
        .flip-unit .half { position: absolute; left: 0; right: 0; height: 16px; overflow: hidden; box-sizing: border-box; backface-visibility: hidden; -webkit-backface-visibility: hidden; }
        .flip-unit .half.top { top: 0; border-radius: 4px 4px 0 0; background: linear-gradient(180deg, #152033 0%, #0e1624 100%); border: 1px solid rgba(255, 255, 255, 0.12); border-bottom: none; transform-origin: 50% 100%; }
        .flip-unit .half.bottom { top: 16px; border-radius: 0 0 4px 4px; background: linear-gradient(180deg, #0b111c 0%, #09090b 100%); border: 1px solid rgba(255, 255, 255, 0.12); border-top: none; transform-origin: 50% 0%; }
        .flip-unit .half span { position: absolute; left: 0; right: 0; height: 32px; line-height: 32px; text-align: center; }
        .flip-unit .half.top span { top: 0; }
        .flip-unit .half.bottom span { top: -16px; }
        @keyframes flapTop {
            0% { transform: rotateX(0deg); }
            100% { transform: rotateX(-90deg); }
        }
        @keyframes flapBottom {
            0% { transform: rotateX(90deg); }
            100% { transform: rotateX(0deg); }
        }
        .flip-unit .flap-down { animation: flapTop 0.14s ease-in forwards; z-index: 5; }
        .flip-unit .flap-up { animation: flapBottom 0.14s ease-out 0.13s both; z-index: 6; }
        .flip-title { font-size: 0.68rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #94a3b8; }

        /* Trending Masters Section */
        .trending-wrap { margin-top: 0.85rem; display: flex; flex-direction: column; gap: 0.5rem; max-height: 480px; overflow-y: auto; padding-right: 4px; }
        .trending-item { display: flex; align-items: center; justify-content: space-between; padding: 0.5rem 0.75rem; background: rgba(255, 255, 255, 0.02); border: 1px solid rgba(255, 255, 255, 0.06); border-radius: 8px; transition: background 0.2s, border-color 0.2s; }
        .trending-item:hover { background: rgba(255,255,255,0.05); border-color: rgba(56, 189, 248, 0.2); }
        .trending-rank { font-size: 0.85rem; font-weight: 800; color: #f59e0b; width: 24px; text-align: center; flex-shrink: 0; font-family: 'JetBrains Mono', monospace; }
        .trending-cover { width: 38px; height: 38px; border-radius: 6px; object-fit: cover; flex-shrink: 0; margin-left: 0.4rem; background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.1); }
        .trending-meta { flex: 1; margin: 0 0.65rem; min-width: 0; }
        .trending-name { font-size: 0.82rem; font-weight: 700; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .trending-sub { font-size: 0.7rem; color: #94a3b8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
        .trending-badges { display: flex; align-items: center; gap: 0.35rem; flex-shrink: 0; }
    </style>
</head>
<body>
    <div class="container">
        <header class="top-bar">
            <a class="brand-lockup" href="/" aria-label="Addon by palv"><span class="brand-name">Addon</span><span class="brand-by">by <img class="brand-palv" src="https://static.palv.org/brand/palv.svg" alt="" aria-hidden="true" style="width:34px;height:auto;display:block;opacity:.94"></span></a>
            <div class="badge-bar">
                <div class="pulse pulse-warn" id="pingPulse"></div>
                <span>Gateway ping:</span>
                <span class="mono" id="pingMs">-- ms</span>
                <span id="pingQuality" style="color: var(--muted); border-left: 1px solid var(--border); padding-left: 0.5rem">Checking</span>
            </div>
            <nav class="nav-links">
                <a href="/docs">Docs</a>
                <a href="/help">Help & FAQ</a>
                <a href="/status">Status</a>
                <a href="/about">About</a>
                <a href="/contact">Contact</a>
                <span class="pill pill-emerald">Quality varies by source</span>
            </nav>
        </header>

        <section class="hero">
            <div class="hero-tags">
                <span class="pill pill-accent">BitChord gateway</span>
                <span class="pill pill-emerald">Lossless-first</span>
            </div>
            <h1>Addon</h1>
            <div class="hero-by">by <img class="hero-palv" src="https://static.palv.org/brand/palv.svg" alt="" aria-hidden="true" style="width:60px;height:auto;display:block;opacity:.96"></div>
            <div class="credits">Lossless-first &bull; 24-Hour Auth Session &bull; BitChord Gateway</div>
            <p class="lead">Lossless-first audio streaming for the BitChord player. Authenticate with Discord to generate your 24-hour stream manifest; Atmos, Hi-Res and Lossless depend on the source and track.</p>
        </section>

        ${error ? `
            <div style="background: rgba(244,63,94,0.12); border: 1px solid rgba(244,63,94,0.35); border-radius: 10px; padding: 1.15rem 1.25rem; margin-bottom: 1.5rem; color: #fca5a5; font-size: 0.95rem; text-align: center; line-height: 1.5;">
                <strong style="color: #fff;">Discord Authentication Failed:</strong><br>
                ${error === 'discord_token_failed' ? 'Discord rejected the credentials (Client Secret invalid or outdated in the Discord Developer Portal).' : 'Could not complete Discord sign-in. Please verify authorization and try again.'}
            </div>
        ` : ''}

        <!-- Access / Addon URL Card -->
        <section class="card" style="border: 1px solid rgba(56, 189, 248, 0.3); background: rgba(56, 189, 248, 0.03);">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
                Personal Streaming Endpoint (24-Hour Session)
            </div>
            <p class="card-desc">Authenticate to issue your 24-hour manifest. The manifest exposes search, stream and isrc resources; downloads are allowed by the manifest, but availability still depends on BitChord and the source.</p>
            
            ${!user ? `
                <div style="text-align: center; padding: 2.25rem 1rem">
                    <p style="margin-bottom: 1.5rem; color: #fff; font-size: 1rem; font-weight: 600;">
                        Sign in with Discord to generate your personal addon URL:
                    </p>
                    <a href="/login" class="discord-btn" aria-label="Sign in with Discord to activate streaming session">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
                        </svg>
                        <span>Login with Discord</span>
                    </a>
                    <p style="margin-top:1rem; font-size:0.85rem; color:var(--muted)">Free with a Discord session &bull; checkpoint/ad steps may apply &bull; used to limit abuse</p>
                </div>
            ` : `
                <div class="token-meta">
                    <div style="display: flex; align-items: center; gap: 0.8rem">
                        <img src="${escHtml(safeAvatarUrl(user.avatar))}" style="width: 42px; height: 42px; border-radius: 50%; border:2px solid #5865F2" alt="${escHtml(user.username)} Discord avatar">
                        <div>
                            <div style="font-size:0.95rem; font-weight:700; color:#fff;">${escHtml(user.username)}</div>
                            <div style="font-size:0.75rem; color:var(--muted); font-family:'JetBrains Mono', monospace">Discord ID: ${escHtml(user.id)}</div>
                        </div>
                    </div>
                    <div style="display:flex; flex-direction:column; align-items:flex-end; gap:0.25rem;">
                        ${activeToken && remainingDetail.isValid ? `
                            <span class="pill pill-accent" id="rewardStatusText" style="color:#10b981; border-color:rgba(16,185,129,0.3)">Session Active (${remainingDetail.formatted} left)</span>
                        ` : `
                            <span class="pill" id="rewardStatusText" style="color:#ef4444; background:rgba(239,68,68,0.15); border:1px solid rgba(239,68,68,0.3); font-weight:700;">❌ Session Expired / Revoked</span>
                        `}
                        <a href="/logout" style="font-size:0.75rem; color:#f43f5e; text-decoration:none;">Log out</a>
                    </div>
                </div>

                ${activeToken ? `
                <div class="addon-box" id="tokenLockBox">
                    <label style="font-size:0.75rem; text-transform:uppercase; color:#fafafa; font-weight:700; letter-spacing:0.04em;">Your Personal BitChord Addon URL</label>
                    <div class="url-display" id="tokenUrl" data-url="${tokenUrl}">${tokenUrl}</div>

                    <div class="btn-row" style="margin-top:0.75rem;">
                        <button class="copy-btn btn-primary" id="copyBtn" onclick="copyTokenUrl()" aria-label="Copy personal addon streaming URL to clipboard">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                            </svg>
                            <span id="copyText">Copy Addon Link</span>
                        </button>
                        <a href="${installScheme}" class="btn-secondary" id="installBtn" aria-label="Directly install addon URL inside the BitChord application" style="color:#fff; background:rgba(88,101,242,0.25); border-color:rgba(88,101,242,0.5);">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                                <polyline points="7 10 12 15 17 10"></polyline>
                                <line x1="12" y1="15" x2="12" y2="3"></line>
                            </svg>
                            <span>Install in BitChord</span>
                        </a>
                    </div>

                    <div class="repo-box" style="margin-top:1rem; padding-top:1rem; border-top:1px solid var(--border);">
                        <label style="font-size:0.75rem; text-transform:uppercase; color:#94a3b8; font-weight:700; letter-spacing:0.04em; display:block; margin-bottom:0.4rem;">BitChord Modules Repository (Local Modules)</label>
                        <div class="url-display" id="repoUrl" data-url="${repoUrl}" style="border-color:rgba(255,255,255,0.12); color:#cbd5e1; font-size:0.8rem;">${repoUrl}</div>
                        <button class="btn-secondary" id="copyRepoBtn" onclick="copyRepoUrl()" aria-label="Copy module catalog repository URL to clipboard" style="margin-top:0.5rem;">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                            </svg>
                            <span>Copy Repository</span>
                        </button>
                    </div>
                ` : `
                <div class="addon-box" style="border-color: rgba(239,68,68,0.3); background: rgba(239,68,68,0.03);">
                    <label style="font-size:0.75rem; text-transform:uppercase; color:#ef4444; font-weight:700; letter-spacing:0.04em;">24-Hour Session Inactive / Revoked</label>
                    <p style="color:#94a3b8; font-size:0.85rem; margin: 8px 0 14px 0; line-height:1.5;">Your streaming session has expired or was revoked. Re-authenticate to renew access for 24 hours.</p>
                    <a href="/login" class="discord-btn" style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); text-decoration:none; display:inline-flex; align-items:center; justify-content:center; gap:8px;">
                        <span>Re-activate 24-Hour Access</span>
                    </a>
                </div>
                `}
                    
                    <div class="instruction-card">
                        <strong style="color:#fff;">How to setup in BitChord:</strong><br>
                        1. Open the <strong>BitChord</strong> app on your device.<br>
                        2. Tap <strong>Settings</strong> &rarr; <strong>Addons / Sources</strong>.<br>
                        3. Select <strong>Add Addon</strong> and paste your copied Addon URL (or Repository URL).<br>
                        4. BitChord will load the addon. Results and quality vary by source and track.
                    </div>
                </div>
            `}

            <!-- Real-Time Flip-Clock Telemetry Counter (Rendered for both guests & members) -->
            <div class="flip-counter-container" aria-label="Real-time Gateway Telemetry">
                <div class="flip-card">
                    <div class="flip-group" id="flip-online">
                        ${renderTiles(initOnline)}
                    </div>
                    <div class="flip-title"><span style="color:#10b981;">●</span> Online Now</div>
                </div>
                <div class="flip-card">
                    <div class="flip-group" id="flip-active">
                        ${renderTiles(initActive)}
                    </div>
                    <div class="flip-title">Listeners (24h)</div>
                </div>
                <div class="flip-card">
                    <div class="flip-group" id="flip-streams">
                        ${renderTiles(initStreams)}
                    </div>
                    <div class="flip-title">Streams Today</div>
                </div>
                <div class="flip-card">
                    <div class="flip-group" id="flip-requests">
                        ${renderTiles(initRequests)}
                    </div>
                    <div class="flip-title">Total Streams</div>
                </div>
                <div class="flip-card">
                    <div style="display:inline-flex; align-items:baseline; justify-content:center; gap:2px; height:34px; line-height:34px; margin-bottom:0.25rem;">
                        <span id="flip-latency" style="font-size:1.35rem; font-weight:800; color:#fafafa; font-family:'JetBrains Mono', monospace;">${initLatency}</span>
                        <span style="font-size:0.75rem; color:#94a3b8; font-family:'JetBrains Mono', monospace; font-weight:700;">ms</span>
                    </div>
                    <div class="flip-title">Gateway Ping</div>
                </div>
            </div>
        </section>

        <!-- Changelog Timeline (Compact, Scrollable) -->
        <section class="card" id="changelog-section" style="border: 1px solid rgba(56, 189, 248, 0.25); background: rgba(56, 189, 248, 0.02);">
            <div class="card-title" style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:0.5rem;">
                <div style="display:flex; align-items:center; gap:0.5rem;">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fafafa" stroke-width="2" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><line x1="10" y1="9" x2="8" y2="9"></line></svg>
                    <span style="font-weight:700;">Changelog</span>
                </div>
                <span class="pill pill-accent mono" id="changelog-badge" style="display:none; font-size:0.6rem;">New</span>
            </div>
            <div class="changelog-timeline" id="changelog-timeline" style="display:flex; gap:0.75rem; overflow-x:auto; padding:0.25rem 0.25rem 0.5rem; scroll-snap-type:x mandatory; -webkit-overflow-scrolling:touch;">
                ${serverChangelogHtml || '<div style="text-align:center; padding:1rem; color:#94a3b8; font-size:0.8rem; flex:0 0 auto; width:200px;">Loading changelog...</div>'}
            </div>
        </section>

        <!-- Supported Providers -->
        <section class="card" aria-labelledby="providers-title">
            <div class="card-title" id="providers-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
                Active Streaming Engines (BitChord Modules)
            </div>
            <p class="card-desc">Dynamic multi-engine audio routing with live sampled latency. Quality is per source and track, not a blanket guarantee:</p>
            <div class="provider-grid">
                <div class="provider-card">
                    <div class="provider-header">
                        <div style="display:flex; align-items:center; gap:0.45rem;"><div class="pulse" id="pulse-engine1"></div><strong style="color:#fff; font-size:0.95rem;">NetEase</strong></div>
                        <div style="display:flex; align-items:center; gap:0.35rem;"><span class="pill pill-emerald" style="font-size:0.65rem;" id="dist-engine1">${dist.engine1}% traffic</span><span class="pill pill-accent mono" id="lat-engine1">-- ms</span></div>
                    </div>
                    <div class="provider-tags"><span class="pill pill-emerald">FLAC when delivered</span><span class="pill">multi-route</span></div>
                    <p class="provider-desc">Primary catalog route. Hi-Res is only claimed when the returned file supports it.</p>
                </div>
                <div class="provider-card">
                    <div class="provider-header">
                        <div style="display:flex; align-items:center; gap:0.45rem;"><div class="pulse" id="pulse-engine2"></div><strong style="color:#fff; font-size:0.95rem;">JOOX</strong></div>
                        <div style="display:flex; align-items:center; gap:0.35rem;"><span class="pill pill-emerald" style="font-size:0.65rem;" id="dist-engine2">${dist.engine2}% traffic</span><span class="pill pill-accent mono" id="lat-engine2">-- ms</span></div>
                    </div>
                    <div class="provider-tags"><span class="pill pill-emerald">FLAC when delivered</span><span class="pill">signed route</span></div>
                    <p class="provider-desc">Search and stream use the current signed format, with a fallback host.</p>
                </div>
                <div class="provider-card">
                    <div class="provider-header">
                        <div style="display:flex; align-items:center; gap:0.45rem;"><div class="pulse" id="pulse-engine3"></div><strong style="color:#fff; font-size:0.95rem;">Classical</strong></div>
                        <div style="display:flex; align-items:center; gap:0.35rem;"><span class="pill pill-emerald" style="font-size:0.65rem;" id="dist-engine3">${dist.engine3}% traffic</span><span class="pill pill-accent mono" id="lat-engine3">-- ms</span></div>
                    </div>
                    <div class="provider-tags"><span class="pill pill-emerald">Item-dependent</span><span class="pill">collection route</span></div>
                    <p class="provider-desc">Collection items vary a lot. Verified hi-res items are separated from ordinary lossless or lossy files.</p>
                </div>
                <div class="provider-card">
                    <div class="provider-header">
                        <div style="display:flex; align-items:center; gap:0.45rem;"><div class="pulse" id="pulse-engine4"></div><strong style="color:#fff; font-size:0.95rem;">Internet Archive</strong></div>
                        <div style="display:flex; align-items:center; gap:0.35rem;"><span class="pill pill-emerald" style="font-size:0.65rem;" id="dist-engine4">${dist.engine4}% traffic</span><span class="pill pill-accent mono" id="lat-engine4">-- ms</span></div>
                    </div>
                    <div class="provider-tags"><span class="pill pill-emerald">Repository modules</span><span class="pill">quality varies</span></div>
                    <p class="provider-desc">The module repository includes several collections. Some are niche, empty for many queries, or not hi-res.</p>
                </div>
                <div class="provider-card">
                    <div class="provider-header">
                        <div style="display:flex; align-items:center; gap:0.45rem;"><div class="pulse"></div><strong style="color:#fff; font-size:0.95rem;">Collection Vault</strong></div>
                        <span class="pill pill-accent" style="font-size:0.65rem;">Module</span>
                    </div>
                    <div class="provider-tags"><span class="pill pill-emerald">Collection module</span><span class="pill">quality varies</span></div>
                    <p class="provider-desc">Specialty collection route. Availability and format depend on the item.</p>
                </div>
                <div class="provider-card">
                    <div class="provider-header">
                        <div style="display:flex; align-items:center; gap:0.45rem;"><div class="pulse"></div><strong style="color:#fff; font-size:0.95rem;">Regional Collection</strong></div>
                        <span class="pill pill-accent" style="font-size:0.65rem;">Module</span>
                    </div>
                    <div class="provider-tags"><span class="pill pill-emerald">Regional module</span><span class="pill">quality varies</span></div>
                    <p class="provider-desc">Regional music collection route. Lossless or Hi-Res is only claimed when the file supports it.</p>
                </div>
                <div class="provider-card">
                    <div class="provider-header">
                        <div style="display:flex; align-items:center; gap:0.45rem;"><div class="pulse"></div><strong style="color:#fff; font-size:0.95rem;">Historical Collection</strong></div>
                        <span class="pill pill-accent" style="font-size:0.65rem;">Module</span>
                    </div>
                    <div class="provider-tags"><span class="pill pill-emerald">Collection module</span><span class="pill">item-dependent</span></div>
                    <p class="provider-desc">Historical recordings and preservation collections. Transfer quality varies by item.</p>
                </div>
                <div class="provider-card">
                    <div class="provider-header">
                        <div style="display:flex; align-items:center; gap:0.45rem;"><div class="pulse"></div><strong style="color:#fff; font-size:0.95rem;">Independent Modules</strong></div>
                        <span class="pill pill-accent" style="font-size:0.65rem;">Modules</span>
                    </div>
                    <div class="provider-tags"><span class="pill pill-emerald">Independent collections</span><span class="pill">quality varies</span></div>
                    <p class="provider-desc">Independent and repository modules. Some collections are niche or empty for many queries.</p>
                </div>
            </div>
            <p class="quality-note">Removed dead routes are not listed as active providers. Telegram and the trending job are currently disabled, so they are not promised here.</p>
        </section>

        <section class="card" aria-labelledby="quality-title">
            <div class="card-title" id="quality-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
                Core Architecture & Quality
            </div>
            <p class="card-desc">Engineered for BitChord with source-aware ranking, session limits and provider health checks:</p>
            <div class="benefits-grid">
                <div class="benefit-card"><div class="benefit-header"><span class="benefit-title">Atmos / Hi-Res</span><span class="pill pill-emerald" style="font-size:0.65rem;">When delivered</span></div><p class="benefit-desc">Shown only when the source returns that format for the track. It is not guaranteed for every search result.</p></div>
                <div class="benefit-card"><div class="benefit-header"><span class="benefit-title">Lossless-first ranking</span><span class="pill pill-accent" style="font-size:0.65rem;">Per track</span></div><p class="benefit-desc">FLAC and verified hi-res candidates are preferred, with fallbacks when a source only returns a lower format.</p></div>
                <div class="benefit-card"><div class="benefit-header"><span class="benefit-title">Session and limits</span><span class="pill pill-emerald" style="font-size:0.65rem;">24h token</span></div><p class="benefit-desc">Discord login issues a personal 24-hour manifest. Rate limits and checkpoint steps protect the gateway from abuse.</p></div>
                <div class="benefit-card"><div class="benefit-header"><span class="benefit-title">Search / Stream / ISRC</span><span class="pill pill-accent" style="font-size:0.65rem;">Manifest</span></div><p class="benefit-desc">One personal manifest exposes the three BitChord resources used by the addon.</p></div>
                <div class="benefit-card"><div class="benefit-header"><span class="benefit-title">Provider health</span><span class="pill pill-emerald" style="font-size:0.65rem;">Dead routes removed</span></div><p class="benefit-desc">Main routes are sampled live, and confirmed dead providers are not listed as active.</p></div>
                <div class="benefit-card"><div class="benefit-header"><span class="benefit-title">Disabled jobs stay disabled</span><span class="pill pill-amber" style="font-size:0.65rem;">Not promised</span></div><p class="benefit-desc">Telegram and the trending job are currently disabled, so the landing does not announce them as active.</p></div>
            </div>
        </section>

        <!-- User Session Panel (Authenticated Users Only) -->
        ${activeToken && user ? `
        <section class="card" id="session-panel" style="border: 1px solid rgba(16, 185, 129, 0.3); background: rgba(16, 185, 129, 0.03);">
            <div class="card-title" style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:0.5rem;">
                <div style="display:flex; align-items:center; gap:0.5rem;">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M12 6v6l4 2"></path></svg>
                    Active Session - 24h
                </div>
                <div style="display:flex; align-items:center; gap:0.5rem;">
                    <span class="pill pill-emerald mono" id="session-countdown">Loading...</span>
                    <button class="btn-secondary" id="earlyRenewBtn" style="font-size:0.75rem; padding:0.35rem 0.7rem;" onclick="renewSession()">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 4v6h-6"></path><path d="M1 20v-6h6"></path><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
                        Renew Now
                    </button>
                </div>
            </div>
            
            <!-- Progress Ring -->
            <div style="display:flex; align-items:center; justify-content:center; gap:2rem; margin:1.5rem 0; flex-wrap:wrap;">
                <div class="progress-ring-container" style="position:relative; width:120px; height:120px;">
                    <svg width="120" height="120" style="transform:rotate(-90deg);">
                        <circle cx="60" cy="60" r="54" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="8"/>
                        <circle id="progress-ring" cx="60" cy="60" r="54" fill="none" stroke="#10b981" stroke-width="8" stroke-linecap="round" stroke-dasharray="339" stroke-dashoffset="339" style="transition:stroke-dashoffset 1s ease, stroke 0.3s;"/>
                    </svg>
                    <div style="position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); text-align:center;">
                        <div id="progress-percent" style="font-size:1.5rem; font-weight:800; color:#fff; font-family:'JetBrains Mono', monospace;">100%</div>
                        <div style="font-size:0.65rem; color:#94a3b8; text-transform:uppercase; letter-spacing:0.05em;">Session</div>
                    </div>
                </div>
                
                <div style="text-align:left; min-width:200px;">
                    <div style="display:flex; align-items:center; gap:0.5rem; margin-bottom:0.5rem;">
                        <span class="pill" id="session-status-badge" style="background:rgba(16,185,129,0.15); border:1px solid rgba(16,185,129,0.3); color:#10b981; font-weight:700;">Active</span>
                    </div>
                    <div style="font-size:0.8rem; color:#94a3b8; line-height:1.8;">
                        <div><strong>Started:</strong> <span id="session-started">-</span></div>
                        <div><strong>Expires:</strong> <span id="session-expires">-</span></div>
                        <div><strong>Time remaining:</strong> <span id="session-remaining">-</span></div>
                    </div>
                </div>
            </div>

            <!-- Device Fingerprint Card -->
            <div style="margin-top:1rem; padding:1rem; background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:8px;">
                <div style="display:flex; align-items:center; gap:0.5rem; margin-bottom:0.75rem;">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fafafa" stroke-width="2"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>
                    <strong style="color:#fff;">Device Fingerprint</strong>
                    <span class="pill" style="font-size:0.6rem; background:rgba(56,189,248,0.15); border:1px solid rgba(56,189,248,0.3); color:#fafafa;">Unique per device</span>
                </div>
                <div style="font-family:'JetBrains Mono', monospace; font-size:0.7rem; color:#94a3b8; word-break:break-all;" id="device-fingerprint">Generating...</div>
            </div>

            <!-- Session History Toggle -->
            <div style="margin-top:1rem;">
                <button class="btn-secondary" id="toggleHistoryBtn" onclick="toggleSessionHistory()" style="width:100%; justify-content:center;">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path></svg>
                    <span id="historyBtnText">View Session History</span>
                </button>
            </div>
            
            <!-- Session History Panel (Hidden by default) -->
            <div id="session-history-panel" style="display:none; margin-top:1rem; max-height:300px; overflow-y:auto;">
                <div style="font-size:0.75rem; color:#94a3b8; margin-bottom:0.5rem; text-align:center;">Last 50 sessions</div>
                <div id="session-history-list" style="display:flex; flex-direction:column; gap:0.5rem;"></div>
            </div>
        </section>
        ` : ''}

        <footer>
            <div class="footer-row">
                <div style="color: var(--muted); font-size: 0.85rem">&copy; 2026 palv addon. All rights reserved.</div>
                <nav class="footer-links" aria-label="Footer Navigation">
                    <a href="/">Home</a>
                    <a href="/docs">Docs</a>
                    <a href="/help">Help & FAQ</a>
                    <a href="/status">Status</a>
                    <a href="/about">About</a>
                    <a href="/contact">Contact</a>
                    <a href="/privacy">Privacy</a>
                    <a href="/terms">Terms</a>
                    <a href="/dmca">DMCA</a>
                </nav>
            </div>
        </footer>
    </div>

    <script>
        window.CLIENT_IP = "${clientIp}";
        window.CENSORED_IP = "${censoredIp}";
        window.ACTIVE_TOKEN = "${activeToken}";

        function renderFlip(elId, val, minDigits) {
            var el = document.getElementById(elId);
            if (!el) return;
            var num = parseInt(val, 10);
            if (isNaN(num) || num < 0) num = 0;
            var str = String(num);
            if (minDigits && str.length < minDigits) {
                str = str.padStart(minDigits, '0');
            }
            var units = el.querySelectorAll('.flip-unit');
            if (units.length !== str.length) {
                var html = '';
                for (var i = 0; i < str.length; i++) {
                    html += '<span class="flip-unit" data-val="' + str[i] + '">' +
                        '<span class="half top"><span>' + str[i] + '</span></span>' +
                        '<span class="half bottom"><span>' + str[i] + '</span></span>' +
                    '</span>';
                }
                el.innerHTML = html;
                return;
            }
            for (var i = 0; i < str.length; i++) {
                var u = units[i];
                var oldVal = u.getAttribute('data-val');
                var newVal = str[i];
                if (oldVal !== newVal) {
                    u.setAttribute('data-val', newVal);
                    (function(target, ov, nv) {
                        target.innerHTML = 
                            '<span class="half top"><span>' + nv + '</span></span>' +
                            '<span class="half bottom"><span>' + ov + '</span></span>' +
                            '<span class="half top flap-down"><span>' + ov + '</span></span>' +
                            '<span class="half bottom flap-up"><span>' + nv + '</span></span>';
                        setTimeout(function() {
                            target.innerHTML = 
                                '<span class="half top"><span>' + nv + '</span></span>' +
                                '<span class="half bottom"><span>' + nv + '</span></span>';
                        }, 280);
                    })(u, oldVal, newVal);
                }
            }
        }

        var userLatency = 0;
        function updateFlipStats() {
            var t0 = performance.now();
            fetch('/api/stats')
                .then(function(r) { return r.json(); })
                .then(function(d) {
                    var t1 = performance.now();
                    userLatency = Math.max(8, Math.round(t1 - t0));



                    // Update provider distribution percentages with real telemetry
                    if (d && d.distribution) {
                        var setDist = function(id, val) {
                            var el = document.getElementById(id);
                            if (el) el.textContent = (val !== undefined ? val : 0) + '% traffic';
                        };
                        setDist('dist-engine1', d.distribution.engine1);
                        setDist('dist-engine2', d.distribution.engine2);
                        setDist('dist-engine3', d.distribution.engine3);
                        setDist('dist-engine4', d.distribution.engine4);
                    }


                    if (!d) return;
                    renderFlip('flip-online', d.online, 3);
                    renderFlip('flip-active', d.active24h, 3);
                    renderFlip('flip-streams', d.streamsToday, 3);
                    renderFlip('flip-requests', d.totalStreams !== undefined ? d.totalStreams : d.totalRequests, 5);
                    var latEl = document.getElementById('flip-latency');
                    if (latEl) latEl.textContent = d.avgLatency || userLatency;
                })
                .catch(function() {});
        }

        function esc(s) {
            return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        }

        updateFlipStats();
        setInterval(function() { if (!document.hidden) updateFlipStats(); }, 20000);

        // Changelog Timeline (Horizontal Cards)
        function loadChangelog() {
            // Cache-buster: proxies intermedários podem servir a URL exata
            // stale mesmo com Cache-Control: no-store.
            fetch('/api/changelog?t=' + Date.now(), { cache: 'no-store' })
                .then(function(r) { return r.json(); })
                .then(function(d) {
                    var container = document.getElementById('changelog-timeline');
                    var badge = document.getElementById('changelog-badge');
                    if (!container) return;
                    if (!d.entries || d.entries.length === 0) {
                        container.innerHTML = '<div style="text-align:center; padding:1rem; color:#94a3b8; font-size:0.8rem; flex:0 0 auto; width:200px;">No updates yet.</div>';
                        return;
                    }
                    var html = '';
                    var lastSeen = localStorage.getItem('changelog_last_seen') || '0';
                    var hasNew = false;
                    var maxShow = 25;
                    for (var i = 0; i < Math.min(d.entries.length, maxShow); i++) {
                        var e = d.entries[i];
                        var ts = new Date(e.committed_at * 1000);
                        var dateStr = ts.toLocaleDateString('en-US', { day: '2-digit', month: '2-digit', year: '2-digit' });
                        var timeStr = ts.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
                        var typeLabel = e.type === 'feat' ? 'Feature' : (e.type === 'fix' ? 'Fix' : (e.type === 'chore' ? 'Chore' : (e.type === 'refactor' ? 'Refactor' : (e.type === 'docs' ? 'Docs' : (e.type === 'perf' ? 'Perf' : e.type)))));
                        var typeColor = e.type === 'feat' ? '#fafafa' : (e.type === 'fix' ? '#ef4444' : (e.type === 'chore' ? '#f59e0b' : (e.type === 'refactor' ? '#a855f7' : (e.type === 'docs' ? '#10b981' : (e.type === 'perf' ? '#14b8a6' : '#64748b')))));
                        var commitShort = e.commit_hash ? e.commit_hash.slice(0, 7) : '';
                        var isNew = e.committed_at > parseInt(lastSeen);
                        if (isNew) hasNew = true;
                        html += '<div class="changelog-card" style="flex:0 0 auto; width:300px; min-width:280px; scroll-snap-align:start; background:rgba(255,255,255,0.02); border:1px solid rgba(255,255,255,0.06); border-radius:10px; padding:0.85rem; transition:border-color 0.2s;">' +
                            '<div style="display:flex; align-items:center; justify-content:space-between; gap:0.5rem; margin-bottom:0.35rem; flex-wrap:wrap;">' +
                                '<span class="pill" style="font-size:0.55rem; background:' + typeColor + '22; border:1px solid ' + typeColor + '44; color:' + typeColor + '; font-weight:700; text-transform:uppercase; letter-spacing:0.03em;">' + typeLabel + '</span>' +
                                '<span style="font-size:0.6rem; color:#64748b; font-family:monospace; white-space:nowrap;">' + dateStr + ' ' + timeStr + '</span>' +
                                (commitShort ? '<span style="font-size:0.55rem; color:#475569; font-family:monospace;">' + commitShort + '</span>' : '') +
                                (isNew ? '<span class="pill pill-emerald" style="font-size:0.55rem;">New</span>' : '') +
                            '</div>' +
                            '<div style="font-weight:700; color:#fff; font-size:0.85rem; line-height:1.4; margin-bottom:0.25rem;">' + esc(e.title) + '</div>' +
                            (e.body ? '<div style="color:#94a3b8; font-size:0.7rem; line-height:1.5; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden;">' + esc(e.body) + '</div>' : '') +
                            '<div style="font-size:0.6rem; color:#64748b; border-top:1px solid rgba(255,255,255,0.05); padding-top:0.35rem;">' +
                                (d.entries.length > maxShow && i === maxShow - 1 ? '+ ' + (d.entries.length - maxShow) + ' older entries...' : '') +
                            '</div>' +
                        '</div>';
                    }
                    container.innerHTML = html;
                    if (badge) badge.style.display = hasNew ? 'inline-flex' : 'none';
                })
                .catch(function() {
                    var container = document.getElementById('changelog-timeline');
                    if (container) container.innerHTML = '<div style="text-align:center; padding:1rem; color:#ef4444; font-size:0.8rem; flex:0 0 auto; width:200px;">Failed to load changelog.</div>';
                });
        }

        // Session Panel Functions
        function generateFingerprint() {
            var canvas = document.createElement('canvas');
            canvas.width = 1;
            canvas.height = 1;
            var ctx = canvas.getContext('2d');
            ctx.fillStyle = 'rgb(255,0,0)';
            ctx.fillRect(0, 0, 1, 1);
            var fp = [
                navigator.userAgent,
                navigator.language,
                screen.width + 'x' + screen.height + 'x' + screen.colorDepth,
                Intl.DateTimeFormat().resolvedOptions().timeZone,
                navigator.hardwareConcurrency || 'unknown',
                navigator.deviceMemory || 'unknown',
                canvas.toDataURL()
            ].join('|');
            return crypto.subtle.digest('SHA-256', new TextEncoder().encode(fp))
                .then(function(buf) {
                    return Array.from(new Uint8Array(buf)).map(function(b) { return b.toString(16).padStart(2, '0'); }).join('');
                })
                .catch(function() { return 'fp_error'; });
        }

        function formatDuration(sec) {
            if (sec <= 0) return 'Expired';
            var h = Math.floor(sec / 3600);
            var m = Math.floor((sec % 3600) / 60);
            var s = sec % 60;
            return (h > 0 ? h + 'h ' : '') + (m > 0 ? m + 'm ' : '') + s + 's';
        }

        function updateSessionCountdown() {
            var token = window.ACTIVE_TOKEN;
            if (!token) return;
            var payload = token.split('.')[1];
            if (!payload) return;
            try {
                var decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
                var exp = decoded.exp;
                if (!exp) return;
                var now = Math.floor(Date.now() / 1000);
                var remaining = exp - now;
                var countdownEl = document.getElementById('session-countdown');
                var remainingEl = document.getElementById('session-remaining');
                var progressRing = document.getElementById('progress-ring');
                var progressPercent = document.getElementById('progress-percent');
                var statusBadge = document.getElementById('session-status-badge');
                if (countdownEl) countdownEl.textContent = formatDuration(remaining);
                if (remainingEl) remainingEl.textContent = formatDuration(remaining);
                var totalSec = 24 * 3600;
                var pct = Math.max(0, Math.min(100, (remaining / totalSec) * 100));
                var circumference = 2 * Math.PI * 54;
                var offset = circumference * (1 - pct / 100);
                if (progressRing) progressRing.style.strokeDashoffset = offset;
                if (progressPercent) progressPercent.textContent = Math.round(pct) + '%';
                if (remaining <= 0) {
                    if (statusBadge) {
                        statusBadge.textContent = 'Expired';
                        statusBadge.style.background = 'rgba(239,68,68,0.15)';
                        statusBadge.style.borderColor = 'rgba(239,68,68,0.3)';
                        statusBadge.style.color = '#ef4444';
                    }
                    if (progressRing) progressRing.style.stroke = '#ef4444';
                } else if (remaining < 3600) {
                    if (statusBadge) {
                        statusBadge.textContent = 'Expiring soon';
                        statusBadge.style.background = 'rgba(245,158,11,0.15)';
                        statusBadge.style.borderColor = 'rgba(245,158,11,0.3)';
                        statusBadge.style.color = '#f59e0b';
                    }
                    if (progressRing) progressRing.style.stroke = '#f59e0b';
                }
            } catch(e) {}
        }

        function loadSessionDetails() {
            var token = window.ACTIVE_TOKEN;
            if (!token) return;
            var payload = token.split('.')[1];
            if (!payload) return;
            try {
                var decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
                var iat = decoded.iat;
                var exp = decoded.exp;
                var startedEl = document.getElementById('session-started');
                var expiresEl = document.getElementById('session-expires');
                if (iat && startedEl) startedEl.textContent = new Date(iat * 1000).toLocaleString('en-US');
                if (exp && expiresEl) expiresEl.textContent = new Date(exp * 1000).toLocaleString('en-US');
            } catch(e) {}
        }

        function loadDeviceFingerprint() {
            generateFingerprint().then(function(fp) {
                var el = document.getElementById('device-fingerprint');
                if (el) el.textContent = fp;
            });
        }

        function renewSession() {
            var btn = document.getElementById('earlyRenewBtn');
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="animation:spin 1s linear infinite;"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"></circle><path d="M12 2a10 10 0 0 1 10 10" stroke-linecap="round"></path></svg> Renewing...';
            }
            fetch('/?action=renew_token&token=' + encodeURIComponent(window.ACTIVE_TOKEN), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
                .then(function(r) { return r.json(); })
                .then(function(d) {
                    if (d.success && d.token) {
                        window.ACTIVE_TOKEN = d.token;
                        localStorage.setItem('bitchord_token', d.token);
                        updateSessionCountdown();
                        loadSessionDetails();
                        if (btn) {
                            btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg> Renewed!';
                            btn.style.background = '#10b981';
                            setTimeout(function() {
                                btn.disabled = false;
                                btn.innerHTML = '<svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><path d=\"M23 4v6h-6\"></path><path d=\"M1 20v-6h6\"></path><path d=\"M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15\"></path></svg> Renew Now';
                                btn.style.background = '';
                            }, 2000);
                        }
                    } else {
                        if (btn) {
                            btn.disabled = false;
                            btn.innerHTML = '<svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><path d=\"M23 4v6h-6\"></path><path d=\"M1 20v-6h6\"></path><path d=\"M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15\"></path></svg> Renew Now';
                            alert('Failed to renew: ' + (d.error || 'Unknown error'));
                        }
                    }
                })
                .catch(function() {
                    if (btn) {
                        btn.disabled = false;
                        btn.innerHTML = '<svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\"><path d=\"M23 4v6h-6\"></path><path d=\"M1 20v-6h6\"></path><path d=\"M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15\"></path></svg> Renew Now';
                        alert('Network error while renewing.');
                    }
                });
        }

        function toggleSessionHistory() {
            var panel = document.getElementById('session-history-panel');
            var btn = document.getElementById('toggleHistoryBtn');
            var text = document.getElementById('historyBtnText');
            if (!panel || !btn || !text) return;
            if (panel.style.display === 'none') {
                panel.style.display = 'block';
                text.textContent = 'Hide Session History';
                loadSessionHistory();
            } else {
                panel.style.display = 'none';
                text.textContent = 'View Session History';
            }
        }

        function loadSessionHistory() {
            var token = window.ACTIVE_TOKEN;
            if (!token) return;
            fetch('/api/session/history?token=' + encodeURIComponent(token), { cache: 'no-store' })
                .then(function(r) { return r.json(); })
                .then(function(d) {
                    var container = document.getElementById('session-history-list');
                    if (!container) return;
                    if (!d.sessions || d.sessions.length === 0) {
                        container.innerHTML = '<div style="text-align:center; padding:1rem; color:#94a3b8; font-size:0.75rem;">No previous sessions found.</div>';
                        return;
                    }
                    var html = '';
                    for (var i = 0; i < d.sessions.length; i++) {
                        var s = d.sessions[i];
                        var created = s.created_at ? new Date(s.created_at * 1000).toLocaleString('en-US') : '-';
                        var expires = s.expires_at ? new Date(s.expires_at * 1000).toLocaleString('en-US') : '-';
                        var revoked = s.revoked_at ? new Date(s.revoked_at * 1000).toLocaleString('en-US') : null;
                        var statusColor = s.status === 'active' ? '#10b981' : (s.status === 'revoked' ? '#ef4444' : '#f59e0b');
                        var statusLabel = s.status === 'active' ? 'Active' : (s.status === 'revoked' ? 'Revoked' : 'Expired');
                        var fp = s.fingerprint ? s.fingerprint.slice(0, 16) + '...' : 'N/A';
                        html += '<div style="padding:0.75rem; background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:8px; font-size:0.7rem;">' +
                            '<div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.5rem;">' +
                                '<span class="pill mono" style="font-size:0.55rem;">' + (s.session_id || '').slice(0, 12) + '...</span>' +
                                '<span class="pill" style="font-size:0.55rem; background:' + statusColor + '22; border:1px solid ' + statusColor + '44; color:' + statusColor + '; font-weight:700;">' + statusLabel + '</span>' +
                            '</div>' +
                            '<div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap:0.5rem; color:#94a3b8; font-family:monospace;">' +
                                '<div><strong>Started:</strong> ' + created + '</div>' +
                                '<div><strong>Expires:</strong> ' + expires + '</div>' +
                                (revoked ? '<div><strong>Revoked:</strong> ' + revoked + '</div>' : '') +
                                '<div><strong>UA:</strong> ' + esc((s.user_agent || '').slice(0, 40)) + '...</div>' +
                                '<div><strong>FP:</strong> ' + fp + '</div>' +
                            '</div>' +
                        '</div>';
                    }
                    container.innerHTML = html;
                })
                .catch(function() {
                    var container = document.getElementById('session-history-list');
                    if (container) container.innerHTML = '<div style="text-align:center; padding:1rem; color:#ef4444; font-size:0.75rem;">Failed to load history.</div>';
                });
        }

        // Mark changelog as seen when user views it
        var changelogSection = document.getElementById('changelog-section');
        if (changelogSection) {
            var observer = new IntersectionObserver(function(entries) {
                entries.forEach(function(entry) {
                    if (entry.isIntersecting) {
                        var badge = document.getElementById('changelog-badge');
                        if (badge) {
                            badge.style.display = 'none';
                            localStorage.setItem('changelog_last_seen', String(Math.floor(Date.now() / 1000)));
                        }
                        observer.disconnect();
                    }
                });
            }, { threshold: 0.5 });
            observer.observe(changelogSection);
        }

        // Initialize session panel if user is authenticated
        if (window.ACTIVE_TOKEN) {
            updateSessionCountdown();
            setInterval(updateSessionCountdown, 1000);
            loadSessionDetails();
            loadDeviceFingerprint();
            loadChangelog();
        } else {
            loadChangelog();
        }
    </script>
    <script data-cfasync="false" src="/js/index.min.js?v=7.7"></script>
    <script src="https://static.palv.org/js/palv-reveal.js" defer></script>
    <script src="//instant.page/5.2.0" type="module" integrity="sha384-jnZyxPjiipYXnSU0ygqeac2q7CVYMbh84q0uHVRRxEtvFPiQYbXWUorga2aqZJ0z"></script>
</body>
</html>`;
}

// ── Admin Panel Sub-Renderers (Live Telemetry & HTML DOM Injection) ──
function renderAdminUserRows(users: any[], bans: string[], ipBans: string[], now: number): string {
  if (!users || users.length === 0) {
    return '<tr><td colspan="11" style="text-align:center; padding:1.5rem; color:#94a3b8;">No tracked users yet.</td></tr>';
  }
  return users.map(u => {
    const isBanned = bans.includes(u.id);
    const lastDiff = now - (u.last_active || 0);
    const isOnline = lastDiff <= 900;
    const rawIp = u.last_ip || u.ip || 'Unknown';
    const ipv4 = normalizeToIpv4(rawIp);
    const isIpBanned = ipBans.includes(ipv4) || ipBans.includes(rawIp);

    const tokenExp = (u.created_at || u.last_active || now) + 43200;
    const remainingSec = Math.max(0, tokenExp - now);
    const rh = Math.floor(remainingSec / 3600);
    const rm = Math.floor((remainingSec % 3600) / 60);
    const renewText = remainingSec > 0 ? `${rh}h ${rm}m left` : 'Expired';
    const renewColor = remainingSec > 7200 ? '#10b981' : (remainingSec > 0 ? '#f59e0b' : '#ef4444');

    const isAdminGenerated = (u.id && u.id.startsWith('admin_')) || u.avatar === '🔗' || u.client_type === 'gerado pelo administrador';

    let avatarHtml = '';
    if (isAdminGenerated) {
      avatarHtml = `<div style="width:28px; height:28px; min-width:28px; border-radius:50%; background:linear-gradient(135deg,rgba(56,189,248,0.25),rgba(2,132,199,0.35)); border:1px solid #fafafa; display:flex; align-items:center; justify-content:center; font-size:14px; box-shadow:0 0 10px rgba(56,189,248,0.2);" title="Link generated by the administrator">🔗</div>`;
    } else {
      let avatarUrl = u.avatar;
      if (!avatarUrl || !avatarUrl.startsWith('http')) {
        const defIdx = Math.abs(parseInt((u.id || '0').slice(-4), 10) || 0) % 5;
        avatarUrl = `https://cdn.discordapp.com/embed/avatars/${defIdx}.png`;
      }
      avatarHtml = `<img src="${escHtml(safeAvatarUrl(avatarUrl))}" style="width:28px; height:28px; border-radius:50%; border:1px solid rgba(255,255,255,0.12);" alt="avatar">`;
    }

    const displayUser = (u.username && u.username !== u.id) ? u.username : (isAdminGenerated ? 'Link Sem Auth' : `@user_${(u.id || '').slice(0, 6)}`);
    const displayId = isAdminGenerated ? `<span style="color:#fafafa; font-weight:700;">gerado pelo administrador</span>` : `ID: ${escHtml(u.id)}`;
    const realPing = u.latest_latency || (u.latency_ms && u.latency_ms > 0 ? u.latency_ms : null);
    const pingText = realPing ? `${realPing}ms` : '--';

    return `<tr>
      <td>
        <div style="display:flex; align-items:center; gap:8px;">
          ${avatarHtml}
          <div>
            <div style="font-weight:600; color:#fff; font-size:12px;">${escHtml(displayUser)}</div>
            <div style="font-size:10px; color:#94a3b8; font-family:monospace;">${displayId}</div>
          </div>
        </div>
      </td>
      <td>
        ${isOnline ? `
          <span style="display:inline-flex; align-items:center; gap:5px; font-weight:700; color:#10b981; font-size:11px;">
            <span style="width:6px; height:6px; border-radius:50%; background:#10b981; box-shadow:0 0 6px #10b981;"></span>
            Online (<span class="user-ping">${pingText}</span>)
          </span>
        ` : `
          <span style="display:inline-flex; align-items:center; gap:5px; color:#94a3b8; font-size:11px;">
            <span style="width:6px; height:6px; border-radius:50%; background:#64748b;"></span>
            Offline
          </span>
        `}
      </td>
      <td>
        <span style="font-size:11px; font-weight:700; color:${renewColor}; font-family:monospace;">${renewText}</span>
      </td>
      <td><span class="fi fi-${escHtml(String(u.country || 'xx').toLowerCase().replace(/[^a-z]/g, '').slice(0, 2) || 'xx')}"></span> ${escHtml(u.country || 'XX')}</td>
      <td style="font-family:monospace; font-size:11px; font-weight:700; color:#fafafa;">${escHtml(ipv4)}</td>
      <td><span class="pill pill-emerald" style="font-size:10px; padding:1px 5px;">${escHtml(u.os || 'Android')}</span></td>
      <td style="font-size:11px;">${escHtml(u.client || 'BitChord')}</td>
      <td style="font-size:11px; font-weight:600;">${u.requests || 1}</td>
      <td style="font-size:11px; color:#cbd5e1; max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${u.last_search ? `"${escHtml(u.last_search)}"` : (u.last_stream ? `[stream] ${escHtml(u.last_stream)}` : '--')}</td>
      <td>
        ${isBanned ? '<span style="color:#f43f5e; font-weight:bold; font-size:11px;">Banned (ID)</span>' : '<span style="color:#10b981; font-size:11px;">Active</span>'}
        ${isIpBanned ? '<br><span style="color:#f43f5e; font-size:10px; font-weight:bold;">Banned (IP)</span>' : ''}
      </td>
      <td>
        <div style="display:flex; gap:4px; flex-wrap:wrap;">
          ${isAdminGenerated ? `
            <a href="/admin?action=renew_manual_token&id=${encodeURIComponent(u.id)}" style="padding:3px 6px; border-radius:4px; text-decoration:none; font-size:10px; font-weight:700; background:#10b981; color:#040711;" title="Renew token for another 12 hours">
              +24h Renovar
            </a>
          ` : `
            <a href="/admin?action=revoke_user_token&id=${encodeURIComponent(u.id)}" onclick="return confirm('Invalidate all active tokens for this user?')" style="padding:3px 6px; border-radius:4px; text-decoration:none; font-size:10px; font-weight:700; background:#f59e0b; color:#040711;" title="Revoke Tokens">
              Revoke
            </a>
            <a href="/admin?action=${isBanned ? 'unban' : 'ban'}&id=${encodeURIComponent(u.id)}" style="padding:3px 6px; border-radius:4px; text-decoration:none; font-size:10px; font-weight:700; background:${isBanned ? '#10b981' : '#f43f5e'}; color:#fff;">
              ${isBanned ? 'Unban ID' : 'Ban ID'}
            </a>
            <a href="/admin?action=${isIpBanned ? 'unban_ip' : 'ban_ip'}&ip=${encodeURIComponent(ipv4)}" style="padding:3px 6px; border-radius:4px; text-decoration:none; font-size:10px; font-weight:700; background:${isIpBanned ? '#10b981' : '#be123c'}; color:#fff;" title="${isIpBanned ? 'Unban IP' : 'Banir IP'}">
              ${isIpBanned ? 'Unban IP' : 'Ban IP'}
            </a>
          `}
          <a href="/admin?action=delete_user&id=${encodeURIComponent(u.id)}" onclick="return confirm('Remove this user from the database?')" style="padding:3px 6px; border-radius:4px; text-decoration:none; font-size:10px; font-weight:700; background:#334155; color:#cbd5e1;" title="Delete user">
            Delete
          </a>
        </div>
      </td>
    </tr>`;
  }).join('');
}

function renderAdminTrendingRows(trendingItems: any[], now: number): string {
  const esc = (s: any) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  if (!trendingItems || trendingItems.length === 0) {
    return '<tr><td colspan="5" style="text-align:center; padding:1.2rem; color:#94a3b8;">No stream activity recorded yet.</td></tr>';
  }
  return trendingItems.map((item, idx) => {
    const agoMin = Math.round((now - (item.lastPlayed || 0)) / 60);
    const timeAgo = agoMin < 1 ? 'just now' : agoMin < 60 ? `${agoMin}m ago` : `${Math.round(agoMin / 60)}h ago`;
    const listeners = Number(item.listeners) || 0;
    const userBadges = (item.users || []).slice(0, 4).map((uid: string) => `<span style="font-family:monospace; font-size:11px; background:#1e293b; padding:2px 6px; border-radius:4px; color:#94a3b8; margin-right:4px;">${esc(uid.slice(0, 6))}...</span>`).join('');
    const moreUsers = listeners > 4 ? `<span style="font-size:11px; color:#fafafa;">+${listeners - 4} more</span>` : '';
    const title = esc(item.title || item.trackId);
    const artist = esc(item.artist);
    const artistLine = artist
      ? `<div style="font-size:11px; color:#94a3b8; margin-top:2px;">${artist} · <span style="font-family:monospace;">${esc(item.trackId)}</span></div>`
      : `<div style="font-family:monospace; font-size:11px; color:#94a3b8; margin-top:2px;">${esc(item.trackId)}</div>`;
    return `<tr>
      <td style="font-weight:700; color:#fafafa;">#${idx + 1}</td>
      <td><div style="font-weight:600; color:#fff; font-size:13px;">${title}</div>${artistLine}</td>
      <td style="font-weight:700; color:#10b981; white-space:nowrap;">${item.playCount} streams</td>
      <td style="color:#94a3b8; font-size:12px; white-space:nowrap;">${timeAgo}</td>
      <td>
        <span style="font-weight:600; color:#fff; margin-right:6px;">${listeners} listener${listeners !== 1 ? 's' : ''}:</span>
        ${userBadges}${moreUsers}
      </td>
    </tr>`;
  }).join('');
}

function renderAdminIpAuditRows(users: any[], ipBans: string[]): string {
  if (!users || users.length === 0) {
    return '<tr><td colspan="5" style="text-align:center; padding:1rem; color:#94a3b8;">No users registered for audit.</td></tr>';
  }
  return users.map((u, idx) => {
    const rawIp = u.last_ip || u.ip || 'Unknown';
    const ipv4 = normalizeToIpv4(rawIp);
    const isIpBanned = ipBans.includes(ipv4) || ipBans.includes(rawIp);
    const dispUser = (u.username && u.username !== u.id) ? u.username : `@user_${(u.id || '').slice(0, 6)}`;
    return `<tr>
      <td style="font-size:11px; color:#94a3b8;">#${idx + 1}</td>
      <td style="font-weight:600; color:#fff; font-size:12px;">${dispUser} <span style="font-family:monospace; color:#64748b; font-size:10px;">(${u.id})</span></td>
      <td><span class="fi fi-${escHtml(String(u.country || 'xx').toLowerCase().replace(/[^a-z]/g, '').slice(0, 2) || 'xx')}"></span> ${escHtml(u.country || 'XX')}</td>
      <td style="font-family:monospace; font-size:12px; font-weight:700; color:#fafafa;">${escHtml(ipv4)}</td>
      <td>
        <a href="/admin?action=${isIpBanned ? 'unban_ip' : 'ban_ip'}&ip=${encodeURIComponent(ipv4)}" style="padding:3px 8px; border-radius:4px; text-decoration:none; font-size:10px; font-weight:700; background:${isIpBanned ? '#10b981' : '#be123c'}; color:#fff;">
          ${isIpBanned ? 'Unban IP' : 'Ban IP'}
        </a>
      </td>
    </tr>`;
  }).join('');
}

function renderAdminBansRows(bans: string[], ipBans: string[]): string {
  return [
    ...bans.map(id => ({ type: 'Discord ID', target: id, actionUrl: `/admin?action=unban&id=${encodeURIComponent(id)}` })),
    ...ipBans.map(ip => ({ type: 'IP Address', target: ip, actionUrl: `/admin?action=unban_ip&ip=${encodeURIComponent(ip)}` }))
  ].map(b => `<tr>
    <td style="font-family:monospace; color:#f43f5e; font-size:12px; font-weight:700;">${escHtml(b.target)}</td>
    <td><span style="background:rgba(244,63,94,0.15); color:#f43f5e; border:1px solid rgba(244,63,94,0.3); font-size:10px; font-weight:700; padding:2px 6px; border-radius:4px;">${b.type}</span></td>
    <td>
      <a href="${b.actionUrl}" style="padding:3px 8px; border-radius:4px; text-decoration:none; font-size:11px; font-weight:700; background:#10b981; color:#fff;">
        Unban
      </a>
    </td>
  </tr>`).join('');
}

// ── Admin Panel HTML (YouTube Studio Style Analytics & Management) ────────
function renderAdminHtml(
  users: any[],
  bans: string[],
  ipBans: string[],
  error: string = '',
  loggedIn: boolean = false,
  analytics?: {
    hourlyCounts?: number[];
    osStats?: Record<string, number>;
    platformStats?: Record<string, number>;
    clientStats?: Record<string, number>;
    referrers?: Record<string, number>;
    trendingList?: any[];
    mirrorCaches?: any[];
    trendingCacheActive?: boolean;
    telegramStatus?: any;
    telegramChannels?: any[];
    ffastStatus?: any;
    ffastCache?: any[];
    registrationClosed?: boolean;
    dmcaIds?: string[];
    tokensRevokedAt?: number;
    msg?: string;
    kpis?: {
      active24h?: number;
      onlineNow?: number;
      totalRequests?: number;
      totalStreams?: number;
      streamsToday?: number;
      avgLatency?: number;
      totalUsers?: number;
    };
    engineHealth?: any[];
    searchHealth?: { h1?: number; h24?: number };
    pingHealth?: { avg1h?: number; max1h?: number; samples1h?: number; avg24h?: number };
    userSearch?: { query: string; user?: any; banned?: boolean; streams24h?: number; searches24h?: number; streams7d?: number } | null;
  }
) {
  if (!loggedIn) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Admin Login - BitChord Addon</title>
    <link rel="stylesheet" href="/css/index.min.css?v=7.7">
    <style>
        *{box-sizing:border-box}html,body{overflow-x:clip}
        body{font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#09090b;color:#fafafa;display:flex;align-items:center;justify-content:center;min-height:100dvh;margin:0;padding:max(1rem,env(safe-area-inset-top)) 1rem max(1rem,env(safe-area-inset-bottom))}
        .box{background:rgba(255,255,255,.045);backdrop-filter:blur(20px) saturate(160%);-webkit-backdrop-filter:blur(20px) saturate(160%);padding:2rem;border-radius:20px;border:1px solid rgba(255,255,255,.09);width:100%;max-width:380px;box-shadow:0 24px 60px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.08)}
        .box h3{font-family:'Plus Jakarta Sans',Inter,sans-serif;letter-spacing:-.02em}
        input{width:100%;min-height:48px;padding:12px 14px;margin:12px 0;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12);color:#fff;border-radius:14px;font-size:16px}
        input:focus{outline:none;border-color:rgba(255,255,255,.45);box-shadow:0 0 0 3px rgba(255,255,255,.08)}
        button{width:100%;min-height:48px;padding:12px;background:#fafafa;color:#09090b;border:none;font-weight:700;cursor:pointer;border-radius:999px;font-size:.95rem;transition:transform .15s ease,background .15s ease}
        button:hover{background:#e4e4e7}button:active{transform:scale(.96)}
        @media(max-width:480px){.box{padding:1.5rem 1.25rem;border-radius:18px}}
        @media(prefers-reduced-motion:reduce){*{transition:none!important}}
    </style>
</head>
<body>
    <form method="POST" action="/admin" class="box">
        <h3 style="margin: 0 0 0.5rem 0; font-size: 1.25rem;">Admin Control Panel</h3>
        <p style="font-size: 0.85rem; color: #94a3b8; margin: 0 0 1.25rem 0;">Enter the master password to view connected users and audit logs.</p>
        ${error ? `<p style="color: #f43f5e; font-size: 13px; margin-bottom: 1rem;">${error}</p>` : ''}
        <input type="password" name="admin_pass" placeholder="Master Password..." required autofocus>
        <button type="submit">Sign In</button>
    </form>
    <script src="/js/index.min.js?v=7.7" defer></script>
</body>
</html>`;
  }

  const now = Math.floor(Date.now() / 1000);
  const totalUsers = analytics?.kpis?.totalUsers ?? users.length;
  const active24h = analytics?.kpis?.active24h ?? users.filter(u => (now - (u.last_active || 0)) <= 86400).length;
  const onlineNow = analytics?.kpis?.onlineNow ?? users.filter(u => (now - (u.last_active || 0)) <= 180).length;
  const totalRequests = analytics?.kpis?.totalRequests ?? users.reduce((acc, u) => acc + (u.requests || 1), 0);
  const totalStreams = analytics?.kpis?.totalStreams ?? totalRequests;
  const streamsToday = analytics?.kpis?.streamsToday ?? 0;
  const reportedLatencies = users.map(u => u.latest_latency || u.latency_ms).filter(Boolean);
  const avgLatency = analytics?.kpis?.avgLatency ?? (reportedLatencies.length ? Math.round(reportedLatencies.reduce((a, b) => a + b, 0) / reportedLatencies.length) : 24);

  const isRegClosed = !!analytics?.registrationClosed;
  const dmcaIdsPreview: string[] = (analytics as any)?.dmcaIds || [];
  const trendingCacheActive = analytics?.trendingCacheActive !== false;
  const trendingItems = analytics?.trendingList || [];
  const tgStatus = analytics?.telegramStatus || null;
  const tgChannels = analytics?.telegramChannels || [];
  const ffStatus = analytics?.ffastStatus || null;
  const ffCache = analytics?.ffastCache || [];

  // OS Distribution calculation
  const osCount: Record<string, number> = analytics?.osStats || {};
  if (!analytics?.osStats) {
    for (const u of users) {
      const os = u.os || 'Android';
      osCount[os] = (osCount[os] || 0) + 1;
    }
    if (Object.keys(osCount).length === 0) osCount['Android'] = 1;
  }
  const totalOs = Object.values(osCount).reduce((a, b) => a + b, 0) || 1;
  const osColors: Record<string, string> = { Android: '#10b981', Windows: '#fafafa', iOS: '#f59e0b', Linux: '#a855f7', macOS: '#ec4899' };

  // Engine Stream Distribution
  const engineCount: Record<string, number> = analytics?.platformStats || {};
  const totalEngines = Object.values(engineCount).reduce((a, b) => a + b, 0);
  const engineColors: Record<string, string> = {
    'NetEase': '#10b981',
    'JOOX': '#fafafa',
    'Internet Archive': '#94a3b8',
    'Classical Hi-Res': '#f59e0b',
    'Other Engines': '#a855f7'
  };

  // Client Distribution
  const clientCount: Record<string, number> = analytics?.clientStats || analytics?.referrers || {};
  if (!analytics?.clientStats && !analytics?.referrers) {
    for (const u of users) {
      const c = u.client || 'BitChord';
      clientCount[c] = (clientCount[c] || 0) + 1;
    }
  }
  const totalClients = Object.values(clientCount).reduce((a, b) => a + b, 0);
  const clientColors: Record<string, string> = {
    'BitChord': '#fafafa',
    'Mobile Browser': '#10b981',
    'Browser': '#a855f7',
    'Script/Bot': '#ef4444',
    'Unknown': '#64748b'
  };

  const hourlyCounts = analytics?.hourlyCounts || new Array(24).fill(0);
  const maxHourly = Math.max(...hourlyCounts, 1);
  const svgBars = hourlyCounts.map((cnt, h) => {
    const barHeight = Math.max(cnt > 0 ? 6 : 2, Math.round((cnt / maxHourly) * 75));
    const y = 90 - barHeight;
    const x = h * 22 + 8;
    return `<rect x="${x}" y="${y}" width="16" height="${barHeight}" rx="3" fill="#fafafa" opacity="${cnt > 0 ? '0.85' : '0.2'}"><title>${String(h).padStart(2, '0')}:00 - ${cnt} requests</title></rect>`;
  }).join('');

  const rows = renderAdminUserRows(users, bans, ipBans, now);
  const ipAuditRows = renderAdminIpAuditRows(users, ipBans);
  const allBansRows = renderAdminBansRows(bans, ipBans);
  const trendingRows = renderAdminTrendingRows(trendingItems, now);

  const mirrorCacheRows = (analytics?.mirrorCaches || []).map((c: any, idx: number) => {
    const remSec = (c.expires_at || 0) - now;
    const remDays = Math.floor(remSec / 86400);
    const remHours = Math.floor((remSec % 86400) / 3600);
    const remText = remSec > 0 ? `${remDays}d ${remHours}h left` : '<span style="color:#ef4444; font-weight:700;">Expired</span>';
    
    // Identify Destination Provider (Fileditch / Nest.rip / Catbox)
    const rawUrl = (c.direct_url || '').toLowerCase();
    const prov = (c.host_provider || '').toLowerCase();
    let badgeHtml = '<span class="pill pill-accent" style="font-weight:700;">CDN</span>';
    if (prov === 'catbox' || rawUrl.includes('files.catbox.moe')) {
      badgeHtml = '<span class="pill pill-emerald" style="font-weight:700;">🐱 Catbox Mirror</span>';
    } else if (prov === 'litterbox' || rawUrl.includes('litter.catbox.moe')) {
      badgeHtml = '<span class="pill" style="background:rgba(56,189,248,0.15); color:#fafafa; border:1px solid rgba(56,189,248,0.35); font-weight:700;">📦 Litterbox (72h)</span>';
    }

    const listeners7d = Number(c.listeners_7d) || 0;

    return `<tr>
      <td style="font-weight:700; color:#fafafa;">#${idx + 1}</td>
      <td>
        <div style="font-weight:700; color:#fff;">${c.title || 'Master Audio Track'}</div>
        <div style="color:#94a3b8; font-size:10px;">${c.artist || 'BitChord Lossless'} &bull; <span style="font-family:monospace; color:#64748b;">${c.track_id}</span></div>
      </td>
      <td>
        <div style="display:flex; flex-direction:column; gap:3px;">
          ${badgeHtml}
          <a href="${c.direct_url}" target="_blank" rel="noopener" style="font-family:monospace; font-size:10px; text-decoration:none; color:#94a3b8;" title="${c.direct_url}">Open Stream Link &#8599;</a>
        </div>
      </td>
      <td style="font-weight:700; color:#fafafa; font-family:monospace;">${listeners7d} ${listeners7d === 1 ? 'pessoa' : 'pessoas'}</td>
      <td style="font-weight:700; color:#10b981; font-family:monospace;">${c.hits || 1} hits</td>
      <td style="font-family:monospace; font-size:11px; color:#cbd5e1;">${remText}</td>
      <td>
        <div style="display:flex; gap:4px; flex-wrap:wrap;">
          <a href="/admin?action=renew_cache_track&track_id=${encodeURIComponent(c.track_id)}" style="padding:4px 8px; border-radius:4px; background:#10b981; color:#040711; font-weight:700; text-decoration:none; font-size:11px;" title="Renew for another 7 days">+7d Renew</a>
          <a href="/admin?action=delete_cache_track&track_id=${encodeURIComponent(c.track_id)}" onclick="return confirm('Remove this track from the trending cache so no one can play it via mirror anymore?')" style="padding:4px 8px; border-radius:4px; background:#ef4444; color:#fff; font-weight:700; text-decoration:none; font-size:11px;" title="Remove from system">🚫 Remove from Cache</a>
        </div>
      </td>
    </tr>`;
  }).join('');


  // ── Service health (compact, functional) ──
  const escA = (v: any) => String(v ?? '').replace(/[&<>"']/g, (c: string) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
  const fmtAge = (ts: number) => {
    if (!ts) return '—';
    const d = Math.max(0, now - ts);
    if (d < 60) return d + 's ago';
    if (d < 3600) return Math.floor(d / 60) + 'min ago';
    if (d < 86400) return Math.floor(d / 3600) + 'h ago';
    return Math.floor(d / 86400) + 'd ago';
  };
  // Aggregate in-memory circuit-breaker metrics by service name only.
  const svcAgg: Record<string, { fails: number; cooldownUntil: number; success: number; lat: number[] }> = {};
  for (const [name, m] of Object.entries(providerHealth)) {
    const svc = name.includes('netease') ? 'NetEase' : name.includes('joox') ? 'JOOX' : name.includes('archive') ? 'Internet Archive' : 'Other Engines';
    const a = svcAgg[svc] || (svcAgg[svc] = { fails: 0, cooldownUntil: 0, success: 0, lat: [] });
    a.fails = Math.max(a.fails, m.consecutiveFails);
    a.cooldownUntil = Math.max(a.cooldownUntil, m.cooldownUntil);
    a.success += m.successCount;
    if (m.avgLatencyMs) a.lat.push(m.avgLatencyMs);
  }
  const healthRows = (analytics?.engineHealth || []).map((e: any) => {
    const agg = svcAgg[e.engine];
    const cooling = !!agg && agg.cooldownUntil > Date.now();
    const silent1h = Number(e.h1) === 0 && Number(e.h24) >= 20;
    const color = cooling ? '#ef4444' : (agg && agg.fails > 0) || silent1h ? '#f59e0b' : '#10b981';
    const status = cooling ? 'cooldown' : agg && agg.fails > 0 ? 'degraded' : silent1h ? 'sem stream 1h' : 'ok';
    const lat = agg && agg.lat.length ? Math.round(agg.lat.reduce((x, y) => x + y, 0) / agg.lat.length) + 'ms' : '—';
    return `<tr>
      <td><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${color};margin-right:6px;"></span><strong>${escA(e.engine)}</strong> <span style="color:${color};font-size:10px;font-weight:700;">${status}</span></td>
      <td style="font-family:monospace;">${Number(e.h1) || 0}</td>
      <td style="font-family:monospace;">${Number(e.h6) || 0}</td>
      <td style="font-family:monospace;">${Number(e.h24) || 0}</td>
      <td style="font-family:monospace;">${Number(e.users24) || 0}</td>
      <td>${fmtAge(Number(e.last_stream) || 0)}</td>
      <td style="font-family:monospace;">${lat}</td>
      <td style="font-family:monospace;">${agg ? agg.fails : '—'}</td>
    </tr>`;
  }).join('');
  const pingH = analytics?.pingHealth || {};
  const searchH = analytics?.searchHealth || {};

  // ── User search result ──
  const us = analytics?.userSearch || null;
  const userSearchHtml = !us ? '' : (() => {
    const u = us.user;
    const targetId = u?.id || (/^\d{16,21}$/.test(us.query) ? us.query : '');
    const actions = targetId ? `
      <span style="display:inline-flex;gap:4px;flex-wrap:wrap;">
        <a href="/admin?action=revoke_user_token&id=${encodeURIComponent(targetId)}" onclick="return confirm('Invalidate all active tokens for this user?')" style="padding:3px 8px;border-radius:4px;text-decoration:none;font-size:10px;font-weight:700;background:#f59e0b;color:#040711;">Revoke token</a>
        ${us.banned
          ? `<a href="/admin?action=unban&id=${encodeURIComponent(targetId)}" style="padding:3px 8px;border-radius:4px;text-decoration:none;font-size:10px;font-weight:700;background:#10b981;color:#fff;">Unban</a>`
          : `<a href="/admin?action=ban&id=${encodeURIComponent(targetId)}" onclick="return confirm('Ban this user and revoke their tokens?')" style="padding:3px 8px;border-radius:4px;text-decoration:none;font-size:10px;font-weight:700;background:#f43f5e;color:#fff;">Ban</a>`}
      </span>` : '';
    if (!u) return `<div class="adm-box" style="margin-top:8px;">No user found for <strong>${escA(us.query)}</strong>.${targetId ? ' Valid ID: preventive actions available. ' + actions : ''}</div>`;
    return `<div class="adm-box" style="margin-top:8px;display:flex;gap:14px;flex-wrap:wrap;align-items:center;">
      <span><strong>${escA(u.username || u.id)}</strong> <span style="color:#94a3b8;font-family:monospace;font-size:11px;">${escA(u.id)}</span>${us.banned ? ' <span style="color:#f43f5e;font-weight:700;">BANNED</span>' : ''}</span>
      <span style="color:#94a3b8;">last activity: ${fmtAge(Number(u.last_active) || 0)} · requests: ${Number(u.requests) || 0} · ${escA(u.country || '—')} · ${escA(u.os || '—')} · ${escA(u.client_type || '—')}</span>
      <span style="color:#94a3b8;">streams 24h/7d: ${Number(us.streams24h) || 0}/${Number(us.streams7d) || 0} · buscas 24h: ${Number(us.searches24h) || 0}</span>
      ${actions}
    </div>`;
  })();

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Admin Dashboard &bull; BitChord Addon Gateway</title>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/lipis/flag-icons@7.2.3/css/flag-icons.min.css">
    <link rel="stylesheet" href="/css/index.min.css?v=7.7">
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #09090b; color: #f8fafc; padding: 16px; margin: 0; font-size: 12px; }
        .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.75rem; margin: 1rem 0; }
        .stat-card { background: rgba(255,255,255,0.04);backdrop-filter:blur(18px) saturate(160%); border: 1px solid rgba(255,255,255,0.08); border-radius: 8px; padding: 0.85rem 1rem; }
        .stat-num { font-size: 1.5rem; font-weight: 800; color: #fff; margin-top: 0.15rem; }
        .stat-label { font-size: 0.7rem; text-transform: uppercase; color: #94a3b8; letter-spacing: 0.05em; font-weight: 600; }
        .analytics-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 0.85rem; margin-bottom: 1.5rem; }
        .chart-box { background: rgba(255,255,255,0.04);backdrop-filter:blur(18px) saturate(160%); border: 1px solid rgba(255,255,255,0.08); border-radius: 8px; padding: 1rem; }
        .chart-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem; }
        .chart-title { font-size: 0.85rem; font-weight: 700; color: #fff; }
        .progress-bar-wrap { margin-bottom: 0.5rem; }
        .progress-bar-label { display: flex; justify-content: space-between; font-size: 0.75rem; color: #cbd5e1; margin-bottom: 0.2rem; }
        .progress-track { width: 100%; height: 6px; background: rgba(255,255,255,0.05); border-radius: 3px; overflow: hidden; }
        .progress-fill { height: 100%; border-radius: 3px; transition: width 0.3s ease; }
        .table-wrap { overflow-x: auto; width: 100%; margin-top: 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08); background: rgba(255,255,255,0.04);backdrop-filter:blur(18px) saturate(160%); }
        table { width: 100%; border-collapse: collapse; min-width: 720px; }
        th, td { padding: 8px 10px; border-bottom: 1px solid rgba(255,255,255,0.06); font-size: 11px; text-align: left; }
        th { color: #94a3b8; background: #09090b; text-transform: uppercase; font-size: 10px; font-weight: 700; letter-spacing: 0.04em; position: sticky; top: 0; z-index: 1; white-space: nowrap; }
        tbody tr:nth-child(even) { background: rgba(255,255,255,0.015); }
        tbody tr:hover { background: rgba(255,255,255,0.05); }
        a { color: #fafafa; }
        .pill { display: inline-block; padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 700; }
        .pill-emerald { background: rgba(16,185,129,0.15); color: #10b981; border: 1px solid rgba(16,185,129,0.3); }
        /* admin liquid-glass layer v5.4 */
        *{box-sizing:border-box}html,body{overflow-x:clip}
        body{font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif!important;background:#09090b!important;color:#fafafa!important;max-width:1440px;margin:0 auto!important;padding:clamp(14px,2.5vw,28px)!important;font-size:13px!important}
        h2{font-family:'Plus Jakarta Sans',Inter,sans-serif;letter-spacing:-.02em}
        .stat-card,.chart-box,.table-wrap{border-radius:18px!important;background:rgba(255,255,255,.04)!important;border:1px solid rgba(255,255,255,.08)!important;box-shadow:inset 0 1px 0 rgba(255,255,255,.06),0 12px 32px rgba(0,0,0,.35)}
        .stat-card{padding:1rem 1.1rem!important;transition:transform .18s ease,border-color .18s ease}
        .stat-card:hover{transform:translateY(-2px);border-color:rgba(255,255,255,.16)!important}
        .stat-num{font-size:1.65rem!important;letter-spacing:-.02em}
        .stats-grid{grid-template-columns:repeat(auto-fit,minmax(190px,1fr))!important;gap:.85rem!important}
        .analytics-grid{grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr))!important}
        .table-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch}
        th{background:rgba(9,9,11,.92)!important;backdrop-filter:blur(12px)}
        th,td{padding:9px 11px!important}
        input,select,textarea{border-radius:12px!important;min-height:36px}
        input:focus,select:focus,textarea:focus{outline:none;border-color:rgba(255,255,255,.45)!important;box-shadow:0 0 0 3px rgba(255,255,255,.08)}
        button,a[href^="/admin?action="]{border-radius:999px!important;transition:transform .15s ease,filter .15s ease}
        button:active,a[href^="/admin?action="]:active{transform:scale(.96)}
        form{min-width:0}img,video{max-width:100%}
        /* admin compact v6.1: functional, no glass excess */
        .stat-card,.chart-box,.table-wrap{backdrop-filter:none!important;-webkit-backdrop-filter:none!important;border-radius:10px!important;box-shadow:none!important}
        .stat-card:hover{transform:none!important}
        .chart-box{padding:.8rem!important}
        th,td{padding:6px 8px!important}
        .adm-box{background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:.7rem .9rem;margin:.7rem 0}
        .adm-kpis{display:flex;gap:18px;flex-wrap:wrap;align-items:center;font-size:12px;color:#94a3b8}
        .adm-kpis strong{color:#fff;font-size:15px}
        details.adm-fold{margin:.7rem 0}
        details.adm-fold>summary{cursor:pointer;font-weight:700;font-size:12px;color:#cbd5e1;padding:6px 2px}
        .analytics-grid{margin-bottom:.5rem!important}
        @media(max-width:760px){
          body{padding:14px 12px calc(20px + env(safe-area-inset-bottom))!important;font-size:13px!important}
          .stats-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:.6rem!important}
          .stat-num{font-size:1.25rem!important;overflow-wrap:anywhere}
          .analytics-grid{grid-template-columns:minmax(0,1fr)!important}
          .chart-box{padding:.9rem!important}
          table{min-width:640px}
          input,select,textarea{font-size:16px!important;min-height:44px;max-width:100%}
          button{min-height:44px}
          form{flex-wrap:wrap!important;width:100%}
          form input{flex:1 1 160px;min-width:0!important;width:auto!important}
          a[href^="/admin?action="]{display:inline-flex;align-items:center;min-height:36px}
        }
        @media(max-width:380px){.stats-grid{grid-template-columns:minmax(0,1fr)!important}}
        @media(prefers-reduced-motion:reduce){*{transition:none!important}}
    </style>
</head>
<body>
    <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:10px; flex-wrap:wrap; gap:0.75rem;">
        <div>
            <h2 style="margin:0; font-size:1.2rem;">Admin Dashboard &bull; addon.palv.org</h2>
            <div style="color:#94a3b8; font-size:11px; margin-top:2px;">Audience Telemetry &bull; D1 Gateway &bull; Live Control</div>
        </div>
        <div style="display:flex; gap:0.5rem; align-items:center; flex-wrap:wrap;">
            <div style="display:inline-flex; align-items:center; gap:6px; background:rgba(16,185,129,0.12); border:1px solid rgba(16,185,129,0.3); padding:4px 8px; border-radius:6px; font-size:11px; font-weight:700; color:#10b981;">
                <span style="display:inline-block; width:7px; height:7px; border-radius:50%; background:#10b981; box-shadow:0 0 8px #10b981;"></span>
                <span id="live-text">Live Telemetry (3s)</span>
            </div>
            <a href="/" style="color:#fafafa; text-decoration:none; font-size:11px; font-weight:600;">Home</a>
            <a href="/status" style="color:#10b981; text-decoration:none; font-size:11px; font-weight:600;">Status</a>
            <a href="/admin?action=logout" style="color:#f43f5e; text-decoration:none; font-weight:700; font-size:11px; padding:4px 10px; border:1px solid rgba(244,63,94,0.3); border-radius:5px;">Sign Out</a>
        </div>
    </div>

    <!-- Notice Banners -->
    ${analytics?.msg ? `
    <div style="background: rgba(16,185,129,0.15); border: 1px solid rgba(16,185,129,0.4); color: #fff; padding: 12px 16px; border-radius: 8px; margin: 12px 0;">
        <div style="color: #10b981; font-size: 12px; font-weight: 700; margin-bottom: 6px;">
            ✓ ${analytics.msg}
        </div>
        ${analytics.msg.includes('https://') ? (() => {
          const urlMatch = analytics.msg.match(/https:\/\/[^\s]+/);
          const rawUrl = urlMatch ? urlMatch[0] : '';
          const deepLink = rawUrl.replace('https://', 'bitchord://');
          return `
            <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
              <input type="text" id="genLinkUrl" value="${rawUrl}" readonly style="flex:1; min-width:280px; padding:7px 10px; background:#040711; border:1px solid rgba(56,189,248,0.4); color:#fafafa; border-radius:5px; font-family:monospace; font-size:11px;" onclick="this.select()">
              <button onclick="navigator.clipboard.writeText(document.getElementById('genLinkUrl').value); this.innerText='Copied!';" style="padding:7px 12px; background:#fafafa; color:#040711; font-weight:700; border:none; border-radius:5px; font-size:11px; cursor:pointer;">Copy Link</button>
              <button onclick="navigator.clipboard.writeText('${deepLink}'); this.innerText='Deep Link Copied!';" style="padding:7px 12px; background:#10b981; color:#fff; font-weight:700; border:none; border-radius:5px; font-size:11px; cursor:pointer;">Copy Deep Link</button>
            </div>
          `;
        })() : ''}
    </div>` : ''}
    ${error ? `
    <div style="background: rgba(244,63,94,0.15); border: 1px solid rgba(244,63,94,0.4); color: #f43f5e; padding: 10px 14px; border-radius: 8px; margin: 12px 0; font-size: 12px; font-weight: 600;">
        ⚠ ${error}
    </div>` : ''}

    <!-- Gerador de Links Manuais (12 Horas sem Auth) -->
    <div style="margin: 1rem 0; padding: 1rem 1.25rem; background: linear-gradient(135deg, rgba(56,189,248,0.06), rgba(16,185,129,0.04)); border: 1px solid rgba(56,189,248,0.25); border-radius: 8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom: 0.75rem;">
            <div>
                <div style="font-size: 13px; font-weight: 800; color: #fff; display: flex; align-items: center; gap: 6px;">
                    <span>🔗</span> Gerador de Links de 24 Horas (Sem Auth / Manual)
                </div>
                <div style="color: #94a3b8; font-size: 11px; margin-top: 2px;">
                    Creates valid 24-hour links with a custom name, a 🔗 link avatar, and an ID marked as "generated by the administrator".
                </div>
            </div>
        </div>
        <form method="POST" action="/admin" style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
            <input type="hidden" name="action" value="generate_manual_link">
            <input type="text" name="manual_name" placeholder="Person's name or label (e.g. Peter, VIP 1, Friend Lucas)..." required style="flex: 1; min-width: 240px; padding: 8px 12px; background: #040711; border: 1px solid rgba(255,255,255,0.18); color: #fff; border-radius: 6px; font-size: 12px;">
            <button type="submit" style="padding: 8px 16px; background: linear-gradient(135deg, #10b981 0%, #059669 100%); color: #fff; border: none; font-weight: 700; font-size: 12px; border-radius: 6px; cursor: pointer; display: flex; align-items: center; gap: 6px;">
                <span>⚡</span> Generate 24h Link
            </button>
        </form>
    </div>

    <!-- Management Action Controls -->
    <div style="display:flex; gap:0.5rem; align-items:center; flex-wrap:wrap; margin: 0.85rem 0; padding: 0.75rem 1rem; background: rgba(255,255,255,0.04);backdrop-filter:blur(18px) saturate(160%); border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);">
        <span style="font-size:11px; font-weight:700; text-transform:uppercase; color:#94a3b8;">Controls:</span>
        <span style="padding:4px 8px; border-radius:5px; font-weight:700; font-size:11px; background:${isRegClosed ? '#ef4444' : '#10b981'}; color:#fff;">
            Maintenance Mode: ${isRegClosed ? 'ON' : 'OFF'}
        </span>
        <a href="/admin?action=toggle_registration" onclick="return confirm('Maintenance Mode ${isRegClosed ? 'OFF (open new registrations)' : 'ON (block new registrations; existing tokens remain valid)'}?')" style="padding:4px 10px; border-radius:5px; text-decoration:none; font-size:11px; font-weight:700; background:#334155; color:#fff; border:1px solid rgba(255,255,255,0.1);">
            ${isRegClosed ? 'Turn Maintenance Off' : 'Turn Maintenance On'}
        </a>
        <a href="/admin?action=invalidate_tokens" onclick="return confirm('Invalidate all tokens and active sessions globally now?')" style="padding:4px 10px; border-radius:5px; text-decoration:none; font-size:11px; font-weight:700; background:#ef4444; color:#fff;">
            Invalidar Todos Tokens
        </a>
        <a href="/admin?action=purge_cache" onclick="return confirm('Purge the in-memory cache, bump the Edge Cache version, and clear trending tracks?')" style="padding:4px 10px; border-radius:5px; text-decoration:none; font-size:11px; font-weight:700; background:#f59e0b; color:#040711;">
            Purgar Cache
        </a>
        <a href="/admin?action=wipe_trending" onclick="return confirm('Remove trending tracks with <= 1 hit?')" style="padding:4px 10px; border-radius:5px; text-decoration:none; font-size:11px; font-weight:700; background:#475569; color:#fff;">
            Limpar 1-Hit Trending
        </a>
        <a href="/admin?action=optimize_db" onclick="return confirm('Optimize SQLite (WAL checkpoint and PRAGMA optimize)?')" style="padding:4px 10px; border-radius:5px; text-decoration:none; font-size:11px; font-weight:700; background:#6366f1; color:#fff;">
            Otimizar DB
        </a>
        <form method="POST" action="/admin?action=set_dmca" style="display:flex; gap:0.35rem; align-items:center; margin:0;">
            <input type="text" name="dmca_ids" placeholder="DMCA: IDs separated by space/comma" style="background:#040711; border:1px solid rgba(255,255,255,0.15); color:#f8fafc; padding:4px 8px; border-radius:5px; font-size:11px; width:230px;" value="${(dmcaIdsPreview || []).join(' ')}">
            <button type="submit" style="padding:4px 10px; border-radius:5px; font-size:11px; font-weight:700; background:#ef4444; color:#fff; border:none; cursor:pointer;">Save DMCA Blocklist</button>
        </form>
        <a href="/admin?action=reconcile_db" onclick="return confirm('Run automatic database reconciliation (clean duplicate streams and align counters)?')" style="padding:4px 10px; border-radius:5px; text-decoration:none; font-size:11px; font-weight:700; background:#10b981; color:#040711;">
            Auto-Corrigir DB
        </a>
        <form method="POST" action="/admin" style="display:inline-flex; align-items:center; gap:6px; margin-left:auto; flex-wrap:wrap;">
            <input type="hidden" name="action" value="manual_ban">
            <input type="text" name="target" placeholder="Ban ID or IP..." required style="padding:5px 8px; font-size:11px; background:#040711; border:1px solid rgba(255,255,255,0.15); color:#fff; border-radius:4px; width:135px;">
            <input type="text" name="reason" placeholder="Reason..." style="padding:5px 8px; font-size:11px; background:#040711; border:1px solid rgba(255,255,255,0.15); color:#fff; border-radius:4px; width:110px;">
            <button type="submit" style="padding:5px 10px; border-radius:4px; font-size:11px; font-weight:700; background:#ef4444; color:#fff; border:none; cursor:pointer;">Ban Target</button>
        </form>
        <form method="POST" action="/admin" style="display:inline-flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <input type="hidden" name="action" value="manual_revoke">
            <input type="text" name="target" placeholder="User ID or Token..." required style="padding:5px 8px; font-size:11px; background:#040711; border:1px solid rgba(255,255,255,0.15); color:#fff; border-radius:4px; width:145px;">
            <button type="submit" style="padding:5px 10px; border-radius:4px; font-size:11px; font-weight:700; background:#f59e0b; color:#040711; border:none; cursor:pointer;">Revoke Token</button>
        </form>
    </div>

    <!-- KPI strip (compact) -->
    <div class="adm-box adm-kpis">
        <span>Online <strong id="kpi-online-now" style="color:#10b981;">${onlineNow}</strong></span>
        <span>Active 24h <strong id="kpi-active-24h">${active24h}</strong></span>
        <span>Streams today/total <strong id="kpi-total-requests" style="color:#10b981;">${streamsToday} <span style="color:#94a3b8;font-weight:600;">/ ${totalStreams}</span></strong></span>
        <span>Average latency <strong id="kpi-avg-latency">${avgLatency} ms</strong></span>
        <span style="color:#64748b;">users: ${totalUsers}</span>
    </div>

    <!-- Service health + user search -->
    <div class="adm-box">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
            <strong>Service health</strong>
            <span style="color:#64748b;font-size:11px;">streams per engine · searches 1h/24h: ${Number(searchH.h1) || 0}/${Number(searchH.h24) || 0} · client ping 1h: ${pingH.avg1h ? Math.round(pingH.avg1h) + 'ms avg / ' + Math.round(pingH.max1h || 0) + 'ms max (' + (Number(pingH.samples1h) || 0) + ' samples)' : 'sem samples'} · stream errors/timeouts are not stored in the DB</span>
        </div>
        <div class="table-wrap" style="margin-top:8px;">
            <table style="min-width:640px;">
                <thead><tr><th>Engine</th><th>Streams 1h</th><th>6h</th><th>24h</th><th>Listeners 24h</th><th>Last stream</th><th>Resolver latency*</th><th>Consecutive failures*</th></tr></thead>
                <tbody>${healthRows || '<tr><td colspan="8" style="color:#64748b;">No streams in the last 24h.</td></tr>'}</tbody>
            </table>
        </div>
        <div style="color:#64748b;font-size:10px;margin-top:6px;">* in memory since the last container restart; resets on restart.</div>
        <form method="GET" action="/admin" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:10px;">
            <strong style="font-size:12px;">User</strong>
            <input type="text" name="q" value="${escA(us?.query || '')}" placeholder="Discord ID or username..." style="flex:1;min-width:200px;padding:6px 10px;background:#040711;border:1px solid rgba(255,255,255,0.15);color:#fff;border-radius:6px;font-size:12px;">
            <button type="submit" style="padding:6px 14px;background:#fafafa;color:#040711;border:none;font-weight:700;font-size:12px;border-radius:6px;cursor:pointer;">Search</button>
            ${us ? '<a href="/admin" style="color:#94a3b8;font-size:11px;">clear</a>' : ''}
        </form>
        ${userSearchHtml}
    </div>

    <!-- Telegram connection + connected servers + FFAST mirror cache -->
    <div class="chart-box" style="margin:1rem 0;">
        <div class="chart-head">
            <span class="chart-title">Telegram &amp; Mirror Connections</span>
            <span class="stat-label">MTProto · channels · fuckingfast cache</span>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:8px; padding:12px;">
            ${(() => {
              if (!tgStatus) return '<span class="pill" style="color:#f59e0b;">Telegram unavailable in this runtime</span>';
              const tgColor = !tgStatus.enabled ? '#64748b' : tgStatus.connected ? '#10b981' : '#ef4444';
              const tgLabel = !tgStatus.enabled ? 'disabled' : tgStatus.connected ? 'connected' : 'offline';
              const ffColor = !ffStatus?.enabled ? '#64748b' : '#fafafa';
              return `
                <span class="pill" style="color:${tgColor}; border:1px solid ${tgColor}55;">telegram: ${tgLabel}</span>
                <span class="pill" style="color:#fafafa; border:1px solid rgba(56,189,248,0.3);">conta: ${tgStatus.user || 'n/d'}</span>
                <span class="pill" style="color:#94a3b8; border:1px solid rgba(148,163,184,0.3);">canais: ${tgStatus.channels || 0} · streams ativos: ${tgStatus.activeStreams || 0}</span>
                <span class="pill" style="color:${ffColor}; border:1px solid ${ffColor}55;">mirror ffast: ${ffStatus?.enabled ? 'on' : 'off'} · ${ffStatus?.files || 0} arquivos</span>
                ${tgStatus.lastError ? `<span class="pill" style="color:#ef4444; border:1px solid rgba(239,68,94,0.4);" title="${String(tgStatus.lastError).slice(0, 180)}">last error: ${String(tgStatus.lastError).slice(0, 70)}</span>` : ''}
              `;
            })()}
        </div>
        <div style="padding:0 12px 12px; font-size:11px; color:#94a3b8;">
            Servidores conectados agora:
            ${tgChannels.length ? tgChannels.map(c => `<span class="pill" style="margin:2px 4px 2px 0; color:${c.resolved ? '#10b981' : '#f59e0b'}; border:1px solid ${c.resolved ? '#10b98155' : '#f59e0b55'};">${c.raw}${c.hints && c.hints.length ? ' [' + c.hints.join(',') + ']' : ''} · ${c.resolved ? 'active' : c.retryInMs > 0 ? 'waiting ' + Math.ceil(c.retryInMs / 1000) + 's' : 'unresolved'}</span>`).join('') : '<span style="color:#64748b;">no channels configured</span>'}
        </div>
    </div>

    <div style="display:flex; justify-content:space-between; align-items:center; margin:1.5rem 0 0.4rem 0; flex-wrap:wrap; gap:0.6rem;">
        <div>
            <h3 style="margin:0; font-size:1.05rem;">Cache Telegram &rarr; fuckingfast</h3>
            <span style="font-size:11px; color:#94a3b8;">${ffCache.length} faixas espelhadas &bull; reenvio semanal &bull; checagem de link sob demanda</span>
        </div>
    </div>
    <div class="table-wrap">
        <table>
            <thead><tr>
                <th>Track</th><th>Origin (channel:message)</th><th>FFast Link</th><th>Expires</th><th>Check</th>
            </tr></thead>
            <tbody>
                ${ffCache.length ? ffCache.map(r => `
                    <tr>
                        <td style="max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${String(r.name || '').replace(/"/g, '&quot;')}">${String(r.name || '-').slice(0, 60)}</td>
                        <td style="font-size:11px; color:#94a3b8;">${String(r.channel || r.source || '-')} <br/>${r.channelIndex ?? '-'}:${r.messageId ?? '-'}</td>
                        <td><a href="${String(r.directUrl && (Date.now() - (r.directUrlAt || 0) < 43200000) ? r.directUrl : r.url)}" target="_blank" rel="noopener" style="color:#fafafa; text-decoration:none; font-size:11px;">${r.directUrl && (Date.now() - (r.directUrlAt || 0) < 43200000) ? 'direto' : 'arquivo'}</a></td>
                        <td style="font-size:11px; color:#94a3b8;">${r.expiry ? new Date(r.expiry).toLocaleString('en-US') : '-'}</td>
                        <td style="white-space:nowrap;">
                            <a href="/admin?action=ffast_resolve&key=${encodeURIComponent(r.key)}" style="padding:4px 8px; border-radius:5px; background:rgba(168,85,247,0.15); border:1px solid rgba(168,85,247,0.35); color:#a855f7; font-weight:700; font-size:11px; text-decoration:none;">Resolver</a>
                            <a href="/admin?action=ffast_check&key=${encodeURIComponent(r.key)}" style="padding:4px 8px; border-radius:5px; background:rgba(56,189,248,0.15); border:1px solid rgba(56,189,248,0.35); color:#fafafa; font-weight:700; font-size:11px; text-decoration:none;">Check</a>
                            <a href="/admin?action=ffast_refresh&key=${encodeURIComponent(r.key)}" onclick="return confirm('Download from MTProto and re-upload this track to FFast?')" style="padding:4px 8px; border-radius:5px; background:rgba(16,185,129,0.15); border:1px solid rgba(16,185,129,0.35); color:#10b981; font-weight:700; font-size:11px; text-decoration:none;">Renew</a>
                        </td>
                    </tr>
                `).join('') : '<tr><td colspan="5" style="text-align:center; padding:1.2rem; color:#64748b;">No tracks in cache. Run npm run fuckingfast-run or make a stream request.</td></tr>'}
            </tbody>
        </table>
    </div>

    <details class="adm-fold"><summary>Analytics (activity by hour · OS · client)</summary>
    <div class="analytics-grid">
        <!-- Panel 1: Hourly Distribution (SVG Heat Chart) -->
        <div class="chart-box">
            <div class="chart-head">
                <span class="chart-title">Audience Activity by Time of Day (24h)</span>
                <span class="stat-label">UTC Hours 00 - 23</span>
            </div>
            <svg viewBox="0 0 540 115" width="100%" height="115" style="overflow:visible;">
                ${svgBars}
                <line x1="0" y1="92" x2="540" y2="92" stroke="rgba(255,255,255,0.1)" stroke-width="1"/>
                <text x="8" y="108" fill="#64748b" font-size="10" font-family="monospace">00:00</text>
                <text x="140" y="108" fill="#64748b" font-size="10" font-family="monospace">06:00</text>
                <text x="270" y="108" fill="#64748b" font-size="10" font-family="monospace">12:00</text>
                <text x="400" y="108" fill="#64748b" font-size="10" font-family="monospace">18:00</text>
                <text x="510" y="108" fill="#64748b" font-size="10" font-family="monospace">23:00</text>
            </svg>
        </div>

        <!-- Panel 2: Operating Systems Breakdown -->
        <div class="chart-box">
            <div class="chart-head">
                <span class="chart-title">User Operating Systems</span>
                <span class="stat-label">${totalUsers} Total Listeners</span>
            </div>
            ${Object.entries(osCount).map(([os, count]) => {
              const pct = Math.round((count / totalOs) * 100);
              const color = osColors[os] || '#a855f7';
              return `
                <div class="progress-bar-wrap">
                    <div class="progress-bar-label">
                        <span><strong>${os}</strong></span>
                        <span>${count} users (${pct}%)</span>
                    </div>
                    <div class="progress-track">
                        <div class="progress-fill" style="width: ${pct}%; background: ${color};"></div>
                    </div>
                </div>`;
            }).join('')}
        </div>

        <!-- Panel 4: Client Origins / Referrers -->
        <div class="chart-box">
            <div class="chart-head">
                <span class="chart-title">Client Distribution</span>
                <span class="stat-label">${totalClients} Registered Clients</span>
            </div>
            ${Object.entries(clientCount).map(([client, count]) => {
              const pct = totalClients > 0 ? Math.round((count / totalClients) * 100) : 0;
              const color = clientColors[client] || '#fafafa';
              return `
                <div class="progress-bar-wrap">
                    <div class="progress-bar-label">
                        <span><strong>${client}</strong></span>
                        <span>${count} users (${pct}%)</span>
                    </div>
                    <div class="progress-track"><div class="progress-fill" style="width:${pct}%; background:${color};"></div></div>
                </div>`;
            }).join('') || '<div style="color:#64748b; font-size:11px;">No client data recorded.</div>'}
        </div>
    </div></details>

    <details class="adm-fold"><summary>Mirror caches + trending</summary>
    <!-- Mirror Server Edge Caches Table (CDN Storage Management) -->
    <div style="display:flex; justify-content:space-between; align-items:center; margin: 1.5rem 0 0.4rem 0; flex-wrap:wrap; gap:0.6rem;">
        <div>
            <h3 style="margin:0; font-size:1.05rem;">Mirror Server Edge Caches (Catbox + Litterbox)</h3>
            <span style="font-size:11px; color:#94a3b8;">${(analytics?.mirrorCaches || []).length} active tracks in remote mirrors &bull; 7-day retention</span>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
            ${trendingCacheActive ? `
                <a href="/admin?action=toggle_trending_cache" onclick="return confirm('Pause the trending cache? Tracks will stream directly from the default engines (upstream).')" style="padding:6px 12px; border-radius:6px; background:rgba(239,68,68,0.15); border:1px solid rgba(239,68,68,0.4); color:#ef4444; font-weight:700; font-size:11px; text-decoration:none; display:inline-flex; align-items:center; gap:5px;">
                    <span>⏸️</span> <span>Pause Trending Cache (Bypass Active)</span>
                </a>
            ` : `
                <a href="/admin?action=toggle_trending_cache" onclick="return confirm('Re-enable the trending cache with Catbox and Litterbox?')" style="padding:6px 12px; border-radius:6px; background:rgba(16,185,129,0.15); border:1px solid rgba(16,185,129,0.4); color:#10b981; font-weight:700; font-size:11px; text-decoration:none; display:inline-flex; align-items:center; gap:5px;">
                    <span>▶️</span> <span>Enable Trending Cache (Catbox/Litterbox)</span>
                </a>
            `}
            <a href="/admin?action=purge_cache" onclick="return confirm('WARNING: Clear the entire trending cache and wipe the D1 table?')" style="padding:6px 12px; border-radius:6px; background:#ef4444; color:#fff; font-weight:700; font-size:11px; text-decoration:none;">
                Purgar Todo o Cache
            </a>
        </div>
    </div>
    <div class="table-wrap">
        <table>
            <thead>
                <tr>
                    <th style="width:30px;">#</th>
                    <th>Track / Metadata</th>
                    <th>Mirror Destination</th>
                    <th>Listeners (7d)</th>
                    <th>Hits</th>
                    <th>Expires in</th>
                    <th>Actions</th>
                </tr>
            </thead>
            <tbody>
                ${mirrorCacheRows || '<tr><td colspan="7" style="text-align:center; padding:1.2rem; color:#94a3b8;">No tracks stored in mirror cache right now.</td></tr>'}
            </tbody>
        </table>
    </div>

    <!-- Trending Tracks & Telemetry Table -->
    <div style="display:flex; justify-content:space-between; align-items:center; margin: 1.5rem 0 0.4rem 0;">
        <h3 style="margin:0; font-size:1.05rem;">Trending Tracks & Stream Telemetry</h3>
    </div>
    <div class="table-wrap">
        <table>
            <thead>
                <tr>
                    <th>Rank</th>
                    <th>Track / Artist</th>
                    <th>Streams (24h)</th>
                    <th>Last Streamed</th>
                    <th>Listeners (24h)</th>
                </tr>
            </thead>
            <tbody id="trending-tbody">
                ${trendingRows}
            </tbody>
        </table>
    </div>

    </details>

    <!-- Connected Users Header & IP Audit Modal Trigger -->
    <div style="display:flex; justify-content:space-between; align-items:center; margin: 1.5rem 0 0.4rem 0; flex-wrap:wrap; gap:0.5rem;">
        <div>
            <h3 style="margin:0; font-size:1.05rem;">Connected Users & Telemetry</h3>
            <span style="font-size:11px; color:#94a3b8;">Status updated in real time (live telemetry every 3s) &bull; IPs censored by default</span>
        </div>
        <button type="button" onclick="toggleIpModal()" style="padding:5px 12px; background:#1e293b; color:#fafafa; border:1px solid rgba(56,189,248,0.3); border-radius:6px; font-weight:700; font-size:11px; cursor:pointer; display:inline-flex; align-items:center; gap:6px;">
            <span>🛡️</span> <span>View IPs (Audit Panel)</span>
        </button>
    </div>

    <!-- Dedicated IP Audit Block (Reveals clean IPv4 addresses) -->
    <div id="ipAuditBlock" style="display:none; margin: 0.75rem 0 1.25rem 0; padding: 1rem; background: #0b1120; border-radius: 8px; border: 1px solid rgba(56,189,248,0.35); box-shadow: 0 4px 20px rgba(0,0,0,0.5);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom: 0.75rem; border-bottom: 1px solid rgba(255,255,255,0.06); padding-bottom: 6px;">
            <div style="display:flex; align-items:center; gap:8px;">
                <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#fafafa; box-shadow:0 0 8px #fafafa;"></span>
                <span style="font-weight:700; font-size:12px; color:#fafafa; text-transform:uppercase; letter-spacing:0.04em;">Network Audit &bull; Unmasked IPs (Clean IPv4 Format)</span>
            </div>
            <button onclick="toggleIpModal()" style="background:none; border:none; color:#94a3b8; cursor:pointer; font-size:13px; font-weight:700;" title="Close">✕ Close</button>
        </div>
        <div class="table-wrap" style="margin-top:0;">
            <table>
                <thead>
                    <tr>
                        <th style="width:30px;">#</th>
                        <th>Discord User</th>
                        <th>Country</th>
                        <th>IPv4 IP (Revealed)</th>
                        <th>Actions</th>
                    </tr>
                </thead>
                <tbody id="ip-audit-tbody">
                    ${ipAuditRows}
                </tbody>
            </table>
        </div>
    </div>

    <div class="table-wrap">
        <table>
            <thead>
                <tr>
                    <th>Discord User</th>
                    <th>Activity</th>
                    <th>Token Expiration</th>
                    <th>Country</th>
                    <th>Last IP</th>
                    <th>OS</th>
                    <th>Client</th>
                    <th>Requests</th>
                    <th>Last Action</th>
                    <th>Status</th>
                    <th>Actions</th>
                </tr>
            </thead>
            <tbody id="users-tbody">
                ${rows}
            </tbody>
        </table>
    </div>

    ${(bans.length > 0 || ipBans.length > 0) ? `
        <div style="display:flex; justify-content:space-between; align-items:center; margin: 1.5rem 0 0.4rem 0;">
            <h3 style="margin: 0; font-size: 1.05rem;">Blocked Targets (IDs and IPs)</h3>
            <span style="font-size:11px; color:#94a3b8;">${bans.length + ipBans.length} bloqueios ativos no gateway</span>
        </div>
        <div class="table-wrap" style="max-width: 650px;">
            <table>
                <thead>
                    <tr>
                        <th>Target (Discord ID / IP)</th>
                        <th>Type</th>
                        <th>Action</th>
                    </tr>
                </thead>
                <tbody id="bans-tbody">
                    ${allBansRows}
                </tbody>
            </table>
        </div>
    ` : ''}

    <script>
        function toggleIpModal() {
            var el = document.getElementById('ipAuditBlock');
            if (!el) return;
            el.style.display = (el.style.display === 'none' || !el.style.display) ? 'block' : 'none';
            if (el.style.display === 'block') {
                el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        }

        // Live KPIs a cada 3s (endpoint leve); tabelas completas a cada 30s.
        var isPolling = true;
        var pollTick = 0;
        async function fetchLiveTelemetry() {
            if (!isPolling || document.hidden) return;
            var light = (pollTick++ % 10) !== 0;
            try {
                var res = await fetch('/admin?action=' + (light ? 'live_kpis' : 'live_telemetry'), {
                    headers: { 'Accept': 'application/json' },
                    cache: 'no-store'
                });
                if (!res.ok) return;
                var data = await res.json();
                if (data.kpis) {
                    var elAct = document.getElementById('kpi-active-24h');
                    if (elAct && data.kpis.active24h !== undefined) elAct.textContent = data.kpis.active24h;
                    var elOn = document.getElementById('kpi-online-now');
                    if (elOn && data.kpis.onlineNow !== undefined) elOn.textContent = data.kpis.onlineNow;
                    var elReq = document.getElementById('kpi-total-requests');
                    if (elReq && data.kpis.totalStreams !== undefined) {
                        elReq.innerHTML = (data.kpis.streamsToday || 0) + ' <span style="font-size:0.85rem; color:#94a3b8; font-weight:600;">/ ' + (data.kpis.totalStreams || data.kpis.totalRequests || 0) + '</span>';
                    } else if (elReq && data.kpis.totalRequests !== undefined) {
                        elReq.textContent = data.kpis.totalRequests;
                    }
                    var elLat = document.getElementById('kpi-avg-latency');
                    if (elLat && data.kpis.avgLatency !== undefined) elLat.textContent = data.kpis.avgLatency + ' ms';
                }
                if (data.usersHtml) {
                    var uBody = document.getElementById('users-tbody');
                    if (uBody) uBody.innerHTML = data.usersHtml;
                }
                if (data.trendingHtml) {
                    var tBody = document.getElementById('trending-tbody');
                    if (tBody) tBody.innerHTML = data.trendingHtml;
                }
                if (data.ipAuditHtml) {
                    var ipBody = document.getElementById('ip-audit-tbody');
                    if (ipBody) ipBody.innerHTML = data.ipAuditHtml;
                }
                if (data.bansHtml) {
                    var bBody = document.getElementById('bans-tbody');
                    if (bBody) bBody.innerHTML = data.bansHtml;
                }
                var lt = document.getElementById('live-text');
                if (lt) {
                    var nowTime = new Date().toLocaleTimeString();
                    lt.textContent = 'Live • ' + nowTime;
                }
            } catch (e) {
                var lt = document.getElementById('live-text');
                if (lt) lt.textContent = 'Reconnecting...';
            }
        }
        setInterval(fetchLiveTelemetry, 10000);
    </script>
    <script src="/js/index.min.js?v=7.7" defer></script>
</body>
</html>`;
}

// ── Edge Sliding Window Rate Limiter (100 req/min) ──────────────────────────
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
function isRateLimited(key: string, limit: number = 100): boolean {
  const now = Date.now();
  if (rateLimitMap.size > 2000) {
    for (const [k, v] of rateLimitMap.entries()) {
      if (now > v.resetAt) rateLimitMap.delete(k);
    }
  }
  const entry = rateLimitMap.get(key);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(key, { count: 1, resetAt: now + 60000 });
    return false;
  }
  entry.count++;
  return entry.count > limit;
}

// ── Checkpoint Page HTML Renderer (Dual-Timer + Turnstile + Anti-Adblock) ────
function renderCheckpointHtml(options: { user: any; step: string; sitekey: string }): string {
  const { user, step, sitekey } = options;
  const isStep2 = step === '2';

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, viewport-fit=cover">
    <title>Verification Checkpoint (24h) | palv addon</title>
    <link rel="icon" href="https://static.palv.org/brand/p.svg" type="image/svg+xml">
    <link rel="stylesheet" href="https://static.palv.org/css/palv-glass.css">
    <link rel="stylesheet" href="/css/index.min.css?v=7.7">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">

    ${isStep2 ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
</head>
<body>
    <div class="container">
        <header class="top-bar">
            <div class="badge-bar">
                <div class="pulse" id="pingPulse"></div>
                <span>Access Checkpoint:</span>
                <span class="mono" style="color: var(--emerald);">Step ${isStep2 ? '2 of 2' : '1 of 2'}</span>
            </div>
            <nav class="nav-links">
                <a href="/docs">Docs</a>
                <a href="/help">Help & FAQ</a>
                <a href="/about">About</a>
                <span class="pill pill-emerald">Quality varies by source</span>
            </nav>
        </header>

        <section class="card" style="border: 1px solid rgba(16, 185, 129, 0.3); background: rgba(16, 185, 129, 0.03); margin-bottom: 2rem;">
            <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border); padding-bottom: 1rem; margin-bottom: 1.5rem;">
                <div style="display: flex; align-items: center; gap: 0.8rem">
                    <img src="${user?.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png'}" style="width: 44px; height: 44px; border-radius: 50%; border:2px solid #5865F2" alt="Discord avatar">
                    <div>
                        <div style="font-size:1rem; font-weight:700; color:#fff;">${user?.username || 'Discord User'}</div>
                        <div style="font-size:0.75rem; color:var(--muted); font-family:'JetBrains Mono', monospace">ID: ${user?.id || '---'}</div>
                    </div>
                </div>
                <span class="pill pill-accent" style="color:#10b981; border-color:rgba(16,185,129,0.3)">Step ${isStep2 ? '2/2' : '1/2'}</span>
            </div>

            ${!isStep2 ? `
                <div style="text-align: center; padding: 1rem 0;">
                    <div class="hero-tags" style="justify-content: center; margin-bottom: 1rem;">
                        <span class="pill pill-accent">Step 1 of 2</span>
                        <span class="pill pill-emerald">Validation In Progress</span>
                    </div>
                    <h2 style="font-size: 1.4rem; font-weight: 800; color: #fff; margin-bottom: 0.5rem;">
                        Loading gateway edge resources
                    </h2>
                    <p style="color: var(--muted); font-size: 0.95rem; max-width: 540px; margin: 0 auto 1.5rem;">
                        Please wait for the brief countdown to verify mirror connectivity and enable the next step button.
                    </p>

                    <div style="background: rgba(255,255,255,0.08); border-radius: 999px; height: 10px; overflow: hidden; max-width: 420px; margin: 0 auto 1.25rem;">
                        <div id="progressBar" style="background: var(--emerald, #10b981); width: 0%; height: 100%; transition: width 0.3s linear;"></div>
                    </div>

                    <div style="margin-bottom: 2rem;">
                        <span style="font-size: 2.5rem; font-weight: 800; color: #fff;" class="mono" id="secondsLeft">10</span>
                        <span style="font-size: 1.1rem; color: var(--muted); margin-left: 0.35rem;">seconds remaining</span>
                    </div>

                    <button id="btnContinue" disabled class="btn btn-emerald" style="opacity: 0.45; cursor: not-allowed; width: 100%; max-width: 420px; padding: 1rem; font-size: 1rem; font-weight: 700; margin: 0 auto;" onclick="handleContinue()">
                        Please wait for countdown...
                    </button>
                </div>

                <script>
                  (function() {
                    var total = 10;
                    var startTime = Date.now();
                    var elSec = document.getElementById('secondsLeft');
                    var elBar = document.getElementById('progressBar');
                    var elBtn = document.getElementById('btnContinue');

                    var timer = setInterval(function() {
                      var elapsed = Math.floor((Date.now() - startTime) / 1000);
                      var remaining = Math.max(0, total - elapsed);
                      if (elSec) elSec.textContent = remaining;
                      if (elBar) elBar.style.width = Math.min(100, Math.round(((total - remaining) / total) * 100)) + '%';
                      if (remaining <= 0) {
                        clearInterval(timer);
                        if (elBtn) {
                          elBtn.disabled = false;
                          elBtn.style.opacity = '1';
                          elBtn.style.cursor = 'pointer';
                          elBtn.textContent = 'Continue to Captcha Verification';
                        }
                      }
                    }, 250);

                    window.handleContinue = function() {
                      var elapsed = Math.floor((Date.now() - startTime) / 1000);
                      if (elapsed < total) return;
                      window.location.href = '/checkpoint?step=2';
                    };
                  })();
                </script>
            ` : `
                <div style="text-align: center; padding: 1rem 0;">
                    <div class="hero-tags" style="justify-content: center; margin-bottom: 1rem;">
                        <span class="pill pill-accent">Step 2 of 2</span>
                        <span class="pill pill-emerald">Turnstile Challenge</span>
                    </div>
                    <h2 style="font-size: 1.4rem; font-weight: 800; color: #fff; margin-bottom: 0.5rem;">
                        Cloudflare Interactive Verification
                    </h2>
                    <p style="color: var(--muted); font-size: 0.95rem; max-width: 540px; margin: 0 auto 1.5rem;">
                        Complete the interactive challenge below to confirm human attendance and issue your token.
                    </p>

                    <div style="display: flex; justify-content: center; margin: 1.5rem 0;">
                        <div class="cf-turnstile" data-sitekey="${sitekey}" data-callback="onTurnstileSuccess"></div>
                    </div>

                    <div id="finalContainer" style="display: none; border-top: 1px solid var(--border); padding-top: 1.5rem; text-align: center; max-width: 460px; margin: 1.5rem auto 0;">
                        <div style="color: #10b981; font-weight: 700; font-size: 1.1rem; margin-bottom: 0.5rem;">
                            Verification Completed Successfully!
                        </div>
                        <p style="color: var(--muted); font-size: 0.9rem; margin-bottom: 1.25rem;">
                            Please wait <span id="finalCount" class="mono" style="font-weight: 700; color: #fff;">10</span>s while the 24-hour manifest is cryptographically signed.
                        </p>
                        <button id="btnFinalSubmit" disabled class="btn btn-emerald" style="opacity: 0.45; cursor: not-allowed; width: 100%; padding: 1rem; font-size: 1rem; font-weight: 700;" onclick="submitVerification()">
                            Releasing in 10s...
                        </button>
                    </div>
                </div>

                <script>
                  var cfToken = '';
                  window.onTurnstileSuccess = function(token) {
                    cfToken = token;
                    var box = document.getElementById('finalContainer');
                    var btn = document.getElementById('btnFinalSubmit');
                    var countEl = document.getElementById('finalCount');
                    if (box) box.style.display = 'block';

                    var left = 10;
                    var t = setInterval(function() {
                      left--;
                      if (countEl) countEl.textContent = left;
                      if (btn && left > 0) btn.textContent = 'Releasing in ' + left + 's...';
                      if (left <= 0) {
                        clearInterval(t);
                        if (btn) {
                          btn.disabled = false;
                          btn.style.opacity = '1';
                          btn.style.cursor = 'pointer';
                          btn.textContent = 'Unlock my BitChord Addon (24 Hours)';
                        }
                      }
                    }, 1000);
                  };

                  window.submitVerification = function() {
                    var btn = document.getElementById('btnFinalSubmit');
                    if (btn) {
                      btn.disabled = true;
                      btn.textContent = 'Signing 24-hour session token...';
                    }
                    fetch('/checkpoint/verify', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ turnstileToken: cfToken })
                    })
                    .then(function(res) { return res.json(); })
                    .then(function(data) {
                      if (data && data.success) {
                        window.location.href = data.redirect || '/?verified=1';
                      } else {
                        alert((data && data.message) || 'Verification challenge failed. Please reload the page.');
                        if (btn) {
                          btn.disabled = false;
                          btn.textContent = 'Try Again';
                        }
                      }
                    })
                    .catch(function() {
                      alert('Error communicating with gateway. Please try again.');
                      if (btn) {
                        btn.disabled = false;
                        btn.textContent = 'Try Again';
                      }
                    });
                  };
                </script>
            `}
        </section>

        <footer class="footer">
            <p>palv addon gateway &bull; quality depends on source and track</p>
        </footer>
    </div>
    <script src="https://instant.page/5.2.0" type="module" integrity="sha384-jnZyxPjiipYXnSU0ygqeac2q7CVYMbh84q0uHVRRxEtvFPiQYbXWUorga2aqZJ0z"></script>
    <script data-cfasync="false" src="/js/index.min.js?v=7.7" defer></script>
    <script src="https://static.palv.org/js/palv-reveal.js" defer></script>
</body>
</html>`;
}

// ── Checkpoint Complete Page HTML Renderer (1-Click Install & Token Output) ──
function renderCheckpointCompleteHtml(options: { user: any; token: string; discordId: string }): string {
  const { user, token, discordId } = options;
  const manifestUrl = `https://addon.palv.org/${token}/manifest.json`;
  const bitchordDeepLink = `bitchord://addon.palv.org/${token}/manifest.json`;
  const avatarUrl = safeAvatarUrl(user?.avatar);
  const username = user?.username || `User (${discordId.slice(0, 6)}...)`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, viewport-fit=cover">
    <title>Session Activated &bull; BitChord Addon Gateway</title>
    <link rel="icon" href="https://static.palv.org/brand/p.svg" type="image/svg+xml">
    <link rel="stylesheet" href="https://static.palv.org/css/palv-glass.css">
    <link rel="stylesheet" href="/css/index.min.css?v=7.7">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">

</head>
<body class="dark-theme">
    <div class="shell">
        <header class="navbar" role="banner">
            <div class="nav-brand">
                <a href="/" class="brand-link" aria-label="Addon Home">
                    <span class="brand-dot"></span>
                    <span class="brand-text">BitChord<span class="brand-accent">Addon</span></span>
                </a>
            </div>
            <div class="nav-right">
                <a href="/status" class="nav-link">Status</a>
                <a href="/docs" class="nav-link">Docs</a>
            </div>
        </header>

        <!-- Verification Success Card -->
        <section class="glass-panel" style="padding: 2.25rem 2rem; margin: 2rem 0; text-align: center;">
            <div style="display: inline-flex; align-items: center; justify-content: center; width: 64px; height: 64px; border-radius: 50%; background: rgba(16,185,129,0.15); border: 2px solid #10b981; color: #10b981; font-size: 2rem; margin-bottom: 1.25rem;">
                &#10003;
            </div>
            <div class="hero-tags" style="justify-content: center; margin-bottom: 1rem;">
                <span class="pill pill-emerald">24-Hour Session Active</span>
                <span class="pill pill-accent">Quality varies by source</span>
            </div>
            <h1 style="font-size: 1.85rem; font-weight: 800; color: #fff; margin: 0 0 0.75rem 0;">
                Verification Completed
            </h1>
            <p style="color: var(--muted); font-size: 1rem; max-width: 540px; margin: 0 auto 1.75rem;">
                Your session is activated for the next 24 hours. Install or paste your personal Addon URL into BitChord. Atmos, Hi-Res and Lossless depend on what each source delivers for that track.
            </p>

            <!-- Discord Identity Card -->
            <div style="background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 1rem 1.25rem; max-width: 480px; margin: 0 auto 2rem; display: flex; align-items: center; justify-content: space-between;">
                <div style="display: flex; align-items: center; gap: 12px;">
                    <img src="${escHtml(avatarUrl)}" alt="${escHtml(username)}" style="width: 44px; height: 44px; border-radius: 50%; border: 1px solid rgba(255,255,255,0.15);">
                    <div style="text-align: left;">
                        <div style="color: #fff; font-weight: 700; font-size: 0.95rem;">${escHtml(username)}</div>
                        <div style="color: #94a3b8; font-size: 0.75rem; font-family: monospace;">ID: ${escHtml(discordId)}</div>
                    </div>
                </div>
                <span class="pill pill-emerald" style="font-size: 11px;">Verified</span>
            </div>

            <!-- Install & Copy Actions -->
            <div style="display: flex; flex-direction: column; gap: 0.85rem; max-width: 480px; margin: 0 auto 2rem;">
                <a href="${bitchordDeepLink}" class="btn btn-emerald" style="width: 100%; padding: 0.95rem; font-size: 1rem; font-weight: 700; text-decoration: none; display: flex; align-items: center; justify-content: center; gap: 8px;">
                    <span>Open in BitChord Player</span>
                </a>
                <div style="position: relative;">
                    <input type="text" id="manifestInput" readonly value="${manifestUrl}" style="width: 100%; box-sizing: border-box; padding: 0.85rem 5rem 0.85rem 1rem; background: #040711; border: 1px solid rgba(255,255,255,0.15); color: #fafafa; border-radius: 8px; font-family: monospace; font-size: 0.85rem;" onclick="this.select();">
                    <button id="copyBtn" onclick="copyManifestUrl()" style="position: absolute; right: 6px; top: 6px; bottom: 6px; padding: 0 14px; background: #fafafa; color: #040711; border: none; border-radius: 6px; font-size: 12px; font-weight: 700; cursor: pointer;">
                        Copy
                    </button>
                </div>
                <a href="/" style="color: #94a3b8; font-size: 0.85rem; text-decoration: none; margin-top: 0.5rem;">Return to Gateway Home</a>
            </div>
        </section>

        <footer class="footer">
            <p>BitChord Addon Gateway &bull; search, stream and ISRC resources</p>
        </footer>
    </div>

    <script>
        function copyManifestUrl() {
            var input = document.getElementById('manifestInput');
            var btn = document.getElementById('copyBtn');
            if (!input || !btn) return;
            input.select();
            input.setSelectionRange(0, 99999);
            navigator.clipboard.writeText(input.value).then(function() {
                var prevText = btn.textContent;
                btn.textContent = 'Copied!';
                btn.style.background = '#10b981';
                btn.style.color = '#fff';
                setTimeout(function() {
                    btn.textContent = prevText;
                    btn.style.background = '#fafafa';
                    btn.style.color = '#040711';
                }, 2000);
            }).catch(function() {
                document.execCommand('copy');
            });
        }
    </script>
    <script src="https://instant.page/5.2.0" type="module" integrity="sha384-jnZyxPjiipYXnSU0ygqeac2q7CVYMbh84q0uHVRRxEtvFPiQYbXWUorga2aqZJ0z"></script>
    <script data-cfasync="false" src="/js/index.min.js?v=7.7" defer></script>
    <script src="https://static.palv.org/js/palv-reveal.js" defer></script>
</body>
</html>`;
}

// ── Cloudflare Worker Main Handler ──────────────────────────────────────────
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    let path = url.pathname.replace(/^\/+|\/+$/g, '');
    // Strip token prefix (50+ hex chars) from path for routing
    path = path.replace(/^[a-f0-9]{50,}\//i, '');
    const secret = env.TOKEN_SECRET || "";
    const adminPass = env.ADMIN_PASSWORD || "";

    // cf-connecting-ip is set by server.js from the trusted local proxy hop.
    const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || '127.0.0.1';
    const country = request.headers.get('cf-ipcountry') || 'US';
    const parts = clientIp.split('.');
    const censoredIp = parts.length === 4 ? `${parts[0]}.${parts[1]}.•••.•••` : clientIp.slice(0, 8) + '•••';

    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Origin, Content-Type, Accept, Range, x-bitchord-token',
      'X-Robots-Tag': 'noindex, nofollow, noarchive'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // ── Edge Rate Limiter (100 req/min per IP / Token) ──────────────────
    const rateLimitKey = request.headers.get('x-bitchord-token') || clientIp;
    if (isRateLimited(rateLimitKey)) {
      return new Response(JSON.stringify({
        error: 'rate_limited',
        message: 'Rate limit of 100 requests per minute exceeded. Please wait before making new requests.',
        retryAfter: 60
      }), {
        status: 429,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Retry-After': '60',
          'X-RateLimit-Limit': '100',
          'X-RateLimit-Remaining': '0',
          ...corsHeaders
        }
      });
    }

    // IP Ban Check
    if (await isIpBanned(clientIp, env)) {
      return buildBlockedJsonResponse('IP address suspended for bot/datacenter activity');
    }

    // Ping check & latency telemetry
    if (url.searchParams.get('action') === 'ping') {
      return new Response('pong', {
        headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', ...corsHeaders }
      });
    }

    if (url.searchParams.get('action') === 'service_ping') {
      const services = await getServicesPing();
      return new Response(JSON.stringify({ updated: Date.now(), services }), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders }
      });
    }

    if (url.searchParams.get('action') === 'report_ping') {
      const lat = url.searchParams.get('latency');
      const token = url.searchParams.get('token');
      const latNum = Number(lat);
      // Descarta samples inválidas: valores antigos vindos de parseInt(query)
      // poluíam a métrica de latência com até 4,4s.
      if (lat && token && Number.isFinite(latNum) && latNum >= 5 && latNum <= 1000) {
        const dId = await verifyDiscordToken(token, secret, env);
        if (dId) {
          await trackUserActivity(env, dId, clientIp, country, 'ping', String(Math.round(latNum)));
        }
      }
      return new Response('ok', { headers: corsHeaders });
    }

    // 🔄 Renew Token (Early Renewal - extends session by 24h from now)
    if (url.searchParams.get('action') === 'renew_token' && request.method === 'POST') {
      const token = url.searchParams.get('token');
      if (!token) {
        return new Response(JSON.stringify({ error: 'missing_token' }), { status: 400, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      }
      const dId = await verifyDiscordToken(token, secret, env);
      if (!dId) {
        return new Response(JSON.stringify({ error: 'invalid_token' }), { status: 401, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      }
      const newExp = Math.floor(Date.now() / 1000) + 86400;
      const parts = token.split('.');
      if (parts.length !== 3) {
        return new Response(JSON.stringify({ error: 'malformed_token' }), { status: 400, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      }
      let payload;
      try {
        payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      } catch {
        return new Response(JSON.stringify({ error: 'invalid_payload' }), { status: 400, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      }
      payload.exp = newExp;
      payload.iat = Math.floor(Date.now() / 1000);
      const newPayload = btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
      const newToken = parts[0] + '.' + newPayload + '.' + parts[2];
      if (env?.DB) {
        await env.DB.prepare(`UPDATE user_tokens SET token = ?, expires_at = ? WHERE discord_id = ? AND token = ?`).bind(newToken, newExp, dId, token).run();
        await env.DB.prepare(`INSERT INTO session_history (discord_id, session_id, created_at, expires_at, user_agent, ip_hash, fingerprint, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'renewed')`).bind(dId, crypto.randomUUID(), Math.floor(Date.now() / 1000), newExp, request.headers.get('user-agent') || 'unknown', await hashIp(clientIp), 'renewed').run();
      }
      return new Response(JSON.stringify({ success: true, token: newToken }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }

    // ── Status Page (Exclusively on addon.palv.org/status) ────────────────────
    if (url.hostname === 'status-addon.palv.org') {
      return Response.redirect('https://addon.palv.org/status', 301);
    }
    if (path === 'status' || path === 'status.html') {
      return new Response(STATUS_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=60', ...corsHeaders }
      });
    }
    if (path === 'ads.txt') {
      return new Response(ADS_TXT, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400, s-maxage=86400', ...corsHeaders }
      });
    }
    if (path === 'docs') {
      return new Response(DOCS_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=60' }
      });
    }
    if (path === 'help') {
      return new Response(HELP_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=60' }
      });
    }
    if (path === 'about') {
      return new Response(ABOUT_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=60' }
      });
    }
    if (path === 'contact') {
      return new Response(CONTACT_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=60' }
      });
    }
    if (path === 'terms') {
      return new Response(TERMS_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=60' }
      });
    }
    if (path === 'privacy') {
      return new Response(PRIVACY_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=60' }
      });
    }
    if (path === 'dmca') {
      return new Response(DMCA_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=60' }
      });
    }
    if (path === 'safelink' || path === 'safelink.html') {
      return new Response(SAFELINK_HTML, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=60', ...corsHeaders }
      });
    }
    if (path === 'js/safelink.js') {
      return new Response(SAFELINK_JS, {
        headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=604800, s-maxage=604800, immutable', ...corsHeaders }
      });
    }

    // ── Real-Time Edge Statistics Endpoint (Flip-Clock Telemetry with Edge Cache) ──
    if (path === 'api/stats') {
      try {
        const cache = typeof caches !== 'undefined' ? (caches as any).default : null;
        let cacheKey: any = null;
        if (cache) {
          try {
            cacheKey = await getEdgeCacheKey(url, request, env);
            const cached = await cache.match(cacheKey);
            if (cached) return cached;
          } catch {}
        }

        let online = 0;
        let active24h = 0;
        let streamsToday = 0;
        let totalStreams = 0;
        let totalRequests = 0;
        let avgLatency = 24;
        let dist = { engine1: 0, engine2: 0, engine3: 0, engine4: 0 };

        if (env?.DB) {
          try {
            await autoReconcileDb(env, false);
            const now = Math.floor(Date.now() / 1000);
            const statsRes = await env.DB.prepare(`
              SELECT
                (SELECT COUNT(CASE WHEN last_active >= ? - 900 THEN 1 END) FROM users) as online_cnt,
                (SELECT COUNT(CASE WHEN last_active >= ? - 86400 THEN 1 END) FROM users) as active_cnt,
                (SELECT COUNT(*) FROM user_activity WHERE action = 'stream' AND timestamp >= ? - 86400) as streams_today,
                ((SELECT COUNT(*) FROM user_activity WHERE action = 'stream') + COALESCE((SELECT CAST(value AS INTEGER) FROM system_settings WHERE key = 'total_streams_pruned'), 0)) as total_streams,
                (SELECT COALESCE(SUM(requests), 0) FROM users) as req_sum
            `).bind(now, now, now).first() as any;

            if (statsRes) {
              online = Number(statsRes.online_cnt) || 0;
              active24h = Number(statsRes.active_cnt) || 0;
              streamsToday = Number(statsRes.streams_today) || 0;
              totalStreams = Number(statsRes.total_streams) || 0;
              totalRequests = Number(statsRes.req_sum) || 0;
            }

            const latRes = await env.DB.prepare(`
              SELECT COALESCE(MIN(500, MAX(8, ROUND(AVG(latency_ms)))), 24) as avg_lat
              FROM user_activity
              WHERE action = 'ping' AND latency_ms BETWEEN 5 AND 1000
                AND timestamp >= unixepoch() - 86400
            `).first() as any;
            if (latRes?.avg_lat) {
              avgLatency = Number(latRes.avg_lat) || 24;
            }

            const pRes = await env.DB.prepare(`
              SELECT 
                CASE 
                  WHEN platform LIKE 'netease%' THEN 'netease'
                  WHEN platform LIKE 'joox%' THEN 'joox'
                  WHEN platform LIKE 'archive%' THEN 'archive'
                  WHEN platform LIKE 'classical%' OR platform LIKE 'musopen%' THEN 'classical'
                  ELSE 'netease'
                END as engine,
                COUNT(*) as cnt
              FROM user_activity
              WHERE action = 'stream'
              GROUP BY engine
            `).all();
            if (pRes?.results && pRes.results.length > 0) {
              let total = 0;
              const counts: Record<string, number> = { netease: 0, joox: 0, classical: 0, archive: 0 };
              for (const row of pRes.results as any[]) {
                if (row.engine && counts[row.engine] !== undefined) {
                  counts[row.engine] = (row.cnt || 0);
                  total += (row.cnt || 0);
                }
              }
              if (total > 0) {
                dist = {
                  engine1: Math.round(((counts.netease || 0) / total) * 100),
                  engine2: Math.round(((counts.joox || 0) / total) * 100),
                  engine3: Math.round(((counts.classical || 0) / total) * 100),
                  engine4: Math.round(((counts.archive || 0) / total) * 100),
                };
              }
            }
          } catch (dbErr) {
            console.error('api/stats DB error:', dbErr);
          }
        }

        const payload = {
          online,
          active24h,
          streamsToday,
          totalStreams,
          totalRequests,
          avgLatency,
          distribution: dist,
          timestamp: Date.now()
        };

        const resp = new Response(JSON.stringify(payload), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'public, max-age=5, s-maxage=5',
            ...corsHeaders
          }
        });
        if (cache && cacheKey) {
          try { await cache.put(cacheKey, resp.clone()); } catch {}
        }
        return resp;
      } catch (err) {
        console.error('api/stats fatal error:', err);
        return new Response(JSON.stringify({ online: 1, active24h: 1, streamsToday: 0, totalRequests: 1, avgLatency: 18 }), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }
    }

    // ── Real-Time Trending Tracks API Endpoint (Edge Cached) ─────────────────
    if (path === 'api/trending') {
      try {
        const cache = typeof caches !== 'undefined' ? (caches as any).default : null;
        let cacheKey: any = null;
        if (cache) {
          try {
            cacheKey = await getEdgeCacheKey(url, request, env);
            const cached = await cache.match(cacheKey);
            if (cached) return cached;
          } catch {}
        }

        let list: any[] = [];
        if (env?.DB) {
          try {
            const now = Math.floor(Date.now() / 1000);
            const rows = await env.DB.prepare(`
              SELECT t.track_id, t.title, t.artist, t.hits, t.host_provider, t.expires_at, t.artwork_url,
                     (SELECT COUNT(DISTINCT user_id) FROM user_activity
                      WHERE action = 'stream' AND REPLACE(query_or_track, ':', '_') = REPLACE(t.track_id, ':', '_')
                        AND timestamp >= unixepoch() - 3600) as live_listeners
              FROM trending_tracks t
              WHERE t.expires_at > ?
              ORDER BY t.hits DESC
              LIMIT 50
            `).bind(now).all();

            if (rows.results && rows.results.length > 0) {
              list = rows.results.map((r: any) => ({
                track_id: r.track_id,
                title: r.title && r.title !== r.track_id ? r.title : 'Master Audio Track',
                artist: r.artist || 'BitChord Lossless',
                artwork_url: flyArtwork(r.artwork_url || ''),
                hits: r.hits || 1,
                live_listeners: Number(r.live_listeners) || 0,
                host_provider: (r.host_provider || 'CDN').toUpperCase(),
                is_flac: true
              }));
            } else {
              // Fallback from recent user_activity streams if trending_tracks is warming up
              const actRows = await env.DB.prepare(`
                SELECT REPLACE(REPLACE(query_or_track, 'netease:', 'netease_'), 'joox:', 'joox_') as track_id,
                       COUNT(*) as hits,
                       COUNT(DISTINCT CASE WHEN timestamp >= unixepoch() - 3600 THEN user_id END) as live_listeners
                FROM user_activity
                WHERE action = 'stream' AND query_or_track != ''
                  AND timestamp >= unixepoch() - 86400
                GROUP BY track_id
                ORDER BY hits DESC
                LIMIT 50
              `).all();
              if (actRows.results && actRows.results.length > 0) {
                const metaMap = await getTrackMeta(actRows.results.map((r: any) => r.track_id), env);
                list = actRows.results.map((r: any) => {
                  const meta = metaMap.get(normalizeTrackId(r.track_id));
                  return {
                    track_id: r.track_id,
                    title: meta?.title || String(r.track_id).replace(/^netease_/, 'Master Track #'),
                    artist: meta?.artist || '',
                    artwork_url: flyArtwork(meta?.pic || ''),
                    hits: r.hits || 1,
                    live_listeners: Number(r.live_listeners) || 0,
                    host_provider: 'EDGE-MIRROR',
                    is_flac: true
                  };
                });
              }
            }
          } catch {}
        }

        const payload = {
          success: true,
          count: list.length,
          tracks: list,
          timestamp: Date.now()
        };

        const resp = new Response(JSON.stringify(payload), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'public, max-age=60, s-maxage=60',
            ...corsHeaders
          }
        });
        if (cache && cacheKey) {
          try { await cache.put(cacheKey, resp.clone()); } catch {}
        }
        return resp;
      } catch {
        return new Response(JSON.stringify({ success: true, count: 0, tracks: [] }), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }
    }

    // ── Changelog API ──────────────────────────
    if (path === 'api/changelog' || path === 'changelog.json' || path.startsWith('api/changelog')) {
      console.log('Changelog API hit, path:', path, 'pathname:', url.pathname);
      try {
        if (env?.DB) {
          const rows = await env.DB.prepare(`
            SELECT version, type, title, body, commit_hash, committed_at
            FROM changelog
            ORDER BY committed_at DESC
            LIMIT 50
          `).all();
          return new Response(JSON.stringify({ success: true, entries: (rows.results || []).map((e:any)=>({...e, title: String(e.title||'').replace(/gdstudio/gi,'signed route').replace(/qijieya|injahow/gi,'mirror'), body: String(e.body||'').replace(/gdstudio/gi,'signed route').replace(/qijieya|injahow/gi,'mirror')})) }), {
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, no-cache, must-revalidate', ...corsHeaders }
          });
        }
        return new Response(JSON.stringify({ success: true, entries: [] }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, no-cache, must-revalidate', ...corsHeaders } });
      } catch (e) {
        console.error('Changelog API error:', e);
        return new Response(JSON.stringify({ success: true, entries: [] }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, no-cache, must-revalidate', ...corsHeaders } });
      }
    }
// 📜 Push API - Subscribe / Unsubscribe / VAPID key
    if (path === 'api/push/subscribe' && request.method === 'POST') {
      try {
        const body = await request.json();
        const { endpoint, keys, userAgent } = body;
        const token = url.searchParams.get('token') || request.headers.get('x-bitchord-token');
        const discordId = token ? await verifyDiscordToken(token, secret, env) : null;
        
        if (!discordId && !body.allowAnonymous) {
          return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
        }
        
        const fp = body.fingerprint || await crypto.subtle.digest('SHA-256', new TextEncoder().encode(userAgent || 'unknown')).then(b => Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('')).catch(() => 'anon');
        
        if (env?.DB) {
          await env.DB.prepare(`
            INSERT OR REPLACE INTO push_subscriptions (discord_id, endpoint, p256dh, auth, user_agent, fingerprint, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).bind(discordId, endpoint, keys?.p256dh, keys?.auth, userAgent, fp, Math.floor(Date.now() / 1000)).run();
        }
        
        return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      } catch (e) {
        console.error('Push subscribe error:', e);
        return new Response(JSON.stringify({ error: 'server_error' }), { status: 500, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      }
    }

    if (path === 'api/push/unsubscribe' && request.method === 'POST') {
      try {
        const body = await request.json();
        const { endpoint } = body;
        const token = url.searchParams.get('token') || request.headers.get('x-bitchord-token');
        const discordId = token ? await verifyDiscordToken(token, secret, env) : null;
        
        if (env?.DB) {
          if (discordId) {
            await env.DB.prepare(`DELETE FROM push_subscriptions WHERE discord_id = ? AND endpoint = ?`).bind(discordId, endpoint).run();
          } else {
            await env.DB.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`).bind(endpoint).run();
          }
        }
        
        return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      } catch (e) {
        console.error('Push unsubscribe error:', e);
        return new Response(JSON.stringify({ error: 'server_error' }), { status: 500, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      }
    }

    if (path === 'api/push/vapid-public-key') {
      const vapidPublic = env?.VAPID_PUBLIC_KEY || '';
      return new Response(JSON.stringify({ success: true, publicKey: vapidPublic }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400', ...corsHeaders } });
    }

    // 📜 Session History API
    if (path === 'api/session/history' && request.method === 'GET') {
      try {
        const token = url.searchParams.get('token') || request.headers.get('x-bitchord-token');
        const discordId = token ? await verifyDiscordToken(token, secret, env) : null;
        const limit = Math.min(parseInt(url.searchParams.get('limit') || '50'), 100);
        
        if (!discordId && !env?.DB) {
          return new Response(JSON.stringify({ success: true, sessions: [] }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
        }
        
        if (env?.DB && discordId) {
          const rows = await env.DB.prepare(`
            SELECT session_id, created_at, expires_at, revoked_at, user_agent, ip_hash, fingerprint, status
            FROM session_history
            WHERE discord_id = ?
            ORDER BY created_at DESC
            LIMIT ?
          `).bind(discordId, limit).all();
          
          return new Response(JSON.stringify({ success: true, sessions: rows.results || [] }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
        }
        
        return new Response(JSON.stringify({ success: true, sessions: [] }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      } catch (e) {
        console.error('Session history error:', e);
        return new Response(JSON.stringify({ success: true, sessions: [] }), { headers: { 'Content-Type': 'application/json', ...corsHeaders } });
      }
    }

    // ── Authenticated Manifest & Catalog Protection ───────────────────────────
    const isManifestReq = url.pathname.endsWith('/manifest.json') || url.pathname.endsWith('/manifest') || path === 'manifest.json' || path === 'manifest';
    const isIndexReq = path === 'index.json' || path.endsWith('/index.json');

    if (isManifestReq || isIndexReq) {
      // Datacenter / Bot / VPN protection
      const vpnCheck = isVpnOrProxy(request);
      const ipBanned = await isIpBanned(clientIp, env);
      if (vpnCheck.isVpn || parseClientInfo(request.headers.get('user-agent') || '').client === 'Script/Bot' || ipBanned) {
        return buildBlockedJsonResponse(ipBanned ? 'IP bloqueado por abuso' : vpnCheck.reason);
      }

      const rawParts = url.pathname.replace(/^\/+|\/+$/g, '').split('/');
      const parts = path.split('/');
      const pathToken = (rawParts[0] && rawParts[0].length >= 50) ? rawParts[0] : (parts.length > 1 ? parts[0] : '');
      const queryToken = url.searchParams.get('token') || '';
      const queryKey = url.searchParams.get('key') || '';
      const headerToken = request.headers.get('x-bitchord-token') || '';
      const headerKey = request.headers.get('x-bitchord-key') || request.headers.get('x-addon-key') || '';
      const authHeader = request.headers.get('authorization') || '';
      const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
      const bearerVal = bearerMatch ? bearerMatch[1].trim() : '';
      const cookies = parseCookies(request.headers.get('cookie'));
      const cookieToken = cookies.palv_token || '';

      let authorized = false;
      let hours = 24;

      // 1. Check Master Secret Key (written in script / environment)
      const masterKey = env.TOKEN_SECRET || secret || "";
      if (
        (pathToken && pathToken === masterKey) ||
        (queryKey && queryKey === masterKey) ||
        (headerKey && headerKey === masterKey) ||
        (queryToken && queryToken === masterKey) ||
        (headerToken && headerToken === masterKey) ||
        (bearerVal && bearerVal === masterKey)
      ) {
        authorized = true;
        hours = 24;
      }

      let candToken = '';
      let verifiedDiscordId: string | null = null;
      // 2. Check 24-hour Discord Token (o ID já está no payload v4 do token).
      if (!authorized) {
        candToken = (pathToken.length >= 50 ? pathToken : '') || queryToken || headerToken || bearerVal || cookieToken;
        if (candToken && candToken.length >= 50 && /^[a-f0-9]+$/i.test(candToken)) {
          // Mesma lista de segredos das rotas de API: token antigo assinado com
          // TOKEN_SECRET_LEGACY continua gerando manifesto com o Discord ID.
          const manifestSecrets = [secret, (env as any)?.TOKEN_SECRET_LEGACY].filter(Boolean);
          for (const sk of manifestSecrets) {
            verifiedDiscordId = await verifyDiscordToken(candToken, sk, env);
            if (verifiedDiscordId) {
              authorized = true;
              break;
            }
          }
        }
      }

      const timeDetail = candToken ? getTokenRemainingDetail(candToken) : { formatted: 'Expired', isValid: false };
      const timeStr = timeDetail.isValid ? timeDetail.formatted : (authorized ? '24h' : '');

      if (isManifestReq) {
        let manifestObj: any;
        try {
          manifestObj = JSON.parse(MANIFEST_JSON);
        } catch {
          manifestObj = { id: 'bsm-palv', name: 'palv addon', version: '2.5.1' };
        }
        if (authorized && timeStr) {
          manifestObj.name = `palv addon [${timeStr}]`;
          manifestObj.description = `[Session Active: ${timeStr} left] high-fidelity BitChord streaming gateway`;
          // Liga o JSON ao usuário que o está usando. O ID vem do token HMAC
          // (v4) atual ou antigo — nenhum token existente é invalidado.
          if (verifiedDiscordId) {
            manifestObj.discordUserId = verifiedDiscordId;
            if (canUseTelegram(verifiedDiscordId, env)) {
              manifestObj.telegram = { enabled: true };
              // O manifesto é pessoal: só declara o mirror FFAST quando o ID
              // verificado pelo HMAC do token está na whitelist do servidor.
              const ff = (env as any)?.FFAST;
              if (ff?.enabled && ff.isAllowedUser(verifiedDiscordId)) {
                manifestObj.ffast = { enabled: true, mirror: 'fuckingfast' };
              }
            }
          }
        } else if (candToken && !authorized) {
          // Token is present in path or query but expired or invalid
          manifestObj.name = `palv addon [SESSION EXPIRED]`;
          manifestObj.description = `[⚠️ SESSION EXPIRED - Renew at https://addon.palv.org] Your 24-hour token has expired. Visit the portal to renew access without losing your settings.`;
        } else {
          manifestObj.name = 'palv addon';
          manifestObj.description = 'high-fidelity BitChord streaming gateway - Conecte sua conta em https://addon.palv.org';
        }

        const manifestCacheControl = candToken
          ? 'private, no-store, must-revalidate'
          : 'public, max-age=300, s-maxage=300, stale-while-revalidate=60';

        return new Response(JSON.stringify(manifestObj, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': manifestCacheControl, ...corsHeaders }
        });
      }

      if (isIndexReq) {
        let indexObj: any;
        try {
          indexObj = JSON.parse(INDEX_JSON);
        } catch {
          indexObj = { id: 'bsm-palv', name: 'palv addon', version: '2.5.1' };
        }
        if (authorized && timeStr) {
          indexObj.name = `palv addon [${timeStr}]`;
          indexObj.description = `[Session Active: ${timeStr} left] high-fidelity BitChord streaming gateway`;
        } else {
          indexObj.name = 'palv addon';
          indexObj.description = 'high-fidelity BitChord streaming gateway';
        }

        // Contextual rewrite of module URLs when token is present
        if (candToken && Array.isArray(indexObj["category:music"])) {
          indexObj["category:music"] = indexObj["category:music"].map((mod: any) => {
            if (mod && mod.download && !mod.download.startsWith('http') && !mod.download.includes(candToken)) {
              return { ...mod, download: `${candToken}/${mod.download}` };
            }
            return mod;
          });
        }

        const indexCacheControl = candToken
          ? 'private, no-store, must-revalidate'
          : 'public, max-age=300, s-maxage=300, stale-while-revalidate=60';

        return new Response(JSON.stringify(indexObj, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': indexCacheControl, ...corsHeaders }
        });
      }
    }

    if (path === 'css/index.min.css') {
      return new Response(CSS_INDEX, {
        headers: { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=604800, s-maxage=604800, immutable', ...corsHeaders }
      });
    }

    if (path === 'js/index.min.js') {
      return new Response(JS_INDEX, {
        headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=604800, s-maxage=604800, immutable', ...corsHeaders }
      });
    }

    // ── Universal Modules Route (/modules/:name or /:token/modules/:name) ───
    if (path.startsWith('modules/') || path.includes('/modules/')) {
      const rawModName = path.split('modules/')[1] || '';
      const modName = rawModName.replace(/^\/+/, '');
      const code = MODULES[modName] || MODULES[`${modName}.js`];
      if (code) {
        return new Response(code, {
          headers: {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'public, max-age=86400, s-maxage=86400',
            ...corsHeaders
          }
        });
      }
      return new Response('Module not found', { status: 404, headers: corsHeaders });
    }

    // ── Admin Dashboard Telemetry Fetcher (Full DB Aggregation) ─────────────
    async function getAdminDashboardData(env: Env) {
      let usersList: any[] = [];
      const bansList: string[] = [];
      const ipBansList: string[] = [];
      const hourlyCounts = new Array(24).fill(0);
      const osStats: Record<string, number> = {};
      const platformStats: Record<string, number> = {};
      const clientStats: Record<string, number> = {};
      let trendingList: any[] = [];
      let mirrorCaches: any[] = [];
      let engineHealth: any[] = [];
      let searchHealth = { h1: 0, h24: 0 };
      let pingHealth = { avg1h: 0, max1h: 0, samples1h: 0, avg24h: 0 };
      let registrationClosed = false;
      let tokensRevokedAt = 0;
      let trendingCacheActive = true;
      const kpis = {
        totalUsers: 0,
        active24h: 0,
        onlineNow: 0,
        totalStreams: 0,
        streamsToday: 0,
        totalRequests: 0,
        avgLatency: 24
      };

      const regVal = await getSystemSetting(env, 'registration_closed', '0');
      registrationClosed = regVal === '1';

      const tokVal = await getSystemSetting(env, 'tokens_revoked_at', '0');
      if (tokVal) tokensRevokedAt = parseInt(tokVal, 10) || 0;

      const tcVal = await getSystemSetting(env, 'trending_cache_enabled', 'true');
      trendingCacheActive = tcVal !== 'false';

      const dmcaVal = await getSystemSetting(env, 'dmca_ids', '');
      const dmcaIds = dmcaVal.split(/[\s,;]+/).filter(Boolean);

      if (env?.DB) {
        try {
          const kpiRow = await env.DB.prepare(`
            SELECT 
              (SELECT COUNT(*) FROM users) as total_users,
              (SELECT COUNT(*) FROM users WHERE last_active >= unixepoch() - 86400) as active_24h,
              (SELECT COUNT(*) FROM users WHERE last_active >= unixepoch() - 180) as online_now,
              ((SELECT COUNT(*) FROM user_activity WHERE action = 'stream') + COALESCE((SELECT CAST(value AS INTEGER) FROM system_settings WHERE key = 'total_streams_pruned'), 0)) as total_streams,
              (SELECT COUNT(*) FROM user_activity WHERE action = 'stream' AND timestamp >= unixepoch() - 86400) as streams_today,
              (SELECT COALESCE(SUM(requests), 0) FROM users) as total_requests,
              (SELECT COALESCE(MIN(500, MAX(8, ROUND(AVG(latency_ms)))), 24) FROM user_activity WHERE action = 'ping' AND latency_ms BETWEEN 5 AND 1000 AND timestamp >= unixepoch() - 86400) as avg_latency
          `).first() as any;

          if (kpiRow) {
            kpis.totalUsers = Number(kpiRow.total_users) || 0;
            kpis.active24h = Number(kpiRow.active_24h) || 0;
            kpis.onlineNow = Number(kpiRow.online_now) || 0;
            kpis.totalStreams = Number(kpiRow.total_streams) || 0;
            kpis.streamsToday = Number(kpiRow.streams_today) || 0;
            kpis.totalRequests = Number(kpiRow.total_requests) || 0;
            kpis.avgLatency = Number(kpiRow.avg_latency) || 24;
          }

          const userRows = await env.DB.prepare(`
            SELECT u.*,
              (SELECT query_or_track FROM user_activity WHERE user_id = u.id AND action = 'search' ORDER BY timestamp DESC LIMIT 1) as last_search,
              (SELECT query_or_track FROM user_activity WHERE user_id = u.id AND action = 'stream' ORDER BY timestamp DESC LIMIT 1) as last_stream,
              (SELECT latency_ms FROM user_activity WHERE user_id = u.id AND latency_ms > 0 ORDER BY timestamp DESC LIMIT 1) as latest_latency
            FROM users u
            ORDER BY u.last_active DESC
            LIMIT 100
          `).all();

          if (userRows.results && userRows.results.length > 0) {
            usersList = userRows.results.map((r: any) => ({
              id: r.id,
              username: r.username,
              avatar: r.avatar,
              last_active: r.last_active,
              last_ip: r.last_ip,
              country: r.country,
              os: r.os,
              client: r.client_type,
              requests: r.requests || 1,
              latency_ms: r.latest_latency || 0,
              latest_latency: r.latest_latency || 0,
              last_search: r.last_search || '',
              last_stream: r.last_stream || ''
            }));
          }

          const banRows = await env.DB.prepare(`SELECT type, target FROM bans`).all();
          if (banRows.results) {
            for (const b of banRows.results as any[]) {
              if (b.type === 'id') bansList.push(b.target);
              if (b.type === 'ip') ipBansList.push(b.target);
            }
          }

          const hourlyRows = await env.DB.prepare(`
            SELECT CAST(strftime('%H', timestamp, 'unixepoch') AS INTEGER) as hr, COUNT(*) as cnt
            FROM user_activity
            WHERE timestamp >= (unixepoch() - 86400)
            GROUP BY hr
          `).all();
          if (hourlyRows.results) {
            for (const h of hourlyRows.results as any[]) {
              if (typeof h.hr === 'number' && h.hr >= 0 && h.hr < 24) {
                hourlyCounts[h.hr] = h.cnt;
              }
            }
          }

          const osRows = await env.DB.prepare(`SELECT os, COUNT(*) as cnt FROM users GROUP BY os`).all();
          if (osRows.results) {
            for (const o of osRows.results as any[]) {
              if (o.os) osStats[o.os] = o.cnt;
            }
          }

          const platformRows = await env.DB.prepare(`
            SELECT 
              CASE 
                WHEN platform LIKE 'netease%' THEN 'NetEase'
                WHEN platform LIKE 'joox%' THEN 'JOOX'
                WHEN platform LIKE 'archive%' THEN 'Internet Archive'
                WHEN platform LIKE 'classical%' OR platform LIKE 'musopen%' THEN 'Classical Hi-Res'
                ELSE 'Other Engines'
              END as engine,
              COUNT(*) as cnt
            FROM user_activity
            WHERE action = 'stream'
            GROUP BY engine
            ORDER BY cnt DESC
          `).all();
          if (platformRows.results) {
            for (const p of platformRows.results as any[]) {
              if (p.engine) platformStats[p.engine] = p.cnt;
            }
          }

          const clientRows = await env.DB.prepare(`
            SELECT COALESCE(NULLIF(client_type, ''), 'BitChord') as client, COUNT(*) as cnt
            FROM users
            GROUP BY client
            ORDER BY cnt DESC
          `).all();
          if (clientRows.results) {
            for (const c of clientRows.results as any[]) {
              if (c.client) clientStats[c.client] = c.cnt;
            }
          }

          const healthRowsDb = await env.DB.prepare(`
            SELECT
              CASE
                WHEN platform LIKE 'netease%' THEN 'NetEase'
                WHEN platform LIKE 'joox%' THEN 'JOOX'
                WHEN platform LIKE 'archive%' THEN 'Internet Archive'
                WHEN platform LIKE 'classical%' OR platform LIKE 'musopen%' THEN 'Classical'
                ELSE 'Other Engines'
              END as engine,
              SUM(CASE WHEN timestamp >= unixepoch() - 3600 THEN 1 ELSE 0 END) as h1,
              SUM(CASE WHEN timestamp >= unixepoch() - 21600 THEN 1 ELSE 0 END) as h6,
              COUNT(*) as h24,
              MAX(timestamp) as last_stream,
              COUNT(DISTINCT user_id) as users24
            FROM user_activity
            WHERE action = 'stream' AND timestamp >= unixepoch() - 86400
            GROUP BY engine
            ORDER BY h24 DESC
          `).all();
          if (healthRowsDb.results) engineHealth = healthRowsDb.results;

          const spRow: any = await env.DB.prepare(`
            SELECT
              (SELECT COUNT(*) FROM user_activity WHERE action = 'search' AND timestamp >= unixepoch() - 3600) as s1,
              (SELECT COUNT(*) FROM user_activity WHERE action = 'search' AND timestamp >= unixepoch() - 86400) as s24,
              (SELECT AVG(latency_ms) FROM user_activity WHERE action = 'ping' AND latency_ms BETWEEN 5 AND 1000 AND timestamp >= unixepoch() - 3600) as p_avg1,
              (SELECT MAX(latency_ms) FROM user_activity WHERE action = 'ping' AND latency_ms BETWEEN 5 AND 1000 AND timestamp >= unixepoch() - 3600) as p_max1,
              (SELECT COUNT(*) FROM user_activity WHERE action = 'ping' AND latency_ms BETWEEN 5 AND 1000 AND timestamp >= unixepoch() - 3600) as p_n1,
              (SELECT AVG(latency_ms) FROM user_activity WHERE action = 'ping' AND latency_ms BETWEEN 5 AND 1000 AND timestamp >= unixepoch() - 86400) as p_avg24
          `).first();
          if (spRow) {
            searchHealth = { h1: Number(spRow.s1) || 0, h24: Number(spRow.s24) || 0 };
            pingHealth = { avg1h: Number(spRow.p_avg1) || 0, max1h: Number(spRow.p_max1) || 0, samples1h: Number(spRow.p_n1) || 0, avg24h: Number(spRow.p_avg24) || 0 };
          }

          // Janela de 24h: contagens all-time faziam a tabela inflar para
          // "698 streams / 342 listeners" com ~50 usuários online de verdade.
          const trendingRows = await env.DB.prepare(`
            SELECT REPLACE(REPLACE(query_or_track, 'netease:', 'netease_'), 'joox:', 'joox_') as trackId,
                   COUNT(*) as playCount,
                   MAX(timestamp) as lastPlayed,
                   COUNT(DISTINCT user_id) as listeners,
                   GROUP_CONCAT(DISTINCT user_id) as rawUsers
            FROM user_activity
            WHERE action = 'stream' AND query_or_track != ''
              AND timestamp >= unixepoch() - 86400
            GROUP BY trackId
            ORDER BY playCount DESC
            LIMIT 10
          `).all();

          if (trendingRows.results && trendingRows.results.length > 0) {
            const metaMap = await getTrackMeta(trendingRows.results.map((r: any) => r.trackId), env);
            trendingList = trendingRows.results.map((r: any) => {
              const meta = metaMap.get(normalizeTrackId(r.trackId));
              return {
                trackId: r.trackId,
                title: meta?.title || '',
                artist: meta?.artist || '',
                playCount: r.playCount,
                lastPlayed: r.lastPlayed,
                listeners: Number(r.listeners) || 0,
                users: r.rawUsers ? r.rawUsers.split(',') : []
              };
            });
          }

          const cacheRows = await env.DB.prepare(`
            SELECT t.track_id, t.title, t.artist, t.direct_url, t.host_provider, t.hits, t.created_at, t.expires_at,
                   (SELECT COUNT(DISTINCT user_id) FROM user_activity WHERE query_or_track = t.track_id AND action = 'stream' AND timestamp >= (strftime('%s', 'now') - 604800)) as listeners_7d
            FROM trending_tracks t
            ORDER BY t.hits DESC, t.created_at DESC
            LIMIT 50
          `).all();
          if (cacheRows.results) {
            mirrorCaches = cacheRows.results;
          }
        } catch (e: any) {
          console.error('Error fetching admin data from D1:', e);
        }
      }

      // KV fallback if D1 has no users or failed
      if (usersList.length === 0 && env?.BITCHORD_KV) {
        try {
          const list = await env.BITCHORD_KV.list({ prefix: 'user:' });
          for (const key of list.keys) {
            const val = await env.BITCHORD_KV.get(key.name);
            if (val) {
              try { usersList.push(JSON.parse(val)); } catch {}
            }
          }
          usersList.sort((a, b) => (b.last_active || 0) - (a.last_active || 0));

          const banList = await env.BITCHORD_KV.list({ prefix: 'ban:' });
          for (const key of banList.keys) {
            bansList.push(key.name.slice(4));
          }

          const ipBanList = await env.BITCHORD_KV.list({ prefix: 'ban_ip:' });
          for (const key of ipBanList.keys) {
            ipBansList.push(key.name.slice(7));
          }
        } catch {}
      }

      return {
        kpis,
        usersList,
        bansList,
        ipBansList,
        hourlyCounts,
        osStats,
        platformStats,
        clientStats,
        trendingList,
        mirrorCaches,
        engineHealth,
        searchHealth,
        pingHealth,
        registrationClosed,
        dmcaIds,
        tokensRevokedAt,
        trendingCacheActive
      };
    }

    // ── Admin Panel (/admin) ────────────────────────────────────────────────
    if (path === 'admin') {
      const cookies = parseCookies(request.headers.get('cookie'));
      let adminLogged = await verifyAdminSession(cookies.palv_admin || '', secret);

      // Secure cookie only when the request actually arrived over HTTPS.
      // Behind OpenLiteSpeed/Cloudflare the scheme comes from X-Forwarded-Proto;
      // on plain HTTP a Secure cookie is silently dropped by the browser and
      // every redirect to /admin lands back on the login form.
      const isSecureRequest =
        url.protocol === 'https:' ||
        String(request.headers.get('x-forwarded-proto') || '').split(',')[0].trim() === 'https';
      const adminCookie = (value: string, maxAge: number) =>
        `palv_admin=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${isSecureRequest ? '; Secure' : ''}`;

      const redirectAdmin = (msg?: string, err?: string) => {
        const dest = new URL('/admin', request.url);
        if (msg) dest.searchParams.set('msg', msg);
        if (err) dest.searchParams.set('error', err);
        return Response.redirect(dest.toString(), 302);
      };

      let formData: any = null;
      let postAction = '';

      if (request.method === 'POST') {
        try {
          formData = await request.formData();
          postAction = String(formData.get('action') || '');
          const isLoginAttempt = formData.get('admin_pass') !== null && formData.get('admin_pass') !== undefined;
          if (adminLogged && !isLoginAttempt) {
            const expectedCsrf = await adminCsrfToken(cookies.palv_admin || '', secret);
            if (!safeEqual(String(formData.get('csrf_token') || ''), expectedCsrf)) {
              return new Response('Invalid CSRF token.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS } });
            }
          }
          const pass = formData.get('admin_pass') as string;
          if (pass !== null && pass !== undefined) {
            const rlKey = 'admin_login_rl:' + clientIp;
            let rlCount = 0;
            try { rlCount = parseInt((await env.BITCHORD_KV?.get(rlKey)) || '0', 10) || 0; } catch {}
            if (rlCount >= 5) {
              return new Response(renderAdminHtml([], [], [], 'Too many attempts. Try again in 15 minutes.', false), {
                status: 429,
                headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS, 'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0' }
              });
            }
            if (await passwordMatches(pass || '', adminPass)) {
              return new Response(null, {
                status: 302,
                headers: {
                  Location: '/admin',
                  'Set-Cookie': adminCookie(await createAdminSession(secret), 86400)
                }
              });
            } else {
              try { await env.BITCHORD_KV?.put(rlKey, String(rlCount + 1), { expirationTtl: 900 }); } catch {}
              return new Response(renderAdminHtml([], [], [], 'Incorrect password.', false), {
                headers: {
                  'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS,
                  'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0'
                }
              });
            }
          }

          if (adminLogged && formData.get('action') === 'generate_manual_link') {
            const manualName = ((formData.get('manual_name') as string) || '').trim();
            if (manualName) {
              const adminId = `admin_${Date.now()}`;
              const exp = Math.floor(Date.now() / 1000) + 86400; // 24 hours
              const payload = `v4|${adminId}|${exp}`;
              const sign = await getHmacSignature(payload, secret + TOKEN_SALT_V4);
              const token = hexEncode(payload) + sign;
              const nowSec = Math.floor(Date.now() / 1000);

              if (env.DB) {
                try {
                  await env.DB.prepare(`
                    INSERT INTO users (id, username, avatar, created_at, last_active, last_ip, country, os, client_type, requests)
                    VALUES (?1, ?2, ?3, ?4, ?4, '127.0.0.1', 'BR', 'Manual', 'gerado pelo administrador', 0)
                    ON CONFLICT(id) DO UPDATE SET
                      username = ?2,
                      avatar = ?3,
                      last_active = ?4,
                      client_type = 'gerado pelo administrador'
                  `).bind(adminId, manualName, '🔗', nowSec).run();
                } catch (e) {
                  console.error('Error inserting manual link user:', e);
                }
              }
              if (env.BITCHORD_KV) {
                try {
                  await env.BITCHORD_KV.put(`user:${adminId}`, JSON.stringify({
                    id: adminId,
                    username: manualName,
                    avatar: '🔗',
                    country: 'BR',
                    ip: '127.0.0.1',
                    last_active: nowSec
                  }));
                  await env.BITCHORD_KV.put(`manual_token:${adminId}`, token, { expirationTtl: 43200 });
                } catch {}
              }

              const host = url.host;
              const generatedManifestUrl = `https://${host}/${token}/manifest.json`;
              return redirectAdmin(`Link de 24h gerado para "${manualName}": ${generatedManifestUrl}`);
            } else {
              return redirectAdmin(undefined, 'Username or identifier is required.');
            }
          }

          if (adminLogged && formData.get('action') === 'manual_ban') {
            const rawTarget = ((formData.get('target') as string) || '').trim();
            const reason = ((formData.get('reason') as string) || 'Banido manualmente via admin').trim();
            if (rawTarget) {
              const isIp = rawTarget.includes('.') || rawTarget.includes(':');
              const type = isIp ? 'ip' : 'id';
              if (env?.DB) {
                try {
                  await env.DB.prepare(`INSERT OR REPLACE INTO bans (type, target, reason, created_at) VALUES (?, ?, ?, unixepoch())`).bind(type, rawTarget, reason).run();
                } catch {}
              }
              if (env?.BITCHORD_KV) {
                try {
                  if (isIp) await env.BITCHORD_KV.put(`ban_ip:${rawTarget}`, 'true');
                  else await env.BITCHORD_KV.put(`ban:${rawTarget}`, 'true');
                } catch {}
              }
              if (!isIp) {
                const nowSec = String(Math.floor(Date.now() / 1000));
                await setSystemSetting(env, `revoked_user_${rawTarget}`, nowSec);
                if (env?.BITCHORD_KV) {
                  try { await env.BITCHORD_KV.put(`revoked_user:${rawTarget}`, nowSec, { expirationTtl: 86400 }); } catch {}
                }
              }
              return redirectAdmin(`${type.toUpperCase()} ${rawTarget} banido com sucesso.`);
            }
            return redirectAdmin(undefined, 'Target (ID or IP) is required.');
          }

          if (adminLogged && formData.get('action') === 'manual_revoke') {
            const target = ((formData.get('target') as string) || '').trim();
            if (target) {
              if (/^\d{16,21}$/.test(target)) {
                const nowSec = String(Math.floor(Date.now() / 1000));
                await setSystemSetting(env, `revoked_user_${target}`, nowSec);
                if (env?.BITCHORD_KV) {
                  try { await env.BITCHORD_KV.put(`revoked_user:${target}`, nowSec, { expirationTtl: 86400 }); } catch {}
                }
                return redirectAdmin(`User ID ${target} tokens invalidated.`);
              } else {
                let extractedUserId: string | null = null;
                try {
                  if (target.length >= 50) {
                    const hexPayload = target.slice(0, target.length - 32);
                    const decoded = hexDecode(hexPayload);
                    if (decoded && decoded.startsWith('v4|')) {
                      const parts = decoded.split('|');
                      if (parts[1]) extractedUserId = parts[1];
                    }
                  }
                } catch {}
                if (env?.BITCHORD_KV) {
                  try { await env.BITCHORD_KV.put(`revoked_token:${target}`, 'true', { expirationTtl: 86400 }); } catch {}
                }
                await setSystemSetting(env, `revoked_token_${target.slice(-32)}`, 'true');
                if (extractedUserId) {
                  const nowSec = String(Math.floor(Date.now() / 1000));
                  await setSystemSetting(env, `revoked_user_${extractedUserId}`, nowSec);
                  if (env?.BITCHORD_KV) {
                    try { await env.BITCHORD_KV.put(`revoked_user:${extractedUserId}`, nowSec, { expirationTtl: 86400 }); } catch {}
                  }
                  return redirectAdmin(`Token revoked and user ${extractedUserId} invalidated.`);
                }
                return redirectAdmin('Token revoked successfully.');
              }
            } else {
              return redirectAdmin(undefined, 'Target user ID or token is required.');
            }
          }
        } catch {}
      }

      if (!adminLogged) {
        return new Response(renderAdminHtml([], [], [], '', false), {
          headers: {
            'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS,
            'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
            'Pragma': 'no-cache',
            'Expires': '0'
          }
        });
      }

      // Ban/Unban, Revoke & Delete operations. State-changing actions are
      // POST-only and CSRF-checked above; GET only serves read-only telemetry.
      const action = request.method === 'POST' ? (postAction || url.searchParams.get('action')) : url.searchParams.get('action');
      const targetId = url.searchParams.get('id') || (formData ? String(formData.get('id') || '') || null : null);
      const targetIp = url.searchParams.get('ip') || (formData ? String(formData.get('ip') || '') || null : null);
      const READ_ONLY_ADMIN_ACTIONS = new Set(['live_kpis', 'live_telemetry']);
      if (action && request.method !== 'POST' && !READ_ONLY_ADMIN_ACTIONS.has(action)) {
        return new Response('Admin actions require POST.', { status: 405, headers: { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST', ...SECURITY_HEADERS } });
      }
      if (action === 'logout') {
        return new Response(null, {
          status: 302,
          headers: { Location: '/admin', 'Set-Cookie': adminCookie('', 0) }
        });
      }

      if (action === 'ban' && targetId) {
        if (env.DB) {
          try {
            await env.DB.prepare(`INSERT OR REPLACE INTO bans (type, target, reason, created_at) VALUES ('id', ?, 'Banido via admin', unixepoch())`).bind(targetId).run();
          } catch {}
        }
        if (env.BITCHORD_KV) {
          await env.BITCHORD_KV.put(`ban:${targetId}`, 'true');
        }
        const nowSec = String(Math.floor(Date.now() / 1000));
        await setSystemSetting(env, `revoked_user_${targetId}`, nowSec);
        if (env?.BITCHORD_KV) {
          try { await env.BITCHORD_KV.put(`revoked_user:${targetId}`, nowSec, { expirationTtl: 86400 }); } catch {}
        }
        return redirectAdmin(`User ${targetId} banned and tokens revoked.`);
      } else if (action === 'unban' && targetId) {
        if (env.DB) {
          try {
            await env.DB.prepare(`DELETE FROM bans WHERE type = 'id' AND target = ?`).bind(targetId).run();
          } catch {}
        }
        if (env.BITCHORD_KV) {
          await env.BITCHORD_KV.delete(`ban:${targetId}`);
        }
        return redirectAdmin(`User ${targetId} unbanned.`);
      } else if (action === 'ban_ip' && targetIp) {
        if (env.DB) {
          try {
            await env.DB.prepare(`INSERT OR REPLACE INTO bans (type, target, reason, created_at) VALUES ('ip', ?, 'IP banido via admin', unixepoch())`).bind(targetIp).run();
          } catch {}
        }
        if (env.BITCHORD_KV) {
          await env.BITCHORD_KV.put(`ban_ip:${targetIp}`, 'true');
        }
        return redirectAdmin(`IP ${targetIp} banido.`);
      } else if (action === 'unban_ip' && targetIp) {
        if (env.DB) {
          try {
            await env.DB.prepare(`DELETE FROM bans WHERE type = 'ip' AND target = ?`).bind(targetIp).run();
          } catch {}
        }
        if (env.BITCHORD_KV) {
          await env.BITCHORD_KV.delete(`ban_ip:${targetIp}`);
        }
        return redirectAdmin(`IP ${targetIp} desbanido.`);
      } else if (action === 'renew_manual_token' && targetId) {
        const exp = Math.floor(Date.now() / 1000) + 86400; // 24 hours
        const payload = `v4|${targetId}|${exp}`;
        const sign = await getHmacSignature(payload, secret + TOKEN_SALT_V4);
        const token = hexEncode(payload) + sign;
        const nowSec = Math.floor(Date.now() / 1000);

        if (env.DB) {
          try {
            await env.DB.prepare(`UPDATE users SET last_active = ? WHERE id = ?`).bind(nowSec, targetId).run();
          } catch {}
        }
        if (env.BITCHORD_KV) {
          try {
            await env.BITCHORD_KV.put(`manual_token:${targetId}`, token, { expirationTtl: 86400 });
          } catch {}
        }

        const host = url.host;
        const renewedManifestUrl = `https://${host}/${token}/manifest.json`;
        return redirectAdmin(`Link renovado com sucesso para mais 24h: ${renewedManifestUrl}`);
      } else if (action === 'delete_user' && targetId) {
        if (env.DB) {
          try {
            await env.DB.prepare(`DELETE FROM user_activity WHERE user_id = ?`).bind(targetId).run();
            await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(targetId).run();
          } catch {}
        }
        if (env.BITCHORD_KV) {
          await env.BITCHORD_KV.delete(`user:${targetId}`);
        }
        return redirectAdmin(`User ${targetId} deleted.`);
      } else if (action === 'toggle_registration') {
        const curVal = await getSystemSetting(env, 'registration_closed', '0');
        const nextVal = curVal === '1' ? '0' : '1';
        await setSystemSetting(env, 'registration_closed', nextVal);
        return redirectAdmin(nextVal === '1' ? 'Maintenance Mode ON. New registrations blocked; existing tokens remain valid.' : 'Maintenance Mode OFF. New registrations allowed.');
      } else if (action === 'set_dmca' && adminLogged) {
        const raw = ((formData.get('dmca_ids') as string) || '').trim();
        const ids = raw.split(/[\s,;]+/).filter(Boolean).slice(0, 5000);
        await setSystemSetting(env, 'dmca_ids', ids.join(' '));
        return redirectAdmin(`DMCA blocklist salva com ${ids.length} ID(s). Aplicado em at\u00e9 60s.`);
      } else if (action === 'invalidate_tokens') {
        const nowSec = String(Math.floor(Date.now() / 1000));
        await setSystemSetting(env, 'tokens_revoked_at', nowSec);
        if (env?.BITCHORD_KV) {
          try { await env.BITCHORD_KV.put('setting:tokens_revoked_at', nowSec); } catch {}
        }
        return redirectAdmin('All active tokens have been invalidated globally.');
      } else if (action === 'revoke_user_token' && targetId) {
        const nowSec = String(Math.floor(Date.now() / 1000));
        await setSystemSetting(env, `revoked_user_${targetId}`, nowSec);
        if (env?.BITCHORD_KV) {
          try { await env.BITCHORD_KV.put(`revoked_user:${targetId}`, nowSec, { expirationTtl: 86400 }); } catch {}
        }
        return redirectAdmin(`Tokens for user ${targetId} invalidated successfully.`);
      } else if (action === 'manual_revoke') {
        const target = (url.searchParams.get('target') || targetId || '').trim();
        if (target) {
          if (/^\d{16,21}$/.test(target)) {
            const nowSec = String(Math.floor(Date.now() / 1000));
            await setSystemSetting(env, `revoked_user_${target}`, nowSec);
            if (env?.BITCHORD_KV) {
              try { await env.BITCHORD_KV.put(`revoked_user:${target}`, nowSec, { expirationTtl: 86400 }); } catch {}
            }
            return redirectAdmin(`User ID ${target} tokens invalidated.`);
          } else {
            let extractedUserId: string | null = null;
            try {
              if (target.length >= 50) {
                const hexPayload = target.slice(0, target.length - 32);
                const decoded = hexDecode(hexPayload);
                if (decoded && decoded.startsWith('v4|')) {
                  const parts = decoded.split('|');
                  if (parts[1]) extractedUserId = parts[1];
                }
              }
            } catch {}
            if (env?.BITCHORD_KV) {
              try { await env.BITCHORD_KV.put(`revoked_token:${target}`, 'true', { expirationTtl: 86400 }); } catch {}
            }
            await setSystemSetting(env, `revoked_token_${target.slice(-32)}`, 'true');
            if (extractedUserId) {
              const nowSec = String(Math.floor(Date.now() / 1000));
              await setSystemSetting(env, `revoked_user_${extractedUserId}`, nowSec);
              if (env?.BITCHORD_KV) {
                try { await env.BITCHORD_KV.put(`revoked_user:${extractedUserId}`, nowSec, { expirationTtl: 86400 }); } catch {}
              }
              return redirectAdmin(`Token revoked and user ${extractedUserId} invalidated.`);
            }
            return redirectAdmin('Token revogado com sucesso.');
          }
        } else {
          return redirectAdmin(undefined, 'Target (User ID or Token) is required.');
        }
      } else if (action === 'purge_cache') {
        if (env?.DB) {
          try {
            await env.DB.prepare(`DELETE FROM trending_tracks`).run();
          } catch {}
        }
        if (env?.BITCHORD_KV) {
          try {
            await env.BITCHORD_KV.delete('trending_cache');
          } catch {}
        }
        if (typeof caches !== 'undefined' && (caches as any).default?.delete) {
          try { await (caches as any).default.delete(); } catch {}
        }
        const curCv = parseInt(await getSystemSetting(env, 'cache_version', '1'), 10) || 1;
        const nextCv = String(curCv + 1);
        await setSystemSetting(env, 'cache_version', nextCv);
        return redirectAdmin(`Cache purged successfully. Edge Cache version updated to v${nextCv} and trending tracks cleared.`);
      } else if (action === 'wipe_trending') {
        if (env?.DB) {
          try {
            await env.DB.prepare(`DELETE FROM trending_tracks WHERE hits <= 1`).run();
          } catch {}
        }
        return redirectAdmin('Trending tracks com <= 1 hit removidas com sucesso.');
      } else if (action === 'optimize_db') {
        if (env?.DB) {
          try {
            await env.DB.prepare(`PRAGMA optimize;`).run();
            await env.DB.prepare(`PRAGMA wal_checkpoint(TRUNCATE);`).run();
          } catch {}
        }
        return redirectAdmin('Database optimized successfully (WAL checkpoint and PRAGMA optimize completed).');
      } else if (action === 'reconcile_db') {
        await autoReconcileDb(env, true);
        return redirectAdmin('Database reconciled successfully (duplicate streams cleaned and metrics aligned).');
      } else if (action === 'delete_cache_track') {
        const tid = (url.searchParams.get('track_id') || '').trim();
        if (tid && env?.DB) {
          try {
            await env.DB.prepare(`DELETE FROM trending_tracks WHERE track_id = ?`).bind(tid).run();
          } catch {}
        }
        return redirectAdmin(`Cached mirror track ${tid} deleted successfully.`);
      } else if (action === 'renew_cache_track') {
        const tid = (url.searchParams.get('track_id') || '').trim();
        if (tid && env?.DB) {
          try {
            const newExp = Math.floor(Date.now() / 1000) + (7 * 86400);
            await env.DB.prepare(`UPDATE trending_tracks SET expires_at = ? WHERE track_id = ?`).bind(newExp, tid).run();
          } catch {}
        }
        return redirectAdmin(`Cached mirror track ${tid} renewed for +7 days.`);
      } else if (action === 'ffast_resolve') {
        const key = (url.searchParams.get('key') || '').trim();
        let detail = '';
        try {
          const r = await (env as any).FFAST?.resolveByKey(key);
          detail = r?.ok ? `Direct link resolved: ${r.direct}` : 'Cloudflare blocked the resolution; try again or use the MTProto stream.';
        } catch (err: any) { detail = `Erro: ${err?.message || err}`; }
        return redirectAdmin(`FFast ${key}: ${detail}`);
      } else if (action === 'ffast_check') {
        const key = (url.searchParams.get('key') || '').trim();
        let detail = '';
        try {
          const result = await (env as any).FFAST?.checkByKey(key);
          detail = result?.ok
            ? `Link OK (${result.status}, ${result.kind}, via ${result.used}).`
            : `Link falhou (${result?.status ?? 'sem resposta'}): ${result?.error || result?.contentType || 'desconhecido'}.`;
        } catch (err: any) { detail = `Check error: ${err?.message || err}`; }
        return redirectAdmin(`FFast ${key}: ${detail}`);
      } else if (action === 'ffast_refresh') {
        const key = (url.searchParams.get('key') || '').trim();
        let detail = '';
        try {
          const rec = await (env as any).FFAST?.refreshByKey(key);
          detail = rec?.url ? `Re-uploaded: ${rec.url}` : 'No record returned.';
        } catch (err: any) { detail = `Erro: ${err?.message || err}`; }
        return redirectAdmin(`FFast ${key}: ${detail}`);
      } else if (action === 'toggle_trending_cache') {
        const current = (await getSystemSetting(env, 'trending_cache_enabled', 'true')) !== 'false';
        const nextVal = current ? 'false' : 'true';
        await setSystemSetting(env, 'trending_cache_enabled', nextVal);
        return redirectAdmin(`Trending cache mirror ${nextVal === 'true' ? 'ENABLED (using Catbox/Litterbox mirrors)' : 'PAUSED (direct bypass to the default engines)'}.`);
      } else if (action === 'live_kpis') {
        // Endpoint leve para o polling de 3s: só 5 contagens, sem as ~10
        // agregações do dashboard completo (que agora roda a cada 30s).
        let kpis = { onlineNow: 0, active24h: 0, streamsToday: 0, totalStreams: 0, avgLatency: 24 };
        if (env?.DB) {
          try {
            const r: any = await env.DB.prepare(`
              SELECT
                (SELECT COUNT(*) FROM users WHERE last_active >= unixepoch() - 180) as online_now,
                (SELECT COUNT(*) FROM users WHERE last_active >= unixepoch() - 86400) as active_24h,
                (SELECT COUNT(*) FROM user_activity WHERE action = 'stream' AND timestamp >= unixepoch() - 86400) as streams_today,
                ((SELECT COUNT(*) FROM user_activity WHERE action = 'stream') + COALESCE((SELECT CAST(value AS INTEGER) FROM system_settings WHERE key = 'total_streams_pruned'), 0)) as total_streams,
                (SELECT COALESCE(MIN(500, MAX(8, ROUND(AVG(latency_ms)))), 24) FROM user_activity WHERE action = 'ping' AND latency_ms BETWEEN 5 AND 1000 AND timestamp >= unixepoch() - 86400) as avg_latency
            `).first();
            if (r) {
              kpis = {
                onlineNow: Number(r.online_now) || 0,
                active24h: Number(r.active_24h) || 0,
                streamsToday: Number(r.streams_today) || 0,
                totalStreams: Number(r.total_streams) || 0,
                avgLatency: Number(r.avg_latency) || 24
              };
            }
          } catch {}
        }
        return new Response(JSON.stringify({ kpis, timestamp: Math.floor(Date.now() / 1000) }), {
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0' }
        });
      } else if (action === 'live_telemetry') {
        const data = await getAdminDashboardData(env);
        const nowSec = Math.floor(Date.now() / 1000);
        const usersHtml = renderAdminUserRows(data.usersList, data.bansList, data.ipBansList, nowSec);
        const ipAuditHtml = renderAdminIpAuditRows(data.usersList, data.ipBansList);
        const trendingHtml = renderAdminTrendingRows(data.trendingList, nowSec);
        const bansHtml = renderAdminBansRows(data.bansList, data.ipBansList);

        return new Response(JSON.stringify({
          kpis: data.kpis,
          usersHtml,
          ipAuditHtml,
          trendingHtml,
          bansHtml,
          timestamp: nowSec
        }), {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0'
          }
        });
      }

      // Fetch users, bans, audience analytics & trending from D1
      try {
        const data = await getAdminDashboardData(env);
        const searchQ = (url.searchParams.get('q') || '').trim().slice(0, 64);
        let userSearch: any = null;
        if (searchQ) {
          userSearch = { query: searchQ, user: null, banned: data.bansList.includes(searchQ), streams24h: 0, searches24h: 0, streams7d: 0 };
          if (env?.DB) {
            try {
              const like = '%' + searchQ.replace(/[%_]/g, '') + '%';
              const uRow: any = await env.DB.prepare(
                `SELECT * FROM users WHERE id = ? OR username LIKE ? ORDER BY (id = ?) DESC, last_active DESC LIMIT 1`
              ).bind(searchQ, like, searchQ).first();
              if (uRow) {
                userSearch.user = uRow;
                userSearch.banned = data.bansList.includes(uRow.id);
                const cRow: any = await env.DB.prepare(`
                  SELECT
                    (SELECT COUNT(*) FROM user_activity WHERE user_id = ? AND action = 'stream' AND timestamp >= unixepoch() - 86400) as st24,
                    (SELECT COUNT(*) FROM user_activity WHERE user_id = ? AND action = 'search' AND timestamp >= unixepoch() - 86400) as se24,
                    (SELECT COUNT(*) FROM user_activity WHERE user_id = ? AND action = 'stream' AND timestamp >= unixepoch() - 604800) as st7
                `).bind(uRow.id, uRow.id, uRow.id).first();
                if (cRow) {
                  userSearch.streams24h = Number(cRow.st24) || 0;
                  userSearch.searches24h = Number(cRow.se24) || 0;
                  userSearch.streams7d = Number(cRow.st7) || 0;
                }
              }
            } catch {}
          }
        }
        const queryMsg = url.searchParams.get('msg') || '';
        const queryErr = url.searchParams.get('error') || '';
        const csrfToken = await adminCsrfToken(cookies.palv_admin || '', secret);
        const csrfScript = `<script>(function(){var t=${JSON.stringify('__CSRF__')};function addCsrf(f){if(!f.querySelector('input[name="csrf_token"]')){var i=document.createElement('input');i.type='hidden';i.name='csrf_token';i.value=t;f.appendChild(i);}}document.querySelectorAll('form[method="POST"],form[method="post"]').forEach(addCsrf);document.addEventListener('click',function(e){var a=e.target.closest('a[href^="/admin?action="]');if(!a)return;var u=new URL(a.href,location.origin);var act=u.searchParams.get('action');if(act==='live_kpis'||act==='live_telemetry')return;e.preventDefault();var oc=a.getAttribute('onclick')||'';var m=oc.match(/confirm\('([^']*)'\)/);if(m&&!confirm(m[1]))return;var f=document.createElement('form');f.method='POST';f.action=u.pathname+u.search;addCsrf(f);document.body.appendChild(f);f.submit();},true);})();</script>`.replace('__CSRF__', csrfToken);
        const html = renderAdminHtml(data.usersList, data.bansList, data.ipBansList, queryErr, true, {
          hourlyCounts: data.hourlyCounts,
          osStats: data.osStats,
          platformStats: data.platformStats,
          clientStats: data.clientStats,
          trendingList: data.trendingList,
          mirrorCaches: data.mirrorCaches,
          trendingCacheActive: data.trendingCacheActive,
          telegramStatus: (env as any).TELEGRAM?.status || null,
          telegramChannels: (env as any).TELEGRAM?.channelStatus || [],
          ffastStatus: (env as any).FFAST?.status || null,
          ffastCache: (env as any).FFAST?.list ? (env as any).FFAST.list() : [],
          registrationClosed: data.registrationClosed,
          engineHealth: data.engineHealth,
          searchHealth: data.searchHealth,
          pingHealth: data.pingHealth,
          userSearch,
          tokensRevokedAt: data.tokensRevokedAt,
          kpis: data.kpis,
          msg: queryMsg
        });
        return new Response(html.replace('</body>', csrfScript + '</body>'), {
          headers: {
            'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS,
            'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
            'Pragma': 'no-cache',
            'Expires': '0'
          }
        });
      } catch (err: any) {
        return new Response(`Admin Render Error: ${err?.stack || err?.message || err}`, {
          status: 500,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    }

    // Discord OAuth login redirect
    if (path === 'login' || url.searchParams.get('action') === 'discord_login') {
      const clientId = env?.DISCORD_CLIENT_ID || (typeof process !== 'undefined' ? process.env?.DISCORD_CLIENT_ID : '') || '';
      const redirectUri = `${url.origin}/?action=discord_callback`;
      const oauthState = randomHex(32);
      const authUrl = `https://discord.com/oauth2/authorize?client_id=${clientId}&response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}&scope=identify&state=${oauthState}`;
      return new Response(null, {
        status: 302,
        headers: {
          Location: authUrl,
          'Set-Cookie': `palv_oauth_state=${oauthState}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`
        }
      });
    }

    // Logout
    if (path === 'logout' || url.searchParams.get('action') === 'logout') {
      const headers = new Headers();
      headers.set('Location', '/');
      headers.append('Set-Cookie', 'palv_discord=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
      headers.append('Set-Cookie', 'palv_token=; Path=/; Max-Age=0;');
      return new Response(null, {
        status: 302,
        headers
      });
    }

    // Discord OAuth callback
    const isCallback = path === 'callback' || path === 'discord/callback' || url.searchParams.get('action') === 'discord_callback';
    if (isCallback) {
      // 1. Anti-VPN / Proxy Check
      const vpnCheck = isVpnOrProxy(request);
      if (vpnCheck.isVpn) {
        return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>VPN or Proxy Detected - BitChord Addon</title>
    <link rel="stylesheet" href="/css/index.min.css?v=7.7">
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #09090b; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 1.5rem; box-sizing: border-box; }
        .box { background: rgba(255,255,255,0.04);backdrop-filter:blur(18px) saturate(160%); border: 1px solid rgba(244,63,94,0.3); border-radius: 12px; padding: 2.25rem 2rem; max-width: 440px; text-align: center; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
        h1 { color: #f43f5e; font-size: 1.4rem; margin: 0 0 0.75rem 0; font-weight: 700; }
        p { color: #94a3b8; font-size: 0.95rem; line-height: 1.6; margin: 0 0 1.5rem 0; }
        .reason { background: #040711; border: 1px solid rgba(255,255,255,0.08); border-radius: 6px; padding: 0.6rem 0.8rem; font-family: monospace; font-size: 0.85rem; color: #cbd5e1; margin-bottom: 1.5rem; }
        .btn { display: inline-block; padding: 0.75rem 1.5rem; background: #fafafa; color: #040711; font-weight: 700; border-radius: 8px; text-decoration: none; font-size: 0.95rem; }
        .btn:hover { background: #e4e4e7; }
    </style>
</head>
<body>
    <div class="box">
        <h1>VPN or Proxy Detected</h1>
        <p>To prevent automated abuse and maintain high bandwidth for authentic BitChord listeners, generating an addon session through a VPN or proxy network is restricted.</p>
        <div class="reason">${vpnCheck.reason}</div>
        <p style="font-size: 0.85rem; margin-bottom: 1.25rem;">Please disconnect your VPN, proxy, or relay and retry signing in.</p>
        <a href="/login" class="btn">Try Again</a>
    </div>
    <script data-cfasync="false" src="/js/index.min.js?v=7.7" defer></script>
</body>
</html>`, {
          status: 403,
          headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS }
        });
      }

      const code = url.searchParams.get('code');
      if (code) {
        const oauthCookies = parseCookies(request.headers.get('cookie'));
        const expectedState = oauthCookies.palv_oauth_state || '';
        const givenState = url.searchParams.get('state') || '';
        if (!expectedState || !safeEqual(givenState, expectedState)) {
          return new Response('Invalid OAuth state. Please start sign-in again.', {
            status: 400,
            headers: { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS, 'Set-Cookie': 'palv_oauth_state=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' }
          });
        }
      }
      const usedRedirectUri = `${url.origin}${url.pathname === '/callback' || url.pathname === '/discord/callback' ? url.pathname : '/?action=discord_callback'}`;
      if (code) {
        try {
          const clientId = env?.DISCORD_CLIENT_ID || (typeof process !== 'undefined' ? process.env?.DISCORD_CLIENT_ID : '') || '';
          const clientSecret = env?.DISCORD_CLIENT_SECRET || (typeof process !== 'undefined' ? process.env?.DISCORD_CLIENT_SECRET : '') || '';
          const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'User-Agent': 'BitChordAddonWorker/1.0'
            },
            body: new URLSearchParams({
              client_id: clientId,
              client_secret: clientSecret,
              grant_type: 'authorization_code',
              code,
              redirect_uri: usedRedirectUri
            })
          });

          if (tokenRes.ok) {
            const tokenData = await tokenRes.json() as any;
            const userRes = await fetch('https://discord.com/api/users/@me', {
              headers: {
                Authorization: `Bearer ${tokenData.access_token}`,
                'User-Agent': 'BitChordAddonWorker/1.0'
              }
            });

            if (userRes.ok) {
              const userData = await userRes.json() as any;

              // Anti-fraud: Discord Snowflake Validation
              if (!isValidDiscordId(userData.id)) {
                return new Response('Invalid Discord identity.', { status: 400 });
              }

              // Ban check
              let userBanned = false;
              if (env.BITCHORD_KV) {
                try {
                  if (await env.BITCHORD_KV.get(`ban:${userData.id}`)) userBanned = true;
                } catch {}
              }
              if (!userBanned && env.DB) {
                try {
                  const b = await env.DB.prepare(`SELECT 1 FROM bans WHERE type = 'id' AND target = ?`).bind(userData.id).first();
                  if (b) userBanned = true;
                } catch {}
              }
              if (userBanned) {
                return buildBlockedJsonResponse('Conta Discord banida por atividade de bot/abuso');
              }

              // Check if registration is closed for new users
              const regClosed = (await getSystemSetting(env, 'registration_closed', '0')) === '1';
              if (regClosed) {
                let userExists = false;
                if (env.DB) {
                  try {
                    const row = await env.DB.prepare(`SELECT 1 FROM users WHERE id = ?`).bind(userData.id).first();
                    if (row) userExists = true;
                  } catch {}
                }
                if (!userExists && env.BITCHORD_KV) {
                  try {
                    const kvUser = await env.BITCHORD_KV.get(`user:${userData.id}`);
                    if (kvUser) userExists = true;
                  } catch {}
                }
                if (!userExists) {
                  return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Maintenance &bull; BitChord Addon</title>
    <link rel="stylesheet" href="/css/index.min.css?v=7.7">
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #09090b; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 1.5rem; }
        .box { background: rgba(255,255,255,0.04);backdrop-filter:blur(18px) saturate(160%); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 2.25rem 2rem; max-width: 440px; text-align: center; }
        h1 { color: #f59e0b; font-size: 1.35rem; margin-bottom: 0.75rem; }
        p { color: #94a3b8; font-size: 0.95rem; line-height: 1.6; margin-bottom: 1.5rem; }
        a { color: #fafafa; text-decoration: none; font-weight: 600; }
    </style>
</head>
<body>
    <div class="box">
        <h1>Under Maintenance</h1>
        <p>New user onboarding and link pairing are temporarily paused by the gateway administrator. Please check back later.</p>
        <a href="/">&larr; Return to Home</a>
    </div>
    <script data-cfasync="false" src="/js/index.min.js?v=7.7" defer></script>
</body>
</html>`, {
                    status: 403,
                    headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS }
                  });
                }
              }

              const userObj = {
                id: userData.id,
                username: userData.username,
                avatar: userData.avatar ? `https://cdn.discordapp.com/avatars/${userData.id}/${userData.avatar}.png` : 'https://cdn.discordapp.com/embed/avatars/0.png'
              };

              // Persist authentic Discord username and avatar into D1
              if (env.DB) {
                try {
                  const now = Math.floor(Date.now() / 1000);
                  const { os, client } = parseClientInfo(request.headers.get('user-agent') || '');
                  await env.DB.prepare(`
                    INSERT INTO users (id, username, avatar, created_at, last_active, last_ip, country, os, client_type, requests)
                    VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?7, ?8, 1)
                    ON CONFLICT(id) DO UPDATE SET
                      username = ?2,
                      avatar = ?3,
                      last_active = ?4,
                      last_ip = ?5,
                      country = ?6,
                      os = CASE WHEN ?7 != 'Unknown' THEN ?7 ELSE users.os END,
                      client_type = CASE WHEN ?8 != 'Browser' AND ?8 != 'Unknown' THEN ?8 ELSE users.client_type END
                  `).bind(userData.id, userData.username, userObj.avatar, now, clientIp, country, os, client).run();
                } catch (e) {
                  console.error('Failed to save user in D1:', e);
                }
              }

              const cpToken = await generateCheckpointToken(userData.id, secret);
              if (env.BITCHORD_KV) {
                await env.BITCHORD_KV.put(`user:${userData.id}`, JSON.stringify({
                  id: userData.id,
                  username: userData.username,
                  avatar: userObj.avatar,
                  country,
                  ip: clientIp,
                  last_active: Math.floor(Date.now() / 1000)
                }));
              }

              const startUrl = `https://www.mrtech.cc/start.php?ticket=${encodeURIComponent(cpToken)}`;

              const cookieVal = await signDiscordCookie(userObj, secret);
              const headers = new Headers();
              headers.set('Location', startUrl);
              headers.append('Set-Cookie', `palv_discord=${cookieVal}; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=Lax`);
              headers.append('Set-Cookie', 'palv_oauth_state=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
              headers.append('Set-Cookie', `palv_cp=${cpToken}; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=Lax`);
              return new Response(null, {
                status: 302,
                headers
              });
            } else {
              const errUser = await userRes.text();
              console.error('Discord User @me error:', userRes.status, errUser);
              return new Response(null, { status: 302, headers: { Location: '/?error=discord_user_failed' } });
            }
          } else {
            const errToken = await tokenRes.text();
            console.error('Discord Token error:', tokenRes.status, errToken);
            return new Response(null, { status: 302, headers: { Location: '/?error=discord_token_failed' } });
          }
        } catch (err: any) {
          console.error('Discord OAuth exception:', err?.message || err);
          return new Response(null, { status: 302, headers: { Location: '/?error=discord_exception' } });
        }
      }
      return new Response(null, {
        status: 302,
        headers: { Location: '/' }
      });
    }


    // ── Internal: bot pede ticket de checkpoint (auth por segredo) ──
    if (path === 'internal/checkpoint-ticket') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      const given = request.headers.get('x-internal-secret') || '';
      if (!env.BOT_INTERNAL_SECRET || !safeEqual(given, env.BOT_INTERNAL_SECRET)) {
        return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
      }
      let discordId = '';
      try { discordId = String((await request.json() as any)?.discordId || ''); } catch {}
      if (!/^\d{17,20}$/.test(discordId)) {
        return new Response(JSON.stringify({ error: 'invalid_discord_id' }), { status: 400, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
      }
      const nowMs = Date.now();
      const rlKey = 'ticket_rl:' + discordId;
      let last = 0;
      try { last = parseInt((await env.BITCHORD_KV?.get(rlKey)) || '0', 10) || 0; } catch {}
      if (nowMs - last < 60000) {
        return new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
      }
      try { await env.BITCHORD_KV?.put(rlKey, String(nowMs), { expirationTtl: 120 }); } catch {}
      let banned = false;
      try {
        if (env.DB) { const ban = await env.DB.prepare(`SELECT 1 FROM bans WHERE type = 'id' AND target = ?`).bind(discordId).first(); if (ban) banned = true; }
        if (!banned && env.BITCHORD_KV && await env.BITCHORD_KV.get(`ban:${discordId}`)) banned = true;
      } catch {}
      if (banned) {
        return new Response(JSON.stringify({ error: 'banned' }), { status: 403, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
      }
      const ticket = await generateCheckpointToken(discordId, secret);
      return new Response(JSON.stringify({ ticket, expiresIn: 1800 }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }

    // ── Checkpoint Routes (/checkpoint, /checkpoint/complete & /checkpoint/verify) ──
    if (path === 'checkpoint') {
      const cookies = parseCookies(request.headers.get('cookie'));
      const cpToken = cookies.palv_cp || url.searchParams.get('cp') || '';
      const cpUserId = cpToken ? await verifyCheckpointToken(cpToken, secret) : null;

      if (!cpUserId) {
        const h = new Headers();
        h.set('Location', 'https://addon.palv.org/login');
        h.append('Set-Cookie', 'palv_cp=; Path=/; Max-Age=0;');
        return new Response(null, { status: 302, headers: h });
      }

      const startUrl = `https://www.mrtech.cc/start.php?ticket=${encodeURIComponent(cpToken)}`;
      return Response.redirect(startUrl, 302);
    }

    if (path === 'checkpoint/complete') {
      const cookies = parseCookies(request.headers.get('cookie'));
      const ticket = url.searchParams.get('ticket') || cookies.palv_cp || '';
      return Response.redirect(`https://www.mrtech.cc/checkpoint.php?ticket=${encodeURIComponent(ticket)}`, 302);
    }

    if (path === 'checkpoint/verify') {
      if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }

      const cookies = parseCookies(request.headers.get('cookie'));
      const cpToken = cookies.palv_cp || '';
      const cpUserId = await verifyCheckpointToken(cpToken, secret);

      if (!cpUserId) {
        return new Response(JSON.stringify({ error: 'unauthorized', message: 'Checkpoint session expired. Please reconnect Discord.' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }

      let turnstileToken = '';
      try {
        const body = await request.json() as any;
        turnstileToken = body.turnstileToken || body['cf-turnstile-response'] || '';
      } catch {}

      if (!turnstileToken) {
        return new Response(JSON.stringify({ error: 'missing_captcha', message: 'Missing Turnstile token.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }

      const turnstileSecret = env.TURNSTILE_SECRET_KEY || '';
      if (!turnstileSecret) {
        return new Response(JSON.stringify({ error: 'captcha_not_configured', message: 'Captcha validation is not configured on the server.' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
        });
      }
      let turnstilePassed = false;
      {
        try {
          const cfRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              secret: turnstileSecret,
              response: turnstileToken,
              remoteip: clientIp
            })
          });
          const cfData = await cfRes.json() as any;
          turnstilePassed = !!cfData.success;
        } catch {
          turnstilePassed = false;
        }
      }

      if (!turnstilePassed) {
        return new Response(JSON.stringify({ error: 'captcha_failed', message: 'Cloudflare Turnstile validation failed. Please try again.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }

      // Generate final 24-hour HMAC token
      const userToken = await generateDiscordToken(cpUserId, secret);

      const userAgent = request.headers.get('user-agent') || '';
      const referrer = request.headers.get('referer') || '';
      await trackUserActivity(env, cpUserId, clientIp, country, 'manifest', 'checkpoint_passed', userAgent, referrer, 'discord');

      const headers = new Headers();
      headers.set('Content-Type', 'application/json; charset=utf-8');
      headers.set('Cache-Control', 'no-store');
      headers.append('Set-Cookie', `palv_token=${userToken}; Path=/; Max-Age=86400; Secure; SameSite=Lax`);
      headers.append('Set-Cookie', 'palv_cp=; Path=/; Max-Age=0;');

      return new Response(JSON.stringify({
        success: true,
        token: userToken,
        redirect: '/?verified=1'
      }), {
        status: 200,
        headers
      });
    }

    // ── Tokenized / Public BitChord API Routes ───────────────────────────
    const rawPathParts = url.pathname.replace(/^\/+|\/+$/g, '').split('/');
    const pathParts = path.split('/');
    const urlTokenPrefix = rawPathParts[0] && rawPathParts[0].length >= 50 ? rawPathParts[0] : '';
    const queryToken = url.searchParams.get('token') || '';
    const queryKey = url.searchParams.get('key') || '';
    const headerToken = request.headers.get('x-bitchord-token') || '';
    const headerKey = request.headers.get('x-bitchord-key') || request.headers.get('x-addon-key') || '';
    const authHeader = request.headers.get('authorization') || '';
    const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    const bearerVal = bearerMatch ? bearerMatch[1].trim() : '';
    const reqCookies = parseCookies(request.headers.get('cookie'));
    const cookieToken = reqCookies.palv_token || '';

    const tokenCandidate = urlTokenPrefix || (pathParts[0].length >= 50 ? pathParts[0] : '') || queryToken || headerToken || bearerVal || cookieToken;

    let validDiscordId: string | null = null;
    let isAuthorized = false;

    // 1. Check Master Key
    const masterKey = env.TOKEN_SECRET || secret || "";
    const legacyKeys = [masterKey, (env as any)?.TOKEN_SECRET_LEGACY].filter(Boolean);
    if (
      (pathParts[0] && legacyKeys.includes(pathParts[0])) ||
      (queryKey && legacyKeys.includes(queryKey)) ||
      (headerKey && legacyKeys.includes(headerKey)) ||
      (queryToken && legacyKeys.includes(queryToken)) ||
      (headerToken && legacyKeys.includes(headerToken)) ||
      (bearerVal && legacyKeys.includes(bearerVal))
    ) {
      isAuthorized = true;
    }

    // 2. Check 24-hour Discord Token (accept tokens signed with current or legacy secret)
    if (!isAuthorized && tokenCandidate && tokenCandidate.length >= 50 && /^[a-f0-9]+$/i.test(tokenCandidate)) {
      for (const sk of legacyKeys) {
        validDiscordId = await verifyDiscordToken(tokenCandidate, sk, env);
        if (validDiscordId) { isAuthorized = true; break; }
      }
    }

    const isSearchRoute = path === 'search' || pathParts[1] === 'search';
    const isStreamRoute = path.startsWith('stream/') || pathParts[1] === 'stream';
    const isIsrcRoute = path === 'resolve-isrc' || pathParts[1] === 'resolve-isrc' || path.startsWith('isrc/') || pathParts[1] === 'isrc';

    if (isSearchRoute || isStreamRoute || isIsrcRoute) {
      // Datacenter / Bot / VPN protection
      const userAgent = request.headers.get('user-agent') || '';
      const vpnCheck = isVpnOrProxy(request);
      const ipBanned = await isIpBanned(clientIp, env);
      if (vpnCheck.isVpn || parseClientInfo(userAgent).client === 'Script/Bot' || ipBanned) {
        return buildBlockedJsonResponse(ipBanned ? 'IP bloqueado por abuso' : vpnCheck.reason);
      }

      // Guard: Require valid 24h Discord token or master key
      if (!isAuthorized) {
        return new Response(JSON.stringify({
          error: 'unauthorized',
          message: 'Access denied. Valid 24-hour token required for search, streaming, and resolution. Connect your account at https://addon.palv.org'
        }, null, 2), {
          status: 401,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'Retry-After': '300',
            ...corsHeaders
          }
        });
      }

      const referrer = request.headers.get('referer') || '';

      // 2. Handle Search Route with Edge Cache
      if (isSearchRoute) {
        const q = url.searchParams.get('q') || '';
        if (validDiscordId) trackUserActivity(env, validDiscordId, clientIp, country, 'search', q, userAgent, referrer, 'search');

        // Quem tem o catálogo Telegram não pode dividir cache com outros
        // users: as respostas incluem IDs tg_ que só o manifesto dele libera.
        const privateSearch = canUseTelegram(validDiscordId, env);
        const searchCacheControl = privateSearch
          ? 'private, no-store, must-revalidate'
          : 'public, max-age=21600, s-maxage=21600';

        try {
          const cache = (caches as any).default;
          const cacheKey = await getEdgeCacheKey(url, request, env);
          const cached = privateSearch ? null : await cache.match(cacheKey);
          if (cached) {
            // Entradas antigas do cache público podem conter faixas tg_ de
            // antes desta versão: nunca devolvê-las a quem não tem o manifesto.
            try {
              const j = await cached.clone().json();
              if (Array.isArray(j?.tracks)) {
                const tracks = j.tracks.filter((t: any) => !isTelegramTrackId(String(t?.id || '')));
                return new Response(JSON.stringify({ ...j, tracks }, null, 2), {
                  status: cached.status,
                  headers: cached.headers
                });
              }
            } catch {}
            return cached;
          }

          const tracks = await executeSearch(q, env, validDiscordId);
          const resp = new Response(JSON.stringify({ tracks }, null, 2), {
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': searchCacheControl,
              ...corsHeaders
            }
          });
          if (!privateSearch) await cache.put(cacheKey, resp.clone());
          return resp;
        } catch {
          const tracks = await executeSearch(q, env, validDiscordId);
          return new Response(JSON.stringify({ tracks }, null, 2), {
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': searchCacheControl,
              ...corsHeaders
            }
          });
        }
      }

      // 3. Handle ISRC Exact Upgrade Route
      if (isIsrcRoute) {
        const isrc = url.searchParams.get('isrc') || pathParts[1] || pathParts[2] || '';
        if (isrc) {
          const results = await executeSearch(isrc, env, validDiscordId);
          const isrcTelegram = canUseTelegram(validDiscordId, env);
          const visible = isrcTelegram
            ? results
            : results.filter(t => !isTelegramTrackId(String(t?.id || '')));
          if (visible.length > 0) {
            return new Response(JSON.stringify({ trackId: visible[0].id, id: visible[0].id, track: visible[0] }), {
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': isrcTelegram
                  ? 'private, no-store, must-revalidate'
                  : 'public, max-age=86400, s-maxage=86400',
                ...corsHeaders
              }
            });
          }
        }
        return new Response(JSON.stringify({ trackId: null, id: null }), {
          status: 404,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }

      // 4. Handle Stream Route with Edge Cache (10-min cache to respect signed CDN token validity)
      if (isStreamRoute) {
        const streamIdx = pathParts.indexOf('stream');
        const trackId = streamIdx !== -1 ? pathParts.slice(streamIdx + 1).join(':') : (pathParts[1] || '');
        const platform = trackId.includes(':') ? trackId.split(':')[0] : (trackId.includes('_') ? trackId.split('_')[0] : 'unknown');
        const quality = url.searchParams.get('quality') || 'hires';
        if (validDiscordId) trackUserActivity(env, validDiscordId, clientIp, country, 'stream', trackId, userAgent, referrer, platform);

        // A URL /tg/stream é um bearer ligado ao Discord ID do manifesto.
        // Nunca pode entrar no cache compartilhado entre usuários.
        const privateStream = isTelegramTrackId(trackId);
        const streamCacheControl = privateStream
          ? 'private, no-store, must-revalidate'
          : 'public, max-age=600, s-maxage=600';

        try {
          const cache = (caches as any).default;
          const cacheKey = await getEdgeCacheKey(url, request, env, validDiscordId);
          const cached = privateStream ? null : await cache.match(cacheKey);
          if (cached) {
            if (url.searchParams.get('redirect') === '1' || request.headers.get('accept')?.includes('audio/')) {
              try {
                const j = await cached.clone().json();
                if (j?.url && isValidAudioStreamUrl(j.url)) return Response.redirect(j.url, 302);
              } catch {}
            }
            return cached;
          }

          const resolved = await resolveStream(trackId, env, quality, { userId: validDiscordId });
          if (resolved?.error && resolved.status === 451) {
            return new Response(JSON.stringify(resolved, null, 2), {
              status: 451,
              headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders }
            });
          }
          if (resolved && !resolved.error) {
            const jsonResp = new Response(JSON.stringify(resolved, null, 2), {
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': streamCacheControl,
                ...corsHeaders
              }
            });
            if (!privateStream) await cache.put(cacheKey, jsonResp.clone());
            if (url.searchParams.get('redirect') === '1' || request.headers.get('accept')?.includes('audio/')) {
              return Response.redirect(resolved.url, 302);
            }
            return jsonResp;
          }
        } catch {
          const resolved = await resolveStream(trackId, env, quality, { userId: validDiscordId });
          if (resolved && !resolved.error) {
            if (url.searchParams.get('redirect') === '1' || request.headers.get('accept')?.includes('audio/')) {
              return Response.redirect(resolved.url, 302);
            }
            return new Response(JSON.stringify(resolved, null, 2), {
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': streamCacheControl,
                ...corsHeaders
              }
            });
          }
        }
        return new Response(JSON.stringify({ error: 'not_found', message: 'Track stream not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }
    }

    // ── Root Dashboard (/) ──────────────────────────────────────────────────
    const cookies = parseCookies(request.headers.get('cookie'));
    let discordUser: any = null;
    let clearDiscordCookieEarly = false;
    if (cookies.palv_discord) {
      discordUser = await verifyDiscordCookie(cookies.palv_discord, secret);
      if (!discordUser) clearDiscordCookieEarly = true;
    }

    let activeToken = cookies.palv_token || '';
    const queryTokenParam = (url.searchParams.get('token') || '').trim();
    let setTokenCookie = false;
    let setDiscordCookie = false;
    let clearTokenCookie = false;
    let clearDiscordCookie = clearDiscordCookieEarly;

    // Check query token parameter (e.g. returning from checkpoint.php: https://addon.palv.org/?token=[REDACTED]
    if (queryTokenParam && queryTokenParam.length >= 50 && /^[a-f0-9]+$/i.test(queryTokenParam)) {
      const validQueryUser = await verifyDiscordToken(queryTokenParam, secret, env);
      if (validQueryUser) {
        activeToken = queryTokenParam;
        setTokenCookie = true;
        if (!discordUser) {
          discordUser = {
            id: validQueryUser,
            username: `Discord User (${validQueryUser.slice(-4)})`,
            avatar: 'https://cdn.discordapp.com/embed/avatars/0.png'
          };
          setDiscordCookie = true;
          if (env?.DB) {
            try {
              const uRow = await env.DB.prepare('SELECT username, avatar FROM users WHERE id = ?').bind(validQueryUser).first() as any;
              if (uRow?.username) {
                discordUser.username = String(uRow.username).slice(0, 64);
                if (uRow.avatar) discordUser.avatar = safeAvatarUrl(uRow.avatar);
              }
            } catch {}
          }
        }
      }
    }

    if (discordUser?.id) {
      let isBanned = false;
      if (env?.BITCHORD_KV) {
        try {
          if (await env.BITCHORD_KV.get(`ban:${discordUser.id}`)) isBanned = true;
        } catch {}
      }
      if (!isBanned && env?.DB) {
        try {
          const b = await env.DB.prepare(`SELECT 1 FROM bans WHERE type = 'id' AND target = ?`).bind(discordUser.id).first();
          if (b) isBanned = true;
        } catch {}
      }
      if (isBanned) {
        discordUser = null;
        activeToken = '';
        clearTokenCookie = true;
        clearDiscordCookie = true;
      }
    }

    if (activeToken) {
      const valid = await verifyDiscordToken(activeToken, secret, env);
      if (!valid) {
        activeToken = '';
        clearTokenCookie = true;
      } else if (!discordUser) {
        discordUser = {
          id: valid,
          username: `Discord User (${valid.slice(-4)})`,
          avatar: 'https://cdn.discordapp.com/embed/avatars/0.png'
        };
        setDiscordCookie = true;
        if (env?.DB) {
          try {
            const uRow = await env.DB.prepare('SELECT username, avatar FROM users WHERE id = ?').bind(valid).first() as any;
            if (uRow?.username) {
              discordUser.username = String(uRow.username).slice(0, 64);
              if (uRow.avatar) discordUser.avatar = safeAvatarUrl(uRow.avatar);
            }
          } catch {}
        }
      }
    }

    let initialStats = {
      online: 0,
      active24h: 0,
      streamsToday: 0,
      totalStreams: 0,
      totalRequests: 0,
      avgLatency: 24,
      distribution: { engine1: 0, engine2: 0, engine3: 0, engine4: 0 }
    };
    if (env?.DB) {
      try {
        const now = Math.floor(Date.now() / 1000);
        const statsRes = await env.DB.prepare(`
          SELECT
            (SELECT COUNT(CASE WHEN last_active >= ? - 900 THEN 1 END) FROM users) as online_cnt,
            (SELECT COUNT(CASE WHEN last_active >= ? - 86400 THEN 1 END) FROM users) as active_cnt,
            (SELECT COALESCE(SUM(requests), 0) FROM users) as req_sum,
            (SELECT COUNT(*) FROM user_activity WHERE action = 'stream' AND timestamp >= ? - 86400) as streams_today,
            ((SELECT COUNT(*) FROM user_activity WHERE action = 'stream') + COALESCE((SELECT CAST(value AS INTEGER) FROM system_settings WHERE key = 'total_streams_pruned'), 0)) as total_streams,
            (SELECT COALESCE(MIN(500, MAX(8, ROUND(AVG(latency_ms)))), 24) FROM user_activity WHERE action = 'ping' AND latency_ms BETWEEN 5 AND 1000 AND timestamp >= unixepoch() - 86400) as avg_latency
        `).bind(now, now, now).first() as any;
        if (statsRes) {
          initialStats.online = Number(statsRes.online_cnt) || 0;
          initialStats.active24h = Number(statsRes.active_cnt) || 0;
          initialStats.streamsToday = Number(statsRes.streams_today) || 0;
          initialStats.totalStreams = Number(statsRes.total_streams) || 0;
          initialStats.totalRequests = Number(statsRes.req_sum) || 0;
          initialStats.avgLatency = Number(statsRes.avg_latency) || 24;
        }

        const pRes = await env.DB.prepare(`
          SELECT 
            CASE 
              WHEN platform LIKE 'netease%' THEN 'netease'
              WHEN platform LIKE 'joox%' THEN 'joox'
              WHEN platform LIKE 'archive%' THEN 'archive'
              WHEN platform LIKE 'classical%' OR platform LIKE 'musopen%' THEN 'classical'
              ELSE 'netease'
            END as engine,
            COUNT(*) as cnt
          FROM user_activity
          WHERE action = 'stream'
          GROUP BY engine
        `).all();
        if (pRes?.results && pRes.results.length > 0) {
          let total = 0;
          const counts: Record<string, number> = { netease: 0, joox: 0, classical: 0, archive: 0 };
          for (const row of pRes.results as any[]) {
            if (row.engine && counts[row.engine] !== undefined) {
              counts[row.engine] = (row.cnt || 0);
              total += (row.cnt || 0);
            }
          }
          if (total > 0) {
            initialStats.distribution = {
              engine1: Math.round(((counts.netease || 0) / total) * 100),
              engine2: Math.round(((counts.joox || 0) / total) * 100),
              engine3: Math.round(((counts.classical || 0) / total) * 100),
              engine4: Math.round(((counts.archive || 0) / total) * 100),
            };
          }
        }
      } catch {}
    }

    // Server-render changelog cards (avoids empty "Loading..." block and improves first paint)
    let initialChangelog: any[] = [];
    if (env?.DB) {
      try {
        const clRes = await env.DB.prepare(
          `SELECT version, type, title, body, commit_hash, committed_at FROM changelog ORDER BY committed_at DESC LIMIT 50`
        ).all();
        initialChangelog = (clRes as any)?.results || [];
      } catch {}
    }

    const html = renderDashboardHtml(activeToken, discordUser, clientIp, censoredIp, url.host, url.searchParams.get('error') || '', initialStats, initialChangelog);
    const headers = new Headers();
    headers.set('Content-Type', 'text/html; charset=utf-8');
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
    if (activeToken || discordUser || setTokenCookie || setDiscordCookie) {
      headers.set('Cache-Control', 'private, no-cache, no-store, must-revalidate');
    } else {
      headers.set('Cache-Control', 'public, max-age=120, s-maxage=600, stale-while-revalidate=120');
    }
    if (setTokenCookie && activeToken) {
      headers.append('Set-Cookie', `palv_token=${encodeURIComponent(activeToken)}; Path=/; Max-Age=43200; Secure; SameSite=Lax`);
    } else if (clearTokenCookie) {
      headers.append('Set-Cookie', 'palv_token=; Path=/; Max-Age=0; Secure; SameSite=Lax');
    }
    if (setDiscordCookie && discordUser) {
      headers.append('Set-Cookie', `palv_discord=${await signDiscordCookie(discordUser, secret)}; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax`);
    } else if (clearDiscordCookie) {
      headers.append('Set-Cookie', 'palv_discord=; Path=/; Max-Age=0; Secure; SameSite=Lax');
    }

    return new Response(html, { headers });
  },

  // ── Scheduled: Trending Cache Health Check (every 8h, wired from server.js) ─
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    if (!env?.DB) return;
    // O cleanup roda a cada execução (8h) com retenção de 7 dias; a cada 7
    // dias ele é forçado (ignora o throttle de 1h) como rede de segurança.
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec - lastDataCleanup >= 7 * 86400) lastDataCleanup = 0;
    ctx.waitUntil(cleanupOldData(env));
    if (trendingHealthRunning) {
      console.log('[Trending Health] Already running, skipping');
      return;
    }
    trendingHealthRunning = true;
    try {
      const now = Math.floor(Date.now() / 1000);
      const eightHoursAgo = now - (8 * 3600);
      const MAX_RENEWALS = 15;

      // Candidates: ALL active trending rows (check what's dead), most played first
      const candidates = await env.DB.prepare(`
        SELECT track_id, direct_url, host_provider, hits
        FROM trending_tracks
        WHERE expires_at > ?
        ORDER BY hits DESC
        LIMIT 300
      `).bind(now).all() as any;

      const rows: any[] = candidates?.results || [];
      if (rows.length) {
        console.log(`[Trending Health] Checking ${rows.length} active tracks`);
      } else {
        console.log('[Trending Health] No active tracks; checking expired pool for renewals');
      }

      let checked = 0;
      let renewed = 0;
      let expired = 0;
      const attempted = new Set<string>();

      const tryRenew = async (trackId: string): Promise<boolean> => {
        try {
          const source = await resolveStream(trackId, env, 'hires', { skipTrendingUpload: true });
          if (!source?.url || !isValidAudioStreamUrl(source.url)) {
            console.log(`[Trending Health] Renew ${trackId}: source resolve failed`);
            return false;
          }
          const newUrl = await uploadToTrendingHost(env, trackId, source.url, '', '', '', true, 90000);
          if (newUrl) {
            console.log(`[Trending Health] Renewed ${trackId} -> ${newUrl}`);
            return true;
          }
          console.log(`[Trending Health] Renew ${trackId}: upload failed`);
        } catch (e: any) {
          console.log(`[Trending Health] Renew ${trackId} error: ${e?.message || e}`);
        }
        return false;
      };

      // Phase 1: probe active rows; renew dead ones BEFORE expiring them.
      for (const row of rows) {
        checked++;
        const { track_id, direct_url } = row;

        const alive = await isTrendingUrlAlive(direct_url, 10 * 60 * 1000);
        if (alive) continue;

        urlAliveCache.delete(direct_url);
        expired++;

        // Renew only tracks with listeners in the last 8h, capped per run
        let renewedNow = false;
        if (renewed < MAX_RENEWALS) {
          attempted.add(track_id);
          const recentListeners = await env.DB.prepare(`
            SELECT COUNT(DISTINCT user_id) as cnt
            FROM user_activity
            WHERE action = 'stream' AND query_or_track = ? AND timestamp >= ?
          `).bind(track_id, eightHoursAgo).first() as any;

          if ((recentListeners?.cnt || 0) >= 1) {
            renewedNow = await tryRenew(track_id);
          }
        }

        if (renewedNow) {
          renewed++;
        } else {
          // Dead and not renewed: expire so requests bypass to live resolveStream
          await markTrendingExpired(env, track_id);
        }
      }

      // Phase 2: repopulate from recent stream activity (independent of the table state,
      // since autoReconcileDb purges expired rows).
      if (renewed < MAX_RENEWALS) {
        const activeCandidates = await env.DB.prepare(`
          SELECT query_or_track AS track_id, COUNT(DISTINCT user_id) AS listeners8h
          FROM user_activity
          WHERE action = 'stream'
            AND timestamp >= ?
            AND (query_or_track LIKE 'netease%' OR query_or_track LIKE 'joox%')
          GROUP BY query_or_track
          ORDER BY listeners8h DESC
          LIMIT 100
        `).bind(eightHoursAgo).all() as any;

        let phase2 = 0;
        for (const row of (activeCandidates?.results || [])) {
          if (renewed >= MAX_RENEWALS) break;
          if (attempted.has(row.track_id)) continue;

          const live = await env.DB.prepare(
            `SELECT 1 AS ok FROM trending_tracks WHERE track_id = ? AND expires_at > ?`
          ).bind(row.track_id, now).first();
          if (live) continue;

          attempted.add(row.track_id);
          if (await tryRenew(row.track_id)) { renewed++; phase2++; }
        }
        if (phase2 > 0) console.log(`[Trending Health] Phase 2 renewed: ${phase2}`);
      }

      console.log(`[Trending Health] Checked: ${checked}, Expired: ${expired}, Renewed: ${renewed}`);
    } catch (e) {
      console.error('[Trending Health] Error:', e);
    } finally {
      trendingHealthRunning = false;
    }
  },

  };
