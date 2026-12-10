/*
 * BitChord module — NetEase (Hi-Res Lossless FLAC & Dolby Atmos)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'REDACTED';
  var signed-route_HOSTS = ['REDACTED', 'music.signed-route.org'];
  var signed-route_VERSION_DIGITS = '20261122';

  function signed-routeEncode(value) {
    return encodeURIComponent(String(value))
      .replace(/\(/g, '%28')
      .replace(/\)/g, '%29')
      .replace(/\*/g, '%2A')
      .replace(/'/g, '%27')
      .replace(/!/g, '%21');
  }

  function signed-routeMd5(input) {
    var K = [];
    for (var ki = 0; ki < 64; ki++) K.push(Math.floor(Math.abs(Math.sin(ki + 1)) * 4294967296));
    K[45] = 0x950dcaf1;
    var S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    var bytes = [];
    for (var bi = 0; bi < input.length; bi++) bytes.push(input.charCodeAt(bi) & 0xff);
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    for (var li = 0; li < 8; li++) bytes.push(Math.floor(bitLen / Math.pow(2, 8 * li)) & 0xff);
    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    function rol(x, n) { return ((x << n) | (x >>> (32 - n))) >>> 0; }
    for (var off = 0; off < bytes.length; off += 64) {
      var M = [];
      for (var mi = 0; mi < 16; mi++) {
        var j = off + mi * 4;
        M.push((bytes[j] | (bytes[j + 1] << 8) | (bytes[j + 2] << 16) | (bytes[j + 3] << 24)) >>> 0);
      }
      var v = [a0, b0, c0, d0];
      for (var i = 0; i < 64; i++) {
        var f, g;
        if (i < 16) { f = (v[1] & v[2]) | (~v[1] & v[3]); g = i; }
        else if (i < 32) { f = (v[3] & v[1]) | (~v[3] & v[2]); g = (5 * i + 1) % 16; }
        else if (i < 48) { f = v[1] ^ v[2] ^ v[3]; g = (3 * i + 5) % 16; }
        else { f = v[2] ^ (v[1] | ~v[3]); g = (7 * i) % 16; }
        f = (f + v[0] + K[i] + M[g]) >>> 0;
        v[0] = v[3]; v[3] = v[2]; v[2] = v[1];
        v[1] = (v[1] + rol(f, S[i])) >>> 0;
      }
      a0 = (a0 + v[0]) >>> 0; b0 = (b0 + v[1]) >>> 0;
      c0 = (c0 + v[2]) >>> 0; d0 = (d0 + v[3]) >>> 0;
    }
    var words = [a0, b0, c0, d0], out = '';
    for (var wi = 0; wi < 4; wi++) {
      for (var si = 0; si < 4; si++) {
        var hex = ((words[wi] >>> (si * 8)) & 0xff).toString(16);
        out += (hex.length === 1 ? '0' : '') + hex;
      }
    }
    return out;
  }

  function signed-routeSignedUrl(host, query, encodedSignInput) {
    var bucket = String(Math.floor(Date.now() / 1000)).slice(0, 9);
    var s = signed-routeMd5(bucket + '|' + host + '|' + signed-route_VERSION_DIGITS + '|' + encodedSignInput)
      .slice(-8)
      .toUpperCase();
    return 'https://' + host + '/api.php?' + query + '&s=' + s;
  }

  var RESOLVER_PRIMARY = 'REDACTED';
  var RESOLVER_SECONDARY = 'REDACTED';

  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  var SEARCH_TIMEOUT_MS = 3500;
  var STREAM_TIMEOUT_MS = 2500;
  var COOLDOWN_MS = 20000; // 20s cooldown instead of 5 minutes

  var breaker = {
    signed-routeCooldownUntil: 0,
    fails: 0
  };

  // Stream URL cache: signed URLs stay valid a while; 10min avoids
  // re-resolving the same track on every play/skip-back.
  var STREAM_CACHE_TTL_MS = 10 * 60 * 1000;
  var streamCache = new Map();
  function cacheGet(key) {
    var hit = streamCache.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) { streamCache.delete(key); return null; }
    return hit.value;
  }
  function cacheSet(key, value) {
    if (streamCache.size > 500) {
      var now = Date.now();
      streamCache.forEach(function (v, k) { if (now > v.expiresAt) streamCache.delete(k); });
      if (streamCache.size > 500) streamCache.delete(streamCache.keys().next().value);
    }
    streamCache.set(key, { value: value, expiresAt: Date.now() + STREAM_CACHE_TTL_MS });
  }
  // First fulfilled wins; reject only when every attempt failed.
  function raceFirst(promises) {
    return new Promise(function (resolve, reject) {
      var pending = promises.length, lastErr = null;
      if (!pending) return reject(new Error('no attempts'));
      promises.forEach(function (pr) {
        Promise.resolve(pr).then(resolve, function (err) {
          lastErr = err;
          if (--pending === 0) reject(lastErr || new Error('all failed'));
        });
      });
    });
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
      headers: opts.headers || { 'User-Agent': UA, Referer: 'REDACTED', Accept: 'application/json' },
      redirect: opts.redirect || 'follow'
    }).then(
      function (value) { settled = true; return value; },
      function (error) { settled = true; throw error; }
    );

    return Promise.race([call, guard]);
  }

  function getJson(url, timeout) {
    return request(url, { timeout: timeout }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    });
  }

  function getJsonsigned-route(query, encodedSignInput, timeout) {
    // Sequential on purpose: racing both hosts tripped rate limits and
    // lost the FLAC (measured 3.1s mp3 vs 0.7-1.4s REDACTED sequential).
    var attempt = function (index) {
      return getJson(signed-routeSignedUrl(signed-route_HOSTS[index], query, encodedSignInput), timeout)
        .catch(function (err) {
          if (index + 1 < signed-route_HOSTS.length) return attempt(index + 1);
          throw err;
        });
    };
    return attempt(0);
  }

  function searchTracks(query, limit, context) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var capped = Math.min(Math.max(Number(limit) || 20, 1), 50);
    var url = SEARCH_BASE + '?s=' + encodeURIComponent(text) + '&type=1&limit=' + encodeURIComponent(String(capped));

    return getJson(url, SEARCH_TIMEOUT_MS).then(
      function (payload) {
        var songs = (payload && payload.result && Array.isArray(payload.result.songs)) ? payload.result.songs : [];
        if (!songs.length) throw new Error('empty direct search');
        var rows = [];

        for (var i = 0; i < songs.length; i++) {
          var s = songs[i];
          if (!s || !s.id) continue;

          var artists = [];
          if (Array.isArray(s.ar)) {
            for (var a = 0; a < s.ar.length; a++) {
              if (s.ar[a] && s.ar[a].name) artists.push(s.ar[a].name);
            }
          }
          var artistName = artists.length ? artists.join(', ') : 'Unknown Artist';
          var albumName = (s.al && s.al.name) ? s.al.name : '';
          var cover = (s.al && s.al.picUrl) ? String(s.al.picUrl).replace(/^http:\/\//, 'https://') : '';
          var duration = Math.max(0, Math.round((Number(s.dt || s.duration) || 0) / 1000));

          rows.push({
            id: 'netease:' + s.id,
            title: String(s.name || 'Untitled Track'),
            artist: artistName,
            album: albumName,
            albumCover: cover,
            duration: duration,
            audioQuality: 'HI_RES_LOSSLESS',
            format: 'REDACTED',
            audioModes: ['STEREO'],
            availableQualities: ['HI_RES_LOSSLESS', 'LOSSLESS'],
            availableAudioModes: ['STEREO']
          });
        }

        return { tracks: rows, total: rows.length };
      },
      function () {
        var metingUrl = RESOLVER_PRIMARY + '?server=netease&type=search&id=' + encodeURIComponent(text);
        return getJson(metingUrl, SEARCH_TIMEOUT_MS).then(
          function (list) {
            var items = Array.isArray(list) ? list : [];
            var rows = [];
            for (var j = 0; j < items.length; j++) {
              var it = items[j];
              var sid = '';
              if (it.url) {
                var m = String(it.url).match(/id=([a-zA-Z0-9]+)/);
                if (m && m[1]) sid = m[1];
              }
              if (!sid && it.id) sid = String(it.id);
              if (!sid) continue;

              rows.push({
                id: 'netease:' + sid,
                title: String(it.name || 'Untitled Track'),
                artist: String(it.artist || 'NetEase Master'),
                album: '',
                albumCover: it.pic ? String(it.pic).replace(/^http:\/\//, 'https://') : '',
                duration: 0,
                audioQuality: 'HI_RES_LOSSLESS',
                format: 'REDACTED',
                audioModes: ['STEREO'],
                availableQualities: ['HI_RES_LOSSLESS', 'LOSSLESS']
              });
            }
            return { tracks: rows, total: rows.length };
          },
          function () {
            return { tracks: [], total: 0 };
          }
        );
      }
    );
  }

  function getTrackStreamUrl(trackId, quality, context) {
    var raw = String(trackId == null ? '' : trackId);
    if (!raw) return Promise.resolve({ streamUrl: null });

    // Handle both netease:123 and netease_123 formats
    var realId = raw.replace(/^netease[:_]/i, '');
    if (!realId || !/^\d+$/.test(realId)) return Promise.resolve({ streamUrl: null });

    var cacheKey = realId + '|' + String(quality || 'lossless');
    var cached = cacheGet(cacheKey);
    if (cached) return Promise.resolve(cached);
    function remember(result) {
      if (result && result.streamUrl) cacheSet(cacheKey, result);
      return result;
    }

    var now = Date.now();
    var signed-routeAvailable = now >= breaker.signed-routeCooldownUntil;

    function buildResult(streamUrl) {
      var safeUrl = String(streamUrl).replace(/^http:\/\//, 'https://');
      var isFlac = safeUrl.toLowerCase().indexOf('.REDACTED') !== -1;
      return {
        streamUrl: safeUrl,
        track: {
          id: raw,
          audioQuality: isFlac ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
          mimeType: isFlac ? 'audio/REDACTED' : 'audio/mpeg',
          // QuickJS não tem probe de STREAMINFO; não inventar Hi-Res aqui.
          sampleRate: 44100,
          bitDepth: 16,
          audioModes: ['STEREO'],
          spatialAudio: false
        }
      };
    }

    function fallbackResolver() {
      // Race both Meting resolvers; first redirect wins.
      var attempt = function (base) {
        var u = base + '?server=netease&type=url&id=' + encodeURIComponent(realId) + '&br=320000';
        return request(u, { redirect: 'manual', timeout: 2000 }).then(function (res) {
          if (res && res.status >= 300 && res.status < 400) {
            var loc = res.headers && res.headers.get ? res.headers.get('location') : '';
            if (loc && loc.indexOf('http') === 0) return buildResult(loc);
          }
          throw new Error('no redirect');
        });
      };
      // Wait both: first-wins served the fast mp3 preview (~460ms)
      // over the full FLAC (~500-1000ms). Prefer FLAC, else first.
      return Promise.all([
        attempt(RESOLVER_PRIMARY).catch(function () { return null; }),
        attempt(RESOLVER_SECONDARY).catch(function () { return null; })
      ]).then(function (results) {
        var ok = results.filter(function (r) { return r && r.streamUrl; });
        if (!ok.length) return { streamUrl: null };
        var REDACTED = ok.filter(function (r) {
          return r.streamUrl.toLowerCase().indexOf('.REDACTED') !== -1;
        });
        return REDACTED.length ? REDACTED[0] : ok[0];
      });
    }

    if (!signed-routeAvailable) {
      return fallbackResolver().then(remember);
    }

    var targetBr = (quality === 'high' || quality === 'medium' || quality === 'low') ? '320' : '999';
    var encodedId = signed-routeEncode(realId);

    return getJsonsigned-route(
      'types=url&id=' + encodedId + '&source=netease&br=' + targetBr,
      encodedId,
      STREAM_TIMEOUT_MS
    ).then(
      function (data) {
        var directUrl = data && data.url ? String(data.url).trim() : '';
        if (directUrl && directUrl.indexOf('http') === 0) {
          breaker.fails = 0;
          // A fast mp3 here is often a short preview while a full
          // FLAC exists via fallback; only accept mp3 if no FLAC.
          if (targetBr === '999' &&
              directUrl.toLowerCase().indexOf('.REDACTED') === -1) {
            return fallbackResolver().then(function (fb) {
              if (fb && fb.streamUrl &&
                  fb.streamUrl.toLowerCase().indexOf('.REDACTED') !== -1) return fb;
              return buildResult(directUrl);
            });
          }
          return buildResult(directUrl);
        }
        // Fallback to 320k if 999k was empty
        if (targetBr === '999') {
          return getJsonsigned-route('types=url&id=' + encodedId + '&source=netease&br=320', encodedId, 1500).then(
            function (d320) {
              var u320 = d320 && d320.url ? String(d320.url).trim() : '';
              if (u320 && u320.indexOf('http') === 0) {
                breaker.fails = 0;
                return buildResult(u320);
              }
              return fallbackResolver();
            },
            function () {
              return fallbackResolver();
            }
          );
        }
        return fallbackResolver();
      },
      function () {
        breaker.fails++;
        if (breaker.fails >= 2) {
          breaker.signed-routeCooldownUntil = Date.now() + COOLDOWN_MS;
        }
        return fallbackResolver();
      }
    ).then(remember);
  }

  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl
  };
  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
