/*
 * BitChord module — Wikimedia Commons (Audio)
 * Public Domain / CC-BY / CC-BY-SA, redirect-only
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://commons.wikimedia.org/w/api.php';
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  var TIMEOUT_MS = 5000;

  function request(url) {
    var settled = false;
    var guard = new Promise(function (_, reject) {
      setTimeout(function () { if (!settled) reject(new Error('timeout')); }, TIMEOUT_MS);
    });
    var call = fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } })
      .then(function (v) { settled = true; return v; }, function (e) { settled = true; throw e; });
    return Promise.race([call, guard]);
  }

  function getJson(url) {
    return request(url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }

  function buildTrack(page) {
    var title = page.title.replace(/^File:/, '');
    var fileName = page.title.replace('File:', '');
    var streamUrl = 'https://commons.wikimedia.org/wiki/Special:Redirect/file/' + encodeURIComponent(fileName);
    var artwork = page.thumb ? page.thumb.url : '';
    return {
      id: 'wikimedia_' + page.pageid,
      title: title,
      artist: 'Wikimedia Commons',
      album: '',
      duration: 0,
      artworkURL: artwork,
      format: 'ogg', // Most Wikimedia audio is OGG
      audioQuality: 'STANDARD',
      streamUrl: streamUrl,
      license: 'PD/CC-BY/CC-BY-SA',
      source: 'wikimedia'
    };
  }

  module.exports.searchTracks = function (query, limit, context) {
    var q = String(query || '').trim();
    if (!q) return Promise.resolve({ tracks: [], total: 0 });
    var lim = Math.min(Math.max(Number(limit) || 20, 1), 50);
    var url = SEARCH_BASE + '?action=query&list=search&srsearch=' + encodeURIComponent(q + ' filetype:audio') +
      '&srlimit=' + lim + '&format=json';
    return getJson(url).then(function (data) {
      var tracks = (data && data.query && data.query.search) ? data.query.search.map(buildTrack) : [];
      return { tracks: tracks, total: (data && data.query && data.query.searchinfo && data.query.searchinfo.totalhits) || tracks.length };
    }).catch(function () { return { tracks: [], total: 0 }; });
  };

  module.exports.getTrackStreamUrl = function (id, quality, context) {
    var match = id.match(/^wikimedia_(\d+)$/);
    if (!match) return Promise.resolve(null);
    var pageId = match[1];
    var url = SEARCH_BASE + '?action=query&prop=imageinfo&iiprop=url&pageids=' + pageId + '&format=json';
    return getJson(url).then(function (data) {
      var pages = data && data.query && data.query.pages;
      var page = pages && pages[pageId];
      var info = page && page.imageinfo && page.imageinfo[0];
      if (!info || !info.url) return null;
      return { streamUrl: info.url, track: buildTrack(page) };
    }).catch(function () { return null; });
  };
})();