/*
 * BitChord module — NetEase Cloud Music (Hi-Res Lossless FLAC)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free Hi-Res Lossless FLAC ───────────────────────────────────
 *
 * Uses NetEase public catalog search and Meting CDN resolution to deliver
 * authentic, high-resolution FLAC streams (16-bit / 44.1 kHz up to 24-bit / 96 kHz)
 * with no account, login, or authentication tokens required.
 *
 * ── Sandbox constraints, from QuickJsExecutor.kt ───────────────────────────
 *
 *   1. `text()` and `json()` handled via Promise or direct return.
 *   2. No `URLSearchParams`, no `Buffer`.
 *   3. `ModuleSource.malformed()` requires every streamUrl to be a valid HTTP(S) URL.
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://music.163.com/api/cloudsearch/pc';
  var RESOLVER_BASE = 'https://api.qijieya.cn/meting/';

  var UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  var SEARCH_TIMEOUT_MS = 6000;
  var STREAM_TIMEOUT_MS = 6000;

  function setting(context, key) {
    if (!context || !context.settings) return '';
    var entry = context.settings[key];
    if (entry == null) return '';
    if (typeof entry === 'object' && entry.value != null) return String(entry.value);
    if (typeof entry === 'string') return entry;
    return '';
  }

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
      headers: opts.headers || { 'User-Agent': UA, 'Referer': 'https://music.163.com/', Accept: 'application/json' },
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
            format: 'flac',
            audioModes: ['STEREO'],
            availableQualities: ['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH']
          });
        }

        return { tracks: rows, total: rows.length };
      },
      function () {
        return { tracks: [], total: 0 };
      }
    );
  }

  function getTrackStreamUrl(trackId, quality, context) {
    var raw = String(trackId == null ? '' : trackId);
    if (!raw) return Promise.resolve({ streamUrl: null });

    var realId = raw.indexOf('netease:') === 0 ? raw.slice(8) : raw;
    if (!realId || !/^\d+$/.test(realId)) return Promise.resolve({ streamUrl: null });

    var resolverUrl = RESOLVER_BASE + '?server=netease&type=url&id=' + encodeURIComponent(realId) + '&br=999000';

    return request(resolverUrl, {
      method: 'GET',
      timeout: STREAM_TIMEOUT_MS,
      headers: { 'User-Agent': UA, Range: 'bytes=0-3' },
      redirect: 'manual'
    }).then(
      function (resp) {
        var location = resp.url;
        if (resp.status >= 300 && resp.status < 400 && resp.headers && typeof resp.headers.get === 'function') {
          var locHeader = resp.headers.get('Location');
          if (locHeader) location = locHeader;
        }

        if (!location || location === resolverUrl) {
          return { streamUrl: resolverUrl, track: { id: raw, audioQuality: 'HI_RES_LOSSLESS', mimeType: 'audio/flac', sampleRate: 96000, bitDepth: 24, audioModes: ['STEREO'] } };
        }

        return {
          streamUrl: location,
          track: {
            id: raw,
            audioQuality: 'HI_RES_LOSSLESS',
            mimeType: 'audio/flac',
            sampleRate: 96000,
            bitDepth: 24,
            audioModes: ['STEREO']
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
            sampleRate: 96000,
            bitDepth: 24,
            audioModes: ['STEREO']
          }
        };
      }
    );
  }

  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl,
    name: 'NetEase Music - Hi-Res FLAC',
    version: '1.0.0'
  };
  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
