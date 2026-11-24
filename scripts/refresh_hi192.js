/**
 * Gera config/hi192.json: catálogo estático de FLAC 24-bit/192 kHz verificados
 * por cabeçalho STREAMINFO no Internet Archive. Rode com `npm run refresh-hi192`.
 *
 * O objetivo é evitar advancedsearch.php no caminho crítico do /search: a busca
 * do BitChord consulta só este arquivo, com zero chamadas externas.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'config', 'hi192.json');
const UA = 'Mozilla/5.0 (compatible; BitChordHi192Catalog/1.0)';
const SEARCHES = [
  'format:Flac AND "192 kHz"',
  'format:Flac AND "192khz"',
  'format:Flac AND "24-bit/192"'
];
const MAX_ITEMS = 20;
const MAX_FILES_PER_ITEM = 4;
// Itens musicais já verificados por STREAMINFO em execuções anteriores.
// Mantidos no catálogo mesmo quando a busca do Archive muda de ordem.
const PINNED_IDS = [
  'carlos-chavez-henryk-szeryng-osn-violin-concerto-chaconne-1968-24-bit192-khz',
  'groundhog2017-09-17.litzenberger.sbd.akg414.flac24192'
];
// Filtro semântico anti-ruído: o Archive indexa audiolivros/palestras como audio.
const NON_MUSIC = /\b(audiobook|audio book|podcast|lecture|sermon|sutra|bible|course|interview|reading)\b/i;

async function json(url, timeout = 10000) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(timeout)
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function flacHeader(b) {
  if (!b || b.length < 32) return null;
  if (b[0] !== 0x66 || b[1] !== 0x4c || b[2] !== 0x61 || b[3] !== 0x43) return null;
  if (b[4] !== 0x00) return null; // STREAMINFO
  return {
    sampleRate: (b[18] << 12) | (b[19] << 4) | (b[20] >> 4),
    bitDepth: (((b[20] & 0x01) << 4) | (b[21] >> 4)) + 1
  };
}

async function probe(url) {
  const r = await fetch(url, {
    headers: { Range: 'bytes=0-63', 'User-Agent': UA },
    redirect: 'follow',
    signal: AbortSignal.timeout(10000)
  });
  if (r.status !== 200 && r.status !== 206) return null;
  const b = Buffer.from(await r.arrayBuffer());
  return flacHeader(b.subarray(0, 64));
}

(async () => {
  const identifiers = new Set();
  for (const q of SEARCHES) {
    try {
      const d = await json(`https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}&fl%5B%5D=identifier&rows=25&page=1&output=json`);
      for (const doc of (d?.response?.docs || [])) if (doc.identifier) identifiers.add(doc.identifier);
    } catch (e) {
      console.error(`[search] ${q}: ${e.message}`);
    }
  }

  const ids = [...PINNED_IDS, ...[...identifiers].filter(id => !PINNED_IDS.includes(id))].slice(0, MAX_ITEMS);
  console.log(`[catalog] ${ids.length} itens candidatos`);
  const items = [];

  for (const id of ids) {
    let meta;
    try {
      meta = await json(`https://archive.org/metadata/${encodeURIComponent(id)}`);
    } catch (e) {
      console.error(`[metadata] ${id}: ${e.message}`);
      continue;
    }
    const m = meta?.metadata || {};
    const label = [m.title, m.album, ...(Array.isArray(m.creator) ? m.creator : [m.creator])]
      .filter(Boolean).join(' ');
    if (NON_MUSIC.test(label)) {
      console.log(`[skip] ${id} (não musical)`);
      continue;
    }
    const files = (meta?.files || [])
      .filter(f => typeof f.name === 'string' && /\.flac$/i.test(f.name))
      .slice(0, MAX_FILES_PER_ITEM);
    if (!files.length) continue;

    const node = meta?.d1 || 'ia801504.us.archive.org';
    const dir = meta?.dir || `/28/items/${id}`;
    const probes = await Promise.all(files.map(async f => {
      const url = `https://${node}${dir}/${encodeURIComponent(f.name)}`;
      try {
        return { f, url, h: await probe(url) };
      } catch {
        return { f, url, h: null };
      }
    }));

    const verified = probes.filter(x => x.h && x.h.sampleRate >= 192000 && x.h.bitDepth >= 24);
    if (!verified.length) {
      console.log(`[skip] ${id} (melhor: ${Math.max(0, ...probes.map(x => x.h?.sampleRate || 0))} Hz)`);
      continue;
    }

    const tracks = verified.map(({ f, h }) => ({
      file: f.name,
      title: String(f.title || f.name.replace(/\.flac$/i, '').replace(/[_-]+/g, ' ')).trim(),
      duration: Math.round(parseFloat(f.length || '0')) || 0,
      sampleRate: h.sampleRate,
      bitDepth: h.bitDepth
    }));

    items.push({
      id,
      title: String(m.title || tracks[0].title || id),
      artist: Array.isArray(m.creator) ? m.creator.join(', ') : String(m.creator || ''),
      album: String(m.album || m.title || ''),
      node: node,
      dir: dir,
      fallbackUrl: `https://archive.org/download/${id}/`,
      artworkURL: `https://archive.org/services/img/${encodeURIComponent(id)}`,
      sampleRate: verified[0].h.sampleRate,
      bitDepth: verified[0].h.bitDepth,
      tracks
    });
    console.log(`[ok] ${id} -> ${tracks.length} faixas ${verified[0].h.sampleRate}/${verified[0].h.bitDepth}`);
  }

  const catalog = {
    updatedAt: new Date().toISOString().slice(0, 10),
    source: 'archive.org',
    note: 'FLAC 24-bit/192 kHz confirmados por STREAMINFO. Atualizar com npm run refresh-hi192.',
    items
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
  console.log(`[catalog] ${items.length} itens, ${items.reduce((n, i) => n + i.tracks.length, 0)} faixas -> ${OUT}`);
})().catch(e => {
  console.error('[catalog] falha:', e);
  process.exitCode = 1;
});
