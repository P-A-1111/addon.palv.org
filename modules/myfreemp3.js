/*
 * BitChord module — MyFreeMP3 (Studio Lossless FLAC)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free Studio FLAC ─────────────────────────────────────────────
 *
 * Direct multi-catalog studio audio resolution delivering 16-bit / 44.1 kHz FLAC
 * and 320 kbps MP3 files with no registration required.
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://tool.liumingye.cn/music/api/search';
  var STREAM_BASE = 'https://tool.liumingye.cn/music/api/url';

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
      headers: opts.headers || { 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: opts.body,
      redirect: 'follow'
    }).then(
      function (value) { settled = true; return value; },
      function (error) { settled = true; throw error; }
    );

    return Promise.race([call, guard]);
  }

  function postJson(url, data, timeout) {
    return request(url, {
      method: 'POST',
      body: JSON.stringify(data),
      timeout: timeout
    }).then(function (resp) {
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
    var songId = String(item.id || item.mid || item.hash || '');
    if (!songId) return null;

    var title = String(item.name || item.title || 'Untitled').trim();
    var artist = String(item.artist || item.singer || 'Studio Artist').trim();

    return {
      id: 'myfreemp3_' + songId,
      title: title,
      artist: artist,
      album: item.album || 'MyFreeMP3 Studio Masters',
      duration: Math.round(Number(item.duration || 0)) || 225,
      coverUrl: item.pic || item.cover || 'https://assets.palv.org/cover-default.png',
      qualities: ['LOSSLESS', 'HIGH'],
      audioModes: ['STEREO'],
      format: 'flac'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
    var payload = { text: text, page: 1, type: 'm' };

    return postJson(SEARCH_BASE, payload, SEARCH_TIMEOUT_MS)
      .then(function (data) {
        var list = (data && data.data && data.data.list) || (data && data.list) || [];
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
    var cleanId = idStr.replace(/^myfreemp3_/, '');

    var url = STREAM_BASE + '?id=' + encodeURIComponent(cleanId) + '&quality=flac';

    return getJson(url, STREAM_TIMEOUT_MS)
      .then(function (data) {
        var directUrl = '';
        if (data && data.data) {
          directUrl = data.data.url || data.data.flac || data.data.mp3 || '';
        }
        if (!directUrl && data) {
          directUrl = data.url || data.play_url || '';
        }

        if (!directUrl || typeof directUrl !== 'string') {
          throw new Error('stream URL unavailable for myfreemp3 track ' + trackId);
        }

        var isFlac = directUrl.toLowerCase().indexOf('.flac') !== -1;

        return {
          streamUrl: directUrl,
          track: {
            id: idStr,
            title: 'MyFreeMP3 Master #' + cleanId,
            artist: 'Studio Artist',
            album: 'MyFreeMP3 Studio Masters',
            duration: 225,
            coverUrl: 'https://assets.palv.org/cover-default.png',
            qualities: isFlac ? ['LOSSLESS', 'HIGH'] : ['HIGH'],
            audioModes: ['STEREO'],
            format: isFlac ? 'flac' : 'mp3'
          },
          quality: isFlac ? 'Lossless · 16-bit / 44.1 kHz FLAC (MyFreeMP3 Studio)' : 'High Quality · 320 kbps MP3'
        };
      });
  }

  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
