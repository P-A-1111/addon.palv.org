/*
 * BitChord module — Free Music Archive (FMA)
 * Creative Commons / Public Domain, redirect-only
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://freemusicarchive.org/api/trackSearch';
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  var TIMEOUT_MS = 5000;

  function request(url) {
    var settled = false;
    var guard = new Promise(function (_, reject) {
      setTimeout(function () { if (!settled) reject(new Error('timeout')); }, TIMEOUT_MS);
    });
    var call = fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } })
      .then(function (v) { settled = true; return v; }, function (e) { settled = true; throw e; });
    return Promise.race([call, guard]);
  }

  function getJson(url) {
    return request(url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }

  function buildTrack(t) {
    return {
      id: 'fma_' + t.track_id,
      title: t.track_title || 'Unknown',
      artist: t.artist_name || 'Unknown',
      album: t.album_title || '',
      duration: parseInt(t.track_duration || '0', 10),
      artworkURL: t.track_image_file || t.album_image_file || '',
      format: 'mp3',
      audioQuality: 'HIGH',
      streamUrl: t.track_url,
      license: t.track_license || 'CC',
      source: 'fma'
    };
  }

  module.exports.searchTracks = function (query, limit, context) {
    var q = String(query || '').trim();
    if (!q) return Promise.resolve({ tracks: [], total: 0 });
    var lim = Math.min(Math.max(Number(limit) || 20, 1), 50);
    var url = SEARCH_BASE + '?query=' + encodeURIComponent(q) + '&limit=' + lim;
    return getJson(url).then(function (data) {
      var tracks = (data && data.dataset) ? data.dataset.map(buildTrack) : [];
      return { tracks: tracks, total: data.total || tracks.length };
    }).catch(function () { return { tracks: [], total: 0 }; });
  };

  module.exports.getTrackStreamUrl = function (id, quality, context) {
    var match = id.match(/^fma_(\d+)$/);
    if (!match) return Promise.resolve(null);
    var trackId = match[1];
    var url = 'https://freemusicarchive.org/api/track/' + trackId;
    return getJson(url).then(function (data) {
      var t = data && data.dataset && data.dataset[0];
      if (!t) return null;
      return { streamUrl: t.track_url, track: buildTrack(t) };
    }).catch(function () { return null; });
  };
})();