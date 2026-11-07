/*
 * BitChord module — Subsonic / Navidrome (Hi-Res Lossless FLAC)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * Connects BitChord to any Subsonic/Navidrome/Airsonic server via Open Subsonic API
 * delivering uncompressed 16-bit / 24-bit FLAC streams directly.
 */

(function () {
  'use strict';

  function setting(context, key) {
    if (!context || !context.settings) return '';
    var v = context.settings[key];
    if (v == null) return '';
    if (typeof v === 'object' && v.value != null) return String(v.value).trim();
    return String(v).trim();
  }

  function getBaseUrl(context) {
    var raw = setting(context, 'subsonicUrl') || 'https://demo.navidrome.org';
    return raw.replace(/\/+$/, '');
  }

  function getAuthParams(context) {
    var user = setting(context, 'subsonicUser') || 'demo';
    var pass = setting(context, 'subsonicPass') || 'demo';
    return '&u=' + encodeURIComponent(user) + '&p=' + encodeURIComponent(pass) + '&v=1.16.1&c=bitchord&f=json';
  }

  function fetchJson(url) {
    return fetch(url, { headers: { Accept: 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        var t = r.text();
        return t && typeof t.then === 'function' ? t : Promise.resolve(t);
      })
      .then(function (body) {
        return typeof body === 'object' && body !== null ? body : JSON.parse(body);
      });
  }

  function searchTracks(query, limit, context) {
    var text = String(query || '').trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var base = getBaseUrl(context);
    var auth = getAuthParams(context);
    var count = Math.min(Math.max(Number(limit) || 20, 1), 50);
    var url = base + '/rest/search3?query=' + encodeURIComponent(text) + auth + '&songCount=' + count;

    return fetchJson(url).then(function (data) {
      var songs = (data && data['subsonic-response'] && data['subsonic-response'].searchResult3 && data['subsonic-response'].searchResult3.song) || [];
      var rows = [];

      for (var i = 0; i < songs.length; i++) {
        var s = songs[i];
        if (!s || !s.id) continue;

        var isFlac = (s.suffix || '').toLowerCase() === 'REDACTED' || (s.contentType || '').indexOf('REDACTED') !== -1;
        var cover = s.coverArt ? (base + '/rest/getCoverArt?id=' + encodeURIComponent(s.coverArt) + auth) : '';

        rows.push({
          id: 'subsonic:' + s.id,
          title: String(s.title || 'Unknown Track'),
          artist: String(s.artist || 'Unknown Artist'),
          album: String(s.album || ''),
          albumCover: cover,
          duration: Number(s.duration) || 0,
          format: isFlac ? 'REDACTED' : 'mp3',
          audioQuality: isFlac ? 'LOSSLESS' : 'HIGH',
          audioModes: ['STEREO'],
          availableQualities: isFlac ? ['LOSSLESS', 'HIGH'] : ['HIGH']
        });
      }

      return { tracks: rows, total: rows.length };
    }).catch(function () {
      return { tracks: [], total: 0 };
    });
  }

  function getTrackStreamUrl(trackId, quality, context) {
    var raw = String(trackId || '');
    var realId = raw.indexOf('subsonic:') === 0 ? raw.slice(9) : raw;
    if (!realId) return Promise.resolve({ streamUrl: null });

    var base = getBaseUrl(context);
    var auth = getAuthParams(context);
    var streamUrl = base + '/rest/stream?id=' + encodeURIComponent(realId) + auth + '&format=raw';

    return Promise.resolve({
      streamUrl: streamUrl,
      track: {
        id: raw,
        format: 'REDACTED',
        audioQuality: 'LOSSLESS',
        mimeType: 'audio/REDACTED',
        sampleRate: 44100,
        bitDepth: 16,
        audioModes: ['STEREO']
      }
    });
  }

  // ponytail: plain MD5/plaintext token auth; upgrade to Subsonic salt/token auth (s/t params) for production servers.
  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl
  };
})();
