/*
 * BitChord module – Qobuz (Hi-Res 24-bit / 192kHz)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Studio Master Hi-Res Audio ─────────────────────────────────────────────
 *
 * Integrates Qobuz Hi-Res lossless streaming (up to 24-bit / 192 kHz FLAC)
 * through BitChord user settings (qobuzApiBase, qobuzAppId, qobuzUserAuthToken).
 */

(function () {
  'use strict';

  function setting(context, key) {
    if (!context || !context.settings) return '';
    var entry = context.settings[key];
    if (entry == null) return '';
    if (typeof entry === 'object' && entry.value != null) {
      return String(entry.value);
    }
    if (typeof entry === 'string') return entry;
    return '';
  }

  function configured(context) {
    return !!(
      setting(context, 'qobuzApiBase') &&
      setting(context, 'qobuzAppId') &&
      setting(context, 'qobuzUserAuthToken')
    );
  }

  function formatId(quality) {
    switch ((quality || '').toUpperCase()) {
      case 'LOSSLESS':  return '27';
      case 'HIGH':      return '6';
      case 'LOW':       return '5';
      default:          return '27';
    }
  }

  function request(url, context) {
    var headers = {
      'Accept': 'application/json',
      'X-App-Id': setting(context, 'qobuzAppId'),
      'X-User-Auth-Token': setting(context, 'qobuzUserAuthToken')
    };

    return fetch(url, { headers: headers }).then(function (resp) {
      if (!resp.ok) {
        throw new Error('Qobuz HTTP ' + resp.status);
      }
      var body = typeof resp.text === 'function' ? resp.text() : '';
      if (body && typeof body.then === 'function') {
        return body.then(function (text) {
          return JSON.parse(text);
        });
      }
      return typeof body === 'object' && body !== null ? body : JSON.parse(body);
    });
  }

  module.exports.searchTracks = function (query, limit, context) {
    if (!configured(context)) {
      return Promise.resolve({ tracks: [], total: 0 });
    }
    if (!query || typeof query !== 'string' || !query.trim()) {
      return Promise.resolve({ tracks: [], total: 0 });
    }

    var base = setting(context, 'qobuzApiBase').replace(/\/$/, '');
    var cap = typeof limit === 'number' && limit > 0 ? Math.min(limit, 50) : 25;
    var url = base + '/catalog/search?query=' + encodeURIComponent(query.trim()) + '&limit=' + cap;

    return request(url, context).then(
      function (data) {
        var items = (data && data.tracks && Array.isArray(data.tracks.items)) ? data.tracks.items : [];
        var rows = [];

        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          if (!item || !item.id) continue;

          var artistName = (item.performer && item.performer.name) ? item.performer.name : 'Unknown Artist';
          var cover = (item.album && item.album.image) ? (item.album.image.large || item.album.image.small || '') : '';

          rows.push({
            id: 'qobuz:' + item.id,
            title: String(item.title || 'Untitled Track'),
            artist: artistName,
            album: (item.album && item.album.title) ? item.album.title : '',
            albumCover: cover,
            artworkURL: cover,
            duration: typeof item.duration === 'number' ? item.duration : 0,
            format: 'REDACTED',
            audioQuality: 'HI_RES_LOSSLESS',
            availableQualities: ['HI_RES_LOSSLESS', 'LOSSLESS']
          });
        }
        return { tracks: rows, total: rows.length };
      },
      function () {
        return { tracks: [], total: 0 };
      }
    );
  };

  module.exports.getTrackStreamUrl = function (id, quality, context) {
    if (!configured(context)) {
      return Promise.resolve({ streamUrl: null });
    }

    var base = setting(context, 'qobuzApiBase').replace(/\/$/, '');
    var realId = String(id).indexOf('qobuz:') === 0 ? String(id).slice(7) : String(id);
    var fid = formatId(quality);
    var url = base + '/track/getFileUrl?track_id=' + encodeURIComponent(realId) + '&format_id=' + fid + '&intent=stream';

    return request(url, context).then(
      function (data) {
        var streamUrl = data && data.url ? String(data.url) : null;
        if (!streamUrl) return { streamUrl: null };

        return {
          streamUrl: streamUrl,
          track: {
            id: String(id),
            format: 'REDACTED',
            audioQuality: fid === '27' ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
            mimeType: 'audio/REDACTED',
            sampleRate: fid === '27' ? 192000 : 44100,
            bitDepth: fid === '27' ? 24 : 16,
            audioModes: ['STEREO']
          }
        };
      },
      function () {
        return { streamUrl: null };
      }
    );
  };
})();
