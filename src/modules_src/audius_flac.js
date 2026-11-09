/*
 * BitChord module — Audius Decentralized Network
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 */

(function () {
  'use strict';

  var API_BASE = 'https://discoveryprovider.audius.co/v1';
  var APP_NAME = 'bitchord';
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

  function mapTrack(item) {
    if (!item || !item.id) return null;
    var id = String(item.id);
    var artwork = item.artwork || {};
    var cover = artwork['480x480'] || artwork['150x150'] || 'https://assets.palv.org/cover-default.png';

    return {
      id: 'audius_flac_' + id,
      title: String(item.title || 'Untitled').trim(),
      artist: String((item.user && (item.user.name || item.user.handle)) || 'Audius Artist').trim(),
      album: 'Audius Independent Masters',
      duration: Math.round(Number(item.duration || 0)) || 210,
      coverUrl: cover,
      qualities: ['LOSSLESS', 'HIGH'],
      audioModes: ['STEREO'],
      format: 'mp3'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
    var url = API_BASE + '/tracks/search?query=' + encodeURIComponent(text) + '&app_name=' + APP_NAME;

    return getJson(url)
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
    var cleanId = idStr.replace(/^audius_flac_/, '');

    var streamUrl = API_BASE + '/tracks/' + encodeURIComponent(cleanId) + '/stream?app_name=' + APP_NAME;

    return Promise.resolve({
      streamUrl: streamUrl,
      track: {
        id: idStr,
        title: 'Audius Track #' + cleanId,
        artist: 'Audius Artist',
        album: 'Audius Independent Masters',
        duration: 210,
        coverUrl: 'https://assets.palv.org/cover-default.png',
        qualities: ['LOSSLESS', 'HIGH'],
        audioModes: ['STEREO'],
        format: 'mp3'
      },
      quality: 'High Quality · 320 kbps (Audius Decentralized)'
    });
  }

  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl
  };
})();
