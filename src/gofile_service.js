'use strict';

// Uploader genérico para GoFile. Não conhece Telegram, não baixa nada sozinho:
// recebe um arquivo local (temporário) e devolve o link de download/stream.
// O token da conta e o histórico de uploads ficam em data/gofile_state.json (0600).

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const API_BASE = 'https://api.gofile.io';
const DEFAULT_REGION = '';

const MIME_BY_EXT = {
  '.REDACTED': 'audio/REDACTED',
  '.m4a': 'audio/mp4',
  '.REDACTED': 'audio/REDACTED',
  '.mkv': 'audio/x-matroska',
  '.mka': 'audio/x-matroska',
  '.eac3': 'audio/eac3',
  '.ac3': 'audio/ac3',
  '.REDACTED': 'audio/REDACTED',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.aac': 'audio/aac',
  '.zip': 'application/zip'
};

function envInt(name, fallback, min, max) {
  const n = parseInt(process.env[name] || '', 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function safeFileName(name) {
  const base = path.basename(String(name || 'upload')).replace(/[^\x20-\x7e]/g, '_');
  return base.replace(/["\\]/g, '_').replace(/[\r\n]/g, '_').slice(0, 200) || 'upload';
}

function mimeFor(filePath, override) {
  if (override) return String(override);
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

// Envelope da API GoFile: sempre checa `status`, nem todo erro vem com HTTP != 200.
function parseEnvelope(statusCode, text) {
  let body;
  try { body = JSON.parse(text); } catch { body = null; }
  if (!body || typeof body !== 'object') {
    throw new Error(`resposta inválida da GoFile (HTTP ${statusCode})`);
  }
  if (body.status && body.status !== 'ok') {
    const err = new Error(`GoFile ${body.status}`);
    err.code = body.status;
    err.httpStatus = statusCode;
    throw err;
  }
  return body.data || {};
}

function requestJson(urlStr, { method = 'GET', token, body } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { Accept: 'application/json', 'User-Agent': 'addon-palv-gofile/1.0' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = https.request(url, { method, headers, timeout: 30000 }, res => {
      const chunks = [];
      let length = 0;
      res.on('data', chunk => {
        length += chunk.length;
        if (length > 2 * 1024 * 1024) return req.destroy(new Error('resposta GoFile muito grande'));
        chunks.push(chunk);
      });
      res.on('end', () => {
        try { resolve(parseEnvelope(res.statusCode, Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { reject(err); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout na API GoFile')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// Multipart escrito direto na socket: arquivo é transmitido por stream, sem
// carregar um álbum TrueHD de vários GB na memória.
function postFile(urlStr, { fields, file, token, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const boundary = `----GoFile${crypto.randomBytes(12).toString('hex')}`;
    const parts = [];
    for (const [key, value] of Object.entries(fields || {})) {
      if (value === undefined || value === null || value === '') continue;
      const safeKey = String(key).replace(/[^\w-]/g, '_');
      parts.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${safeKey}"\r\n\r\n${String(value)}\r\n`
      ));
    }
    const fileName = safeFileName(file.fileName || path.basename(file.filePath));
    const mimeType = mimeFor(file.filePath, file.mimeType);
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`
    ));
    const head = Buffer.concat(parts);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    let size;
    try { size = fs.statSync(file.filePath).size; } catch (err) { return reject(err); }
    if (!size) return reject(new Error('arquivo vazio'));

    const headers = {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': head.length + size + tail.length,
      'User-Agent': 'addon-palv-gofile/1.0',
      Accept: 'application/json'
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      try { readStream.destroy(); } catch {}
      req.destroy(err);
      reject(err);
    };

    const req = https.request(url, { method: 'POST', headers, timeout: timeoutMs }, res => {
      const chunks = [];
      let length = 0;
      res.on('data', chunk => {
        length += chunk.length;
        if (length > 2 * 1024 * 1024) return fail(new Error('resposta de upload muito grande'));
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (settled) return;
        settled = true;
        try { resolve(parseEnvelope(res.statusCode, Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { reject(err); }
      });
    });
    req.on('timeout', () => fail(new Error(`timeout no upload após ${timeoutMs}ms`)));
    req.on('error', err => { if (!settled) { settled = true; reject(err); } });

    const readStream = fs.createReadStream(file.filePath);
    readStream.on('error', fail);
    req.write(head);
    readStream.pipe(req, { end: false });
    readStream.on('end', () => { if (!settled) req.end(tail); });
  });
}

function pickUrl(data) {
  return data.directLink || data.link || data.downloadPage ||
    (data.code ? `https://gofile.io/d/${data.code}` : null);
}

class GofileService {
  constructor(options = {}) {
    this.log = options.logger || console;
    this.region = String(options.region || process.env.GOFILE_REGION || DEFAULT_REGION).trim();
    this.token = String(options.token || process.env.GOFILE_TOKEN || '').trim();
    this.folderId = String(options.folderId || process.env.GOFILE_FOLDER_ID || '').trim();
    this.timeoutMs = envInt('GOFILE_UPLOAD_TIMEOUT_MS', 30 * 60 * 1000, 60000, 4 * 60 * 60 * 1000);
    this.statePath = options.statePath || path.join(__dirname, '..', 'data', 'gofile_state.json');
    this.state = this._loadState();
    if (!this.token && this.state.token) this.token = this.state.token;
    if (!this.folderId && this.state.folderId) this.folderId = this.state.folderId;
  }

  get uploadUrl() {
    const host = this.region ? `upload-${this.region}.gofile.io` : 'upload.gofile.io';
    return `https://${host}/uploadfile`;
  }

  _loadState() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      return {
        token: String(raw.token || ''),
        folderId: String(raw.folderId || ''),
        files: raw.files && typeof raw.files === 'object' ? raw.files : {}
      };
    } catch {
      return { token: '', folderId: '', files: {} };
    }
  }

  _saveState() {
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(this.statePath, 0o600); } catch {}
  }

  async ensureAccount() {
    if (this.token) return { token: this.token, folderId: this.folderId };
    const data = await requestJson(`${API_BASE}/accounts`, { method: 'POST', body: {} });
    if (!data.token) throw new Error('GoFile não devolveu token de conta');
    this.token = data.token;
    this.state.token = data.token;
    if (!this.folderId && data.rootFolder) {
      this.folderId = data.rootFolder;
      this.state.folderId = data.rootFolder;
    }
    this._saveState();
    this.log.info?.('[GoFile] conta guest criada e salva em', this.statePath);
    return { token: this.token, folderId: this.folderId };
  }

  async upload(filePath, options = {}) {
    const abs = path.resolve(filePath);
    if (!fs.existsSync(abs)) throw new Error(`arquivo não encontrado: ${abs}`);
    await this.ensureAccount();
    const fields = { token: this.token };
    if (this.folderId) fields.folderId = this.folderId;
    if (options.folderId) fields.folderId = options.folderId;
    const data = await postFile(this.uploadUrl, {
      fields,
      file: {
        filePath: abs,
        fileName: options.fileName || path.basename(abs),
        mimeType: options.mimeType
      },
      token: this.token,
      timeoutMs: options.timeoutMs || this.timeoutMs
    });
    const url = pickUrl(data);
    if (!url) throw new Error('GoFile não devolveu link de download');
    const key = String(data.id || data.code || safeFileName(options.fileName || path.basename(abs)));
    const record = {
      key,
      id: data.id || '',
      code: data.code || '',
      name: data.name || safeFileName(options.fileName || path.basename(abs)),
      size: Number(data.size) || fs.statSync(abs).size,
      url,
      downloadPage: data.downloadPage || '',
      createdAt: Date.now(),
      source: options.source || abs
    };
    this.state.files[key] = record;
    if (!this.folderId && data.parentFolder) {
      this.folderId = data.parentFolder;
      this.state.folderId = data.parentFolder;
    }
    this._saveState();
    return record;
  }

  async delete(contentId) {
    await this.ensureAccount();
    await requestJson(`${API_BASE}/contents`, {
      method: 'DELETE',
      token: this.token,
      body: { contentsId: String(contentId) }
    });
    for (const [key, rec] of Object.entries(this.state.files)) {
      if (rec.id === contentId || rec.key === contentId) delete this.state.files[key];
    }
    this._saveState();
    return true;
  }

  list() {
    return Object.values(this.state.files).sort((a, b) => b.createdAt - a.createdAt);
  }

  // Reenvia arquivos cuja cópia remota completou `days` dias. A fonte continua
  // no VPS só enquanto necessário; nada é enviado sem o arquivo local existir.
  async maintain({ sourceDir, days = 7 } = {}) {
    const threshold = Date.now() - Math.max(1, days) * 86400000;
    const out = [];
    for (const rec of this.list()) {
      if (rec.createdAt > threshold) continue;
      const source = rec.source && fs.existsSync(rec.source)
        ? rec.source
        : (sourceDir ? path.join(sourceDir, rec.name) : '');
      if (!source || !fs.existsSync(source)) {
        out.push({ key: rec.key, status: 'missing_source' });
        continue;
      }
      try {
        const fresh = await this.upload(source, { fileName: rec.name, source });
        if (rec.id) {
          try { await this.delete(rec.id); } catch (err) { this.log.warn?.('[GoFile] falha ao apagar antigo:', err.message); }
        }
        out.push({ key: fresh.key, status: 'reuploaded', url: fresh.url });
      } catch (err) {
        out.push({ key: rec.key, status: 'error', error: err.message });
      }
    }
    return out;
  }

  get status() {
    return {
      hasToken: Boolean(this.token),
      folderId: this.folderId || '',
      region: this.region || 'auto',
      files: Object.keys(this.state.files).length,
      statePath: this.statePath
    };
  }
}

function createGofileService(options) {
  return new GofileService(options);
}

module.exports = { createGofileService, GofileService, safeFileName, pickUrl, MIME_BY_EXT };
