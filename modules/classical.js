'use strict';

// Classical Archive module: full FLAC files from Internet Archive items.
// Quality is reported as plain lossless; hi-res is never claimed here
// because this module does not verify sample rate or bit depth.

const ARCHIVE = 'https://archive.org';

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(6000)
  });
  if (!res.ok) throw new Error('Archive request failed: HTTP ' + res.status);
  return res.json();
}

function trackId(identifier, fileName) {
  return 'classical:' + encodeURIComponent(identifier + '|' + fileName);
}

function parseTrackId(id) {
  const raw = String(id || '').replace(/^classical[:_]/, '');
  let decoded = '';
  try { decoded = decodeURIComponent(raw); } catch { return null; }
  const sep = decoded.indexOf('|');
  if (sep <= 0) return null;
  return { identifier: decoded.slice(0, sep), fileName: decoded.slice(sep + 1) };
}

async function searchTracks(query, limit) {
  const q = String(query || '').trim();
  const max = Math.max(1, Math.min(Number(limit) || 20, 50));
  if (!q) return { tracks: [], total: 0 };

  const search = encodeURIComponent('mediatype:(audio) AND format:(Flac) AND (' + q + ')');
  const data = await fetchJson(
    ARCHIVE + '/advancedsearch.php?q=' + search +
    '&fl[]=identifier&fl[]=title&fl[]=creator&rows=' + Math.min(max, 10) + '&output=json'
  );
  const docs = (data && data.response && Array.isArray(data.response.docs)) ? data.response.docs : [];
  const tracks = [];

  await Promise.allSettled(docs.map(async (doc) => {
    if (!doc.identifier || tracks.length >= max) return;
    const meta = await fetchJson(ARCHIVE + '/metadata/' + encodeURIComponent(doc.identifier));
    const files = (meta && Array.isArray(meta.files)) ? meta.files : [];
    const artist = Array.isArray(doc.creator) ? doc.creator.join(', ') : (doc.creator || 'Unknown artist');
    for (const file of files) {
      if (tracks.length >= max) break;
      if (!file || typeof file.name !== 'string' || !file.name.toLowerCase().endsWith('.flac')) continue;
      const duration = Math.round(Number.parseFloat(file.length || '0'));
      if (!(duration > 20)) continue;
      tracks.push({
        id: trackId(doc.identifier, file.name),
        title: String(file.title || file.name.replace(/\.flac$/i, '')).replace(/_/g, ' '),
        artist,
        album: doc.title || 'Classical Archive',
        duration,
        coverUrl: ARCHIVE + '/services/img/' + encodeURIComponent(doc.identifier),
        qualities: ['LOSSLESS'],
        audioModes: ['STEREO'],
        format: 'flac'
      });
    }
  }));

  return { tracks: tracks.slice(0, max), total: tracks.length };
}

async function getTrackStreamUrl(id) {
  const parsed = parseTrackId(id);
  if (!parsed || !parsed.fileName.toLowerCase().endsWith('.flac')) {
    throw new Error('Unknown classical track id');
  }
  const meta = await fetchJson(ARCHIVE + '/metadata/' + encodeURIComponent(parsed.identifier));
  const files = (meta && Array.isArray(meta.files)) ? meta.files : [];
  const file = files.find((f) => f && f.name === parsed.fileName);
  if (!file) throw new Error('FLAC file not found in Archive item');

  const streamUrl = ARCHIVE + '/download/' +
    encodeURIComponent(parsed.identifier) + '/' + encodeURIComponent(parsed.fileName);
  return {
    streamUrl,
    track: {
      id: String(id),
      title: String(file.title || parsed.fileName.replace(/\.flac$/i, '')).replace(/_/g, ' '),
      artist: 'Classical Archive',
      album: 'Classical Archive',
      duration: Math.round(Number.parseFloat(file.length || '0')),
      coverUrl: ARCHIVE + '/services/img/' + encodeURIComponent(parsed.identifier),
      qualities: ['LOSSLESS'],
      audioModes: ['STEREO'],
      format: 'flac'
    },
    quality: 'Lossless FLAC (Internet Archive item; sample rate not verified)'
  };
}

module.exports = { searchTracks, getTrackStreamUrl };
