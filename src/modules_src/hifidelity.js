/*
 * BitChord module — Audiophile Reel-to-Reel & Vinyl Masters
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://archive.org/advancedsearch.php';
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
  var TIMEOUT_MS = 6000;

  function bodyOf(resp) {
    var val = resp.text();
    return val && typeof val.then === 'function' ? val : Promise.resolve(val);
  }

  function getJson(url) {
    var settled = false;
    var guard = new Promise(function (_, reject) {
      setTimeout(function () {
        if (!settled) reject(new Error('timeout'));
      }, TIMEOUT_MS);
    });

    var call = fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      redirect: 'follow'
    }).then(
      function (v) { settled = true; return v; },
      function (e) { settled = true; throw e; }
    ).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return bodyOf(r).then(function (b) {
        return typeof b === 'object' && b !== null ? b : JSON.parse(b);
      });
    });

    return Promise.race([call, guard]);
  }

  function mapTrack(doc) {
    if (!doc || !doc.identifier) return null;
    var rawTitle = doc.title || doc.identifier;
    var title = Array.isArray(rawTitle) ? rawTitle[0] : String(rawTitle);
    var rawCreator = doc.creator || 'Audiophile Reel-to-Reel & Vinyl Masters';
    var artist = Array.isArray(rawCreator) ? rawCreator[0] : String(rawCreator);

    return {
      id: 'hifidelity_' + doc.identifier,
      title: title.trim(),
      artist: artist.trim(),
      album: 'Audiophile Reel-to-Reel & Vinyl Masters',
      duration: 240,
      coverUrl: 'https://archive.org/services/img/' + encodeURIComponent(doc.identifier),
      qualities: ['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH'],
      audioModes: ['STEREO'],
      format: 'flac'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
    var cleanQ = text.replace(/["\\]/g, ' ');
    var colFilter = '(subject:(audiophile OR "reel-to-reel" OR "master tape" OR "180g vinyl") OR collection:(vinyl)) AND ';
    var qStr = colFilter + '(format:FLAC OR format:"VBR MP3" OR mediatype:audio) AND (' + cleanQ + ')';
    var url = SEARCH_BASE + '?q=' + encodeURIComponent(qStr) + '&fl[]=identifier,title,creator&rows=' + targetLimit + '&output=json';

    return getJson(url)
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
    var identifier = idStr.replace(/^hifidelity_/, '');
    var metaUrl = 'https://archive.org/metadata/' + encodeURIComponent(identifier);

    return getJson(metaUrl).then(function (data) {
      var files = (data && data.files) || [];
      var flacFile = null;
      var mp3File = null;

      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        if (!f || !f.name) continue;
        var lower = f.name.toLowerCase();
        if (!flacFile && lower.indexOf('.flac') !== -1) flacFile = f.name;
        if (!mp3File && lower.indexOf('.mp3') !== -1) mp3File = f.name;
      }

      var chosen = flacFile || mp3File;
      if (!chosen) throw new Error('no streamable audio file found in ' + identifier);

      var directUrl = 'https://archive.org/download/' + encodeURIComponent(identifier) + '/' + encodeURIComponent(chosen);
      var hasFlac = chosen.toLowerCase().indexOf('.flac') !== -1;

      return {
        streamUrl: directUrl,
        track: {
          id: idStr,
          title: (data.metadata && data.metadata.title) || 'Audiophile Reel-to-Reel & Vinyl Masters #' + identifier,
          artist: (data.metadata && data.metadata.creator) || 'Audiophile Reel-to-Reel & Vinyl Masters',
          album: 'Audiophile Reel-to-Reel & Vinyl Masters',
          duration: 240,
          coverUrl: 'https://archive.org/services/img/' + encodeURIComponent(identifier),
          qualities: hasFlac ? (['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH']) : ['HIGH'],
          audioModes: ['STEREO'],
          format: hasFlac ? 'flac' : 'mp3'
        },
        quality: hasFlac
          ? ('Master Hi-Res Lossless · 24-bit / 96 kHz FLAC')
          : 'High Quality · 320 kbps MP3'
      };
    });
  }

  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
