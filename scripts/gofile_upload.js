'use strict';

// Uso:
//   node scripts/gofile_upload.js upload <arquivo> [--name=...] [--mime=...]
//   node scripts/gofile_upload.js list
//   node scripts/gofile_upload.js maintain [--days=7] [--source-dir=...]
//   node scripts/gofile_upload.js delete <contentId>
//
// GOFILE_TOKEN / GOFILE_FOLDER_ID / GOFILE_REGION podem vir do .env ou ser
// criados automaticamente na primeira chamada (conta guest, salva em 0600).

const fs = require('node:fs');
const path = require('node:path');
const { createGofileService } = require('../src/gofile_service.js');

const ENV_PATH = path.join(__dirname, '..', '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i > 0) {
      const key = t.slice(0, i).trim();
      const value = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}

function arg(name, fallback = '') {
  const prefix = `--${name}=`;
  const found = process.argv.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function out(obj) { console.log(JSON.stringify(obj, null, 2)); }

(async () => {
  const [command, target] = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const svc = createGofileService({ logger: console });

  if (command === 'status') return out(svc.status);

  if (command === 'upload') {
    if (!target) throw new Error('informe o caminho do arquivo');
    const rec = await svc.upload(target, {
      fileName: arg('name') || path.basename(target),
      mimeType: arg('mime') || undefined,
      folderId: arg('folder-id') || undefined
    });
    return out(rec);
  }

  if (command === 'list') return out(svc.list());

  if (command === 'maintain') {
    return out(await svc.maintain({
      days: parseInt(arg('days', '7'), 10),
      sourceDir: arg('source-dir') || undefined
    }));
  }

  if (command === 'delete') {
    if (!target) throw new Error('informe o contentId');
    return out({ deleted: await svc.delete(target) });
  }

  console.log('Comandos: status | upload <arquivo> | list | maintain [--days=7] | delete <contentId>');
})().catch(err => {
  console.error('ERRO:', err.message);
  process.exit(1);
});
