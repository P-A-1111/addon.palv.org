/*
 * BitChord module — Soulseek (via slskd bridge)
 * P2P decentralized, no central server, redirect to local slskd instance
 * 
 * Requires: slskd running locally (http://localhost:5030)
 * Configuration: Set SLSKD_URL env var or use default
 */

(function () {
  'use strict';

  var SLSKD_URL = (typeof process !== 'undefined' && process.env && process.env.SLSKD_URL) || 'http://localhost:5030';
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

  function buildTrack(item) {
    return {
      id: 'soulseek_' + (item.id || item.hash || Math.random().toString(36).slice(2)),
      title: item.name || item.fileName || 'Unknown',
      artist: item.artist || item.user || 'Unknown',
      album: item.album || '',
      duration: parseInt(item.duration || item.size || '0', 10),
      artworkURL: '',
      format: item.extension || 'mp3',
      audioQuality: item.bitrate ? (item.bitrate >= 900 ? 'LOSSLESS' : 'HIGH') : 'STANDARD',
      source: 'soulseek',
      peer: item.username || item.peer,
      size: item.size
    };
  }

  module.exports.searchTracks = function (query, limit, context) {
    var q = String(query || '').trim();
    if (!q) return Promise.resolve({ tracks: [], total: 0 });
    var lim = Math.min(Math.max(Number(limit) || 20, 1), 100);
    var url = SLSKD_URL + '/api/search?query=' + encodeURIComponent(q) + '&limit=' + lim;
    return getJson(url).then(function (data) {
      var tracks = (data && data.results) ? data.results.map(buildTrack) : [];
      return { tracks: tracks, total: tracks.length };
    }).catch(function () { return { tracks: [], total: 0 }; });
  };

  module.exports.getTrackStreamUrl = function (id, quality, context) {
    var match = id.match(/^soulseek_(.+)$/);
    if (!match) return Promise.resolve(null);
    var searchId = match[1];
    var url = SLSKD_URL + '/api/download/' + encodeURIComponent(searchId);
    return getJson(url).then(function (data) {
      if (!data || !data.url) return null;
      return { streamUrl: data.url };
    }).catch(function () { return null; });
  };
})();