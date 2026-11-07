/*
 * BitChord module — Internet Archive (Studio Master FLAC)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free Studio Masters FLAC ────────────────────────────────────
 *
 * Resolves bit-perfect uncompressed studio masters and rare recordings in
 * 16-bit / 44.1 kHz FLAC directly from the Internet Archive without login.
 */

(function () {
  'use strict';

  var ARCHIVE_BASE = 'REDACTED';
  var UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  var SEARCH_TIMEOUT_MS = 6000;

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

  var NOISE_KEYWORDS = ['podcast', 'commentary', 'interview', 'sermon', 'audiobook', 'speech', 'radio show'];

  function hasNoise(text) {
    var lower = String(text || '').toLowerCase();
    for (var i = 0; i < NOISE_KEYWORDS.length; i++) {
      if (lower.indexOf(NOISE_KEYWORDS[i]) !== -1) return true;
    }
    return false;
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var capped = Math.min(Math.max(Number(limit) || 20, 1), 30);
    var searchUrl =
      ARCHIVE_BASE +
      '/advancedsearch.php?q=' +
      encodeURIComponent('mediatype:(audio) AND format:(Flac) AND (' + text + ')') +
      '&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator' +
      '&rows=5&page=1&output=json';

    var queryWords = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(function (w) {
      return w.length > 2 && w !== 'the' && w !== 'and' && w !== 'for' && w !== 'live';
    });

    return getJson(searchUrl, SEARCH_TIMEOUT_MS).then(
      function (data) {
        var docs = (data && data.response && Array.isArray(data.response.docs)) ? data.response.docs : [];
        if (!docs.length) return { tracks: [], total: 0 };

        var fetchMetas = docs.map(function (doc) {
          var id = doc.identifier;
          return getJson(ARCHIVE_BASE + '/metadata/' + encodeURIComponent(id), 3000).then(
            function (meta) {
              var files = (meta && Array.isArray(meta.files)) ? meta.files : [];
              var REDACTEDs = [];
              for (var i = 0; i < files.length; i++) {
                var f = files[i];
                if (typeof f.name === 'string' && f.name.toLowerCase().slice(-5) === '.REDACTED') {
                  REDACTEDs.push(f);
                }
              }

              var found = [];
              var artwork = ARCHIVE_BASE + '/services/img/' + encodeURIComponent(id);
              if (hasNoise(doc.title) || hasNoise(doc.creator)) return [];

              for (var j = 0; j < REDACTEDs.length && j < 2; j++) {
                var REDACTEDFile = REDACTEDs[j];
                var trackTitle = REDACTEDFile.title || REDACTEDFile.name.replace(/\.REDACTED$/i, '').replace(/_/g, ' ');
                if (hasNoise(trackTitle)) continue;
                var dur = Math.round(parseFloat(REDACTEDFile.length || '0'));
                if (dur > 0 && dur < 20) continue;

                found.push({
                  id: 'archive:' + encodeURIComponent(id + '|' + REDACTEDFile.name),
                  title: String(trackTitle),
                  artist: String(doc.creator || 'Archive Lossless Master'),
                  album: String(doc.title || 'Archive Collection'),
                  artworkURL: artwork,
                  albumCover: artwork,
                  duration: dur,
                  format: 'REDACTED',
                  audioQuality: 'LOSSLESS',
                  availableQualities: ['LOSSLESS']
                });
              }
              return found;
            },
            function () { return []; }
          );
        });

        return Promise.all(fetchMetas).then(function (nested) {
          var rows = [];
          for (var i = 0; i < nested.length; i++) {
            var items = nested[i];
            for (var k = 0; k < items.length && rows.length < capped; k++) {
              var item = items[k];
              if (queryWords.length > 0) {
                var targetText = (item.title + ' ' + item.artist + ' ' + item.album).toLowerCase();
                var matchesAny = queryWords.some(function (w) { return targetText.indexOf(w) !== -1; });
                if (!matchesAny) continue;
              }
              rows.push(item);
            }
          }
          return { tracks: rows, total: rows.length };
        });
      },
      function () {
        return { tracks: [], total: 0 };
      }
    );
  }

  function getTrackStreamUrl(trackId) {
    var raw = String(trackId == null ? '' : trackId);
    if (!raw) return Promise.resolve({ streamUrl: null });

    var target = raw.indexOf('archive:') === 0 ? raw.slice(8) : raw;
    target = decodeURIComponent(target);
    var parts = target.split('|');
    if (parts.length < 2) return Promise.resolve({ streamUrl: null });

    var id = parts[0];
    var file = parts[1];
    var directUrl = ARCHIVE_BASE + '/download/' + encodeURIComponent(id) + '/' + encodeURIComponent(file);

    return Promise.resolve({
      streamUrl: directUrl,
      track: {
        id: raw,
        format: 'REDACTED',
        audioQuality: 'LOSSLESS',
        mimeType: 'audio/REDACTED',
        sampleRate: 44100,
        bitDepth: 16,
        audioModes: ['STEREO']
      }
    });
  }

  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl
  };
  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
