'use strict';

// Uploader anônimo para fuckingfast.net. Não conhece Telegram: recebe um
// arquivo local já baixado e devolve o link. Estado em data/fuckingfast_state.json (0600).
// A API pública é um PUT com o corpo cru do arquivo em https://w.fuckingfast.net/{nome}.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const { URL } = require('node:url');
const { downloadTelegramDocument } = require('./telegram_download.js');

const DIRECT_TTL_MS = 12 * 60 * 60 * 1000;

const DEFAULT_BASE = 'https://w.fuckingfast.net';
const SHARE_BASE = 'https://fuckingfast.net';

function envInt(name, fallback, min, max) {
  const n = parseInt(process.env[name] || '', 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function safeFileName(name) {
  const base = path.basename(String(name || 'upload'))
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '_');
  return base.replace(/["\\]/g, '_').replace(/[\r\n]/g, '_').slice(0, 500) || 'upload';
}

function parseResponse(statusCode, text) {
  let body;
  try { body = JSON.parse(text); } catch {
    throw new Error(`resposta inválida da fuckingfast (HTTP ${statusCode}): ${text.slice(0, 200)}`);
  }
  const data = body && body.data;
  if (!data || !data.id) {
    throw new Error(`fuckingfast não devolveu id (HTTP ${statusCode}, code ${body && body.code})`);
  }
  return data;
}

// O link de arquivo da página pública é gerado sob demanda pelo endpoint htmx.
// HX-Request sem User-Agent customizado passa pelo Cloudflare; se falhar, o
// link estável https://fuckingfast.net/{id} continua servindo como fallback.
async function resolveDirectUrl(id) {
  if (!id) return null;
  const pages = [
    `${SHARE_BASE}/${encodeURIComponent(id)}`,
    `${SHARE_BASE}/${encodeURIComponent(id)}?download=1`
  ];
  const headerSets = [
    { 'HX-Request': 'true' },
    { 'HX-Request': 'true', 'X-Requested-With': 'XMLHttpRequest' }
  ];
  for (const pageUrl of pages) {
    for (const headers of headerSets) {
      try {
        const page = await fetch(pageUrl, { headers, signal: AbortSignal.timeout(10000) });
        if (!page.ok) continue;
        const html = await page.text();
        const match = html.match(/\/([a-z0-9]+)\/download\?t=([A-Za-z0-9._-]+)/);
        if (!match || match[1] !== id) continue;
        const resp = await fetch(`${SHARE_BASE}/${id}/download?t=${match[2]}`, {
          headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(10000)
        });
        const direct = resp.headers.get && resp.headers.get('hx-redirect');
        if (direct && /^https:\/\//.test(direct)) return direct;
      } catch {}
    }
  }
  return null;
}

// Checagem rápida de link usada pelo painel admin. Range curto evita baixar
// o arquivo inteiro; 200/206 com content-type que não seja HTML = link vivo.
async function checkFfastLink(url, timeoutMs = 8000) {
  try {
    const r = await fetch(url, {
      headers: { Range: 'bytes=0-15' },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs)
    });
    const contentType = r.headers.get('content-type') || '';
    const ok = (r.status === 200 || r.status === 206) && !/text\/html/i.test(contentType);
    return {
      ok,
      status: r.status,
      contentType,
      kind: /audio|octet-stream/i.test(contentType) ? 'audio' : 'page'
    };
  } catch (err) {
    return { ok: false, status: 0, error: String(err.message || err) };
  }
}

// PUT com stream de disco, sem carregar o arquivo inteiro em memória.
function putFile(urlStr, { filePath, accountId, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let size;
    try { size = fs.statSync(filePath).size; } catch (err) { return reject(err); }
    if (!size) return reject(new Error('arquivo vazio'));

    const url = new URL(urlStr);
    const headers = {
      'Content-Type': 'application/octet-stream',
      'Content-Length': size,
      'User-Agent': 'addon-palv-fuckingfast/1.0',
      Accept: 'application/json'
    };
    if (accountId) headers.Authorization = `Bearer ${accountId}`;

    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      try { readStream.destroy(); } catch {}
      req.destroy(err);
      reject(err);
    };

    const req = https.request(url, { method: 'PUT', headers, timeout: timeoutMs }, res => {
      const chunks = [];
      let length = 0;
      res.on('data', chunk => {
        length += chunk.length;
        if (length > 1024 * 1024) return fail(new Error('resposta da fuckingfast muito grande'));
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (settled) return;
        settled = true;
        try { resolve(parseResponse(res.statusCode, Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { reject(err); }
      });
    });
    req.on('timeout', () => fail(new Error(`timeout no upload após ${timeoutMs}ms`)));
    req.on('error', err => { if (!settled) { settled = true; reject(err); } });

    const readStream = fs.createReadStream(filePath);
    readStream.on('error', fail);
    readStream.pipe(req);
  });
}

class FuckingfastService {
  constructor(options = {}) {
    this.log = options.logger || console;
    this.base = String(options.base || process.env.FF_UPLOAD_BASE || DEFAULT_BASE).replace(/\/+$/, '');
    this.accountId = String(options.accountId || process.env.FF_ACCOUNT_ID || '').trim();
    this.timeoutMs = envInt('FF_UPLOAD_TIMEOUT_MS', 30 * 60 * 1000, 60000, 4 * 60 * 60 * 1000);
    this.statePath = options.statePath || process.env.FF_STATE_PATH || path.join(__dirname, '..', 'data', 'fuckingfast_state.json');
    this.state = this._loadState();
  }

  get shareBase() { return SHARE_BASE; }

  _loadState() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      return {
        version: 1,
        files: raw.files && typeof raw.files === 'object' ? raw.files : {},
        lastRunAt: Number(raw.lastRunAt) || 0,
        runs: Array.isArray(raw.runs) ? raw.runs.slice(-30) : []
      };
    } catch {
      return { version: 1, files: {}, lastRunAt: 0, runs: [] };
    }
  }

  _saveState() {
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(this.statePath, 0o600); } catch {}
  }

  getFile(key) { return this.state.files[String(key)] || null; }
  list() { return Object.values(this.state.files).sort((a, b) => b.uploadedAt - a.uploadedAt); }

  async upload(filePath, options = {}) {
    const fileName = safeFileName(options.name || path.basename(filePath));
    let endpoint = `${this.base}/${encodeURIComponent(fileName)}`;
    if (options.caption) {
      const note = Buffer.from(String(options.caption).slice(0, 400)).toString('base64');
      endpoint += `?note=${encodeURIComponent(note)}`;
    }
    const data = await putFile(endpoint, {
      filePath,
      accountId: this.accountId,
      timeoutMs: options.timeoutMs || this.timeoutMs
    });
    const key = String(options.key || `${data.id}`);
    const previous = this.state.files[key];
    const directUrl = options.resolveDirect === false
      ? ((previous && previous.directUrl) || '')
      : (await resolveDirectUrl(data.id)) || '';
    const record = {
      key,
      id: data.id,
      url: `${SHARE_BASE}/${data.id}`,
      directUrl,
      directUrlAt: directUrl ? Date.now() : (previous && previous.directUrlAt) || 0,
      name: data.name || fileName,
      size: Number(data.size) || (previous && previous.size) || 0,
      expiry: data.expiry || '',
      sha256: data.sha256 || '',
      caption: String(options.caption || '').slice(0, 500),
      channelIndex: options.channelIndex !== undefined ? Number(options.channelIndex) : (previous ? previous.channelIndex : null),
      channel: options.channel || (previous ? previous.channel : ''),
      messageId: options.messageId !== undefined ? Number(options.messageId) : (previous ? previous.messageId : null),
      format: options.format || (previous ? previous.format : ''),
      source: options.source || (previous ? previous.source : ''),
      uploadedAt: Date.now(),
      history: [{ url: `${SHARE_BASE}/${data.id}`, directUrl, at: Date.now() }, ...((previous && previous.history) || [])].slice(0, 8)
    };
    this.state.files[key] = record;
    this._saveState();
    return record;
  }

  recordRun(summary) {
    this.state.lastRunAt = Date.now();
    this.state.runs.unshift({ ...summary, at: Date.now() });
    this.state.runs = this.state.runs.slice(0, 30);
    this._saveState();
  }

  get status() {
    return {
      configured: Boolean(this.accountId) || true,
      account: this.accountId ? 'bearer' : 'anonymous',
      files: Object.keys(this.state.files).length,
      lastRunAt: this.state.lastRunAt || null,
      statePath: this.statePath
    };
  }
}

// Resolvedor usado dentro do gateway (server.js). A lista pré-aquecida é o
// state do cron; se o trackId não estiver nela, faz download sob demanda do
// MTProto, envia para a fuckingfast e grava na lista para a próxima requisição.
class FuckingfastResolver {
  constructor(options = {}) {
    this.log = options.logger || console;
    this.telegram = options.telegram;
    this.enabled = Boolean(this.telegram && this.telegram.enabled);
    this.service = options.service || createFuckingfastService({ logger: this.log });
    this.maxBytes = envInt('TELEGRAM_MAX_FILE_MB', 4096, 1, 4096) * 1024 * 1024;
    this.allowedUserIds = new Set(
      String(process.env.TELEGRAM_ALLOWED_USER_IDS || '')
        .split(',').map(s => s.trim()).filter(Boolean)
    );
    this.inflight = new Map();
    this.stateMtime = 0;
    this._reloadIfChanged();
  }

  // Fail closed: sem whitelist configurada, ninguém usa o mirror.
  isAllowedUser(userId) {
    if (!this.allowedUserIds.size) return false;
    const id = String(userId || '').trim();
    if (!/^\d+$/.test(id)) return false;
    return this.allowedUserIds.has(id);
  }

  _reloadIfChanged() {
    try {
      const mtime = fs.statSync(this.service.statePath).mtimeMs;
      if (mtime !== this.stateMtime) {
        this.service.state = this.service._loadState();
        this.stateMtime = mtime;
      }
    } catch {}
  }

  _fresh(rec) {
    if (!rec || !rec.url) return false;
    if (rec.expiry && Date.parse(rec.expiry) - 60 * 60 * 1000 < Date.now()) return false;
    return Date.now() - (rec.uploadedAt || 0) < 6 * 86400000;
  }

  _view(rec) {
    const directFresh = rec.directUrl && Date.now() - (rec.directUrlAt || 0) < DIRECT_TTL_MS;
    return {
      key: rec.key,
      url: directFresh ? rec.directUrl : rec.url,
      shareUrl: rec.url,
      directUrl: directFresh ? rec.directUrl : '',
      name: rec.name,
      size: rec.size,
      expiry: rec.expiry,
      mirror: 'fuckingfast',
      uploadedAt: rec.uploadedAt
    };
  }

  list() {
    this._reloadIfChanged();
    return this.service.list();
  }

  async resolveByKey(key) {
    this._reloadIfChanged();
    const rec = this.service.getFile(key);
    if (!rec) throw new Error(`entrada não encontrada: ${key}`);
    const direct = await resolveDirectUrl(rec.id);
    if (direct) {
      rec.directUrl = direct;
      rec.directUrlAt = Date.now();
      this.service.state.files[key] = rec;
      this.service._saveState();
    }
    return { ok: Boolean(direct), direct, key };
  }

  async checkByKey(key) {
    this._reloadIfChanged();
    const rec = this.service.getFile(key);
    if (!rec) return { ok: false, error: 'entrada não encontrada', key };
    const directFresh = rec.directUrl && Date.now() - (rec.directUrlAt || 0) < DIRECT_TTL_MS;
    const target = directFresh ? rec.directUrl : rec.url;
    const result = await checkFfastLink(target);
    return { ...result, key, target, name: rec.name, expiry: rec.expiry, used: directFresh ? 'direct' : 'page' };
  }

  // Força reenvio de uma entrada da lista (botão Renovar no admin).
  async refreshByKey(key) {
    this._reloadIfChanged();
    const rec = this.service.getFile(key);
    if (!rec) throw new Error(`entrada não encontrada: ${key}`);
    const channel = this.telegram.channels[rec.channelIndex];
    if (!channel) throw new Error(`canal ${rec.channelIndex} não existe mais`);
    return this._mirror({
      key: rec.key, c: rec.channelIndex, m: rec.messageId, f: rec.format, channel
    });
  }

  get(trackId) {
    if (!this.enabled) return null;
    const decoded = this.telegram.decodeTrackId(trackId);
    if (!decoded) return null;
    this._reloadIfChanged();
    const rec = this.service.getFile(decoded.key);
    return rec && this._fresh(rec) ? this._view(rec) : null;
  }

  async ensureByTrackId(trackId) {
    if (!this.enabled) return null;
    const decoded = this.telegram.decodeTrackId(trackId);
    if (!decoded) return null;
    this._reloadIfChanged();
    const current = this.service.getFile(decoded.key);
    if (current && this._fresh(current)) return this._view(current);
    if (this.inflight.has(decoded.key)) return this.inflight.get(decoded.key);

    const task = this._mirror(decoded)
      .then(rec => this._view(rec))
      .catch(err => {
        this.log.warn?.('[FFAST] falha no mirror sob demanda:', err.message);
        return current && this._fresh(current) ? this._view(current) : null;
      })
      .finally(() => this.inflight.delete(decoded.key));
    this.inflight.set(decoded.key, task);
    return task;
  }

  async _mirror(decoded) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-ondemand-'));
    try {
      const dl = await downloadTelegramDocument(this.telegram, decoded.channel, decoded.m, {
        tmpDir,
        maxBytes: this.maxBytes
      });
      const record = await this.service.upload(dl.filePath, {
        key: decoded.key,
        name: dl.name,
        caption: dl.caption,
        channelIndex: decoded.c,
        channel: decoded.channel.raw,
        messageId: decoded.m,
        format: decoded.f,
        source: `telegram:${decoded.c}:${decoded.m}`
      });
      this.log.info?.('[FFAST] mirror criado', { key: decoded.key, name: record.name, bytes: record.size });
      return record;
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }

  get status() {
    return {
      enabled: this.enabled,
      allowedUsers: this.allowedUserIds.size,
      files: Object.keys(this.service.state.files).length
    };
  }
}

function createFuckingfastService(options) {
  return new FuckingfastService(options);
}

function createFuckingfastResolver(options) {
  return new FuckingfastResolver(options);
}

module.exports = {
  createFuckingfastService, FuckingfastService, createFuckingfastResolver,
  FuckingfastResolver, resolveDirectUrl, checkFfastLink, safeFileName, SHARE_BASE
};
