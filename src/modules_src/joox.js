/*
 * BitChord module — JOOX (Commercial Lossless FLAC)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free Direct Lossless FLAC ───────────────────────────────────
 *
 * Resolves commercial Asian and Western music catalog directly in true Lossless
 * FLAC (16-bit / 44.1 kHz up to 24-bit) via Tencent JOOX CDN endpoints without
 * requiring account or VIP login.
 */

(function () {
  'use strict';

  var API_BASE = 'https://music-api.gdstudio.xyz/api.php';

  var UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  var SEARCH_TIMEOUT_MS = 6000;
  var STREAM_TIMEOUT_MS = 6000;
  var COOLDOWN_MS = 5 * 60 * 1000; // 5-minute cooldown on 429/503

  var breaker = {
    cooldownUntil: 0,
    fails: 0
  };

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

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var capped = Math.min(Math.max(Number(limit) || 20, 1), 30);
    var searchUrl = API_BASE + '?types=search&count=' + encodeURIComponent(String(capped)) + '&source=joox&name=' + encodeURIComponent(text);

    return getJson(searchUrl, SEARCH_TIMEOUT_MS).then(
      function (data) {
        var list = Array.isArray(data) ? data : [];
        var rows = [];

        for (var i = 0; i < list.length; i++) {
          var item = list[i];
          if (!item || !item.id) continue;

          var artistName = Array.isArray(item.artist) ? item.artist.join(', ') : String(item.artist || 'JOOX Artist');
          var picId = item.pic_id || '';
          var artwork = picId ? 'https://image.joox.com/JOOXcover/0/' + encodeURIComponent(picId) + '/300' : '';

          rows.push({
            id: 'joox:' + encodeURIComponent(item.id),
            title: String(item.name || 'Untitled Track'),
            artist: artistName,
            album: String(item.album || 'JOOX Master Release'),
            artworkURL: artwork,
            albumCover: artwork,
            duration: 0,
            format: 'flac',
            audioQuality: 'LOSSLESS',
            audioModes: ['STEREO'],
            availableQualities: ['LOSSLESS']
          });
        }

        return { tracks: rows, total: rows.length };
      },
      function () {
        return { tracks: [], total: 0 };
      }
    );
  }

  function getTrackStreamUrl(trackId) {
    var raw = String(trackId == null ? '' : trackId);
    if (!raw) return Promise.resolve({ streamUrl: null });

    var targetId = raw.indexOf('joox:') === 0 ? raw.slice(5) : raw;
    targetId = decodeURIComponent(targetId);

    if (Date.now() < breaker.cooldownUntil) {
      return Promise.resolve({ streamUrl: null });
    }

    var url = API_BASE + '?types=url&id=' + encodeURIComponent(targetId) + '&source=joox&br=999';

    return getJson(url, STREAM_TIMEOUT_MS).then(
      function (data) {
        var streamUrl = data && data.url ? String(data.url).trim() : '';
        if (!streamUrl || streamUrl.indexOf('http') !== 0) {
          throw new Error('invalid stream url');
        }

        breaker.fails = 0;
        return {
          streamUrl: streamUrl,
          track: {
            id: raw,
            format: 'flac',
            audioQuality: 'LOSSLESS',
            mimeType: 'audio/flac',
            sampleRate: 44100,
            bitDepth: 16,
            audioModes: ['STEREO']
          }
        };
      },
      function () {
        breaker.fails++;
        breaker.cooldownUntil = Date.now() + COOLDOWN_MS;
        return { streamUrl: null };
      }
    );
  }

  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl
  };
  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
