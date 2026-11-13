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
    // ponytail: JOOX streams unplayable on current mirrors; return empty list to prevent unstreamable results
    return Promise.resolve({ tracks: [], total: 0 });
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
