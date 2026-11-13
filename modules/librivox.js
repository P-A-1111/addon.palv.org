/*
 * BitChord module — LibriVox (Public Domain Audiobooks)
 * Fully legal, public domain, redirect-only
 */

(function () {
  'use strict';

  var SEARCH_BASE = 'https://librivox.org/api/feed/audiobooks';
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  var TIMEOUT_MS = 6000;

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

  function buildTrack(book) {
    var files = book.files || [];
    var firstFile = files[0] || {};
    return {
      id: 'librivox_' + book.id,
      title: book.title || 'Unknown',
      artist: book.reader || 'Various',
      album: book.title || '',
      duration: parseInt(book.totaltime || '0', 10),
      artworkURL: book.cover || '',
      format: 'mp3',
      audioQuality: 'STANDARD',
      streamUrl: firstFile.url || '',
      license: 'Public Domain',
      source: 'librivox'
    };
  }

  module.exports.searchTracks = function (query, limit, context) {
    var q = String(query || '').trim();
    if (!q) return Promise.resolve({ tracks: [], total: 0 });
    var lim = Math.min(Math.max(Number(limit) || 20, 1), 50);
    var url = SEARCH_BASE + '/?format=json&search=' + encodeURIComponent(q) + '&limit=' + lim;
    return getJson(url).then(function (data) {
      var tracks = (data && data.books) ? data.books.map(buildTrack) : [];
      return { tracks: tracks, total: data.total || tracks.length };
    }).catch(function () { return { tracks: [], total: 0 }; });
  };

  module.exports.getTrackStreamUrl = function (id, quality, context) {
    var match = id.match(/^librivox_(\d+)$/);
    if (!match) return Promise.resolve(null);
    var bookId = match[1];
    var url = SEARCH_BASE + '/?format=json&id=' + bookId;
    return getJson(url).then(function (data) {
      var book = data && data.books && data.books[0];
      if (!book) return null;
      return { streamUrl: (book.files && book.files[0] && book.files[0].url) || '', track: buildTrack(book) };
    }).catch(function () { return null; });
  };
})();