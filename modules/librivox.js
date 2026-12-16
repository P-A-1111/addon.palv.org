'use strict';

// LibriVox module: public-domain audiobooks via the LibriVox API.
// Restored from the pre-cleanup module set, rewritten readable.

const API_BASE = 'https://librivox.org/api/feed/audiobooks';

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(6000)
  });
  if (!res.ok) throw new Error('LibriVox request failed: HTTP ' + res.status);
  return res.json();
}

function firstFileUrl(book) {
  const files = (book && Array.isArray(book.files)) ? book.files : [];
  return (files[0] && files[0].url) || book.url_zip_file || '';
}

function buildTrack(book) {
  return {
    id: 'librivox_' + book.id,
    title: book.title || 'Unknown',
    artist: 'LibriVox volunteers',
    album: book.title || '',
    duration: Number.parseInt(book.totaltime || '0', 10) || 0,
    coverUrl: '',
    format: 'mp3',
    audioQuality: 'STANDARD',
    qualities: ['STANDARD'],
    audioModes: ['STEREO'],
    source: 'librivox',
    license: 'Public Domain',
    streamUrl: firstFileUrl(book)
  };
}

async function searchTracks(query, limit) {
  const q = String(query || '').trim();
  const max = Math.max(1, Math.min(Number(limit) || 20, 50));
  if (!q) return { tracks: [], total: 0 };
  const data = await fetchJson(API_BASE + '/?format=json&search=' + encodeURIComponent(q) + '&limit=' + max);
  const tracks = (data && Array.isArray(data.books) ? data.books : []).map(buildTrack);
  return { tracks, total: tracks.length };
}

async function getTrackStreamUrl(id) {
  const bookId = String(id || '').replace(/^librivox_/, '');
  if (!/^\d+$/.test(bookId)) return null;
  const data = await fetchJson(API_BASE + '/?format=json&id=' + bookId);
  const book = data && Array.isArray(data.books) ? data.books[0] : null;
  if (!book) return null;
  return { streamUrl: firstFileUrl(book), track: buildTrack(book), quality: 'Standard MP3 (public domain)' };
}

module.exports = { searchTracks, getTrackStreamUrl };
