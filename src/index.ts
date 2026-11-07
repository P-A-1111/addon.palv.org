import { MANIFEST_JSON, INDEX_JSON, CSS_INDEX, JS_INDEX, MODULES } from './assets';
// @ts-ignore
import { createBitChordAuth } from './bitchord-addon-auth.mjs';

export interface Env {
  BITCHORD_KV?: KVNamespace;
  TOKEN_SECRET?: string;
  ADMIN_PASSWORD?: string;
  BITCHORD_AUTH_MODE?: string;
}

// Module scope, so the key cache is shared between requests.
const bitchordAuth = createBitChordAuth({ hosts: ['addon.palv.org'] });

const DEFAULT_SECRET = '';
const ADMIN_PASSWORD = '';
const DISCORD_CLIENT_ID = '1366535260938043482';
const DISCORD_CLIENT_SECRET = '';
const DISCORD_REDIRECT_URI = 'https://addon.palv.org/?action=discord_callback';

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

async function generateDiscordToken(discordId: string, secret: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + 86400; // 24 hours
  const payload = `${discordId}|${exp}`;
  const sign = await getHmacSignature(payload, secret);
  return hexEncode(payload) + sign;
}

async function verifyDiscordToken(token: string, secret: string, env?: Env): Promise<string | null> {
  if (!token || token.length < 50) return null;
  const hexPayload = token.slice(0, token.length - 32);
  const sign = token.slice(-32);
  const payload = hexDecode(hexPayload);
  if (!payload || !payload.includes('|')) return null;

  const [discordId, expStr] = payload.split('|');
  const exp = parseInt(expStr, 10);
  if (isNaN(exp) || Math.floor(Date.now() / 1000) > exp) return null;

  const expectedSign = await getHmacSignature(payload, secret);
  if (expectedSign !== sign) return null;

  if (env?.BITCHORD_KV) {
    try {
      const ban = await env.BITCHORD_KV.get(`ban:${discordId}`);
      if (ban) return null;
    } catch {}
  }

  return discordId;
}

// ── KV User Audit Tracking ──────────────────────────────────────────────────
async function trackUserActivity(
  env: Env | undefined,
  discordId: string,
  clientIp: string,
  country: string,
  action: 'manifest' | 'search' | 'stream',
  extra?: string
) {
  if (!env?.BITCHORD_KV) return;
  try {
    const key = `user:${discordId}`;
    let data: any = {};
    const existing = await env.BITCHORD_KV.get(key);
    if (existing) {
      try { data = JSON.parse(existing); } catch {}
    }
    data.id = discordId;
    data.last_active = Math.floor(Date.now() / 1000);
    data.last_ip = clientIp;
    data.last_country = country;
    data.requests = (data.requests || 0) + 1;
    if (action === 'search' && extra) data.last_search = extra;
    if (action === 'stream' && extra) data.last_stream = extra;

    await env.BITCHORD_KV.put(key, JSON.stringify(data), { expirationTtl: 86400 * 30 });
  } catch {}
}

// ── Audio Search Engines (Lossless FLAC & High-Bitrate Direct Audio) ─────────
async function executeSearch(query: string): Promise<any[]> {
  const q = query.trim();
  if (!q) return [];
  const tracks: any[] = [];

  const fetches = [
    // 1. NetEase Cloud Music (Hi-Res Lossless FLAC)
    (async () => {
      try {
        const u = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1&limit=15`;
        const r = await fetch(u, {
          headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://music.163.com/' },
          signal: AbortSignal.timeout(4000)
        });
        if (r.ok) {
          const d = await r.json() as any;
          for (const s of (d?.result?.songs || [])) {
            const artists = (s.ar || []).map((a: any) => a.name).filter(Boolean).join(', ');
            tracks.push({
              id: `netease_${s.id}`,
              title: s.name || 'Untitled Track',
              artist: artists || 'NetEase Master',
              album: s.al?.name || '',
              duration: Math.round((s.dt || 0) / 1000),
              artworkURL: s.al?.picUrl ? s.al.picUrl.replace(/^http:\/\//, 'https://') : '',
              format: 'flac',
              audioQuality: 'HI_RES_LOSSLESS',
              audioModes: ['STEREO']
            });
          }
        }
      } catch {}
    })(),

    // 2. KuWo Master Music (Direct 320 kbps High Quality Audio)
    (async () => {
      try {
        const u = `http://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(q)}&pn=0&rn=10&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json`;
        const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(3500) });
        if (r.ok) {
          const raw = await r.text();
          const d = JSON.parse(raw.replace(/'/g, '"'));
          for (const s of (d.abslist || [])) {
            const rid = String(s.MUSICRID || '').replace('MUSIC_', '');
            if (!rid) continue;
            tracks.push({
              id: `kuwo_${rid}`,
              title: String(s.SONGNAME || '').replace(/&nbsp;/g, ' '),
              artist: String(s.ARTIST || 'KuWo Artist').replace(/&nbsp;/g, ' '),
              album: String(s.ALBUM || '').replace(/&nbsp;/g, ' '),
              duration: parseInt(s.DURATION || '0', 10),
              artworkURL: s.albumpic || '',
              format: 'mp3',
              audioQuality: 'HIGH',
              audioModes: ['STEREO']
            });
          }
        }
      } catch {}
    })(),

    // 3. Internet Archive FLAC (Bit-Perfect Studio Masters)
    (async () => {
      try {
        const archiveQuery = encodeURIComponent(`mediatype:(audio) AND format:(Flac) AND (${q})`);
        const u = `https://archive.org/advancedsearch.php?q=${archiveQuery}&fl[]=identifier&fl[]=title&fl[]=creator&rows=5&output=json`;
        const r = await fetch(u, { signal: AbortSignal.timeout(4500) });
        if (r.ok) {
          const d = await r.json() as any;
          const docs = d?.response?.docs || [];
          for (const doc of docs) {
            if (!doc.identifier) continue;
            try {
              const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`, {
                signal: AbortSignal.timeout(2800)
              });
              if (metaRes.ok) {
                const meta = await metaRes.json() as any;
                const flacs = (meta.files || []).filter((f: any) => typeof f.name === 'string' && f.name.toLowerCase().endsWith('.flac'));
                for (const f of flacs.slice(0, 2)) {
                  const len = parseFloat(f.length || '0');
                  if (len > 15) {
                    const title = (f.title || f.name.replace(/\.flac$/i, '')).replace(/_/g, ' ');
                    const encodedId = btoa(`${doc.identifier}|${f.name}`);
                    tracks.push({
                      id: `archive_${encodedId}`,
                      title,
                      artist: doc.creator || 'Archive Lossless Master',
                      album: doc.title || 'Archive Collection',
                      duration: Math.round(len),
                      artworkURL: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
                      format: 'flac',
                      audioQuality: 'LOSSLESS',
                      audioModes: ['STEREO']
                    });
                  }
                }
              }
            } catch {}
          }
        }
      } catch {}
    })()
  ];

  await Promise.allSettled(fetches);
  return tracks;
}

// ── Stream Resolvers (Universal Output: Works on Any Device & Output) ────────
async function resolveStream(trackId: string): Promise<any | null> {
  // 1. NetEase Cloud Music (Hi-Res Lossless FLAC / 320kbps Universal)
  if (trackId.startsWith('netease_')) {
    const realId = trackId.slice(8);
    const mirrors = [
      `https://meting-api-omega.vercel.app/api?server=netease&type=url&id=${encodeURIComponent(realId)}&br=999000`,
      `https://meting-vercel-mu.vercel.app/api?server=netease&type=url&id=${encodeURIComponent(realId)}&br=999000`,
      `https://api.qijieya.cn/meting/?server=netease&type=url&id=${encodeURIComponent(realId)}&br=999000`
    ];
    let resolvedUrl = '';
    for (const m of mirrors) {
      try {
        const r = await fetch(m, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
        const loc = r.headers.get('location');
        if (loc && !loc.includes('/404')) {
          resolvedUrl = loc;
          break;
        }
      } catch {}
    }
    if (!resolvedUrl) {
      resolvedUrl = mirrors[0];
    }

    const isFlac = resolvedUrl.toLowerCase().includes('.flac');
    return {
      url: resolvedUrl,
      format: isFlac ? 'flac' : 'mp3',
      quality: isFlac ? 'Hi-Res Lossless · 24-bit / 96 kHz' : 'High Quality · 320 kbps',
      audioQuality: isFlac ? 'HI_RES_LOSSLESS' : 'HIGH',
      codec: isFlac ? 'flac' : 'mp3',
      container: isFlac ? 'flac' : 'mp3',
      manifest: 'none',
      encrypted: false,
      sampleRate: isFlac ? 96000 : 48000,
      bitDepth: isFlac ? 24 : 16,
      checkValidLossless: 0
    };
  }

  // 2. KuWo Master Music (Direct 320 kbps MP3 Stream)
  if (trackId.startsWith('kuwo_')) {
    const rid = trackId.slice(5);
    try {
      const r = await fetch(`http://antiserver.kuwo.cn/anti.s?type=convert_url&rid=${encodeURIComponent(rid)}&format=mp3&response=url`, {
        signal: AbortSignal.timeout(4000)
      });
      if (r.ok) {
        const url = (await r.text()).trim();
        if (url.startsWith('http')) {
          return {
            url,
            format: 'mp3',
            quality: 'High Quality · 320 kbps (KuWo Master)',
            audioQuality: 'HIGH',
            codec: 'mp3',
            container: 'mp3',
            manifest: 'none',
            encrypted: false,
            sampleRate: 48000,
            bitDepth: 16,
            checkValidLossless: 0
          };
        }
      }
    } catch {}
  }

  // 3. Internet Archive FLAC (True Bit-Perfect Lossless Master)
  if (trackId.startsWith('archive_')) {
    try {
      const decoded = atob(trackId.slice(8));
      const [archiveId, fileName] = decoded.split('|');
      if (archiveId && fileName) {
        return {
          url: `https://archive.org/download/${encodeURIComponent(archiveId)}/${encodeURIComponent(fileName)}`,
          format: 'flac',
          quality: 'Lossless · 16-bit / 44.1 kHz (Studio Master)',
          audioQuality: 'LOSSLESS',
          codec: 'flac',
          container: 'flac',
          manifest: 'none',
          encrypted: false,
          sampleRate: 44100,
          bitDepth: 16,
          checkValidLossless: 0
        };
      }
    } catch {}
  }

  return null;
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
function renderDashboardHtml(activeToken: string, user: any | null, clientIp: string, censoredIp: string) {
  const tokenUrl = activeToken ? `https://addon.palv.org/${activeToken}` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, viewport-fit=cover">
    <title>BitChord Streaming Addon Protocol | addon.palv.org</title>
    <link rel="stylesheet" href="/css/index.min.css">
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/lipis/flag-icons@7.2.3/css/flag-icons.min.css">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
</head>
<body>
    <div class="container">
        <header class="top-bar">
            <div class="badge-bar">
                <div class="pulse" id="pingPulse"></div>
                <span>Edge Latency:</span>
                <span class="mono" id="pingMs">-- ms</span>
                <span id="pingQuality" style="color: var(--muted); border-left: 1px solid var(--border); padding-left: 0.5rem">Connecting...</span>
            </div>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                <span class="pill pill-accent" style="color:#10b981; border-color:rgba(16,185,129,0.3)">Universal Playback</span>
                <span class="pill">Hi-Fi FLAC &bull; 320kbps</span>
                <span class="pill">Cloudflare Worker</span>
            </div>
        </header>

        <section class="hero">
            <div style="display: flex; gap: 0.5rem; margin-bottom: 0.5rem; flex-wrap:wrap;">
                <span class="pill pill-accent">BitChord Addon Gateway</span>
                <span class="pill">100% Free &bull; Lossless & High Quality</span>
            </div>
            <h1>BitChord Streaming Addon</h1>
            <div class="credits">Official Gateway &bull; <strong>addon.palv.org</strong> &bull; Protocol v1</div>
            <p class="lead">Personal authenticated streaming gateway for the BitChord music player on Cloudflare's global edge network. Connect your Discord account to generate your 24-hour personal streaming URL. Works seamlessly with Bluetooth, headphones, speakers, and lossless DACs.</p>
        </section>

        <!-- Access / Addon URL Card -->
        <section class="card" style="border: 1px solid rgba(56, 189, 248, 0.3); background: rgba(56, 189, 248, 0.03);">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
                Personal Streaming Endpoint (24-Hour Session)
            </div>
            <p class="card-desc">Sign in with Discord to activate your authenticated addon link. Each streaming request is securely routed to high-speed CDNs without rate limits.</p>
            
            ${!user ? `
                <div style="text-align: center; padding: 2.25rem 1rem">
                    <p style="margin-bottom: 1.5rem; color: #fff; font-size: 1rem; font-weight: 600;">
                        Sign in with Discord to generate your personal addon URL:
                    </p>
                    <a href="/login" class="discord-btn">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
                        </svg>
                        <span>Login with Discord</span>
                    </a>
                    <p style="margin-top:1.25rem; font-size:0.85rem; color:var(--muted)">100% Free &bull; Used strictly to prevent bot abuse and maintain service uptime</p>
                </div>
            ` : `
                <div class="token-meta">
                    <div style="display: flex; align-items: center; gap: 0.8rem">
                        <img src="${user.avatar}" style="width: 42px; height: 42px; border-radius: 50%; border:2px solid #5865F2" alt="avatar">
                        <div>
                            <div style="font-size:0.95rem; font-weight:700; color:#fff;">${user.username}</div>
                            <div style="font-size:0.75rem; color:var(--muted); font-family:'JetBrains Mono', monospace">Discord ID: ${user.id}</div>
                        </div>
                    </div>
                    <div style="display:flex; flex-direction:column; align-items:flex-end; gap:0.25rem;">
                        <span class="pill pill-accent" style="color:#10b981; border-color:rgba(16,185,129,0.3)">Session Active</span>
                        <a href="/logout" style="font-size:0.75rem; color:#f43f5e; text-decoration:none;">Log out</a>
                    </div>
                </div>

                <div class="addon-box">
                    <label style="font-size:0.75rem; text-transform:uppercase; color:#38bdf8; font-weight:700; letter-spacing:0.04em;">Your Personal Addon URL</label>
                    <div class="url-display" id="tokenUrl">${tokenUrl}</div>
                    <button class="copy-btn" id="copyBtn" onclick="copyTokenUrl()">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                        </svg>
                        <span id="copyText">Copy Addon URL</span>
                    </button>
                    
                    <div class="instruction-card">
                        <strong style="color:#fff;">How to setup in BitChord:</strong><br>
                        1. Open the <strong>BitChord</strong> app on your device.<br>
                        2. Tap <strong>Settings</strong> &rarr; <strong>Addons / Sources</strong>.<br>
                        3. Select <strong>Add Addon</strong> and paste your copied URL.<br>
                        4. BitChord will instantly load your lossless and high-quality streaming library!
                    </div>
                </div>
            `}
        </section>

        <!-- Supported Providers -->
        <section class="card">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
                Streaming Engines & Providers
            </div>
            <div class="provider-grid">
                <div class="provider-card">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">NetEase Cloud Music</strong>
                        <span class="pill pill-accent" style="color:#10b981; border-color:rgba(16,185,129,0.3)">24-bit / 96kHz</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Comprehensive commercial catalog with authentic Hi-Res Lossless FLAC streams via ultra-fast CDNs.</p>
                </div>

                <div class="provider-card">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">KuWo Master Music</strong>
                        <span class="pill">320 kbps MP3</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Instant direct streaming (&lt;200ms latency) offering crystal-clear 320 kbps audio playback.</p>
                </div>

                <div class="provider-card">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">Internet Archive</strong>
                        <span class="pill" style="color:#10b981; border-color:rgba(16,185,129,0.3)">Studio FLAC</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Historical live soundboards and uncompressed studio masters in 16-bit / 44.1 kHz FLAC format.</p>
                </div>
            </div>
        </section>

        <footer>
            <div class="session-card">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem">
                    <strong style="font-size: 0.85rem">Edge Session Status</strong>
                    <span class="pill" style="font-size: 0.7rem; color: #10b981; border-color: rgba(16,185,129,0.3)">Cloudflare Workers Edge</span>
                </div>
                <div class="session-grid">
                    <div>
                        <div class="session-label">Your IP Address</div>
                        <div style="display:flex; align-items:center; gap:0.5rem">
                            <span class="mono" id="displayIp">${censoredIp}</span>
                            <button class="btn-toggle" id="toggleBtn" onclick="toggleIpVisibility()">Reveal</button>
                        </div>
                    </div>
                    <div>
                        <div class="session-label">Network Edge</div>
                        <div>Cloudflare Global Anycast (300+ Cities)</div>
                    </div>
                    <div>
                        <div class="session-label">Authentication</div>
                        <div>${user ? '<span style="color:#10b981">Authenticated (Discord)</span>' : '<span style="color:var(--muted)">Guest</span>'}</div>
                    </div>
                </div>
            </div>

            <div class="footer-row">
                <div style="color: var(--muted); font-size: 0.8rem">&copy; 2026 addon.palv.org &bull; BitChord Addon Protocol</div>
                <ul class="footer-links">
                    <li><a href="/admin">Admin Panel</a></li>
                    <li><a href="/privacy">Privacy</a></li>
                    <li><a href="/terms">Terms</a></li>
                    <li><a href="/dmca">DMCA</a></li>
                </ul>
            </div>
        </footer>
    </div>

    <script>
        window.CLIENT_IP = "${clientIp}";
        window.CENSORED_IP = "${censoredIp}";
        window.ACTIVE_TOKEN = "${activeToken}";
    </script>
    <script src="/js/index.min.js"></script>
</body>
</html>`;
}

// ── Admin Panel HTML (English) ─────────────────────────────────────────────
function renderAdminHtml(users: any[], bans: string[], error: string = '', loggedIn: boolean = false) {
  if (!loggedIn) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Admin Login - BitChord Addon</title>
    <style>
        body { font-family: sans-serif; background: #090d16; color: #fff; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 1rem; box-sizing: border-box; }
        .box { background: #121826; padding: 2rem; border-radius: 8px; border: 1px solid #333; width: 100%; max-width: 340px; box-shadow: 0 4px 20px rgba(0,0,0,0.5); box-sizing: border-box; }
        input { width: 100%; box-sizing: border-box; padding: 12px; margin: 12px 0; background: #000; border: 1px solid #444; color: #fff; border-radius: 6px; font-size: 0.95rem; }
        button { width: 100%; padding: 12px; background: #38bdf8; border: none; font-weight: 700; cursor: pointer; border-radius: 6px; font-size: 0.95rem; }
    </style>
</head>
<body>
    <form method="POST" class="box">
        <h3 style="margin-top:0;">Admin Control Panel</h3>
        <p style="font-size:0.85rem; color:#888;">Enter the master password to view connected users and audit logs.</p>
        ${error ? `<p style="color: #f43f5e; font-size: 13px;">${error}</p>` : ''}
        <input type="password" name="admin_pass" placeholder="Master Password..." required autofocus>
        <button type="submit">Sign In</button>
    </form>
</body>
</html>`;
  }

  const rows = users.map(u => {
    const isBanned = bans.includes(u.id);
    return `<tr>
      <td>
        <div style="display:flex; align-items:center; gap:8px;">
          <img src="${u.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png'}" style="width:30px; height:30px; border-radius:50%;" alt="avatar">
          <div>
            <div style="font-weight:600;">${u.username || 'User'}</div>
            <div style="font-size:11px; color:#888;">ID: ${u.id}</div>
          </div>
        </div>
      </td>
      <td><span class="fi fi-${(u.country || 'xx').toLowerCase()}"></span> ${u.country || 'Unknown'}</td>
      <td style="color:#38bdf8; font-family:monospace; font-size:12px;">${u.last_ip || u.ip || 'Unknown'}</td>
      <td>${u.requests || 1}</td>
      <td style="font-size:12px; color:#aaa;">${u.last_search ? `"${u.last_search}"` : '--'}</td>
      <td>${isBanned ? '<span style="color:#f43f5e; font-weight:bold;">Banned</span>' : '<span style="color:#10b981;">Active</span>'}</td>
      <td>
        <a href="/admin?action=${isBanned ? 'unban' : 'ban'}&id=${encodeURIComponent(u.id)}" style="padding:4px 8px; border-radius:4px; text-decoration:none; font-size:12px; font-weight:700; background:${isBanned ? '#10b981' : '#f43f5e'}; color:#fff;">
          ${isBanned ? 'Unban' : 'Ban'}
        </a>
      </td>
    </tr>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Admin Dashboard - BitChord Addon (addon.palv.org)</title>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/lipis/flag-icons@7.2.3/css/flag-icons.min.css">
    <style>
        body { font-family: sans-serif; background: #090d16; color: #fff; padding: 20px; margin: 0; }
        .table-wrap { overflow-x: auto; width: 100%; margin-top: 15px; border-radius:8px; border: 1px solid #1e293b; }
        table { width: 100%; border-collapse: collapse; background:#121826; min-width: 600px; }
        th, td { padding: 12px 14px; border-bottom: 1px solid #1e293b; font-size: 13px; text-align: left; }
        th { color: #888; background:#0f172a; text-transform:uppercase; font-size:11px; font-weight:700; }
        a { color: #38bdf8; }
    </style>
</head>
<body>
    <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #1e293b; padding-bottom:15px; flex-wrap:wrap; gap:1rem;">
        <div>
            <h2 style="margin:0;">Admin Dashboard &bull; addon.palv.org</h2>
            <div style="color:#888; font-size:13px; margin-top:4px;">Live KV Audit Tracking &bull; Cloudflare Global Edge</div>
        </div>
        <a href="/admin?action=logout" style="color:#f43f5e; text-decoration:none; font-weight:700; padding:6px 12px; border:1px solid #f43f5e; border-radius:4px;">Sign Out</a>
    </div>

    <div class="table-wrap">
        <table>
            <thead>
                <tr>
                    <th>Discord User</th>
                    <th>Country</th>
                    <th>Last IP</th>
                    <th>Requests</th>
                    <th>Last Query</th>
                    <th>Status</th>
                    <th>Action</th>
                </tr>
            </thead>
            <tbody>
                ${rows || '<tr><td colspan="7" style="text-align:center; padding:2rem; color:#888;">No tracked users yet.</td></tr>'}
            </tbody>
        </table>
    </div>
</body>
</html>`;
}

// ── Cloudflare Worker Main Handler ──────────────────────────────────────────
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/+|\/+$/g, '');
    const secret = env.TOKEN_SECRET || DEFAULT_SECRET;
    const adminPass = env.ADMIN_PASSWORD || ADMIN_PASSWORD;

    const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || '127.0.0.1';
    const country = request.headers.get('cf-ipcountry') || 'US';
    const parts = clientIp.split('.');
    const censoredIp = parts.length === 4 ? `${parts[0]}.${parts[1]}.•••.•••` : clientIp.slice(0, 8) + '•••';

    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Origin, Content-Type, Accept, Range, x-bitchord-token'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // Ping check
    if (url.searchParams.get('action') === 'ping') {
      return new Response('pong', {
        headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', ...corsHeaders }
      });
    }

    // ── Public Manifest: any path ending in /manifest.json or /manifest ────
    if (url.pathname.endsWith('/manifest.json') || url.pathname.endsWith('/manifest')) {
      return new Response(JSON.stringify({
        id: 'org.palv.bitchord-addon',
        name: 'BitChord Streaming Addon',
        version: '1.5.3',
        description: 'Official BitChord Streaming Addon Protocol',
        resources: ['search', 'stream'],
        bitchordAuth: true,
        checkValidLossless: 0,
        settings: [
          {
            key: 'quality',
            type: 'select',
            default: 'hires',
            options: [
              { label: 'Hi-Res Lossless (24-bit/96kHz)', value: 'hires' },
              { label: 'Lossless FLAC (16-bit/44.1kHz)', value: 'lossless' },
              { label: 'High Quality (320kbps MP3)', value: 'high' }
            ]
          }
        ]
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=3600', ...corsHeaders }
      });
    }

    if (path === 'index.json') {
      return new Response(INDEX_JSON, {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=3600', ...corsHeaders }
      });
    }

    if (path === 'css/index.min.css') {
      return new Response(CSS_INDEX, {
        headers: { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }
      });
    }

    if (path === 'js/index.min.js') {
      return new Response(JS_INDEX, {
        headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400' }
      });
    }

    if (path.startsWith('modules/')) {
      const modName = path.slice(8);
      if (MODULES[modName]) {
        return new Response(MODULES[modName], {
          headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400', ...corsHeaders }
        });
      }
      return new Response('Module not found', { status: 404 });
    }

    // ── Admin Panel (/admin) ────────────────────────────────────────────────
    if (path === 'admin') {
      const cookies = parseCookies(request.headers.get('cookie'));
      let adminLogged = cookies.palv_admin === 'true';

      if (url.searchParams.get('action') === 'logout') {
        return new Response(null, {
          status: 302,
          headers: {
            Location: '/admin',
            'Set-Cookie': 'palv_admin=; Path=/; Max-Age=0;'
          }
        });
      }

      if (request.method === 'POST') {
        try {
          const formData = await request.formData();
          const pass = formData.get('admin_pass') as string;
          if (pass === adminPass) {
            return new Response(null, {
              status: 302,
              headers: {
                Location: '/admin',
                'Set-Cookie': 'palv_admin=true; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax'
              }
            });
          } else {
            return new Response(renderAdminHtml([], [], 'Incorrect password.', false), {
              headers: { 'Content-Type': 'text/html; charset=utf-8' }
            });
          }
        } catch {}
      }

      if (!adminLogged) {
        return new Response(renderAdminHtml([], [], '', false), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      }

      // Ban/Unban actions
      const action = url.searchParams.get('action');
      const targetId = url.searchParams.get('id');
      if (env.BITCHORD_KV && targetId) {
        if (action === 'ban') {
          await env.BITCHORD_KV.put(`ban:${targetId}`, 'true');
        } else if (action === 'unban') {
          await env.BITCHORD_KV.delete(`ban:${targetId}`);
        }
        return Response.redirect('https://addon.palv.org/admin', 302);
      }

      // Fetch users from KV
      const usersList: any[] = [];
      const bansList: string[] = [];
      if (env.BITCHORD_KV) {
        try {
          const list = await env.BITCHORD_KV.list({ prefix: 'user:' });
          for (const key of list.keys) {
            const val = await env.BITCHORD_KV.get(key.name);
            if (val) {
              try { usersList.push(JSON.parse(val)); } catch {}
            }
          }
          const banList = await env.BITCHORD_KV.list({ prefix: 'ban:' });
          for (const key of banList.keys) {
            bansList.push(key.name.slice(4));
          }
        } catch {}
      }

      return new Response(renderAdminHtml(usersList, bansList, '', true), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      });
    }

    // Discord OAuth login redirect
    if (path === 'login' || url.searchParams.get('action') === 'discord_login') {
      const authUrl = `https://discord.com/oauth2/authorize?client_id=${DISCORD_CLIENT_ID}&response_type=code&redirect_uri=${encodeURIComponent(DISCORD_REDIRECT_URI)}&scope=identify`;
      return Response.redirect(authUrl, 302);
    }

    // Logout
    if (path === 'logout' || url.searchParams.get('action') === 'logout') {
      return new Response(null, {
        status: 302,
        headers: {
          Location: '/',
          'Set-Cookie': 'palv_discord=; Path=/; Max-Age=0;',
          'Set-Cookie-2': 'palv_token=; Path=/; Max-Age=0;'
        }
      });
    }

    // Discord OAuth callback
    const isCallback = path === 'callback' || path === 'discord/callback' || url.searchParams.get('action') === 'discord_callback';
    if (isCallback) {
      const code = url.searchParams.get('code');
      const usedRedirectUri = path === 'callback' 
        ? 'https://addon.palv.org/callback' 
        : (path === 'discord/callback' ? 'https://addon.palv.org/discord/callback' : DISCORD_REDIRECT_URI);
      if (code) {
        try {
          const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'User-Agent': 'BitChordAddonWorker/1.0'
            },
            body: new URLSearchParams({
              client_id: DISCORD_CLIENT_ID,
              client_secret: DISCORD_CLIENT_SECRET,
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
              const userObj = {
                id: userData.id,
                username: userData.username,
                avatar: userData.avatar ? `https://cdn.discordapp.com/avatars/${userData.id}/${userData.avatar}.png` : 'https://cdn.discordapp.com/embed/avatars/0.png'
              };

              const userToken = await generateDiscordToken(userData.id, secret);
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

              const cookieVal = encodeURIComponent(JSON.stringify(userObj));
              return new Response(null, {
                status: 302,
                headers: {
                  Location: '/',
                  'Set-Cookie': `palv_discord=${cookieVal}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`,
                  'Set-Cookie-2': `palv_token=${userToken}; Path=/; Max-Age=86400; Secure; SameSite=Lax`
                }
              });
            }
          }
        } catch {}
      }
      return Response.redirect('/', 302);
    }

    // ── Tokenized / Public BitChord API Routes ─────────────────────────────
    const pathParts = path.split('/');
    const tokenCandidate = pathParts[0] || '';
    let validDiscordId: string | null = null;

    if (tokenCandidate.length >= 50 && /^[a-f0-9]+$/i.test(tokenCandidate)) {
      validDiscordId = await verifyDiscordToken(tokenCandidate, secret, env);
    }

    const isSearchRoute = path === 'search' || pathParts[1] === 'search';
    const isStreamRoute = path.startsWith('stream/') || pathParts[1] === 'stream';

    if (isSearchRoute || isStreamRoute) {
      // 1. BitChord Hardware Attestation Verification (bitchord-addon-auth)
      const authMode = env.BITCHORD_AUTH_MODE || 'enforce';
      if (authMode === 'enforce') {
        const denied = await bitchordAuth.guard(request);
        if (denied) return denied;
      } else {
        const result = await bitchordAuth.verifyRequest(request);
        if (!result.ok) {
          console.log('bitchord-auth would refuse:', result.error);
        }
      }

      // 2. Handle Search Route
      if (isSearchRoute) {
        const q = url.searchParams.get('q') || '';
        if (validDiscordId) trackUserActivity(env, validDiscordId, clientIp, country, 'search', q);
        const tracks = await executeSearch(q);
        return new Response(JSON.stringify({ tracks }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }

      // 3. Handle Stream Route
      if (isStreamRoute) {
        const trackId = pathParts[1] === 'stream' ? (pathParts[2] || '') : (pathParts[1] || '');
        if (validDiscordId) trackUserActivity(env, validDiscordId, clientIp, country, 'stream', trackId);
        const resolved = await resolveStream(trackId);
        if (resolved) {
          return new Response(JSON.stringify(resolved, null, 2), {
            headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
          });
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
    if (cookies.palv_discord) {
      try { discordUser = JSON.parse(cookies.palv_discord); } catch {}
    }

    let activeToken = cookies.palv_token || '';
    if (activeToken) {
      const valid = await verifyDiscordToken(activeToken, secret, env);
      if (!valid) activeToken = '';
    } else if (discordUser) {
      activeToken = await generateDiscordToken(discordUser.id, secret);
    }

    const html = renderDashboardHtml(activeToken, discordUser, clientIp, censoredIp);
    const headers: Record<string, string> = { 'Content-Type': 'text/html; charset=utf-8' };
    if (activeToken && !cookies.palv_token) {
      headers['Set-Cookie'] = `palv_token=${activeToken}; Path=/; Max-Age=86400; Secure; SameSite=Lax`;
    }

    return new Response(html, { headers });
  }
};
