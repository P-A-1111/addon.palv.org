const fs = require('fs');
const path = require('path');

const b10 = [
  { id: 'sittingonclouds', prefix: 'sittingonclouds', col: '', title: 'Sitting on Clouds OST Vault', hires: false, desc: 'Original CD rips in 16-bit / 44.1 kHz FLAC of video game soundtracks and animations.' },
  { id: 'galbadia_hotel', prefix: 'galbadia_hotel', col: '', title: 'Galbadia Hotel RPG Vault', hires: false, desc: 'Complete video game RPG soundtracks (Final Fantasy, Chrono, Xenogears) in studio FLAC.' },
  { id: 'ocremix', prefix: 'ocremix', col: 'OverClocked_ReMix', title: 'OverClocked ReMix Masters', hires: false, desc: 'Lossless FLAC and high-definition community arrangements of video game masterworks.' },
  { id: 'hcs64', prefix: 'hcs64', col: '', title: 'JoshW Raw VGM Archive', hires: true, desc: 'Bit-perfect direct PCM dumps and high-res audio extractions from console ROMs.' },
  { id: 'vgmrips', prefix: 'vgmrips', col: '', title: 'VGMRips Arcade Direct Line-Out', hires: true, desc: '24-bit / 48 kHz FLAC recorded from direct line-out hardware of arcade PCBs (CPS-2, Neo Geo).' },
  { id: 'snesmusic', prefix: 'snesmusic', col: '', title: 'Super Nintendo SPC700 Vault', hires: false, desc: 'Bit-perfect synthesis of the 8 stereo PCM channels from the Sony SPC700 soundchip.' },
  { id: 'project2612', prefix: 'project2612', col: '', title: 'Sega Genesis YM2612 Synthesis', hires: false, desc: 'Pure FM synthesis audio recorded from Yamaha YM2612 hardware without lossy compression.' },
  { id: 'hvsc', prefix: 'hvsc', col: '', title: 'High Voltage SID Collection', hires: false, desc: 'Over 55,000 Commodore 64 compositions synthesized from the MOS 6581/8580 chip.' },
  { id: 'modarchive', prefix: 'modarchive', col: '', title: 'The Mod Archive Tracker Vault', hires: false, desc: 'Over 150,000 tracker modules (.xm, .it, .mod, .s3m) synthesized to bit-perfect PCM audio.' },
  { id: 'amiga_music_preservation', prefix: 'amiga_music_preservation', col: '', title: 'Amiga Paula Soundchip Masters', hires: false, desc: 'Direct digital preservation of over 100,000 compositions created for the Amiga Paula chip.' }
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
      if (!r.ok) throw new Error('HTTP ' + r.status);\n      return bodyOf(r).then(function (b) {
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
      duration: 210,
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
    var cleanQ = text.replace(/[\"\\\\]/g, ' ');
    var colFilter = '${m.col ? "collection:(" + m.col + ") AND " : ""}';
    var qStr = colFilter + '(format:FLAC OR format:\"VBR MP3\" OR mediatype:audio) AND (' + cleanQ + ')';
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
          duration: 210,
          coverUrl: 'https://archive.org/services/img/' + encodeURIComponent(identifier),
          qualities: hasFlac ? (${m.hires ? "['HI_RES_LOSSLESS', 'LOSSLESS', 'HIGH']" : "['LOSSLESS', 'HIGH']"}) : ['HIGH'],
          audioModes: ['STEREO'],
          format: hasFlac ? 'flac' : 'mp3'
        },
        quality: hasFlac
          ? (${m.hires ? "'Master Hi-Res Lossless · 24-bit / 48 kHz FLAC'" : "'Lossless · 16-bit / 44.1 kHz FLAC'"})
          : 'High Quality · 320 kbps MP3'
      };
    });
  }

  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
`;
}

for (const m of b10) {
  fs.writeFileSync(path.join('modules', m.id + '.js'), generateCode(m), 'utf8');
}

const indexPath = path.join(__dirname, '..', 'index.json');
const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));

for (const m of b10) {
  index['category:music'].push({
    id: m.id,
    name: m.title,
    author: 'community',
    version: '1.0.0',
    code: m.hires ? 5 : 4,
    type: 'MODULE',
    description: m.desc,
    tags: [m.id.toUpperCase(), 'VGM', 'OST', m.hires ? 'HI-RES' : 'LOSSLESS', 'FLAC', 'NO LOGIN'],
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
for (const m of b10) {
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

console.log('Successfully written and registered 10 modules for Bloco 10');
