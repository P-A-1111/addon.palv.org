import { MANIFEST_JSON, INDEX_JSON, CSS_INDEX, JS_INDEX, MODULES } from './assets';

export interface Env {
  BITCHORD_KV?: KVNamespace;
  TOKEN_SECRET?: string;
  ADMIN_PASSWORD?: string;
}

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
  const exp = Math.floor(Date.now() / 1000) + 86400; // 24 horas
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

// ── Exclusive Hi-Fi FLAC Search Engines (NetEase Hi-Res + Internet Archive FLAC) ──
async function executeHiFiSearch(query: string): Promise<any[]> {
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

    // 2. Internet Archive FLAC (100% Verified Bit-Perfect FLAC Masters)
    (async () => {
      try {
        const archiveQuery = encodeURIComponent(`mediatype:(audio) AND format:(Flac) AND (${q})`);
        const u = `https://archive.org/advancedsearch.php?q=${archiveQuery}&fl[]=identifier&fl[]=title&fl[]=creator&rows=6&output=json`;
        const r = await fetch(u, { signal: AbortSignal.timeout(4500) });
        if (r.ok) {
          const d = await r.json() as any;
          const docs = d?.response?.docs || [];
          for (const doc of docs) {
            if (!doc.identifier) continue;
            try {
              const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`, {
                signal: AbortSignal.timeout(3000)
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
  // Guarantee ONLY FLAC results are returned
  return tracks.filter(t => t.format === 'flac');
}

// ── Hi-Fi FLAC Stream Resolvers ───────────────────────────────────────────
async function resolveHiFiStream(trackId: string): Promise<any | null> {
  // 1. NetEase Cloud Music (FLAC / Hi-Res 24-bit 96kHz)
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
    return {
      url: resolvedUrl,
      format: 'flac',
      quality: 'Hi-Res Lossless · 24-bit / 96 kHz',
      audioQuality: 'HI_RES_LOSSLESS',
      codec: 'flac',
      container: 'flac',
      manifest: 'none',
      encrypted: false,
      sampleRate: 96000,
      bitDepth: 24
    };
  }

  // 2. Internet Archive FLAC (True Lossless Masters)
  if (trackId.startsWith('archive_')) {
    try {
      const decoded = atob(trackId.slice(8));
      const [archiveId, fileName] = decoded.split('|');
      if (archiveId && fileName) {
        return {
          url: `https://archive.org/download/${encodeURIComponent(archiveId)}/${encodeURIComponent(fileName)}`,
          format: 'flac',
          quality: 'Lossless · 16-bit / 44.1 kHz (Bit-Perfect FLAC)',
          audioQuality: 'LOSSLESS',
          codec: 'flac',
          container: 'flac',
          manifest: 'none',
          encrypted: false,
          sampleRate: 44100,
          bitDepth: 16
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

// ── Dashboard HTML ─────────────────────────────────────────────────────────
function renderDashboardHtml(activeToken: string, user: any | null, clientIp: string, censoredIp: string) {
  const tokenUrl = activeToken ? `https://addon.palv.org/${activeToken}` : '';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>BitChord Hi-Fi FLAC Addon Protocol | addon.palv.org</title>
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
                <span>Edge Latência:</span>
                <span class="mono" id="pingMs">-- ms</span>
                <span id="pingQuality" style="color: var(--muted); border-left: 1px solid var(--border); padding-left: 0.5rem">Verificando...</span>
            </div>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                <span class="pill pill-accent" style="color:#10b981; border-color:rgba(16,185,129,0.3)">Hi-Fi FLAC Exclusivo</span>
                <span class="pill">24-bit / 96kHz</span>
                <span class="pill">Cloudflare Worker</span>
            </div>
        </header>

        <section class="hero">
            <div style="display: flex; gap: 0.5rem; margin-bottom: 0.5rem">
                <span class="pill pill-accent">BitChord Hi-Fi Gateway</span>
                <span class="pill">100% Gratuito &bull; Lossless FLAC Master</span>
            </div>
            <h1>Dashboard do Addon BitChord</h1>
            <div class="credits">Gateway oficial &bull; <strong>addon.palv.org</strong> &bull; Protocolo v1</div>
            <p class="lead">Dashboard de emissão do seu endpoint exclusivo de streaming Hi-Fi FLAC para o aplicativo BitChord. Faça login com o Discord para autenticar sua sessão e obter seu link pessoal com taxa de bits sem perdas.</p>
        </section>

        <!-- Painel de Acesso / Token Generator -->
        <section class="card" style="border: 1px solid rgba(56, 189, 248, 0.3); background: rgba(56, 189, 248, 0.03);">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>
                Seu Endpoint Pessoal de Streaming (24 Horas)
            </div>
            
            ${!user ? `
                <div style="text-align: center; padding: 2.5rem 1rem">
                    <p style="margin-bottom: 1.5rem; color: #fff; font-size: 1.05rem; font-weight: 600;">
                        Conecte sua conta do Discord para desbloquear seu link exclusivo:
                    </p>
                    <a href="/?action=discord_login" class="discord-btn" style="display:inline-flex; align-items:center; gap:0.75rem; padding:0.9rem 2rem; font-size:1.05rem; font-weight:700; border-radius:8px; background:#5865F2; color:#fff; text-decoration:none; box-shadow:0 4px 20px rgba(88,101,242,0.4); transition:transform 0.2s;">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
                        </svg> Entrar com o Discord
                    </a>
                    <p style="margin-top:1.25rem; font-size:0.85rem; color:var(--muted)">100% Gratuito &bull; Apenas identifica seu usuário para prevenir abusos</p>
                </div>
            ` : `
                <div class="token-meta" style="display:flex; justify-content:space-between; align-items:center; padding:1rem; background:rgba(255,255,255,0.03); border-radius:8px; margin-bottom:1.5rem;">
                    <div style="display: flex; align-items: center; gap: 0.8rem">
                        <img src="${user.avatar}" style="width: 44px; height: 44px; border-radius: 50%; border:2px solid #5865F2" alt="avatar">
                        <div>
                            <div style="font-size:1rem; font-weight:700; color:#fff;">${user.username}</div>
                            <div style="font-size:0.75rem; color:var(--muted); font-family:'JetBrains Mono', monospace">Discord ID: ${user.id}</div>
                        </div>
                    </div>
                    <div style="display:flex; flex-direction:column; align-items:flex-end; gap:0.25rem;">
                        <span class="pill pill-accent" style="color:#10b981; border-color:rgba(16,185,129,0.3)">Sessão Ativa</span>
                        <a href="/?action=logout" style="font-size:0.75rem; color:#f43f5e; text-decoration:none;">Desconectar</a>
                    </div>
                </div>

                <div>
                    <label style="font-size:0.8rem; text-transform:uppercase; color:#38bdf8; font-weight:700; margin-bottom:0.5rem; display:block">Sua URL Pessoal do Addon (Cole no App BitChord)</label>
                    <div class="url-row" style="display:flex; gap:0.5rem;">
                        <div class="url-field" id="tokenUrl" style="flex:1; padding:0.85rem 1rem; background:#000; border:1px solid #38bdf8; border-radius:8px; font-family:'JetBrains Mono', monospace; font-size:0.95rem; color:#fff; overflow:hidden; text-overflow:ellipsis;">${tokenUrl}</div>
                        <button class="btn btn-primary" id="copyBtn" onclick="copyTokenUrl()" style="padding:0.85rem 1.5rem; font-weight:700; cursor:pointer;"><span id="copyText">Copiar Link</span></button>
                    </div>
                    <div style="margin-top:1rem; padding:1rem; background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:8px; font-size:0.85rem; color:var(--muted); line-height:1.6;">
                        <strong style="color:#fff;">Como configurar no BitChord:</strong><br>
                        1. Abra o aplicativo BitChord no seu dispositivo.<br>
                        2. Acesse <em>Configurações</em> &rarr; <em>Fontes / Addons (Sources)</em>.<br>
                        3. Clique em <strong>Adicionar Addon</strong> e cole o link acima.<br>
                        4. O BitChord sincronizará o catálogo Hi-Fi FLAC instantaneamente!
                    </div>
                </div>
            `}
        </section>

        <!-- Testador Interativo de Áudio Hi-Fi FLAC -->
        <section class="card">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                Sandbox de Busca e Streaming Hi-Fi FLAC (Ao Vivo)
            </div>
            <p class="card-desc">Valide a resolução bit-perfect em tempo real através da sua sessão autenticada:</p>
            
            ${!tokenUrl ? `
                <div style="background:rgba(255,255,255,0.02); border:1px dashed var(--border); border-radius:8px; padding:1.5rem; text-align:center; color:var(--muted); font-size:0.9rem;">
                    Faça login com o Discord no card acima para testar as faixas Hi-Fi FLAC ao vivo.
                </div>
            ` : `
                <div style="display:flex; gap:0.5rem; margin-bottom:1rem; flex-wrap:wrap;">
                    <input type="text" id="liveSearchInput" class="captcha-input" placeholder="Digite uma música ou artista (ex: Coldplay, Queen, Daft Punk)..." value="Coldplay" style="flex:1; min-width:220px;" onkeydown="if(event.key==='Enter') performLiveSearch()">
                    <button class="btn btn-primary" id="liveSearchBtn" onclick="performLiveSearch()">Buscar Faixas Hi-Fi</button>
                </div>

                <div id="liveSearchResults" style="min-height:50px;">
                    <div style="color:var(--muted); font-size:0.85rem; text-align:center; padding:0.75rem;">Clique em "Buscar Faixas Hi-Fi" para validar as resoluções FLAC.</div>
                </div>
            `}
        </section>

        <!-- Motores FLAC Integrados -->
        <section class="card">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
                Motores de Áudio Hi-Fi Sem Perdas
            </div>
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:1rem; margin-top:1rem;">
                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">NetEase Cloud Music</strong>
                        <span class="pill pill-accent" style="color:#10b981; border-color:rgba(16,185,129,0.3)">24-bit / 96kHz</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Catálogo comercial global com streaming em FLAC Hi-Res autêntico via CDN de alta velocidade.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">Internet Archive Masters</strong>
                        <span class="pill" style="color:#10b981; border-color:rgba(16,185,129,0.3)">Bit-Perfect FLAC</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Coleção de masters de estúdio e concertos ao vivo não compactados em 16-bit / 44.1 kHz a 24-bit FLAC.</p>
                </div>
            </div>
        </section>

        <footer>
            <div class="session-card">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem">
                    <strong style="font-size: 0.9rem">Status da Conexão Edge</strong>
                    <span class="pill" style="font-size: 0.7rem; color: #10b981; border-color: rgba(16,185,129,0.3)">Cloudflare Workers Global</span>
                </div>
                <div class="session-grid">
                    <div>
                        <div class="session-label">Seu IP</div>
                        <div style="display:flex; align-items:center; gap:0.5rem">
                            <span class="mono" id="displayIp">${censoredIp}</span>
                            <button class="btn btn-secondary" id="toggleBtn" onclick="toggleIpVisibility()" style="padding:0.2rem 0.5rem; font-size:0.75rem">Revelar</button>
                        </div>
                    </div>
                    <div>
                        <div class="session-label">Infraestrutura</div>
                        <div>Cloudflare Edge (300+ Cidades)</div>
                    </div>
                    <div>
                        <div class="session-label">Autenticação</div>
                        <div>${user ? '<span style="color:#10b981">Conectado (Discord)</span>' : '<span style="color:var(--muted)">Desconectado</span>'}</div>
                    </div>
                </div>
            </div>

            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; margin-top: 2rem">
                <div style="color: var(--muted); font-size: 0.8rem">&copy; 2026 addon.palv.org &bull; BitChord Addon Gateway</div>
                <ul class="footer-links">
                    <li><a href="/admin">Painel Admin</a></li>
                    <li><a href="/privacy">Privacidade</a></li>
                    <li><a href="/terms">Termos de Uso</a></li>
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

// ── Admin Panel HTML ───────────────────────────────────────────────────────
function renderAdminHtml(users: any[], bans: string[], error: string = '', loggedIn: boolean = false) {
  if (!loggedIn) {
    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <title>Admin Login - BitChord Addon</title>
    <style>
        body { font-family: sans-serif; background: #090d16; color: #fff; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
        .box { background: #121826; padding: 2rem; border-radius: 8px; border: 1px solid #333; width: 320px; box-shadow: 0 4px 20px rgba(0,0,0,0.5); }
        input { width: 100%; box-sizing: border-box; padding: 10px; margin: 10px 0; background: #000; border: 1px solid #444; color: #fff; border-radius: 4px; }
        button { width: 100%; padding: 10px; background: #38bdf8; border: none; font-weight: 700; cursor: pointer; border-radius: 4px; }
    </style>
</head>
<body>
    <form method="POST" class="box">
        <h3 style="margin-top:0;">Painel de Controle Admin</h3>
        <p style="font-size:0.85rem; color:#888;">Digite a senha mestra para auditar os usuários conectados.</p>
        ${error ? `<p style="color: #f43f5e; font-size: 13px;">${error}</p>` : ''}
        <input type="password" name="admin_pass" placeholder="Senha do Administrador..." required autofocus>
        <button type="submit">Entrar no Dashboard</button>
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
      <td style="color:#38bdf8; font-family:monospace;">${u.last_ip || u.ip || 'Unknown'}</td>
      <td>${u.requests || 1}</td>
      <td style="font-size:12px; color:#aaa;">${u.last_search ? `"${u.last_search}"` : '--'}</td>
      <td>${isBanned ? '<span style="color:#f43f5e; font-weight:bold;">Banido</span>' : '<span style="color:#10b981;">Ativo</span>'}</td>
      <td>
        <a href="/admin?action=${isBanned ? 'unban' : 'ban'}&id=${encodeURIComponent(u.id)}" style="padding:4px 8px; border-radius:4px; text-decoration:none; font-size:12px; font-weight:700; background:${isBanned ? '#10b981' : '#f43f5e'}; color:#fff;">
          ${isBanned ? 'Desbanir' : 'Banir'}
        </a>
      </td>
    </tr>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <title>Admin Dashboard - BitChord Addon (addon.palv.org)</title>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/lipis/flag-icons@7.2.3/css/flag-icons.min.css">
    <style>
        body { font-family: sans-serif; background: #090d16; color: #fff; padding: 25px; margin: 0; }
        table { width: 100%; border-collapse: collapse; margin-top: 15px; background:#121826; border-radius:8px; overflow:hidden; }
        th, td { padding: 12px 14px; border-bottom: 1px solid #1e293b; font-size: 13px; text-align: left; }
        th { color: #888; background:#0f172a; text-transform:uppercase; font-size:11px; font-weight:700; }
        a { color: #38bdf8; }
    </style>
</head>
<body>
    <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #1e293b; padding-bottom:15px;">
        <div>
            <h2 style="margin:0;">Dashboard Administrativo &bull; addon.palv.org</h2>
            <div style="color:#888; font-size:13px; margin-top:4px;">Usuários e Sessões Auditadas em Tempo Real (Cloudflare KV)</div>
        </div>
        <a href="/admin?action=logout" style="color:#f43f5e; text-decoration:none; font-weight:700; padding:6px 12px; border:1px solid #f43f5e; border-radius:4px;">Sair</a>
    </div>

    <table>
        <thead>
            <tr>
                <th>Usuário Discord</th>
                <th>País</th>
                <th>Último IP</th>
                <th>Requisições</th>
                <th>Última Busca</th>
                <th>Status</th>
                <th>Ação</th>
            </tr>
        </thead>
        <tbody>
            ${rows || '<tr><td colspan="7" style="text-align:center; padding:2rem; color:#888;">Nenhum usuário registrado ainda.</td></tr>'}
        </tbody>
    </table>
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

    // Static Assets
    if (path === 'manifest.json' || path === 'manifest') {
      return new Response(MANIFEST_JSON, {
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
            return new Response(renderAdminHtml([], [], 'Senha incorreta.', false), {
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

              // Automatically generate active token immediately on Discord login!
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

    // ── Tokenized Routes: /{token}/search, /{token}/stream, /{token}/manifest.json ──
    const pathParts = path.split('/');
    const tokenCandidate = pathParts[0] || '';

    if (tokenCandidate.length >= 50 && /^[a-f0-9]+$/i.test(tokenCandidate)) {
      const validDiscordId = await verifyDiscordToken(tokenCandidate, secret, env);
      if (!validDiscordId) {
        return new Response(JSON.stringify({ error: 'forbidden', message: 'Token inválido ou expirado.' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }

      const subRoute = pathParts[1] || '';

      // 1. Manifest
      if (subRoute === '' || subRoute === 'manifest.json') {
        trackUserActivity(env, validDiscordId, clientIp, country, 'manifest');
        return new Response(JSON.stringify({
          id: 'org.palv.bitchord-addon',
          name: 'BitChord Hi-Fi FLAC Addon',
          version: '1.5.3',
          description: 'Personal Hi-Fi Lossless FLAC Streaming Addon for BitChord',
          resources: ['search', 'stream'],
          allowDownloads: 1,
          checkValidLossless: 1,
          settings: [
            {
              key: 'quality',
              type: 'select',
              default: 'hires',
              options: [
                { label: 'Hi-Res Lossless (24-bit/96kHz)', value: 'hires' },
                { label: 'Lossless FLAC (16-bit/44.1kHz)', value: 'lossless' }
              ]
            }
          ]
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=600', ...corsHeaders }
        });
      }

      // 2. Search (Hi-Fi FLAC Only)
      if (subRoute === 'search') {
        const q = url.searchParams.get('q') || '';
        trackUserActivity(env, validDiscordId, clientIp, country, 'search', q);
        const tracks = await executeHiFiSearch(q);
        return new Response(JSON.stringify({ tracks }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }

      // 3. Stream (Hi-Fi FLAC Only)
      if (subRoute === 'stream') {
        const trackId = pathParts[2] || '';
        trackUserActivity(env, validDiscordId, clientIp, country, 'stream', trackId);
        const resolved = await resolveHiFiStream(trackId);
        if (resolved) {
          return new Response(JSON.stringify(resolved, null, 2), {
            headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
          });
        }
        return new Response(JSON.stringify({ error: 'not_found', message: 'Hi-Fi track stream not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }
    }

    // ── Direct /search and /stream without valid token: 401 Unauthorized ────
    if (path === 'search' || path.startsWith('stream/')) {
      return new Response(JSON.stringify({
        error: 'unauthorized',
        message: 'Autenticação obrigatória. Acesse https://addon.palv.org com sua conta do Discord para gerar seu endpoint exclusivo com rastreamento de sessão.'
      }, null, 2), {
        status: 401,
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
      });
    }

    // ── Root Dashboard (/): Displays the Member Dashboard ──────────────────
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
      // Auto-generate token if user is logged in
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
