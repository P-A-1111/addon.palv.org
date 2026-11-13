/*
 * BitChord module — Audius (Decentralized, Solana)
 * Fully legal, independent artists, redirect-only
 * API: https://api.audius.co
 */

(function () {
  'use strict';

  var API_BASE = 'https://api.audius.co/v1';
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  var TIMEOUT_MS = 5000;

  function request(url, timeout) {
    var settled = false;
    var guard = new Promise(function (_, reject) {
      setTimeout(function () { if (!settled) reject(new Error('timeout')); }, timeout || TIMEOUT_MS);
    });
    var call = fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } })
      .then(function (v) { settled = true; return v; }, function (e) { settled = true; throw e; });
    return Promise.race([call, guard]);
  }

  function getJson(url) {
    return request(url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }

  function buildTrack(track) {
    var user = track.user || {};
    return {
      id: 'audius_' + track.track_id,
      title: track.title || 'Unknown',
      artist: user.name || user.handle || 'Unknown',
      album: track.playlist_name || '',
      duration: track.duration || 0,
      artworkURL: track.artwork || user.cover_photo || '',
      format: 'mp3',
      audioQuality: 'HIGH',
      streamUrl: API_BASE + '/tracks/' + track.track_id + '/stream',
      source: 'audius',
      license: 'Artist-authorized',
      permalink: track.permalink
    };
  }

  module.exports.searchTracks = function (query, limit, context) {
    var q = String(query || '').trim();
    if (!q) return Promise.resolve({ tracks: [], total: 0 });
    var lim = Math.min(Math.max(Number(limit) || 20, 1), 50);
    var url = API_BASE + '/tracks/search?query=' + encodeURIComponent(q) + '&limit=' + lim + '&offset=0';
    return getJson(url).then(function (data) {
      var tracks = (data && data.data) ? data.data.map(buildTrack) : [];
      return { tracks: tracks, total: tracks.length };
    }).catch(function () { return { tracks: [], total: 0 }; });
  };

  module.exports.getTrackStreamUrl = function (id, quality, context) {
    var match = id.match(/^audius_(.+)$/);
    if (!match) return Promise.resolve(null);
    var trackId = match[1];
    var url = API_BASE + '/tracks/' + trackId + '/stream';
    return request(url, 3000).then(function (r) {
      if (r.status >= 300 && r.status < 400) {
        var loc = r.headers.get('location');
        if (loc && loc.startsWith('http')) return { streamUrl: loc };
      }
      return { streamUrl: r.url };
    }).catch(function () { return null; });
  };
})();