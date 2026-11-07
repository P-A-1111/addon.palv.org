import { MANIFEST_JSON, INDEX_JSON, CSS_INDEX, JS_INDEX, MODULES } from './assets';

export interface Env {
  BITCHORD_KV?: KVNamespace;
  TOKEN_SECRET?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
}

const DEFAULT_SECRET = '';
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
  const exp = Math.floor(Date.now() / 1000) + 86400; // 24h
  const payload = `${discordId}|${exp}`;
  const sign = await getHmacSignature(payload, secret);
  return hexEncode(payload) + sign;
}

async function verifyDiscordToken(token: string, secret: string, env?: Env): Promise<string | null> {
  if (token.length < 50) return null;
  const hexPayload = token.slice(0, token.length - 32);
  const sign = token.slice(-32);
  const payload = hexDecode(hexPayload);
  if (!payload || !payload.includes('|')) return null;

  const [discordId, expStr] = payload.split('|');
  const exp = parseInt(expStr, 10);
  if (isNaN(exp) || Math.floor(Date.now() / 1000) > exp) return null;

  const expectedSign = await getHmacSignature(payload, secret);
  if (expectedSign !== sign) return null;

  // Check ban list in KV if available
  if (env?.BITCHORD_KV) {
    try {
      const ban = await env.BITCHORD_KV.get(`ban:${discordId}`);
      if (ban) return null;
    } catch {
      // Ignore KV errors
    }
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

// ── Audio Search Engines (NetEase, KuWo, QQ Music, KuGou, Audius, Archive) ─
async function executeSearch(query: string): Promise<any[]> {
  const q = query.trim();
  if (!q) return [];
  const tracks: any[] = [];

  const fetches = [
    // 1. KuWo Music (Fast Direct 320 kbps)
    (async () => {
      try {
        const u = `http://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(q)}&pn=0&rn=8&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json`;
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
              audioQuality: 'HIGH'
            });
          }
        }
      } catch {}
    })(),

    // 2. NetEase Cloud Music (Hi-Res Lossless FLAC)
    (async () => {
      try {
        const u = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1&limit=8`;
        const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://music.163.com/' }, signal: AbortSignal.timeout(3500) });
        if (r.ok) {
          const d = await r.json() as any;
          for (const s of (d?.result?.songs || [])) {
            const artists = (s.ar || []).map((a: any) => a.name).filter(Boolean).join(', ');
            tracks.push({
              id: `netease_${s.id}`,
              title: s.name || 'Untitled Track',
              artist: artists || 'NetEase Artist',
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

    // 3. QQ Music / Tencent (High Bitrate 320 kbps)
    (async () => {
      try {
        const u = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(q)}&format=json&n=8`;
        const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://y.qq.com/' }, signal: AbortSignal.timeout(3500) });
        if (r.ok) {
          const d = await r.json() as any;
          for (const s of (d?.data?.song?.list || [])) {
            const mid = s.songmid;
            if (!mid) continue;
            const singers = (s.singer || []).map((sg: any) => sg.name).filter(Boolean).join(', ');
            const cover = s.albummid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${s.albummid}.jpg` : '';
            tracks.push({
              id: `qq_${mid}`,
              title: s.songname || 'Untitled Track',
              artist: singers || 'QQ Music Artist',
              album: s.albumname || '',
              duration: parseInt(s.interval || '0', 10),
              artworkURL: cover,
              format: 'mp3',
              audioQuality: 'HIGH'
            });
          }
        }
      } catch {}
    })(),

    // 4. KuGou Music (High Bitrate 320 kbps)
    (async () => {
      try {
        const u = `http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(q)}&page=1&pagesize=8&showtype=1`;
        const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(3500) });
        if (r.ok) {
          const d = await r.json() as any;
          for (const kg of (d?.data?.info || [])) {
            if (!kg.hash) continue;
            tracks.push({
              id: `kugou_${kg.hash}`,
              title: kg.songname || 'Untitled Track',
              artist: kg.singername || 'KuGou Artist',
              album: kg.album_name || '',
              duration: parseInt(kg.duration || '0', 10),
              artworkURL: '',
              format: 'mp3',
              audioQuality: 'HIGH'
            });
          }
        }
      } catch {}
    })(),

    // 5. Audius Protocol (Decentralized 320 kbps)
    (async () => {
      try {
        const u = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&limit=8`;
        const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(3500) });
        if (r.ok) {
          const d = await r.json() as any;
          for (const item of (d?.data || [])) {
            if (item.is_streamable === false) continue;
            tracks.push({
              id: `audius_${item.id}`,
              title: item.title || 'Untitled Track',
              artist: item.user?.name || item.user?.handle || 'Audius Artist',
              album: item.genre || 'Audius Release',
              duration: parseInt(item.duration || '0', 10),
              artworkURL: item.artwork?.['1000x1000'] || item.artwork?.['480x480'] || '',
              format: 'mp3',
              audioQuality: 'HIGH'
            });
          }
        }
      } catch {}
    })()
  ];

  await Promise.allSettled(fetches);
  return tracks;
}

// ── Audio Stream Resolvers ─────────────────────────────────────────────────
async function resolveStream(trackId: string): Promise<any | null> {
  // 1. KuWo Music (Direct 320 kbps MP3 Stream)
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
            quality: 'High · 320 kbps (KuWo Master)',
            codec: 'mp3',
            container: 'mp3',
            manifest: 'none',
            encrypted: false,
            sampleRate: 48000,
            bitDepth: 16
          };
        }
      }
    } catch {}
  }

  // 2. NetEase Cloud Music (Hi-Res Lossless FLAC via Mirrors)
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

  // 3. QQ Music (Tencent via Meting CDN)
  if (trackId.startsWith('qq_')) {
    const mid = trackId.slice(3);
    return {
      url: `https://api.qijieya.cn/meting/?server=tencent&type=url&id=${encodeURIComponent(mid)}`,
      format: 'mp3',
      quality: 'High · 320 kbps (QQ Music)',
      codec: 'mp3',
      container: 'mp3',
      manifest: 'none',
      encrypted: false,
      sampleRate: 48000,
      bitDepth: 16
    };
  }

  // 4. KuGou Music
  if (trackId.startsWith('kugou_')) {
    const hash = trackId.slice(6);
    return {
      url: `https://api.qijieya.cn/meting/?server=kugou&type=url&id=${encodeURIComponent(hash)}`,
      format: 'mp3',
      quality: 'High · 320 kbps (KuGou)',
      codec: 'mp3',
      container: 'mp3',
      manifest: 'none',
      encrypted: false,
      sampleRate: 48000,
      bitDepth: 16
    };
  }

  // 5. Audius Protocol
  if (trackId.startsWith('audius_')) {
    const rawId = trackId.slice(7);
    return {
      url: `https://api.audius.co/v1/tracks/${encodeURIComponent(rawId)}/stream`,
      format: 'mp3',
      quality: 'High · 320 kbps (Audius Decentralized)',
      codec: 'mp3',
      container: 'mp3',
      manifest: 'none',
      encrypted: false,
      sampleRate: 44100,
      bitDepth: 16
    };
  }

  // 6. Internet Archive FLAC
  if (trackId.startsWith('archive_')) {
    try {
      const decoded = atob(trackId.slice(8));
      const [archiveId, fileName] = decoded.split('|');
      if (archiveId && fileName) {
        return {
          url: `https://archive.org/download/${encodeURIComponent(archiveId)}/${encodeURIComponent(fileName)}`,
          format: 'flac',
          quality: 'Lossless · 16-bit / 44.1 kHz (Live Master)',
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

// ── HTML Landing Page Renderer ─────────────────────────────────────────────
function renderLandingHtml(activeToken: string, user: any | null, clientIp: string, censoredIp: string, captchaPrompt: string, captchaError: string) {
  const tokenUrl = activeToken ? `https://addon.palv.org/${activeToken}` : '';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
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
                <span>Latência:</span>
                <span class="mono" id="pingMs">-- ms</span>
                <span id="pingQuality" style="color: var(--muted); border-left: 1px solid var(--border); padding-left: 0.5rem">Verificando...</span>
            </div>
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                <span class="pill pill-accent">Autenticação Obrigatória</span>
                <span class="pill" style="color:#10b981; border-color:rgba(16,185,129,0.3)">Hi-Res 24-bit / 96kHz</span>
                <span class="pill">Sessão Auditada 24h</span>
            </div>
        </header>

        <section class="hero">
            <div style="display: flex; gap: 0.5rem; margin-bottom: 0.5rem">
                <span class="pill pill-accent">BitChord Addon Gateway</span>
                <span class="pill">NetEase &bull; KuWo &bull; QQ Music &bull; KuGou &bull; Audius</span>
            </div>
            <h1>BitChord Streaming Addon</h1>
            <div class="credits">Protocolo v1 &bull; Gateway oficial &bull; <strong>addon.palv.org</strong></div>
            <p class="lead">Gateway de alta fidelidade para o aplicativo BitChord rodando na borda global do Cloudflare Workers. Para garantir estabilidade, prevenir abusos e monitorar a atividade das sessões, a autenticação via Discord é <strong>obrigatória</strong> para a emissão do endpoint de streaming.</p>
        </section>

        <!-- Emissão de Endpoint Tokenizado (Obrigatório) -->
        <section class="card">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
                Endpoint Pessoal de Acesso ao BitChord (24 Horas)
            </div>
            <p class="card-desc">Conecte sua conta do Discord para autenticar sua sessão e emitir sua URL exclusiva do addon. Cada requisição ao player é vinculada com segurança ao seu usuário.</p>
            
            <div class="token-box">
                ${!user ? `
                    <div style="text-align: center; padding: 2rem 1rem">
                        <p style="margin-bottom: 1.25rem; color: var(--muted); font-size:0.95rem;">Faça login com o Discord para desbloquear seu endpoint pessoal do BitChord:</p>
                        <a href="/?action=discord_login" class="discord-btn">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z\"/>
                            </svg> Entrar com o Discord
                        </a>
                    </div>
                ` : `
                    <div class="token-meta">
                        <div style="display: flex; align-items: center; gap: 0.6rem">
                            <img src="${user.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png'}" style="width: 32px; height: 32px; border-radius: 50%" alt="avatar">
                            <div>
                                <span style="font-size:0.85rem;">Conectado como <strong>${user.username || 'Discord User'}</strong></span>
                                <div style="font-size:0.7rem; color:var(--muted); font-family:'JetBrains Mono', monospace">ID: ${user.id}</div>
                            </div>
                        </div>
                        <span class="pill pill-accent" style="color:var(--amber); border-color:rgba(245,158,11,0.3)">Sessão 24h</span>
                    </div>

                    ${!tokenUrl ? `
                        <form method="POST" class="captcha-card">
                            <label style="font-size: 0.85rem; color: var(--muted)">Desafio Humano Anti-Abuso: <strong>${captchaPrompt}</strong></label>
                            <div class="captcha-input-row">
                                <input type="number" name="captcha_input" class="captcha-input" placeholder="Resultado numérico..." required autofocus>
                                <button type="submit" name="submit_captcha" class="btn btn-primary">Gerar URL do Addon</button>
                            </div>
                            ${captchaError ? `<span style="color: #f43f5e; font-size: 0.8rem">${captchaError}</span>` : ''}
                        </form>
                    ` : `
                        <div style="margin-top:0.5rem;">
                            <label style="font-size:0.75rem; text-transform:uppercase; color:var(--muted); font-weight:600; margin-bottom:0.35rem; display:block">Sua URL Pessoal do Addon (Cole no BitChord)</label>
                            <div class="url-row">
                                <div class="url-field" id="tokenUrl">${tokenUrl}</div>
                                <button class="btn btn-primary" id="copyBtn" onclick="copyTokenUrl()"><span id="copyText">Copiar Addon</span></button>
                            </div>
                            <div style="margin-top:0.75rem; font-size:0.8rem; color:var(--muted); line-height:1.5;">
                                <strong>Como usar no BitChord:</strong> Abra o aplicativo &rarr; <em>Configurações</em> &rarr; <em>Fontes / Addons (Sources)</em> &rarr; <em>Adicionar Addon</em> &rarr; Cole a URL copiada acima.
                            </div>
                        </div>
                    `}
                `}
            </div>
        </section>

        <!-- Testador Interativo ao Vivo -->
        <section class="card">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                Testador de Busca e Streams em Tempo Real
            </div>
            <p class="card-desc">Valide a resolução dos motores em tempo real através da sua sessão autenticada:</p>
            
            ${!tokenUrl ? `
                <div style="background:rgba(255,255,255,0.02); border:1px dashed var(--border); border-radius:8px; padding:1.25rem; text-align:center; color:var(--muted); font-size:0.85rem;">
                    Por favor, faça login com o Discord e gere seu token no card acima para utilizar o testador de áudio.
                </div>
            ` : `
                <div style="display:flex; gap:0.5rem; margin-bottom:1rem; flex-wrap:wrap;">
                    <input type="text" id="liveSearchInput" class="captcha-input" placeholder="Digite uma música ou artista (ex: Daft Punk, Queen, Coldplay)..." value="Daft Punk" style="flex:1; min-width:220px;" onkeydown="if(event.key==='Enter') performLiveSearch()">
                    <button class="btn btn-primary" id="liveSearchBtn" onclick="performLiveSearch()">Buscar Faixas</button>
                </div>

                <div id="liveSearchResults" style="min-height:50px;">
                    <div style="color:var(--muted); font-size:0.85rem; text-align:center; padding:0.75rem;">Clique em "Buscar Faixas" para inspecionar os resultados e testar o handshake de áudio.</div>
                </div>
            `}
        </section>

        <!-- Provedores & Módulos Disponíveis -->
        <section class="card">
            <div class="card-title">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
                Motores & Provedores Integrados (Sem Credenciais do Usuário)
            </div>
            <p class="card-desc">Todos os provedores operam integrados ao gateway com resolução de alta fidelidade:</p>
            
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:1rem;">
                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">NetEase Cloud Music</strong>
                        <span class="pill pill-accent">24-bit / 96kHz</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Catálogo comercial completo com streaming em FLAC Hi-Res autêntico via CDN de alta velocidade.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">KuWo Master Music</strong>
                        <span class="pill" style="color:#10b981; border-color:rgba(16,185,129,0.3)">320 kbps MP3</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Resolução direta ultra-rápida (&lt;200ms) sem necessidade de proxy intermediário ou dependência do Monochrome.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">QQ Music (Tencent)</strong>
                        <span class="pill">320 kbps MP3</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Milhões de faixas comerciais globais com entrega rápida de metadados e áudio estéreo.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">KuGou Music</strong>
                        <span class="pill">320 kbps MP3</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Catálogo complementar de alta densidade para lançamentos e faixas populares internacionais.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">Audius Protocol</strong>
                        <span class="pill">320 kbps MP3</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Rede descentralizada de áudio com streaming de alta taxa de bits livre de autenticação e censura.</p>
                </div>

                <div style="background:rgba(255,255,255,0.02); border:1px solid var(--border); border-radius:10px; padding:1rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
                        <strong style="color:#fff; font-size:0.95rem;">Internet Archive</strong>
                        <span class="pill">CD Audio FLAC</span>
                    </div>
                    <p style="font-size:0.8rem; color:var(--muted); line-height:1.4;">Coleção histórica de concertos ao vivo e áudio master público em 16-bit / 44.1 kHz FLAC não compactado.</p>
                </div>
            </div>
        </section>

        <footer>
            <div class="session-card">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem">
                    <strong style="font-size: 0.9rem">Informações da Sessão</strong>
                    <span class="pill" style="font-size: 0.7rem; color: #10b981; border-color: rgba(16,185,129,0.3)">Cloudflare Edge</span>
                </div>
                <div class="session-grid">
                    <div>
                        <div class="session-label">Seu IP Público</div>
                        <div style="display:flex; align-items:center; gap:0.5rem">
                            <span class="mono" id="displayIp">${censoredIp}</span>
                            <button class="btn btn-secondary" id="toggleBtn" onclick="toggleIpVisibility()" style="padding:0.2rem 0.5rem; font-size:0.75rem">Revelar</button>
                        </div>
                    </div>
                    <div>
                        <div class="session-label">Provedor / ASN</div>
                        <div>Cloudflare Global Edge</div>
                    </div>
                    <div>
                        <div class="session-label">Status da Autenticação</div>
                        <div>${user ? '<span style="color:#10b981">Conectado (Discord)</span>' : '<span style="color:var(--muted)">Desconectado</span>'}</div>
                    </div>
                </div>
            </div>

            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; margin-top: 2rem">
                <div style="color: var(--muted); font-size: 0.8rem">&copy; 2026 addon.palv.org &bull; BitChord Addon Gateway</div>
                <ul class="footer-links">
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

// ── Cloudflare Worker Main Handler ──────────────────────────────────────────
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/+|\/+$/g, '');
    const secret = env.TOKEN_SECRET || DEFAULT_SECRET;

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

    // Discord OAuth login redirect
    if (url.searchParams.get('action') === 'discord_login') {
      const authUrl = `https://discord.com/oauth2/authorize?client_id=${DISCORD_CLIENT_ID}&response_type=code&redirect_uri=${encodeURIComponent(DISCORD_REDIRECT_URI)}&scope=identify`;
      return Response.redirect(authUrl, 302);
    }

    // Discord OAuth callback
    if (url.searchParams.get('action') === 'discord_callback') {
      const code = url.searchParams.get('code');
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
              redirect_uri: DISCORD_REDIRECT_URI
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

              // Automatically generate active token
              const userToken = await generateDiscordToken(userData.id, secret);
              if (env.BITCHORD_KV) {
                await env.BITCHORD_KV.put(`user:${userData.id}`, JSON.stringify({
                  id: userData.id,
                  username: userData.username,
                  first_seen: Math.floor(Date.now() / 1000),
                  ip: clientIp,
                  country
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
        return new Response(JSON.stringify({ error: 'forbidden', message: 'Token invalid or expired.' }), {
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
          name: 'BitChord Streaming Addon',
          version: '1.5.3',
          description: 'Personal Tracked Streaming Addon for BitChord',
          resources: ['search', 'stream'],
          allowDownloads: 1,
          checkValidLossless: 0,
          settings: [
            {
              key: 'quality',
              type: 'select',
              default: 'hires',
              options: [
                { label: 'Hi-Res Lossless (24-bit/96kHz)', value: 'hires' },
                { label: 'Lossless FLAC', value: 'lossless' },
                { label: 'High Quality', value: 'high' }
              ]
            }
          ]
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=600', ...corsHeaders }
        });
      }

      // 2. Search
      if (subRoute === 'search') {
        const q = url.searchParams.get('q') || '';
        trackUserActivity(env, validDiscordId, clientIp, country, 'search', q);
        const tracks = await executeSearch(q);
        return new Response(JSON.stringify({ tracks }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders }
        });
      }

      // 3. Stream
      if (subRoute === 'stream') {
        const trackId = pathParts[2] || '';
        trackUserActivity(env, validDiscordId, clientIp, country, 'stream', trackId);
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

    // ── Root Landing Page & Captcha Handler ─────────────────────────────────
    const cookies = parseCookies(request.headers.get('cookie'));
    let discordUser: any = null;
    if (cookies.palv_discord) {
      try { discordUser = JSON.parse(cookies.palv_discord); } catch {}
    }

    let activeToken = cookies.palv_token || '';
    if (activeToken) {
      const valid = await verifyDiscordToken(activeToken, secret, env);
      if (!valid) activeToken = '';
    }

    let captchaError = '';
    const captchaN1 = 4;
    const captchaN2 = 3;
    const captchaPrompt = `${captchaN1} + ${captchaN2} = ?`;

    if (request.method === 'POST') {
      try {
        const formData = await request.formData();
        const ans = parseInt(formData.get('captcha_input') as string || '0', 10);
        if (ans === captchaN1 + captchaN2) {
          if (discordUser) {
            activeToken = await generateDiscordToken(discordUser.id, secret);
            const html = renderLandingHtml(activeToken, discordUser, clientIp, censoredIp, captchaPrompt, '');
            return new Response(html, {
              headers: {
                'Content-Type': 'text/html; charset=utf-8',
                'Set-Cookie': `palv_token=${activeToken}; Path=/; Max-Age=86400; Secure; SameSite=Lax`
              }
            });
          }
        } else {
          captchaError = 'Resposta incorreta. Tente novamente.';
        }
      } catch {}
    }

    const html = renderLandingHtml(activeToken, discordUser, clientIp, censoredIp, captchaPrompt, captchaError);
    return new Response(html, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
  }
};
