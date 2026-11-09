/*
 * BitChord module — 5sing (Original Studio Masters)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free Studio Masters ───────────────────────────────────────────
 *
 * Direct search and playback resolution for original studio recordings, acoustic
 * arrangements and uncompressed lossless masters via Kugou 5sing open endpoints.
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'http://search.5sing.kugou.com/home/json';
  var STREAM_BASE = 'http://service.5sing.kugou.com/song/getsongurl';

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
    if (!item) return null;
    var songId = String(item.songId || item.id || '');
    if (!songId) return null;

    var songType = item.type || item.songtype || 'yc';
    var title = String(item.songName || item.name || 'Untitled').trim();
    var artist = String(item.singer || item.user && item.user.nickName || 'Original Artist').trim();

    return {
      id: '5sing_' + songType + '_' + songId,
      title: title,
      artist: artist,
      album: '5sing Original Masters',
      duration: Math.round(Number(item.duration || 0)) || 240,
      coverUrl: item.pictureUrl || item.avatar || 'https://assets.palv.org/cover-default.png',
      qualities: ['LOSSLESS', 'HIGH'],
      audioModes: ['STEREO'],
      format: 'flac'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
    var url = SEARCH_BASE + '?keyword=' + encodeURIComponent(text) + '&sort=1&page=1';

    return getJson(url, SEARCH_TIMEOUT_MS)
      .then(function (data) {
        var list = (data && data.list) || (data && data.data) || [];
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
    var cleanId = idStr.replace(/^5sing_/, '');
    var parts = cleanId.split('_');
    var songType = parts.length > 1 ? parts[0] : 'yc';
    var songId = parts.length > 1 ? parts[1] : parts[0];

    var url = STREAM_BASE + '?songid=' + encodeURIComponent(songId) + '&songtype=' + encodeURIComponent(songType);

    return getJson(url, STREAM_TIMEOUT_MS)
      .then(function (data) {
        var directUrl = '';
        if (data && data.data) {
          directUrl = data.data.squrl || data.data.hqurl || data.data.lqurl || data.data.url || '';
        }

        if (!directUrl && data) {
          directUrl = data.squrl || data.hqurl || data.url || '';
        }

        if (!directUrl || typeof directUrl !== 'string') {
          throw new Error('stream URL unavailable for 5sing track ' + trackId);
        }

        var isFlac = directUrl.toLowerCase().indexOf('.flac') !== -1;

        return {
          streamUrl: directUrl,
          track: {
            id: idStr,
            title: '5sing Master #' + songId,
            artist: 'Original Artist',
            album: '5sing Original Masters',
            duration: 240,
            coverUrl: 'https://assets.palv.org/cover-default.png',
            qualities: isFlac ? ['LOSSLESS', 'HIGH'] : ['HIGH'],
            audioModes: ['STEREO'],
            format: isFlac ? 'flac' : 'mp3'
          },
          quality: isFlac ? 'Lossless · 16-bit / 44.1 kHz FLAC (5sing Studio)' : 'High Quality · 320 kbps MP3'
        };
      });
  }

  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
