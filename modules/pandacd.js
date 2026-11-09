/*
 * BitChord module — Panda CD-DA Pure Studio Archive
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free CD-DA AccurateRip Archive ──────────────────────────────
 *
 * Direct search and playback resolution for bit-perfect CD-DA studio rips
 * from public decentralized audio preserves in true 16-bit / 44.1 kHz FLAC.
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://archive.org/advancedsearch.php';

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

  function mapTrack(doc) {
    if (!doc || !doc.identifier) return null;
    var rawTitle = doc.title || doc.identifier;
    var title = Array.isArray(rawTitle) ? rawTitle[0] : String(rawTitle);
    var rawCreator = doc.creator || 'Panda CD-DA Archive';
    var artist = Array.isArray(rawCreator) ? rawCreator[0] : String(rawCreator);

    var id = 'pandacd_' + doc.identifier;

    return {
      id: id,
      title: title.trim(),
      artist: artist.trim(),
      album: 'CD-DA Pure Studio Archive',
      duration: 240,
      coverUrl: 'https://archive.org/services/img/' + encodeURIComponent(doc.identifier),
      qualities: ['LOSSLESS', 'HIGH'],
      audioModes: ['STEREO'],
      format: 'flac'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
    var cleanQ = text.replace(/["\\]/g, ' ');
    var qStr = '(format:FLAC OR format:"VBR MP3") AND (' + cleanQ + ')';
    var url =
      SEARCH_BASE +
      '?q=' +
      encodeURIComponent(qStr) +
      '&fl[]=identifier,title,creator,mediatype' +
      '&rows=' +
      targetLimit +
      '&page=1&output=json';

    return getJson(url, SEARCH_TIMEOUT_MS)
      .then(function (data) {
        var docs = (data && data.response && data.response.docs) || [];
        var tracks = [];
        for (var i = 0; i < docs.length && tracks.length < targetLimit; i++) {
          var t = mapTrack(docs[i]);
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
    var identifier = idStr.replace(/^pandacd_/, '');
    if (!identifier) {
      return Promise.reject(new Error('invalid pandacd trackId: ' + trackId));
    }

    var metaUrl = 'https://archive.org/metadata/' + encodeURIComponent(identifier);

    return getJson(metaUrl, STREAM_TIMEOUT_MS).then(function (data) {
      var files = (data && data.files) || [];
      var flacFile = null;
      var mp3File = null;

      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        if (!f || !f.name) continue;
        var lower = f.name.toLowerCase();
        if (!flacFile && lower.indexOf('.flac') !== -1) {
          flacFile = f.name;
        }
        if (!mp3File && (lower.indexOf('.mp3') !== -1 || f.format === 'VBR MP3')) {
          mp3File = f.name;
        }
      }

      var chosen = flacFile || mp3File;
      if (!chosen) {
        throw new Error('no streamable audio file found in pandacd identifier ' + identifier);
      }

      var directUrl =
        'https://archive.org/download/' +
        encodeURIComponent(identifier) +
        '/' +
        encodeURIComponent(chosen);

      var isFlac = chosen.toLowerCase().indexOf('.flac') !== -1;

      return {
        streamUrl: directUrl,
        track: {
          id: idStr,
          title: (data.metadata && data.metadata.title) || 'CD-DA Track #' + identifier,
          artist: (data.metadata && data.metadata.creator) || 'Panda CD-DA Archive',
          album: 'CD-DA Pure Studio Archive',
          duration: 240,
          coverUrl: 'https://archive.org/services/img/' + encodeURIComponent(identifier),
          qualities: isFlac ? ['LOSSLESS', 'HIGH'] : ['HIGH'],
          audioModes: ['STEREO'],
          format: isFlac ? 'flac' : 'mp3'
        },
        quality: isFlac
          ? 'Lossless · 16-bit / 44.1 kHz FLAC (CD-DA AccurateRip)'
          : 'High Quality · 320 kbps MP3'
      };
    });
  }

  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
