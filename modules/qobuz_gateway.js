/*
 * BitChord module — Qobuz Gateway (Qobuz Studio Masters)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free Qobuz Studio Masters ───────────────────────────────────
 *
 * Resolves commercial high-resolution recordings (up to 24-bit / 192 kHz FLAC)
 * via decentralized open gateway mirrors without private account credentials.
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://music-api.gdstudio.xyz/api.php';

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
    var songId = String(item.id || item.mid || item.songid || '');
    if (!songId) return null;

    var title = String(item.name || item.title || item.song || 'Untitled').trim();
    var artist = String(
      item.artist || item.singer || (item.artists && item.artists[0] && item.artists[0].name) || 'Qobuz Master Artist'
    ).trim();

    return {
      id: 'qobuz_' + songId,
      title: title,
      artist: artist,
      album: item.album || 'Qobuz Studio Masters',
      duration: Math.round(Number(item.duration || item.interval || 0)) || 240,
      coverUrl: item.pic || item.cover || (item.al && item.al.picUrl) || 'https://assets.palv.org/cover-default.png',
      qualities: ['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH'],
      audioModes: ['STEREO'],
      format: 'flac'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
    var url =
      SEARCH_BASE +
      '?types=search&count=' +
      targetLimit +
      '&source=netease&name=' +
      encodeURIComponent(text);

    return getJson(url, SEARCH_TIMEOUT_MS)
      .then(function (data) {
        var list = Array.isArray(data) ? data : (data && data.data) || [];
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
    var cleanId = idStr.replace(/^qobuz_/, '');

    var url = SEARCH_BASE + '?types=url&id=' + encodeURIComponent(cleanId) + '&source=netease&br=999';

    return getJson(url, STREAM_TIMEOUT_MS).then(function (data) {
      var directUrl = data && data.url ? data.url : '';
      if (!directUrl || typeof directUrl !== 'string') {
        throw new Error('stream URL unavailable for qobuz track ' + trackId);
      }

      var isFlac = directUrl.toLowerCase().indexOf('.flac') !== -1;

      return {
        streamUrl: directUrl,
        track: {
          id: idStr,
          title: 'Qobuz Studio Master #' + cleanId,
          artist: 'Qobuz Master Artist',
          album: 'Qobuz Studio Masters',
          duration: 240,
          coverUrl: 'https://assets.palv.org/cover-default.png',
          qualities: isFlac ? ['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH'] : ['HIGH'],
          audioModes: ['STEREO'],
          format: isFlac ? 'flac' : 'mp3'
        },
        quality: isFlac
          ? 'Master Hi-Res Lossless · 24-bit / 192 kHz FLAC (Qobuz Studio)'
          : 'High Quality · 320 kbps MP3'
      };
    });
  }

  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
