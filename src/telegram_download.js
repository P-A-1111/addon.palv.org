'use strict';

// Download de um documento MTProto para arquivo temporário. Usado tanto pelo
// cron semanal (scripts/fuckingfast_upload.js) quanto pelo resolvedor sob demanda
// do gateway. Nada é escrito no repositório, só no diretório temporário.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { finished } = require('node:stream/promises');

let bigInt;
try { bigInt = require('big-integer'); } catch (err) {
  throw new Error(`big-integer indisponível: ${err.message}`);
}

const CHUNK = 512 * 1024;

function fileNameOf(document, message) {
  const attrs = Array.isArray(document && document.attributes) ? document.attributes : [];
  const attr = attrs.find(a => a && a.fileName);
  if (attr && attr.fileName) return String(attr.fileName);
  return `tg_audio_${(message && message.id) || 'file'}`;
}

async function fetchMessage(tg, channel, messageId) {
  const entity = await tg._getEntity(channel);
  if (!entity) throw new Error(`canal não resolvido: ${channel.raw}`);
  const messages = await tg.client.getMessages(entity, { ids: [Number(messageId)] });
  const msg = (messages || []).find(m => m && m.id === Number(messageId));
  if (!msg || !msg.media || !msg.media.document) {
    throw new Error(`documento ${messageId} não encontrado em ${channel.raw}`);
  }
  return msg;
}

async function downloadTelegramDocument(tg, channel, messageId, options = {}) {
  const tmpDir = options.tmpDir || os.tmpdir();
  const maxBytes = options.maxBytes || 4096 * 1024 * 1024;
  const tag = `${channel.index}_${messageId}`;
  const target = path.join(tmpDir, `${tag}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  let msg = await fetchMessage(tg, channel, messageId);
  const size = Number(msg.media.document.size) || 0;
  if (!size || size > maxBytes) {
    throw new Error(`documento fora do limite de tamanho (${Math.round(size / 1048576)} MB)`);
  }

  let iterator = null;
  let written = 0;

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      written = 0;
      const ws = fs.createWriteStream(target);
      try {
        iterator = tg.client.iterDownload({
          file: msg.media,
          offset: bigInt(0),
          requestSize: CHUNK,
          chunkSize: CHUNK
        });
        for await (const chunk of iterator) {
          written += chunk.length;
          if (written > maxBytes) throw new Error('download excedeu o limite de tamanho');
          if (!ws.write(chunk)) await once(ws, 'drain');
        }
        ws.end();
        await finished(ws);
        return {
          filePath: target,
          bytes: written,
          name: fileNameOf(msg.media.document, msg),
          caption: String(msg.message || msg.text || ''),
          document: msg.media.document
        };
      } catch (err) {
        ws.destroy();
        try { fs.unlinkSync(target); } catch {}
        const text = String((err && err.message) || err);
        if (attempt === 0 && /FILE_?REFERENCE|FILEREF/i.test(text)) {
          msg = await fetchMessage(tg, channel, messageId);
          continue;
        }
        throw err;
      } finally {
        if (iterator) {
          try { await iterator.close(); } catch {}
          iterator = null;
        }
      }
    }
    throw new Error('falha no download após atualizar referência');
  } catch (err) {
    try { fs.unlinkSync(target); } catch {}
    throw err;
  }
}

function cleanDownload(file) {
  try { fs.unlinkSync(file); } catch {}
}

module.exports = { downloadTelegramDocument, cleanDownload, fileNameOf, fetchMessage };
