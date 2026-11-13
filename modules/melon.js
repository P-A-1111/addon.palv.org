/*
 * BitChord module — Melon (Kakao, Korea)
 * Credentialless, redirect-only via public Meting mirrors
 * 
 * ⚠️ WARNING: Kakao has legal presence in Brazil (Kakao Games, Level Infinite).
 * Higher jurisdictional risk than Chinese providers. Use at own risk.
 */

(function () {
  'use strict';

  var MIRRORS = [
    'https://api.qijieya.cn/meting/?server=melon&type=url',
    'https://api.injahow.cn/meting/?server=melon&type=url',
    'https://music-api.gdstudio.xyz/api.php?types=url&source=melon'
  ];
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  var TIMEOUT_MS = 3000;

  function request(url, timeout) {
    var settled = false;
    var guard = new Promise(function (_, reject) {
      setTimeout(function () { if (!settled) reject(new Error('timeout')); }, timeout || TIMEOUT_MS);
    });
    var call = fetch(url, { redirect: 'manual', headers: { 'User-Agent': UA, 'Accept': 'application/json' } })
      .then(function (v) { settled = true; return v; }, function (e) { settled = true; throw e; });
    return Promise.race([call, guard]);
  }

  function searchMirrors(query, limit) {
    var q = encodeURIComponent(String(query || '').trim());
    var lim = Math.min(Math.max(Number(limit) || 20, 1), 50);
        var url = 'https://api.qijieya.cn/meting/?server=melon&type=search&limit=' + lim + '&id=' + q;
    return request(url).then(function (r) { return r.json(); }).catch(function () { return []; });
  }

  function buildTrack(item) {
    return {
      id: 'melon_' + (item.songId || item.id),
      title: item.songName || item.name || 'Unknown',
      artist: item.artistName || item.artist || 'Unknown',
      album: item.albumName || item.album || '',
      duration: parseInt(item.duration || '0', 10),
      artworkURL: item.albumImg || item.cover || '',
      format: 'flac',
      audioQuality: 'LOSSLESS',
      source: 'melon'
    };
  }

  module.exports.searchTracks = function (query, limit, context) {
    var q = String(query || '').trim();
    if (!q) return Promise.resolve({ tracks: [], total: 0 });
    return searchMirrors(q, limit).then(function (data) {
      var tracks = (Array.isArray(data) ? data : (data && data.data && data.data.list) || []).map(buildTrack).filter(function (t) { return t.id !== 'melon_'; });
      return { tracks: tracks, total: tracks.length };
    });
  };

  module.exports.getTrackStreamUrl = function (id, quality, context) {
    var match = id.match(/^melon_(.+)$/);
    if (!match) return Promise.resolve(null);
    var songId = match[1];
    var br = (quality === 'high' || quality === 'medium' || quality === 'low') ? '320' : '999';
    var brParam = br === '320' ? '320000' : '999000';

    var probeMirror = function (base) {
      var sep = base.includes('?') ? '&' : '?';
      var url = base + sep + 'id=' + encodeURIComponent(songId) + '&br=' + brParam;
      return request(url, 2500).then(function (r) {
        if (r.status >= 300 && r.status < 400) {
          var loc = r.headers.get('location');
          if (loc && loc.startsWith('http')) return loc;
        } else if (r.ok) {
          var ct = r.headers.get('content-type') || '';
          if (ct.includes('audio') || ct.includes('octet-stream')) return url;
          return r.json().then(function (j) { if (j && j.url && j.url.startsWith('http')) return j.url; });
        }
      }).catch(function () {});
      return null;
    };

    return Promise.all(MIRRORS.map(probeMirror)).then(function (results) {
      var url = results.find(function (u) { return u && u.startsWith('http'); });
      return url ? { streamUrl: url } : null;
    });
  };
})();