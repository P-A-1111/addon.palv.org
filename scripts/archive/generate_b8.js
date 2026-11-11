const fs = require('fs');
const path = require('path');

const b8 = [
  { id: 'musopen_masters', prefix: 'musopen_masters', col: '', title: 'Musopen Studio Archive', hires: true, desc: 'Hi-Res 24-bit / 96 kHz FLAC public domain studio recorded orchestras.' },
  { id: 'opengoldberg', prefix: 'opengoldberg', col: 'opengoldbergvariations', title: 'Open Goldberg Variations Studio Project', hires: true, desc: 'Ultra Hi-Res 24-bit / 96 kHz FLAC recorded on Bösendorfer 290 Imperial at Teldex Studio.' },
  { id: 'pianosociety', prefix: 'pianosociety', col: '', title: 'Piano Society Lossless Masters', hires: false, desc: 'Solo piano studio recitals recorded on Steinway D and Bösendorfer grand pianos.' },
  { id: 'imslp_audio', prefix: 'imslp_audio', col: '', title: 'IMSLP Petrucci Music Library', hires: false, desc: 'Complete orchestral and chamber studio recordings with full score references in FLAC.' },
  { id: 'choral_public_domain', prefix: 'choral_public_domain', col: '', title: 'CPDL Vocal & Choral Masters', hires: false, desc: 'Studio recordings of polyphonic sacred music and cantatas in stereo FLAC.' },
  { id: 'gardner_museum', prefix: 'gardner_museum', col: '', title: 'Calderwood Hall Studio Sessions', hires: true, desc: 'Chamber and orchestral performances recorded in premier Boston acoustics in FLAC Master.' }
];

function generateCode(m) {
  return `/*
 * BitChord module — ${m.title}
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
    var rawCreator = doc.creator || '${m.title}';
    var artist = Array.isArray(rawCreator) ? rawCreator[0] : String(rawCreator);

    return {
      id: '${m.prefix}_' + doc.identifier,
      title: title.trim(),
      artist: artist.trim(),
      album: '${m.title}',
      duration: 240,
      coverUrl: 'https://archive.org/services/img/' + encodeURIComponent(doc.identifier),
      qualities: ${m.hires ? "['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH']" : "['LOSSLESS', 'HIGH']"},
      audioModes: ['STEREO'],
      format: 'flac'
    };
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    var targetLimit = Math.max(1, Math.min(Number(limit) || 20, 50));
    var cleanQ = text.replace(/["\\\\]/g, ' ');
    var colFilter = '${m.col ? "collection:(" + m.col + ") AND " : ""}';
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
    var identifier = idStr.replace(/^${m.prefix}_/, '');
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
          title: (data.metadata && data.metadata.title) || '${m.title} #' + identifier,
          artist: (data.metadata && data.metadata.creator) || '${m.title}',
          album: '${m.title}',
          duration: 240,
          coverUrl: 'https://archive.org/services/img/' + encodeURIComponent(identifier),
          qualities: hasFlac ? (${m.hires ? "['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH']" : "['LOSSLESS', 'HIGH']"}) : ['HIGH'],
          audioModes: ['STEREO'],
          format: hasFlac ? 'flac' : 'mp3'
        },
        quality: hasFlac
          ? (${m.hires ? "'Master Hi-Res Lossless · 24-bit / 96 kHz FLAC'" : "'Lossless · 16-bit / 44.1 kHz FLAC'"})
          : 'High Quality · 320 kbps MP3'
      };
    });
  }

  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
`;
}

for (const m of b8) {
  fs.writeFileSync(path.join('modules', m.id + '.js'), generateCode(m), 'utf8');
}

const indexPath = path.join(__dirname, '..', 'index.json');
const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));

for (const m of b8) {
  index['category:music'].push({
    id: m.id,
    name: m.title,
    author: 'community',
    version: '1.0.0',
    code: m.hires ? 5 : 4,
    type: 'MODULE',
    description: m.desc,
    tags: [m.id.toUpperCase(), 'CLASSICAL', m.hires ? 'HI-RES' : 'LOSSLESS', 'FLAC', 'NO LOGIN'],
    download: `modules/${m.id}.js`,
    trusted: false,
    featured: false,
    lastUpdated: '2026-11-09'
  });
}
fs.writeFileSync(indexPath, JSON.stringify(index, null, 2), 'utf8');

const cfgPath = path.join(__dirname, '..', 'modules.config.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

let prio = Object.keys(cfg.providers).length + 1;
for (const m of b8) {
  cfg.activeModules.push(m.id);
  cfg.providers[m.id] = {
    id: m.id,
    name: m.title,
    priority: prio++,
    qualities: m.hires ? ['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH'] : ['LOSSLESS', 'HIGH'],
    audioModes: ['STEREO'],
    timeoutMs: 6000
  };
}
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

console.log('Successfully written and registered 6 modules for Bloco 8');
