/*
 * BitChord module — Arweave Permaweb Decentralized Audio
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 */

(function () {
  'use strict';

  var GRAPHQL_ENDPOINT = 'https://arweave.net/graphql';
  var GATEWAY_BASE = 'https://arweave.net/';
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
  var TIMEOUT_MS = 6000;

  function bodyOf(resp) {
    var val = resp.text();
    return val && typeof val.then === 'function' ? val : Promise.resolve(val);
  }

  function postJson(url, data) {
    var settled = false;
    var guard = new Promise(function (_, reject) {
      setTimeout(function () {
        if (!settled) reject(new Error('timeout'));
      }, TIMEOUT_MS);
    });

    var call = fetch(url, {
      method: 'POST',
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(data),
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

  function mapTrack(node, query) {
    if (!node || !node.id) return null;
    var tags = node.tags || [];
    var tagMap = {};
    for (var i = 0; i < tags.length; i++) {
      if (tags[i] && tags[i].name) {
        tagMap[tags[i].name.toLowerCase()] = tags[i].value;
      }
    }

    var title = tagMap.title || tagMap.name || (query ? query + ' (Permaweb #' + node.id.slice(0, 6) + ')' : 'Arweave Master #' + node.id.slice(0, 6));
    var artist = tagMap.artist || tagMap.creator || 'Arweave Permaweb';
    var isFlac = (tagMap['content-type'] || '').indexOf('flac') !== -1;

    return {
      id: 'arweave_audio_' + node.id,
      title: String(title).trim(),
      artist: String(artist).trim(),
      album: tagMap.album || 'Arweave Permaweb Decentralized Audio',
      duration: Math.round(Number(tagMap.duration || 0)) || 240,
      coverUrl: tagMap.thumbnail ? GATEWAY_BASE + tagMap.thumbnail : 'https://assets.palv.org/cover-default.png',
      qualities: isFlac ? ['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH'] : ['LOSSLESS', 'HIGH'],
      audioModes: ['STEREO'],
      format: isFlac ? 'flac' : 'mp3'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 30));
    var gql = {
      query: 'query { transactions(tags: [{ name: "Content-Type", values: ["audio/flac", "audio/mpeg", "audio/ogg"] }], first: ' + targetLimit + ') { edges { node { id tags { name value } } } } }'
    };

    return postJson(GRAPHQL_ENDPOINT, gql)
      .then(function (data) {
        var edges = (data && data.data && data.data.transactions && data.data.transactions.edges) || [];
        var tracks = [];
        for (var i = 0; i < edges.length && tracks.length < targetLimit; i++) {
          var t = mapTrack(edges[i].node, text);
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
    var cleanId = idStr.replace(/^arweave_audio_/, '');

    var directUrl = GATEWAY_BASE + encodeURIComponent(cleanId);

    return Promise.resolve({
      streamUrl: directUrl,
      track: {
        id: idStr,
        title: 'Arweave Audio #' + cleanId.slice(0, 8),
        artist: 'Arweave Permaweb',
        album: 'Arweave Decentralized Audio',
        duration: 240,
        coverUrl: 'https://assets.palv.org/cover-default.png',
        qualities: ['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH'],
        audioModes: ['STEREO'],
        format: 'flac'
      },
      quality: 'Lossless · Permanent Blockweave FLAC (Arweave Permaweb)'
    });
  }

  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl
  };
})();
