/*
 * BitChord module — KuWo Music (Direct 320 kbps High Quality Audio)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free Direct Stream ──────────────────────────────────────────
 *
 * Resolves commercial music tracks directly via KuWo Music search and antiserver
 * CDN conversion endpoints without requiring accounts, logins, or tokens.
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'http://search.kuwo.cn/r.s';
  var RESOLVER_BASE = 'http://antiserver.kuwo.cn/anti.s';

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
      headers: opts.headers || { 'User-Agent': UA, Accept: '*/*' },
      redirect: opts.redirect || 'follow'
    }).then(
      function (value) { settled = true; return value; },
      function (error) { settled = true; throw error; }
    );

    return Promise.race([call, guard]);
  }

  function searchTracks(query, limit) {
    var q = (query || '').trim();
    if (!q) return Promise.resolve({ tracks: [], total: 0 });

    var rowLimit = Math.min(Math.max(limit || 20, 1), 30);
    var searchUrl =
      SEARCH_BASE +
      '?client=kt&all=' + encodeURIComponent(q) +
      '&pn=0&rn=' + rowLimit +
      '&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json';

    return request(searchUrl, { timeout: SEARCH_TIMEOUT_MS }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return bodyOf(resp).then(function (rawBody) {
        var data;
        try {
          var validJson = String(rawBody).replace(/'/g, '"');
          data = JSON.parse(validJson);
        } catch (e) {
          return { tracks: [], total: 0 };
        }

        var items = (data && data.abslist) || [];
        var tracks = [];

        for (var i = 0; i < items.length; i++) {
          var s = items[i];
          var rawRid = String(s.MUSICRID || '');
          var rid = rawRid.replace('MUSIC_', '');
          if (!rid) continue;

          var title = String(s.SONGNAME || 'Untitled Track').replace(/&nbsp;/g, ' ');
          var artist = String(s.ARTIST || 'KuWo Artist').replace(/&nbsp;/g, ' ');
          var album = String(s.ALBUM || '').replace(/&nbsp;/g, ' ');

          tracks.push({
            id: rid,
            title: title,
            artist: artist,
            album: album,
            duration: parseInt(s.DURATION || 0, 10),
            artworkURL: s.albumpic || '',
            format: 'mp3',
            audioQuality: 'HIGH'
          });
        }

        var total = parseInt(data.TOTAL || tracks.length, 10);
        return { tracks: tracks, total: isNaN(total) ? tracks.length : total };
      });
    });
  }

  function getTrackStreamUrl(id) {
    var rid = String(id || '').replace(/^kuwo_/, '');
    if (!rid) return Promise.reject(new Error('track id is required'));

    var resolveUrl =
      RESOLVER_BASE +
      '?type=convert_url&rid=' + encodeURIComponent(rid) +
      '&format=mp3&response=url';

    return request(resolveUrl, { timeout: STREAM_TIMEOUT_MS }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return bodyOf(resp).then(function (streamUrl) {
        var cleanUrl = String(streamUrl || '').trim();
        if (!cleanUrl || cleanUrl.indexOf('http') !== 0) {
          throw new Error('stream resolution failed');
        }

        return {
          streamUrl: cleanUrl,
          track: {
            id: rid,
            format: 'mp3',
            quality: 'High · 320 kbps (KuWo Master)',
            audioQuality: 'HIGH',
            codec: 'mp3',
            container: 'mp3',
            manifest: 'none',
            encrypted: false,
            sampleRate: 48000,
            bitDepth: 16
          }
        };
      });
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports.searchTracks = searchTracks;
    module.exports.getTrackStreamUrl = getTrackStreamUrl;
  }
})();
