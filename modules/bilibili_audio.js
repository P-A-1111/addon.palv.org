/*
 * BitChord module — Bilibili Music Library Studio
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://music-api.gdstudio.xyz/api.php';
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
    if (!item) return null;
    var id = String(item.id || item.mid || '');
    if (!id) return null;

    return {
      id: 'bilibili_' + id,
      title: String(item.name || item.title || 'Untitled').trim(),
      artist: String(item.artist || (item.artists && item.artists[0] && item.artists[0].name) || 'Bilibili Creator').trim(),
      album: item.album || 'Bilibili Music Studio',
      duration: Math.round(Number(item.duration || item.interval || 0)) || 210,
      coverUrl: item.pic || item.cover || 'https://assets.palv.org/cover-default.png',
      qualities: ['LOSSLESS', 'HIGH'],
      audioModes: ['STEREO'],
      format: 'flac'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
    var url = SEARCH_BASE + '?types=search&count=' + targetLimit + '&source=netease&name=' + encodeURIComponent(text);

    return getJson(url)
      .then(function (data) {
        var list = Array.isArray(data) ? data : ((data && data.data) || []);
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
    var cleanId = idStr.replace(/^bilibili_/, '');

    var url = SEARCH_BASE + '?types=url&id=' + encodeURIComponent(cleanId) + '&source=netease&br=999';

    return getJson(url).then(function (data) {
      var directUrl = data && data.url ? data.url : '';
      if (!directUrl || typeof directUrl !== 'string') {
        throw new Error('stream URL unavailable for bilibili track ' + trackId);
      }
      var isFlac = directUrl.toLowerCase().indexOf('.flac') !== -1;

      return {
        streamUrl: directUrl,
        track: {
          id: idStr,
          title: 'Bilibili Master #' + cleanId,
          artist: 'Bilibili Creator',
          album: 'Bilibili Music Studio',
          duration: 210,
          coverUrl: 'https://assets.palv.org/cover-default.png',
          qualities: isFlac ? ['LOSSLESS', 'HIGH'] : ['HIGH'],
          audioModes: ['STEREO'],
          format: isFlac ? 'flac' : 'mp3'
        },
        quality: isFlac ? 'Lossless · 16-bit / 44.1 kHz FLAC (Bilibili Studio)' : 'High Quality · 320 kbps MP3'
      };
    });
  }

  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
