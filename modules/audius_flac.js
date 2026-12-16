'use strict';

// Audius (legacy module id) module: independent artists on Audius, via its public API.
// Restored from the pre-cleanup module set, rewritten readable instead of
// obfuscated. Audius streams are not lossless; no FLAC/hi-res claim here.

const API_BASE = 'https://discoveryprovider.audius.co/v1';

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(6000)
  });
  if (!res.ok) throw new Error('Audius request failed: HTTP ' + res.status);
  return res.json();
}

function buildTrack(track) {
  const user = track.user || {};
  const artwork = track.artwork || user.profile_picture || {};
  return {
    id: 'audius_flac_' + track.id,
    title: track.title || 'Unknown',
    artist: user.name || user.handle || 'Unknown artist',
    album: track.genre || '',
    duration: track.duration || 0,
    coverUrl: artwork['480x480'] || artwork['150x150'] || '',
    format: 'mp3',
    audioQuality: 'HIGH',
    qualities: ['HIGH'],
    audioModes: ['STEREO'],
    source: 'audius_flac',
    streamUrl: API_BASE + '/tracks/' + track.id + '/stream?app_name=palv-addon'
  };
}

async function searchTracks(query, limit) {
  const q = String(query || '').trim();
  const max = Math.max(1, Math.min(Number(limit) || 20, 50));
  if (!q) return { tracks: [], total: 0 };
  const data = await fetchJson(
    API_BASE + '/tracks/search?query=' + encodeURIComponent(q) +
    '&limit=' + max + '&app_name=palv-addon'
  );
  const tracks = (data && Array.isArray(data.data) ? data.data : []).map(buildTrack);
  return { tracks, total: tracks.length };
}

async function getTrackStreamUrl(id) {
  const trackId = String(id || '').replace(/^audius_flac_/, '');
  if (!trackId) return null;
  const data = await fetchJson(API_BASE + '/tracks/' + encodeURIComponent(trackId) + '?app_name=palv-addon');
  const track = data && data.data;
  if (!track) return null;
  return {
    streamUrl: API_BASE + '/tracks/' + encodeURIComponent(trackId) + '/stream?app_name=palv-addon',
    track: buildTrack(track),
    quality: 'High (Audius stream, not lossless)'
  };
}

module.exports = { searchTracks, getTrackStreamUrl };
