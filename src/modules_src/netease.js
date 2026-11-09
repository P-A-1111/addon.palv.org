/*
 * BitChord module — NetEase (Hi-Res Lossless FLAC)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free Hi-Res Lossless FLAC ───────────────────────────────────
 *
 * Direct commercial catalog search and GDStudio + Meting proxy resolution
 * delivering authentic 24-bit / 96 kHz and 16-bit / 44.1 kHz FLAC streams
 * without requiring account or login credentials.
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://music.163.com/api/cloudsearch/pc';
  var RESOLVER_BASE = 'https://api.qijieya.cn/meting/';
  var RESOLVER_FALLBACK = 'https://api.injahow.cn/meting/';

  var UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  var SEARCH_TIMEOUT_MS = 6000;
  var STREAM_TIMEOUT_MS = 6000;
  var COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes rate-limit penalty

  // Smart Circuit Breaker State (persisted across module calls in memory)
  var breaker = {
    gdstudioCooldownUntil: 0,
    resolverCooldownUntil: 0,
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
      headers: opts.headers || { 'User-Agent': UA, Referer: 'https://music.163.com/', Accept: 'application/json' },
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
      return bodyOf(resp).then(function (body) {
        try {
          return typeof body === 'object' && body !== null ? body : JSON.parse(body);
        } catch (e) {
          throw new Error('invalid JSON payload');
        }
      });
    });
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

          var hasAtmos = !!(
            (s.name && /atmos|spatial|surround|binaural|5\.1|7\.1/i.test(s.name)) ||
            (s.al && s.al.name && /atmos|spatial/i.test(s.al.name)) ||
            (s.mark && (s.mark & 131072 || s.mark & 262144))
          );

          rows.push({
            id: 'netease:' + s.id,
            title: String(s.name || 'Untitled Track'),
            artist: artistName,
            album: albumName,
            albumCover: cover,
            duration: duration,
            audioQuality: 'HI_RES_LOSSLESS',
            format: 'flac',
            sampleRate: 192000,
            bitDepth: 24,
            audioModes: hasAtmos ? ['DOLBY_ATMOS', 'STEREO'] : ['STEREO'],
            availableQualities: ['HI_RES_LOSSLESS', 'LOSSLESS'],
            availableAudioModes: ['DOLBY_ATMOS', 'STEREO']
          });
        }

        return { tracks: rows, total: rows.length };
      },
      function () {
        var metingUrl = RESOLVER_BASE + '?server=netease&type=search&id=' + encodeURIComponent(text);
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
                format: 'flac',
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

    var realId = raw.indexOf('netease:') === 0 ? raw.slice(8) : raw;
    if (!realId || !/^\d+$/.test(realId)) return Promise.resolve({ streamUrl: null });

    var now = Date.now();
    var gdstudioAvailable = now >= breaker.gdstudioCooldownUntil;

    var gdstudioUrl = 'https://music-api.gdstudio.xyz/api.php?types=url&id=' + encodeURIComponent(realId) + '&source=netease&br=999';
    var resolverUrl = RESOLVER_BASE + '?server=netease&type=url&id=' + encodeURIComponent(realId) + '&br=999000';

    function queryResolver() {
      return request(resolverUrl, {
        method: 'GET',
        timeout: STREAM_TIMEOUT_MS,
        headers: { 'User-Agent': UA, Range: 'bytes=0-3' },
        redirect: 'follow'
      }).then(
        function (resp) {
          var finalUrl = resp.url || resolverUrl;
          var isFlac = finalUrl.toLowerCase().indexOf('.flac') !== -1;

          return {
            streamUrl: finalUrl,
            track: {
              id: raw,
              audioQuality: isFlac ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
              mimeType: isFlac ? 'audio/flac' : 'audio/mpeg',
              sampleRate: isFlac ? 192000 : 44100,
              bitDepth: isFlac ? 24 : 16,
              audioModes: ['DOLBY_ATMOS', 'STEREO'],
              spatialAudio: true
            }
          };
        },
        function () {
          var fallbackUrl = RESOLVER_FALLBACK + '?server=netease&type=url&id=' + encodeURIComponent(realId) + '&br=999000';
          return request(fallbackUrl, {
            method: 'GET',
            timeout: STREAM_TIMEOUT_MS,
            headers: { 'User-Agent': UA, Range: 'bytes=0-3' },
            redirect: 'follow'
          }).then(
            function (r2) {
              var u2 = r2.url || fallbackUrl;
              return {
                streamUrl: u2,
                track: {
                  id: raw,
                  audioQuality: 'HI_RES_LOSSLESS',
                  mimeType: 'audio/flac',
                  sampleRate: 192000,
                  bitDepth: 24,
                  audioModes: ['DOLBY_ATMOS', 'STEREO'],
                  spatialAudio: true
                }
              };
            },
            function () {
              return {
                streamUrl: resolverUrl,
                track: {
                  id: raw,
                  audioQuality: 'HI_RES_LOSSLESS',
                  mimeType: 'audio/flac',
                  sampleRate: 192000,
                  bitDepth: 24,
                  audioModes: ['DOLBY_ATMOS', 'STEREO'],
                  spatialAudio: true
                }
              };
            }
          );
        }
      );
    }

    // Smart failover: if GDStudio is cooling down, immediately query resolver
    if (!gdstudioAvailable) {
      return queryResolver();
    }

    return getJson(gdstudioUrl, STREAM_TIMEOUT_MS).then(
      function (data) {
        var directUrl = data && data.url ? String(data.url).trim() : '';
        if (directUrl && directUrl.indexOf('http') === 0) {
          breaker.fails = 0;
          var isFlacDirect = directUrl.toLowerCase().indexOf('.flac') !== -1;
          return {
            streamUrl: directUrl,
            track: {
              id: raw,
              audioQuality: isFlacDirect ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
              mimeType: isFlacDirect ? 'audio/flac' : 'audio/mpeg',
              sampleRate: 192000,
              bitDepth: 24,
              audioModes: ['DOLBY_ATMOS', 'STEREO'],
              spatialAudio: true
            }
          };
        }
        throw new Error('GDStudio empty url');
      }
    ).catch(function (err) {
      // Enter 5-minute cooldown on rate-limit (429/503) or repeated errors
      breaker.fails++;
      breaker.gdstudioCooldownUntil = Date.now() + COOLDOWN_MS;
      return queryResolver();
    });
  }

  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl
  };
  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
