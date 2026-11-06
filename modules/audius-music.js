/*
 * BitChord module — Audius Music (decentralized credential-free streaming)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free audio stream ───────────────────────────────────────────
 *
 * Audius is a decentralized audio network offering public read access to its
 * catalog and CDN streaming endpoints without accounts, tokens, or API keys.
 * Audio is delivered at high bitrate MP3/AAC.
 *
 * ── Sandbox constraints, from QuickJsExecutor.kt ───────────────────────────
 *
 *   1. `text()` and `json()` are handled via Promise or direct return.
 *   2. No `URLSearchParams`, no `Buffer`.
 *   3. `ModuleSource.malformed()` requires every streamUrl to be a valid HTTP(S) URL.
 */

(function () {
  'use strict';

  var BASE = 'https://api.audius.co/v1';

  var UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  var SEARCH_TIMEOUT_MS = 6000;
  var STREAM_TIMEOUT_MS = 5000;

  function setting(context, key) {
    if (!context || !context.settings) return '';
    var entry = context.settings[key];
    if (entry == null) return '';
    if (typeof entry === 'object' && entry.value != null) return String(entry.value);
    if (typeof entry === 'string') return entry;
    return '';
  }

  function baseUrl(context) {
    var preferred = setting(context, 'preferredBaseUrl').replace(/\/+$/, '');
    return preferred || BASE;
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
      headers: opts.headers || { 'User-Agent': UA, Accept: 'application/json' }
    }).then(
      function (value) { settled = true; return value; },
      function (error) { settled = true; throw error; }
    );

    return Promise.race([call, guard]);
  }

  function getJson(url, timeout) {
    return request(url, { timeout: timeout }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      var textPromise = bodyOf(resp);
      return textPromise.then(function (body) {
        try {
          return typeof body === 'object' && body !== null ? body : JSON.parse(body);
        } catch (e) {
          throw new Error('invalid JSON payload');
        }
      });
    });
  }

  function toArtwork(artworkObj) {
    if (!artworkObj || typeof artworkObj !== 'object') return '';
    return artworkObj['1000x1000'] || artworkObj['480x480'] || artworkObj['150x150'] || '';
  }

  function searchTracks(query, limit, context) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var capped = Math.min(Math.max(Number(limit) || 20, 1), 50);
    var base = baseUrl(context);
    var url = base + '/tracks/search?query=' + encodeURIComponent(text) + '&limit=' + encodeURIComponent(String(capped));

    return getJson(url, SEARCH_TIMEOUT_MS).then(
      function (payload) {
        var items = (payload && Array.isArray(payload.data)) ? payload.data : [];
        var rows = [];

        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          if (!item || !item.id) continue;
          if (item.is_streamable === false) continue;

          var artistName = (item.user && item.user.name) ? item.user.name : (item.user && item.user.handle ? item.user.handle : 'Audius Artist');
          var cover = toArtwork(item.artwork);
          var duration = Math.max(0, Math.round(Number(item.duration) || 0));

          rows.push({
            id: 'audius:' + item.id,
            title: String(item.title || 'Untitled Track'),
            artist: String(artistName),
            album: String(item.genre || 'Audius Release'),
            albumCover: cover,
            duration: duration,
            audioQuality: 'HIGH',
            format: 'mp3',
            availableQualities: ['HIGH']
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

    var realId = raw.indexOf('audius:') === 0 ? raw.slice(7) : raw;
    if (!realId) return Promise.resolve({ streamUrl: null });

    var base = baseUrl(context);
    var streamEndpoint = base + '/tracks/' + encodeURIComponent(realId) + '/stream';

    // Verify stream availability with a fast head check
    return request(streamEndpoint, {
      method: 'GET',
      timeout: STREAM_TIMEOUT_MS,
      headers: { 'User-Agent': UA, Range: 'bytes=0-1' }
    }).then(
      function (resp) {
        if (!resp.ok && resp.status !== 302 && resp.status !== 206 && resp.status !== 200) {
          return { streamUrl: null, track: { id: raw, audioQuality: '' } };
        }
        var finalUrl = resp.url || streamEndpoint;
        return {
          streamUrl: finalUrl,
          track: {
            id: raw,
            audioQuality: 'HIGH',
            mimeType: 'audio/mpeg',
            audioModes: ['STEREO']
          }
        };
      },
      function () {
        // Fallback directly to stream endpoint so ExoPlayer follows redirect
        return {
          streamUrl: streamEndpoint,
          track: {
            id: raw,
            audioQuality: 'HIGH',
            mimeType: 'audio/mpeg',
            audioModes: ['STEREO']
          }
        };
      }
    );
  }

  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl,
    name: 'Audius Music (Decentralized)',
    version: '1.0.0'
  };
  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
