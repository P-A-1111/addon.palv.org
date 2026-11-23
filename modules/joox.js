/*
 * BitChord module — JOOX Lossless FLAC
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 */

(function () {
  'use strict';

  var GDSTUDIO_BASE = 'https://music-api.gdstudio.xyz/api.php';
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  function request(url, timeout) {
    var settled = false;
    var guard = new Promise(function (_, reject) {
      setTimeout(function () {
        if (!settled) reject(new Error('timeout'));
      }, timeout || 3000);
    });

    var call = fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' }
    }).then(
      function (res) {
        settled = true;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      },
      function (err) {
        settled = true;
        throw err;
      }
    );

    return Promise.race([call, guard]);
  }

  function searchTracks(query, limit, context) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });
    var count = Math.min(Math.max(Number(limit) || 20, 1), 50);
    var url = GDSTUDIO_BASE + '?types=search&name=' + encodeURIComponent(text) +
              '&source=joox&count=' + count;
    return request(url, 3500).then(function (data) {
      var list = Array.isArray(data) ? data
        : (data && (data.data || data.result || data.songs || data.tracks)) || [];
      var rows = [];
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        var id = it.id || it.url_id || it.songmid || it.mid || it.song_id ||
          ((it.url || '').match(/[?&]id=([^&]+)/) || [])[1];
        if (!id) continue;
        rows.push({
          id: 'joox:' + String(id),
          title: String(it.name || it.title || it.songname || 'Untitled Track'),
          artist: String(it.artist || it.singer || it.artistname || 'JOOX Artist'),
          album: String(it.album || it.albumname || ''),
          artworkURL: String(it.pic || it.picUrl || it.album_pic || ''),
          duration: parseInt(it.duration || it.timelength || '0', 10) || 0,
          format: 'flac',
          audioQuality: 'LOSSLESS',
          audioModes: ['STEREO'],
          spatialAudio: false,
          availableQualities: ['LOSSLESS'],
          source: 'joox'
        });
      }
      return { tracks: rows, total: rows.length };
    }).catch(function () {
      return { tracks: [], total: 0 };
    });
  }

  function getTrackStreamUrl(trackId, quality, context) {
    var raw = String(trackId == null ? '' : trackId);
    var realId = raw.replace(/^joox[:_]/i, '');
    if (!realId) return Promise.resolve({ streamUrl: null });

    return request(GDSTUDIO_BASE + '?types=url&id=' + encodeURIComponent(realId) + '&source=joox&br=999', 3000).then(
      function (data) {
        var u = data && data.url ? String(data.url).trim() : '';
        if (u && u.indexOf('http') === 0) {
          return {
            streamUrl: u,
            track: {
              id: raw,
              format: 'flac',
              audioQuality: 'LOSSLESS',
              mimeType: 'audio/flac'
            }
          };
        }
        return { streamUrl: null };
      },
      function () {
        return { streamUrl: null };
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
