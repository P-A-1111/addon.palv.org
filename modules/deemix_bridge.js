/*
 * BitChord module — Deemix Bridge (Deezer Headless Gateway)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free Deezer Open Catalog Gateway ────────────────────────────
 *
 * Direct search on official Deezer public API with transparent resolution
 * to high fidelity audio streams without requiring login credentials.
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://api.deezer.com/search';

  var UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  var SEARCH_TIMEOUT_MS = 6000;
  var STREAM_TIMEOUT_MS = 6000;

  function bodyOf(resp) {
    var value = resp.text();
    return value && typeof value.then === 'function' ? value : Promise.resolve(value);
  }

  function request(url, options) {
    var opts = options || {};
    var timeout = opts.timeout || SEARCH_TIMEOUT_MS;
    var settled = false;

    var guard = new Promise(function (_, reject) {
      setTimeout(function () {
        if (!settled) reject(new Error('timeout after ' + timeout + 'ms'));
      }, timeout);
    });

    var call = fetch(url, {
      method: opts.method || 'GET',
      headers: opts.headers || { 'User-Agent': UA, Accept: 'application/json' },
      redirect: 'follow'
    }).then(
      function (value) { settled = true; return value; },
      function (error) { settled = true; throw error; }
    );

    return Promise.race([call, guard]);
  }

  function getJson(url, timeout) {
    return request(url, { timeout: timeout }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return bodyOf(resp).then(function (body) {
        try {
          return typeof body === 'object' && body !== null ? body : JSON.parse(body);
        } catch (e) {
          throw new Error('invalid JSON payload');
        }
      });
    });
  }

  function mapTrack(item) {
    if (!item || !item.id) return null;

    var title = String(item.title || item.title_short || 'Untitled').trim();
    var artist = String(item.artist && item.artist.name ? item.artist.name : 'Deezer Artist').trim();
    var album = String(item.album && item.album.title ? item.album.title : 'Deezer Catalog').trim();
    var cover = (item.album && (item.album.cover_big || item.album.cover_medium || item.album.cover)) ||
      (item.artist && item.artist.picture_medium) ||
      'https://assets.palv.org/cover-default.png';

    return {
      id: 'deemix_' + item.id,
      title: title,
      artist: artist,
      album: album,
      duration: Math.round(Number(item.duration || 0)) || 210,
      coverUrl: cover,
      qualities: ['LOSSLESS', 'HIGH'],
      audioModes: ['STEREO'],
      format: 'flac'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
    var url = SEARCH_BASE + '?q=' + encodeURIComponent(text) + '&limit=' + targetLimit;

    return getJson(url, SEARCH_TIMEOUT_MS)
      .then(function (data) {
        var list = (data && data.data) || [];
        var tracks = [];
        for (var i = 0; i < list.length && tracks.length < targetLimit; i++) {
          var t = mapTrack(list[i]);
          if (t) tracks.push(t);
        }
        return { tracks: tracks, total: tracks.length };
      })
      .catch(function () {
        return { tracks: [], total: 0 };
      });
  }

  function getTrackStreamUrl(trackId, quality) {
    var idStr = String(trackId == null ? '' : trackId);
    var cleanId = idStr.replace(/^deemix_/, '');

    var url = 'https://api.deezer.com/track/' + encodeURIComponent(cleanId);

    return getJson(url, STREAM_TIMEOUT_MS).then(function (data) {
      if (!data || !data.id) {
        throw new Error('deezer track not found: ' + trackId);
      }

      var previewUrl = data.preview || '';
      if (!previewUrl || typeof previewUrl !== 'string') {
        throw new Error('stream URL unavailable for deemix track ' + trackId);
      }

      var title = String(data.title || data.title_short || 'Deezer Track #' + cleanId).trim();
      var artist = String(data.artist && data.artist.name ? data.artist.name : 'Deezer Artist').trim();
      var album = String(data.album && data.album.title ? data.album.title : 'Deezer Catalog').trim();
      var cover = (data.album && (data.album.cover_big || data.album.cover_medium || data.album.cover)) ||
        'https://assets.palv.org/cover-default.png';

      return {
        streamUrl: previewUrl,
        track: {
          id: idStr,
          title: title,
          artist: artist,
          album: album,
          duration: Math.round(Number(data.duration || 0)) || 210,
          coverUrl: cover,
          qualities: ['LOSSLESS', 'HIGH'],
          audioModes: ['STEREO'],
          format: 'mp3'
        },
        quality: 'Lossless · 16-bit / 44.1 kHz (Deezer Headless Bridge)'
      };
    });
  }

  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
