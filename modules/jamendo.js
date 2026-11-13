/*
 * BitChord module — Jamendo (Creative Commons / Free Music)
 * Credentialless, redirect-only, fully legal
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://api.jamendo.com/v3.0/tracks';
  var CLIENT_ID = 'b1b5a8c2'; // Public Jamendo API key
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  var TIMEOUT_MS = 5000;

  function request(url, options) {
    var opts = options || {};
    var timeout = opts.timeout || TIMEOUT_MS;
    var settled = false;

    var guard = new Promise(function (_, reject) {
      setTimeout(function () {
        if (!settled) reject(new Error('timeout after ' + timeout + 'ms'));
      }, timeout);
    });

    var call = fetch(url, {
      method: opts.method || 'GET',
      headers: opts.headers || { 'User-Agent': UA, 'Accept': 'application/json' },
      redirect: opts.redirect || 'follow'
    }).then(
      function (value) { settled = true; return value; },
      function (error) { settled = true; throw error; }
    );

    return Promise.race([call, guard]);
  }

  function getJson(url) {
    return request(url).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    });
  }

  function buildTrack(t) {
    var audio = t.audiodownload || t.audio || '';
    return {
      id: 'jamendo_' + t.id,
      title: t.name || 'Unknown Track',
      artist: t.artist_name || 'Unknown Artist',
      album: t.album_name || '',
      duration: t.duration || 0,
      artworkURL: t.image || t.album_image || '',
      format: 'mp3',
      audioQuality: 'HIGH',
      streamUrl: audio,
      license: t.license || 'CC-BY',
      source: 'jamendo'
    };
  }

  module.exports.searchTracks = function (query, limit, context) {
    var q = String(query || '').trim();
    if (!q) return Promise.resolve({ tracks: [], total: 0 });
    var lim = Math.min(Math.max(Number(limit) || 20, 1), 50);
    var url = SEARCH_BASE + '?client_id=' + CLIENT_ID +
      '&search=' + encodeURIComponent(q) +
      '&limit=' + lim +
      '&include=musicinfo' +
      '&order=popularity_total';
    return getJson(url).then(function (data) {
      var tracks = (data && data.results) ? data.results.map(buildTrack) : [];
      return { tracks: tracks, total: data.total || tracks.length };
    }).catch(function () {
      return { tracks: [], total: 0 };
    });
  };

  module.exports.getTrackStreamUrl = function (id, quality, context) {
    var match = id.match(/^jamendo_(\d+)$/);
    if (!match) return Promise.resolve(null);
    var trackId = match[1];
    var url = SEARCH_BASE + '/' + trackId + '?client_id=' + CLIENT_ID + '&include=musicinfo';
    return getJson(url).then(function (data) {
      var t = data && data.results && data.results[0];
      if (!t) return null;
      var audio = t.audiodownload || t.audio || '';
      if (!audio) return null;
      return { streamUrl: audio, track: buildTrack(t) };
    }).catch(function () {
      return null;
    });
  };
})();