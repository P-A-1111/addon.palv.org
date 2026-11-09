/*
 * BitChord module — Deemix Bridge (Deezer Headless Gateway)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://api.deezer.com/search';
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
  var SEARCH_TIMEOUT_MS = 6000;
  var STREAM_TIMEOUT_MS = 6000;

  function bodyOf(resp) {
    var val = resp.text();
    return val && typeof val.then === 'function' ? val : Promise.resolve(val);
  }

  function getJson(url, timeout) {
    var to = timeout || SEARCH_TIMEOUT_MS;
    var settled = false;
    var guard = new Promise(function (_, reject) {
      setTimeout(function () {
        if (!settled) reject(new Error('timeout'));
      }, to);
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

  function mapTrack(item) {
    if (!item || !item.id) return null;
    var title = String(item.title || item.title_short || 'Untitled').trim();
    var artist = String(item.artist && item.artist.name ? item.artist.name : 'Deezer Artist').trim();
    var album = String(item.album && item.album.title ? item.album.title : 'Deezer Catalog').trim();
    var cover = (item.album && (item.album.cover_big || item.album.cover_medium || item.album.cover)) ||
      (item.artist && item.artist.picture_medium) ||
      'https://assets.palv.org/cover-default.png';

    return {
      id: 'deemix_' + item.id,
      title: title,
      artist: artist,
      album: album,
      duration: Math.round(Number(item.duration || 0)) || 30,
      coverUrl: cover,
      qualities: ['HIGH'],
      audioModes: ['STEREO'],
      format: 'mp3'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
    var url = SEARCH_BASE + '?q=' + encodeURIComponent(text) + '&limit=' + targetLimit;

    return getJson(url, SEARCH_TIMEOUT_MS)
      .then(function (data) {
        var list = (data && data.data) || [];
        var tracks = [];
        for (var i = 0; i < list.length && tracks.length < targetLimit; i++) {
          var t = mapTrack(list[i]);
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
    var cleanId = idStr.replace(/^deemix_/, '');
    var url = 'https://api.deezer.com/track/' + encodeURIComponent(cleanId);

    return getJson(url, STREAM_TIMEOUT_MS).then(function (data) {
      if (!data || !data.id) {
        throw new Error('deezer track not found: ' + trackId);
      }
      var previewUrl = data.preview || '';
      if (!previewUrl || typeof previewUrl !== 'string') {
        throw new Error('stream URL unavailable for deemix track ' + trackId);
      }

      var title = String(data.title || data.title_short || 'Deezer Track #' + cleanId).trim();
      var artist = String(data.artist && data.artist.name ? data.artist.name : 'Deezer Artist').trim();
      var album = String(data.album && data.album.title ? data.album.title : 'Deezer Catalog').trim();
      var cover = (data.album && (data.album.cover_big || data.album.cover_medium || data.album.cover)) ||
        'https://assets.palv.org/cover-default.png';

      return {
        streamUrl: previewUrl,
        track: {
          id: idStr,
          title: title,
          artist: artist,
          album: album,
          duration: Math.round(Number(data.duration || 0)) || 30,
          coverUrl: cover,
          qualities: ['HIGH'],
          audioModes: ['STEREO'],
          format: 'mp3'
        },
        quality: 'Studio Preview · 128 kbps MP3 (Deezer Open Gateway)'
      };
    });
  }

  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl
  };
})();
