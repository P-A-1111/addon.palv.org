/*
 * BitChord module — NetEase (Hi-Res Lossless FLAC & Dolby Atmos)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://music.163.com/api/cloudsearch/pc';
  var GDSTUDIO_BASE = 'https://music-api.gdstudio.xyz/api.php';
  var RESOLVER_PRIMARY = 'https://api.qijieya.cn/meting/';
  var RESOLVER_SECONDARY = 'https://api.injahow.cn/meting/';

  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  var SEARCH_TIMEOUT_MS = 3500;
  var STREAM_TIMEOUT_MS = 2500;
  var COOLDOWN_MS = 20000; // 20s cooldown instead of 5 minutes

  var breaker = {
    gdstudioCooldownUntil: 0,
    fails: 0
  };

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
      return resp.json();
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

    // Handle both netease:123 and netease_123 formats
    var realId = raw.replace(/^netease[:_]/i, '');
    if (!realId || !/^\d+$/.test(realId)) return Promise.resolve({ streamUrl: null });

    var now = Date.now();
    var gdstudioAvailable = now >= breaker.gdstudioCooldownUntil;

    function buildResult(streamUrl) {
      var safeUrl = String(streamUrl).replace(/^http:\/\//, 'https://');
      var isFlac = safeUrl.toLowerCase().indexOf('.flac') !== -1;
      return {
        streamUrl: safeUrl,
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
    }

    function fallbackResolver() {
      var primaryUrl = RESOLVER_PRIMARY + '?server=netease&type=url&id=' + encodeURIComponent(realId) + '&br=320000';
      return request(primaryUrl, { redirect: 'manual', timeout: 2000 }).then(
        function (res) {
          if (res && res.status >= 300 && res.status < 400) {
            var loc = res.headers && res.headers.get ? res.headers.get('location') : '';
            if (loc && loc.indexOf('http') === 0) return buildResult(loc);
          }
          return { streamUrl: null };
        },
        function () {
          return { streamUrl: null };
        }
      );
    }

    if (!gdstudioAvailable) {
      return fallbackResolver();
    }

    var targetBr = (quality === 'high' || quality === 'medium' || quality === 'low') ? '320' : '999';
    var gdstudioUrl = GDSTUDIO_BASE + '?types=url&id=' + encodeURIComponent(realId) + '&source=netease&br=' + targetBr;

    return getJson(gdstudioUrl, STREAM_TIMEOUT_MS).then(
      function (data) {
        var directUrl = data && data.url ? String(data.url).trim() : '';
        if (directUrl && directUrl.indexOf('http') === 0) {
          breaker.fails = 0;
          return buildResult(directUrl);
        }
        // Fallback to 320k if 999k was empty
        if (targetBr === '999') {
          return getJson(GDSTUDIO_BASE + '?types=url&id=' + encodeURIComponent(realId) + '&source=netease&br=320', 1500).then(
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
          breaker.gdstudioCooldownUntil = Date.now() + COOLDOWN_MS;
        }
        return fallbackResolver();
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
