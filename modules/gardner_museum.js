'use strict';

// Gardner Museum Calderwood Hall module: full audio files from Internet Archive items.
// Restored from the pre-cleanup module set, rewritten readable instead of
// obfuscated. Quality is reported from the delivered file extension only;
// hi-res is never claimed without proof from the file itself.

const ARCHIVE = 'https://archive.org';
const PREFIX = 'gardner_museum_';
const COLLECTION_QUERY = "(creator:(\"gardner museum\" OR \"isabella stewart gardner\") OR subject:(\"gardner museum\"))";
const ALBUM = "Gardner Museum";

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(6000)
  });
  if (!res.ok) throw new Error('Archive request failed: HTTP ' + res.status);
  return res.json();
}

function audioFiles(files) {
  return (Array.isArray(files) ? files : []).filter((file) =>
    file && typeof file.name === 'string' && /\.(flac|mp3|ogg|opus|m4a|wav)$/i.test(file.name));
}

function pickFile(files) {
  const audio = audioFiles(files);
  return audio.find((f) => /\.flac$/i.test(f.name)) || audio[0] || null;
}

function buildTrack(doc, file) {
  const isFlac = /\.flac$/i.test(file.name);
  const creator = Array.isArray(doc.creator) ? doc.creator.join(', ') : doc.creator;
  return {
    id: PREFIX + doc.identifier,
    title: String(file.title || doc.title || file.name).replace(/_/g, ' '),
    artist: creator || 'Unknown artist',
    album: doc.title || ALBUM,
    duration: Math.round(Number.parseFloat(file.length || '0')) || 0,
    coverUrl: ARCHIVE + '/services/img/' + encodeURIComponent(doc.identifier),
    format: isFlac ? 'flac' : 'mp3',
    audioQuality: isFlac ? 'LOSSLESS' : 'HIGH',
    qualities: isFlac ? ['LOSSLESS', 'HIGH'] : ['HIGH'],
    audioModes: ['STEREO'],
    source: 'gardner_museum'
  };
}

async function searchTracks(query, limit) {
  const q = String(query || '').trim().replace(/["\\]/g, ' ');
  const max = Math.max(1, Math.min(Number(limit) || 20, 50));
  if (!q) return { tracks: [], total: 0 };
  const search = COLLECTION_QUERY + ' AND (format:FLAC OR format:"VBR MP3" OR mediatype:audio) AND (' + q + ')';
  const data = await fetchJson(
    ARCHIVE + '/advancedsearch.php?q=' + encodeURIComponent(search) +
    '&fl[]=identifier&fl[]=title&fl[]=creator&rows=' + max + '&output=json'
  );
  const docs = (data && data.response && Array.isArray(data.response.docs)) ? data.response.docs : [];
  const tracks = [];
  await Promise.allSettled(docs.map(async (doc) => {
    if (!doc.identifier || tracks.length >= max) return;
    const meta = await fetchJson(ARCHIVE + '/metadata/' + encodeURIComponent(doc.identifier));
    const file = pickFile(meta && meta.files);
    if (file) tracks.push(buildTrack(doc, file));
  }));
  return { tracks: tracks.slice(0, max), total: Math.min(tracks.length, max) };
}

async function getTrackStreamUrl(id) {
  const identifier = String(id || '').replace(new RegExp('^' + PREFIX), '');
  if (!identifier) return null;
  const meta = await fetchJson(ARCHIVE + '/metadata/' + encodeURIComponent(identifier));
  const file = pickFile(meta && meta.files);
  if (!file) return null;
  const isFlac = /\.flac$/i.test(file.name);
  const doc = (meta && meta.metadata) || { identifier };
  return {
    streamUrl: ARCHIVE + '/download/' + encodeURIComponent(identifier) + '/' + encodeURIComponent(file.name),
    track: buildTrack({ ...doc, identifier }, file),
    quality: isFlac ? 'Lossless FLAC (Internet Archive file)' : 'MP3 (Internet Archive file)'
  };
}

module.exports = { searchTracks, getTrackStreamUrl };
