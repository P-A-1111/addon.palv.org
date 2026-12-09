'use strict';

/**
 * Telegram MTProto search + on-demand streaming service.
 *
 * Roda dentro do processo Node do gateway (server.js). Nenhum arquivo de áudio
 * é gravado em disco: os blocos vão direto do MTProto para a resposta HTTP com
 * Range/206. A sessão é compartilhada por todos os usuários.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

let TelegramClient;
let utils;
let StringSession;
let Api;
let Logger;
let bigInt;

try {
  ({ TelegramClient, utils } = require('telegram'));
  ({ StringSession } = require('telegram/sessions'));
  ({ Api } = require('telegram/tl'));
  ({ Logger } = require('telegram/extensions'));
  bigInt = require('big-integer');
} catch (err) {
  // O gateway continua funcionando sem Telegram quando a dependência não foi
  // instalada; o status.report() explica o motivo.
  console.warn('[Telegram] gramjs indisponível:', err.message);
}

// Nenhum canal público é habilitado por padrão. Configure apenas canais
// próprios, ou grupos privados aos quais você tenha acesso, em TELEGRAM_CHANNELS.
const DEFAULT_CHANNELS = [
  'REDACTED',
  'REDACTED|REDACTED',
  'REDACTED|REDACTED,REDACTED',
  'REDACTED|REDACTED',
  'REDACTED|REDACTED',
  'REDACTED|REDACTED',
  'REDACTED|REDACTED',
  'REDACTED|REDACTED',
  'REDACTED|REDACTED'
];

const CHANNEL_ERROR_COOLDOWN_MS = 10 * 60 * 1000;
const MEDIA_CACHE_TTL_MS = 2 * 60 * 1000;
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const EMPTY_SEARCH_CACHE_TTL_MS = 60 * 1000;
const STREAM_ALIGNMENT = 64 * 1024;
const REQUEST_SIZE = 512 * 1024;

const MIME_BY_FORMAT = {
  REDACTED: 'audio/REDACTED',
  REDACTED: 'audio/mp4',
  eac3: 'audio/eac3',
  REDACTED: 'audio/REDACTED',
  wav: 'audio/wav',
  dts: 'audio/dts',
  mp3: 'audio/mpeg'
};

const EXT_BY_FORMAT = {
  REDACTED: 'REDACTED',
  REDACTED: 'm4a',
  eac3: 'eac3',
  REDACTED: 'thd',
  wav: 'wav',
  dts: 'dts',
  mp3: 'mp3'
};

const ATMOS_RE = /(dolby\s*REDACTED|REDACTED|e-?ac-?3|ec-?3|ddp|joc)/i;
const TRUEHD_RE = /(true\s*-?\s*hd|REDACTED|\bthd\b|\bmlp\b)/i;
const ALAC_RE = /(REDACTED|apple\s*lossless)/i;
const FLAC_RE = /\bREDACTED\b/i;

function envInt(name, fallback, min, max) {
  const raw = process.env[name];
  const parsed = raw === undefined || raw === '' ? fallback : parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function envBool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(raw).trim());
}

function parseChannels(raw) {
  const source = String(raw || '').trim() || DEFAULT_CHANNELS.join(',');
  // Dicas também usam vírgula (REDACTED|REDACTED,REDACTED): fragmentos que não iniciam
  // um novo canal são agrupados com a entrada anterior.
  const pieces = source.split(',').map(s => s.trim()).filter(Boolean);
  const entries = [];
  for (const piece of pieces) {
    if (/^(@|https?:\/\/|t\.me\/|\+|-100\d)/i.test(piece) || entries.length === 0) {
      entries.push(piece);
    } else {
      entries[entries.length - 1] += `,${piece}`;
    }
  }

  return entries.map((entry, index) => {
    const parts = entry.split('|');
    let ref = parts[0].trim();
    const hints = new Set(
      (parts[1] || '')
        .split(/[\s/+]+/)
        .map(s => s.trim().toLowerCase())
        .filter(Boolean)
    );

    let invite = null;
    let privateId = null;
    // Link de post privado: REDACTED -> canal -1001817694048.
    const privateMatch = ref.match(/(?:^|\/)t\.me\/c\/(\d+)(?:\/\d+)?/i) || ref.match(/^-100(\d+)$/);
    const inviteMatch = ref.match(/(?:^|\/)t\.me\/\+\s*([A-Za-z0-9_-]+)/i) || ref.match(/^\+\s*([A-Za-z0-9_-]+)$/);
    if (privateMatch) {
      privateId = privateMatch[1];
      ref = `-100${privateId}`;
    } else if (inviteMatch) {
      invite = inviteMatch[1];
    } else {
      ref = ref
        .replace(/^https?:\/\/(?:www\.)?t\.me\//i, '')
        .replace(/^t\.me\//i, '')
        .replace(/^@/, '')
        .replace(/\/+$/, '');
    }

    return { index, raw: entry, ref, invite, privateId, hints, retryAt: 0 };
  }).filter(ch => ch.invite || ch.ref);
}

function docAttributes(document) {
  return Array.isArray(document?.attributes) ? document.attributes : [];
}

function fileNameOf(document, message) {
  const attr = docAttributes(document).find(a => a && a.fileName);
  if (attr?.fileName) return String(attr.fileName);
  return `tg_audio_${message?.id || 'file'}`;
}

function audioAttributeOf(document) {
  return docAttributes(document).find(a =>
    a && (a.className === 'DocumentAttributeAudio' || (a.duration !== undefined && a.waveform === undefined))
  );
}

function cleanTitle(value) {
  return String(value || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function deriveArtist(fileName, fallback) {
  const base = cleanTitle(fileName);
  const match = base.match(/^(.+?)\s*[-–—]\s*(.+)$/);
  return (match ? match[1] : fallback || 'Telegram').trim().slice(0, 120);
}

function parseResolution(text) {
  const bitMatch = String(text).match(/\b(16|24|32)\s*-?\s*(?:bit|b)\b/i);
  const rateMatch = String(text).match(/\b(44\.?1|48|88\.?2|96|176\.?4|192)\s*(?:k\s?hz|k)\b/i);
  const joinedMatch = String(text).match(/\b(16|24|32)\s*[-_/]\s*(44\.?1|48|88\.?2|96|176\.?4|192)\b/i);

  let bitDepth = bitMatch ? parseInt(bitMatch[1], 10) : 0;
  let sampleRate = 0;
  if (rateMatch) {
    sampleRate = Math.round(parseFloat(rateMatch[1].replace(',', '.')) * 1000);
  }
  if (joinedMatch) {
    bitDepth = bitDepth || parseInt(joinedMatch[1], 10);
    sampleRate = sampleRate || Math.round(parseFloat(joinedMatch[2].replace(',', '.')) * 1000);
  }
  return { bitDepth, sampleRate };
}

function detectFormat({ fileName, mimeType, caption, hints }) {
  const extMatch = String(fileName || '').match(/\.([a-z0-9]{2,5})$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : '';
  const mime = String(mimeType || '').toLowerCase();
  const text = `${fileName || ''} ${caption || ''}`;
  const h = hints || new Set();

  if (ext === 'thd' || ext === 'mlp' || mime.includes('REDACTED') ||
      TRUEHD_RE.test(text) || (h.has('REDACTED') && ext === 'mka')) return 'REDACTED';
  if (ext === 'eac3' || ext === 'ec3' || ext === 'ec-3' ||
      mime.includes('eac-3') || mime.includes('ec-3')) return 'eac3';
  // Títulos como "DD+ Atmos" costumam vir no atributo de áudio, não no caption.
  if (ATMOS_RE.test(text)) return 'eac3';
  if (ext === 'REDACTED' || mime.includes('REDACTED')) return 'REDACTED';
  if (h.has('REDACTED') && ['m4a', 'mp4', 'mka', 'ac3'].includes(ext)) return 'eac3';
  if (ext === 'REDACTED' || mime.includes('REDACTED') || ALAC_RE.test(text) ||
      (h.has('REDACTED') && ['m4a', 'mp4'].includes(ext))) return 'REDACTED';
  if (ext === 'wav') return 'wav';
  if (ext === 'dts' || ext === 'dts-hd') return 'dts';
  if (mime.includes('mp4') || mime.includes('m4a')) return 'REDACTED';
  return null;
}

function formatLabel(format, bitDepth, sampleRate) {
  if (format === 'REDACTED') return 'Dolby TrueHD / Atmos (lossless)';
  if (format === 'eac3') return 'Dolby Atmos · E-AC-3 JOC';
  if (format === 'dts') return 'DTS-HD Lossless';
  if (format === 'mp3') return '320 kbps MP3';
  const bits = bitDepth || (format === 'REDACTED' || format === 'REDACTED' || format === 'wav' ? 16 : 16);
  const rate = sampleRate || 44100;
  return `${bits}-bit / ${(rate / 1000).toFixed(1)} kHz ${format.toUpperCase()} Lossless`;
}

function qualityTier(format, bitDepth, sampleRate) {
  if (format === 'eac3') return 'DOLBY_ATMOS';
  if (format === 'REDACTED') return 'HI_RES_LOSSLESS';
  if (format === 'mp3') return 'HIGH';
  const hiRes = (bitDepth && bitDepth > 16) || (sampleRate && sampleRate > 48000);
  return hiRes ? 'HI_RES_LOSSLESS' : 'LOSSLESS';
}

function isFileReferenceError(err) {
  const msg = String(err?.message || err?.errorMessage || err || '');
  return /FILE_?REFERENCE|FILEREF/i.test(msg);
}

function floodWaitSeconds(err) {
  const direct = Number(err?.seconds);
  if (Number.isFinite(direct) && direct > 0) return Math.min(600, direct);
  const match = String(err?.message || err || '').match(/FLOOD_WAIT[_ ]?(\d+)/i);
  return match ? Math.min(600, parseInt(match[1], 10)) : 0;
}

function isJoinError(err) {
  const msg = String(err?.message || err?.errorMessage || err || '').toUpperCase();
  return ['CHANNEL_PRIVATE', 'CHANNEL_INVALID', 'USER_NOT_PARTICIPANT', 'CHANNEL_PARTICIPANT_REQUIRED'].some(k => msg.includes(k));
}

function withTimeout(promise, ms, fallback) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(fallback), ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

function waitForDrain(res, isClosed) {
  return new Promise(resolve => {
    if (isClosed() || res.writableEnded || res.destroyed) return resolve();
    const done = () => { cleanup(); resolve(); };
    const cleanup = () => { res.off('drain', done); res.off('close', done); };
    res.once('drain', done);
    res.once('close', done);
  });
}

class TelegramService {
  constructor(options = {}) {
    this.log = options.logger || console;
    this.apiId = parseInt(options.apiId || process.env.TELEGRAM_API_ID || '', 10);
    this.apiHash = String(options.apiHash || process.env.TELEGRAM_API_HASH || '').trim();
    this.sessionString = String(options.session || process.env.TELEGRAM_SESSION || process.env.TELEGRAM_SESSION_STRING || '').trim();
    this.secret = String(options.secret || process.env.TELEGRAM_STREAM_SECRET || process.env.TOKEN_SECRET || '').trim();
    // Whitelist opcional de IDs Discord autorizados a receber URLs de stream.
    // Vazia = qualquer portador de URL assinada; preenchida = só esses IDs.
    this.allowedUserIds = new Set(
      String(process.env.TELEGRAM_ALLOWED_USER_IDS || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    );
    this.channels = parseChannels(options.channels || process.env.TELEGRAM_CHANNELS);
    this.autoJoin = envBool('TELEGRAM_AUTO_JOIN', true);
    this.useWss = envBool('TELEGRAM_USE_WSS', true);
    // Bio do perfil com 🟢/🔴. Só muda em startup/shutdown/falha de conexão,
    // nunca por requisição — trocar bio com frequência pode gerar flood.
    this.profileStatus = envBool('TELEGRAM_PROFILE_STATUS', true);
    // Entrada gradual: no máximo 1 canal/grupo por hora, em ordem de prioridade.
    this.joinIntervalMs = envInt('TELEGRAM_JOIN_INTERVAL_MS', 3600000, 60000, 86400000);
    this.joinStatePath = path.join(__dirname, '..', 'data', 'telegram_join_state.json');
    this.joinInFlight = false;
    this.maxResults = envInt('TELEGRAM_MAX_RESULTS', 12, 1, 40);
    this.perChannelLimit = envInt('TELEGRAM_CHANNEL_LIMIT', 20, 1, 50);
    this.searchTimeoutMs = envInt('TELEGRAM_SEARCH_TIMEOUT_MS', 3500, 500, 15000);
    this.streamTtlSec = envInt('TELEGRAM_STREAM_TTL', 43200, 300, 604800);
    this.maxStreams = envInt('TELEGRAM_MAX_STREAMS', 10, 1, 64);
    // TrueHD de áudio costuma passar de 500 MB; o padrão agora cobre até o
    // limite prático do MTProto (~2 GB). Ajuste para baixo se quiser conter egress.
    this.maxFileBytes = envInt('TELEGRAM_MAX_FILE_MB', 4096, 1, 4096) * 1024 * 1024;
    this.publicBaseUrl = String(options.publicBaseUrl || process.env.PUBLIC_BASE_URL || process.env.TELEGRAM_PUBLIC_URL || '').replace(/\/+$/, '');

    this.enabled = process.env.TELEGRAM_ENABLED !== 'false' && Boolean(TelegramClient && this.apiId && this.apiHash && this.sessionString && this.secret);
    this.client = null;
    this.connected = false;
    this.selfUser = null;
    this.connectPromise = null;
    this.lastError = null;
    this.floodUntil = 0;
    this.entities = new Map();
    this.mediaCache = new Map();
    this.searchCache = new Map();
    this.activeStreams = 0;
    this._lastProfileStatus = '';
    this._lastProfileChangeAt = 0;
  }

  get status() {
    return {
      enabled: this.enabled,
      connected: this.connected,
      user: this.selfUser || '',
      channels: this.channels.length,
      activeStreams: this.activeStreams,
      lastError: this.lastError ? String(this.lastError.message || this.lastError) : null
    };
  }

  // Estado por canal para o painel admin (qual entidade já foi resolvida).
  get channelStatus() {
    return this.channels.map(ch => ({
      raw: ch.raw,
      resolved: this.entities.has(ch.index),
      hints: [...ch.hints],
      retryInMs: Math.max(0, ch.retryAt - Date.now())
    }));
  }

  async setProfileStatus(up) {
    if (!this.profileStatus || !this.client) return false;
    const about = up ? '@prodpwh 🟢' : '@prodpwh 🔴';
    if (this._lastProfileStatus === about) return true;
    // Evita flapping: no mínimo 60s entre mudanças de bio.
    if (Date.now() - this._lastProfileChangeAt < 60_000) return false;
    try {
      await this.client.invoke(new Api.account.UpdateProfile({ about }));
      this._lastProfileStatus = about;
      this._lastProfileChangeAt = Date.now();
      return true;
    } catch (err) {
      this.log.warn?.('[Telegram] não conseguiu atualizar bio:', err.message);
      return false;
    }
  }

  _loadJoinState() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.joinStatePath, 'utf8'));
      return { joined: Array.isArray(raw.joined) ? raw.joined : [], lastAt: Number(raw.lastAt) || 0 };
    } catch {
      return { joined: [], lastAt: 0 };
    }
  }

  _saveJoinState(state) {
    fs.mkdirSync(path.dirname(this.joinStatePath), { recursive: true });
    fs.writeFileSync(this.joinStatePath, JSON.stringify(state), 'utf8');
  }

  // No máximo UM canal/grupo por hora, sempre o próximo da ordem de prioridade.
  async joinNext() {
    if (this.joinInFlight) return { status: 'in_flight' };
    this.joinInFlight = true;
    try {
      await this._ensureConnected();
      const state = this._loadJoinState();
      const joined = new Set(state.joined);
      const now = Date.now();
      if (state.lastAt && now - state.lastAt < this.joinIntervalMs) {
        return { status: 'waiting', nextAt: state.lastAt + this.joinIntervalMs };
      }
      const channel = this.channels.find((_, i) => !joined.has(i));
      if (!channel) return { status: 'done' };

      const muted = new Api.InputPeerNotifySettings({
        muteUntil: 0x7fffffff,
        silent: true,
        showPreviews: false,
        storiesMuted: true
      });
      let entity = await this._getEntity(channel);
      if (!entity) return { status: 'unresolved', channel: channel.raw };
      if (this.autoJoin) {
        try { entity = await this._join(channel, entity) || entity; }
        catch (err) {
          if (!/ALREADY/i.test(String(err?.message || err))) throw err;
        }
      }
      const peer = await this.client.getInputEntity(entity);
      await this.client.invoke(new Api.account.UpdateNotifySettings({
        peer: new Api.InputNotifyPeer({ peer }),
        settings: muted
      }));

      state.joined = [...joined, channel.index];
      state.lastAt = now;
      this._saveJoinState(state);
      return {
        status: 'joined',
        channel: channel.raw,
        title: entity.title || entity.username || channel.ref,
        nextAt: now + this.joinIntervalMs
      };
    } finally {
      this.joinInFlight = false;
    }
  }

  // Setup inicial: entra no primeiro canal da prioridade, silencia o global
  // e liga o 🟢. Os demais entram 1 por hora via joinNext() agendado.
  async bootstrap() {
    if (!this.enabled) throw new Error('Telegram desabilitado: credenciais ausentes');
    await this._ensureConnected();
    const first = await this.joinNext();

    const muted = new Api.InputPeerNotifySettings({
      muteUntil: 0x7fffffff,
      silent: true,
      showPreviews: false,
      storiesMuted: true
    });
    for (const peer of [new Api.InputNotifyChats(), new Api.InputNotifyBroadcasts()]) {
      try {
        await this.client.invoke(new Api.account.UpdateNotifySettings({ peer, settings: muted }));
      } catch {}
    }
    await this.setProfileStatus(true);
    return [first];
  }

  async start() {
    if (!this.enabled) return false;
    try {
      await this._ensureConnected();
      await this.setProfileStatus(true);
      return true;
    } catch (err) {
      this.lastError = err;
      this.log.warn?.('[Telegram] conexão inicial falhou:', err.message);
      await this.setProfileStatus(false);
      return false;
    }
  }

  async _ensureConnected() {
    if (!this.enabled) throw new Error('Telegram desabilitado: credenciais ausentes');
    if (this.connected && this.client) return this.client;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = (async () => {
      if (!this.client) {
        this.client = new TelegramClient(
          new StringSession(this.sessionString),
          this.apiId,
          this.apiHash,
          {
            connectionRetries: 5,
            autoReconnect: true,
            useWSS: this.useWss,
            baseLogger: new Logger('none')
          }
        );
        this.client.setLogLevel?.('none');
      }
      await this.client.connect();
      this.connected = true;
      const self = await (this.client.getMe?.() || this.client.getSelf?.())?.catch?.(() => null);
      this.selfUser = self ? String(self.username || self.id) : null;
      this.log.info?.('[Telegram] conectado', {
        user: self ? String(self.username || self.id) : 'unknown',
        channels: this.channels.length
      });
      return this.client;
    })().catch(err => {
      this.lastError = err;
      this.connectPromise = null;
      throw err;
    });

    return this.connectPromise;
  }

  _sign(payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', this.secret + '_telegram_stream_v1')
      .update(body)
      .digest('base64url');
    return `${body}.${sig}`;
  }

  _verify(token, { requireExp = true } = {}) {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const [body, sig] = parts;
    const expected = crypto.createHmac('sha256', this.secret + '_telegram_stream_v1')
      .update(body)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    let payload;
    try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
    if (!payload || typeof payload !== 'object') return null;
    if (requireExp && (!payload.e || payload.e < Math.floor(Date.now() / 1000))) return null;
    return payload;
  }

  // Decodifica um trackId tg_ assinado para localizar o documento no MTProto.
  // Usado pelo resolvedor de mirror (fuckingfast) no caminho sob demanda.
  decodeTrackId(trackId) {
    if (!this.enabled || typeof trackId !== 'string' || !trackId.startsWith('tg_')) return null;
    const payload = this._verify(trackId.slice(3), { requireExp: false });
    if (!payload || payload.v !== 2 || !Number.isInteger(payload.c) || !Number.isInteger(payload.m)) return null;
    const channel = this.channels[payload.c];
    if (!channel) return null;
    return { ...payload, channel, key: `${payload.c}:${payload.m}` };
  }

  createTrackId(channelIndex, messageId, meta) {
    return `tg_${this._sign({
      v: 2,
      c: channelIndex,
      m: messageId,
      f: meta.format,
      b: meta.bitDepth || 0,
      s: meta.sampleRate || 0,
      d: meta.duration || 0
    })}`;
  }

  async resolveStream(trackId, _quality, publicBaseUrl, userId) {
    if (!this.enabled || !trackId.startsWith('tg_')) return null;
    const payload = this._verify(trackId.slice(3), { requireExp: false });
    if (!payload || payload.v !== 2 || !Number.isInteger(payload.c) || !Number.isInteger(payload.m)) return null;
    if (!this.channels[payload.c]) return null;

    if (this.allowedUserIds.size && !this.allowedUserIds.has(String(userId || ''))) return null;

    const base = String(publicBaseUrl || this.publicBaseUrl || '').replace(/\/+$/, '');
    if (!base) return null;

    const token = this._sign({
      v: 1,
      c: payload.c,
      m: payload.m,
      u: String(userId || ''),
      e: Math.floor(Date.now() / 1000) + this.streamTtlSec
    });
    const format = payload.f || 'REDACTED';
    const bitDepth = payload.b || (format === 'REDACTED' ? 24 : 16);
    const sampleRate = payload.s || (format === 'eac3' ? 48000 : 44100);
    const REDACTED = format === 'eac3' || format === 'REDACTED';
    return {
      url: `${base}/tg/stream/${token}`,
      format: format === 'eac3' ? 'eac3-joc' : format,
      quality: formatLabel(format, bitDepth, sampleRate),
      audioQuality: qualityTier(format, bitDepth, sampleRate),
      codec: format,
      container: EXT_BY_FORMAT[format] || format,
      manifest: 'none',
      encrypted: false,
      sampleRate,
      bitDepth,
      duration: payload.d || 0,
      formatVerified: false,
      codecEvidence: 'extension-or-mime',
      audioModes: REDACTED ? ['DOLBY_ATMOS'] : ['STEREO'],
      spatialAudio: REDACTED,
      availableAudioModes: REDACTED ? ['DOLBY_ATMOS', 'STEREO'] : ['STEREO'],
      checkValidLossless: 0
    };
  }

  async search(query, opts = {}) {
    if (!this.enabled || !query) return [];
    const q = String(query).trim().slice(0, 200);
    const key = q.toLowerCase();
    const cached = this.searchCache.get(key);
    if (cached && Date.now() < cached.expiresAt) return cached.items.slice();
    if (Date.now() < this.floodUntil) return [];

    try {
      await this._ensureConnected();
    } catch (err) {
      this.lastError = err;
      return [];
    }

    const limit = Math.min(this.maxResults, Math.max(1, parseInt(opts.limit, 10) || this.maxResults));
    const perChannel = Math.max(limit * 2, this.perChannelLimit);
    const results = await Promise.allSettled(
      this.channels.map(ch => withTimeout(this._searchChannel(ch, q, perChannel), this.searchTimeoutMs, []))
    );

    const tokens = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 1);
    const tracks = [];
    const seen = new Set();

    for (const result of results) {
      if (result.status !== 'fulfilled' || !Array.isArray(result.value)) continue;
      for (const track of result.value) {
        if (!track || !track.id) continue;
        const dedupeKey = `${String(track.title).toLowerCase().replace(/[^a-z0-9]/g, '')}_${String(track.artist).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
        if (seen.has(dedupeKey)) continue;
        const hay = `${track.title} ${track.artist} ${track.album || ''} ${track.searchText || ''}`.toLowerCase();
        const score = tokens.reduce((n, w) => n + (hay.includes(w) ? 1 : 0), 0);
        if (tokens.length && score === 0) continue;
        seen.add(dedupeKey);
        tracks.push({ ...track, _score: score });
      }
    }

    tracks.sort((a, b) => {
      const tierRank = t => t.format === 'REDACTED' ? 4 : t.format === 'eac3' ? 3 : (t.bitDepth > 16 || t.sampleRate > 48000) ? 2 : 1;
      return (b._score - a._score) || (tierRank(b) - tierRank(a)) || (b.duration - a.duration);
    });

    const items = tracks.slice(0, limit).map(({ _score, searchText, ...track }) => track);
    this.searchCache.set(key, {
      items,
      expiresAt: Date.now() + (items.length ? SEARCH_CACHE_TTL_MS : EMPTY_SEARCH_CACHE_TTL_MS)
    });
    this._prune(this.searchCache, 300);
    return items.slice();
  }

  async _searchChannel(channel, query, limit) {
    if (Date.now() < channel.retryAt) return [];
    let entity;
    try {
      entity = await this._getEntity(channel);
      if (!entity) return [];
      return await this._runSearch(channel, entity, query, limit);
    } catch (err) {
      this.lastError = err;
      const wait = floodWaitSeconds(err);
      if (wait) {
        channel.retryAt = Date.now() + wait * 1000 + 500;
        this.floodUntil = Math.max(this.floodUntil, Date.now() + wait * 1000 + 500);
        this.log.warn?.('[Telegram] FLOOD_WAIT', { channel: channel.raw, seconds: wait });
      } else {
        channel.retryAt = Date.now() + CHANNEL_ERROR_COOLDOWN_MS;
        this.log.warn?.('[Telegram] falha em canal', { channel: channel.raw, error: err.message });
      }
      return [];
    }
  }

  async _runSearch(channel, entity, query, limit) {
    const call = () => this.client.getMessages(entity, {
      limit,
      search: query,
      filter: new Api.InputMessagesFilterDocument()
    });

    let messages;
    try {
      messages = await call();
    } catch (err) {
      if (!this.autoJoin || !isJoinError(err)) throw err;
      await this._join(channel, entity);
      messages = await call();
    }

    if (!Array.isArray(messages)) return [];
    const tracks = [];
    for (const msg of messages) {
      if (!msg?.media?.document) continue;
      const document = msg.media.document;
      const fileName = fileNameOf(document, msg);
      const audio = audioAttributeOf(document);
      const caption = `${String(msg.message || msg.text || '')} ${String(audio?.title || '')} ${String(audio?.performer || '')}`;
      const format = detectFormat({
        fileName,
        mimeType: document.mimeType,
        caption,
        hints: channel.hints
      });
      if (!format || format === 'mp3') continue;
      const size = Number(document.size) || 0;
      if (!size || size > this.maxFileBytes) continue;
      if (size < 512 * 1024) continue;

      const captionText = `${caption} ${fileName}`;
      const { bitDepth: parsedBits, sampleRate: parsedRate } = parseResolution(captionText);
      const bitDepth = format === 'REDACTED' ? (parsedBits || 24) : (parsedBits || (format === 'eac3' ? 16 : 16));
      const sampleRate = format === 'eac3' ? 48000 : (parsedRate || (format === 'REDACTED' ? 96000 : 44100));
      const duration = Math.round(Number(audio?.duration) || 0);
      const title = cleanTitle(audio?.title) || cleanTitle(fileName);
      if (!title) continue;
      const artist = String(audio?.performer || '').trim() || deriveArtist(fileName, channel.ref);

      tracks.push({
        id: this.createTrackId(channel.index, msg.id, { format, bitDepth, sampleRate, duration }),
        title: title.slice(0, 200),
        artist: artist.slice(0, 120),
        album: '',
        duration,
        artworkURL: '',
        format: format === 'eac3' ? 'eac3-joc' : format,
        audioQuality: qualityTier(format, bitDepth, sampleRate),
        quality: formatLabel(format, bitDepth, sampleRate),
        sampleRate,
        bitDepth,
        formatVerified: false,
        codecEvidence: 'extension-or-mime',
        audioModes: ['STEREO'],
        spatialAudio: false,
        availableQualities: [qualityTier(format, bitDepth, sampleRate)],
        availableAudioModes: ['STEREO'],
        searchText: captionText.toLowerCase().slice(0, 500),
        sizeBytes: size
      });
    }
    return tracks;
  }

  async _getEntity(channel) {
    if (this.entities.has(channel.index)) return this.entities.get(channel.index);

    if (channel.privateId) {
      let entity = null;
      try { entity = await this.client.getEntity(channel.ref); } catch {}
      if (!entity) {
        for await (const dialog of this.client.iterDialogs({ limit: 300 })) {
          const peerId = utils?.getPeerId?.(dialog.peer)?.toString();
          if (peerId === channel.ref || peerId === channel.privateId) {
            entity = dialog.entity || await this.client.getEntity(dialog.peer).catch(() => null);
            break;
          }
        }
      }
      if (entity) this.entities.set(channel.index, entity);
      return entity || null;
    }

    if (channel.invite) {
      if (!this.autoJoin) return null;
      const result = await this.client.invoke(new Api.messages.CheckChatInvite({ hash: channel.invite }));
      let entity = result?.chat || null;
      if (!entity) {
        entity = await this.client.invoke(new Api.messages.ImportChatInvite({ hash: channel.invite }));
        entity = entity?.chats?.[0] || null;
      }
      if (entity) this.entities.set(channel.index, entity);
      return entity;
    }

    const entity = await this.client.getEntity(channel.ref);
    if (entity) this.entities.set(channel.index, entity);
    return entity || null;
  }

  async _join(channel, entity) {
    try {
      const result = await this.client.invoke(new Api.channels.JoinChannel({ channel: entity }));
      const joined = result?.chats?.[0] || entity;
      this.entities.set(channel.index, joined);
      return joined;
    } catch (err) {
      const msg = String(err?.message || err || '');
      if (/ALREADY_PARTICIPANT|ALREADY_JOINED/i.test(msg)) return entity;
      throw err;
    }
  }

  async _fetchDocument(channelIndex, messageId, forceRefresh = false) {
    const channel = this.channels[channelIndex];
    if (!channel) return null;
    const key = `${channelIndex}:${messageId}`;
    const cached = this.mediaCache.get(key);
    if (!forceRefresh && cached && Date.now() < cached.expiresAt) return cached;

    const entity = await this._getEntity(channel);
    if (!entity) return null;
    const messages = await withTimeout(
      this.client.getMessages(entity, { ids: [messageId] }),
      10000,
      []
    );
    const msg = (messages || []).find(m => m && m.id === messageId) || (messages || [])[0];
    const document = msg?.media?.document;
    if (!msg || !document) return null;

    const entry = {
      media: msg.media,
      document,
      fileName: fileNameOf(document, msg),
      caption: String(msg.message || msg.text || ''),
      expiresAt: Date.now() + MEDIA_CACHE_TTL_MS
    };
    this.mediaCache.set(key, entry);
    this._prune(this.mediaCache, 200);
    return entry;
  }

  _prune(map, max) {
    if (map.size <= max) return;
    let excess = map.size - max;
    for (const key of map.keys()) {
      if (excess-- <= 0) break;
      map.delete(key);
    }
  }

  _corsHeaders() {
    return {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length, Content-Type'
    };
  }

  _sendError(res, status, payload) {
    if (res.headersSent || res.writableEnded) return res.end();
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    for (const [k, v] of Object.entries(this._corsHeaders())) res.setHeader(k, v);
    res.end(JSON.stringify(payload));
  }

  async handleStreamRequest(req, res, token) {
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      for (const [k, v] of Object.entries(this._corsHeaders())) res.setHeader(k, v);
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Range');
      return res.end();
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return this._sendError(res, 405, { error: 'method_not_allowed' });
    }
    if (!this.enabled) return this._sendError(res, 503, { error: 'telegram_disabled' });

    const payload = this._verify(token);
    if (!payload || payload.v !== 1 || !this.channels[payload.c]) {
      return this._sendError(res, 403, { error: 'invalid_or_expired_token' });
    }
    if (this.allowedUserIds.size && !this.allowedUserIds.has(String(payload.u || ''))) {
      return this._sendError(res, 403, { error: 'user_not_allowed' });
    }

    let entry;
    try {
      await this._ensureConnected();
      entry = await this._fetchDocument(payload.c, payload.m);
    } catch (err) {
      this.lastError = err;
      return this._sendError(res, 502, { error: 'telegram_unavailable', message: err.message });
    }
    if (!entry) return this._sendError(res, 404, { error: 'track_not_found' });

    const size = Number(entry.document.size) || 0;
    if (!size) return this._sendError(res, 404, { error: 'empty_file' });

    let start = 0;
    let end = size - 1;
    let isRange = false;
    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const match = String(rangeHeader).match(/^bytes=(\d*)-(\d*)$/);
      if (!match) {
        res.setHeader('Content-Range', `bytes */${size}`);
        return this._sendError(res, 416, { error: 'invalid_range' });
      }
      if (match[1] === '' && match[2] !== '') {
        const suffix = Math.min(size, parseInt(match[2], 10));
        start = size - suffix;
        end = size - 1;
      } else {
        start = parseInt(match[1] || '0', 10);
        end = match[2] ? Math.min(size - 1, parseInt(match[2], 10)) : size - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
        res.setHeader('Content-Range', `bytes */${size}`);
        return this._sendError(res, 416, { error: 'invalid_range' });
      }
      isRange = true;
    }

    const length = end - start + 1;
    const format = detectFormat({
      fileName: entry.fileName,
      mimeType: entry.document.mimeType,
      caption: entry.caption,
      hints: this.channels[payload.c].hints
    }) || 'REDACTED';
    const contentType = MIME_BY_FORMAT[format] || 'application/octet-stream';
    const ext = EXT_BY_FORMAT[format] || 'bin';
    const safeName = entry.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');

    if (req.method !== 'HEAD' && this.activeStreams >= this.maxStreams) {
      return this._sendError(res, 503, { error: 'stream_capacity', message: 'Muitos streams simultâneos' });
    }

    res.statusCode = isRange ? 206 : 200;
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(length));
    res.setHeader('Accept-Ranges', 'bytes');
    if (isRange) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
    res.setHeader('Cache-Control', 'private, max-age=0, no-transform');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    for (const [k, v] of Object.entries(this._corsHeaders())) res.setHeader(k, v);

    if (req.method === 'HEAD') return res.end();

    this.activeStreams++;

    let closed = false;
    let iterator = null;
    const onClose = () => {
      closed = true;
      if (iterator) {
        iterator.left = 0;
        try { iterator.close?.().catch?.(() => {}); } catch {}
      }
    };
    req.on('close', onClose);
    res.on('close', onClose);

    let bytesSent = 0;
    let refreshed = false;
    let current = entry;

    try {
      while (bytesSent < length && !closed && !res.writableEnded && !res.destroyed) {
        const position = start + bytesSent;
        const aligned = Math.floor(position / STREAM_ALIGNMENT) * STREAM_ALIGNMENT;
        let skip = position - aligned;

        iterator = this.client.iterDownload({
          file: current.media,
          offset: bigInt(aligned),
          requestSize: REQUEST_SIZE,
          chunkSize: REQUEST_SIZE
        });

        try {
          for await (let chunk of iterator) {
            if (closed || res.writableEnded || res.destroyed) break;
            if (skip > 0) {
              if (chunk.length <= skip) { skip -= chunk.length; continue; }
              chunk = chunk.subarray(skip);
              skip = 0;
            }
            const take = Math.min(chunk.length, length - bytesSent);
            if (take <= 0) break;
            const out = take === chunk.length ? chunk : chunk.subarray(0, take);
            if (!res.write(out)) await waitForDrain(res, () => closed);
            bytesSent += take;
            if (bytesSent >= length || closed) break;
          }
        } catch (err) {
          if (!refreshed && isFileReferenceError(err)) {
            refreshed = true;
            current = await this._fetchDocument(payload.c, payload.m, true) || current;
            continue;
          }
          throw err;
        } finally {
          if (iterator) {
            iterator.left = 0;
            try { await iterator.close?.(); } catch {}
            iterator = null;
          }
        }
      }
      if (!res.writableEnded && !closed && !res.destroyed) res.end();
    } catch (err) {
      this.lastError = err;
      if (!res.headersSent) {
        this._sendError(res, 502, { error: 'stream_failed', message: err.message });
      } else if (!res.writableEnded) {
        res.end();
      }
    } finally {
      req.off('close', onClose);
      res.off('close', onClose);
      this.activeStreams = Math.max(0, this.activeStreams - 1);
    }
  }

  async close() {
    if (this.client && this.connected) {
      try { await this.client.disconnect(); } catch {}
    }
    this.connected = false;
    this.client = null;
    this.connectPromise = null;
  }
}

function createTelegramService(options) {
  return new TelegramService(options);
}

module.exports = { createTelegramService, DEFAULT_CHANNELS };
