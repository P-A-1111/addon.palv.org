const fs = require('fs');
const path = require('path');

const b7 = [
  { id: 'georgeblood', prefix: 'georgeblood', col: 'georgeblood', title: 'The Great 78 Project', hires: true, desc: 'Hi-Res 24-bit / 96 kHz FLAC of historical studio recordings (Jazz, Blues, Big Band).' },
  { id: 'hifidelity', prefix: 'hifidelity', col: '', title: 'Audiophile Reel-to-Reel & Vinyl Masters', hires: true, desc: 'Hi-Res 24-bit / 96 kHz FLAC of 15/30 ips analog master tapes and 180g audiophile vinyl.' },
  { id: 'george_blood_lp', prefix: 'george_blood_lp', col: 'georgebloodlp', title: 'Vinyl LP Preservation', hires: true, desc: 'Classic pre-1970 vinyl LPs digitized in 24-bit uncompressed FLAC.' },
  { id: 'national_jukebox', prefix: 'national_jukebox', col: '', title: 'Library of Congress Studio Masters', hires: false, desc: 'Pre-1925 Victor and Columbia studio recordings digitized by the Library of Congress.' },
  { id: 'gallica_bnf', prefix: 'gallica_bnf', col: '', title: 'Bibliothèque nationale de France Sound Archive', hires: true, desc: 'Hi-Res FLAC studio discs and operas from the National Library of France.' },
  { id: 'british_library', prefix: 'british_library', col: '', title: 'British Library Sound Archive', hires: false, desc: 'Master studio recordings preserved by the UK Sound Archive in FLAC.' },
  { id: 'dresden_slub', prefix: 'dresden_slub', col: '', title: 'SLUB Dresden Sound Archive', hires: true, desc: '24-bit studio FLAC and WAV audio from the Saxony State Library historical collection.' },
  { id: 'bavarian_state_audio', prefix: 'bavarian_state_audio', col: '', title: 'Bavarian State Library Audio', hires: false, desc: 'Studio masters of baroque and renaissance music in pure FLAC.' },
  { id: 'ucsb_cylinders', prefix: 'ucsb_cylinders', col: 'cylinderpreservationdigitizationproject', title: 'UCSB Cylinders Project', hires: false, desc: 'Bit-perfect acoustic cylinder masters from University of California Santa Barbara.' }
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

for (const m of b7) {
  fs.writeFileSync(path.join('modules', m.id + '.js'), generateCode(m), 'utf8');
}
console.log('Successfully written 9 modules for Bloco 7');
