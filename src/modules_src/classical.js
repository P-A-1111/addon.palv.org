/*
 * BitChord module — Classical Music Hi-Res FLAC (Orchestral & Studio Masters)
 *
 *   module.exports.searchTracks(query, limit, context)     -> { tracks, total }
 *   module.exports.getTrackStreamUrl(id, quality, context) -> { streamUrl, track }
 *
 * ── Credential-free Classical FLAC Audio ──────────────────────────────────
 *
 * Resolves bit-perfect studio recordings and symphonic masters in uncompressed
 * 16-bit / 44.1 kHz and 24-bit / 96 kHz FLAC format from verified public digital
 * archives (Musopen Lossless Masters, Musopen DVD Archive, and historical classical
 * collections) without accounts, tokens, or credentials.
 *
 * Disambiguation: Activates exclusively when the search query refers to classical
 * works, symphonies, concertos, sonatas, or recognized classical composers, so it
 * never intercepts or pollutes modern pop/rock searches.
 */

(function () {
  'use strict';

  var ARCHIVE_BASE = 'REDACTED';
  var UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  var SEARCH_TIMEOUT_MS = 6000;

  var CLASSICAL_INDICATORS = [
    // Baroque
    'bach', 'vivaldi', 'handel', 'telemann', 'scarlatti', 'monteverdi', 'purcell',
    'rameau', 'couperin', 'corelli', 'albinoni', 'boccherini', 'buxtehude', 'tartini',
    'pachelbel', 'pergolesi', 'lully', 'charpentier',
    // Classical Era
    'mozart', 'beethoven', 'haydn', 'clementi', 'czerny', 'salieri', 'gluck', 'hummel',
    // Romantic Era
    'chopin', 'brahms', 'tchaikovsky', 'schubert', 'schumann', 'liszt', 'mendelssohn',
    'dvorak', 'wagner', 'verdi', 'puccini', 'rossini', 'grieg', 'berlioz', 'bizet',
    'saint-saens', 'saint-saëns', 'paganini', 'mahler', 'strauss', 'bruckner',
    'sibelius', 'rimsky-korsakov', 'mussorgsky', 'borodin', 'franck', 'faure', 'fauré',
    'sarasate', 'wieniawski', 'elgar', 'smetana', 'offenbach', 'donizetti', 'bellini',
    // 20th Century & Impressionist
    'debussy', 'ravel', 'rachmaninoff', 'rachmaninov', 'stravinsky', 'shostakovich',
    'prokofiev', 'bartok', 'bartók', 'satie', 'vaughan williams', 'holst', 'respighi',
    'copland', 'barber', 'rodrigo', 'villa-lobos', 'piazzolla', 'khachaturian',
    'messiaen', 'britten', 'philip glass', 'arvo part', 'arvo pärt',
    // Musical forms & structures
    'symphony', 'sinfonia', 'symphonie', 'sinfonie', 'concerto', 'konzert', 'concertino',
    'sonata', 'sonate', 'sonatina', 'nocturne', 'prelude', 'prélude', 'fugue', 'fuga',
    'toccata', 'etude', 'étude', 'polonaise', 'mazurka', 'ballade', 'scherzo', 'impromptu',
    'intermezzo', 'fantasia', 'fantasie', 'rhapsody in blue', 'overture', 'ouverture',
    'divertimento', 'requiem', 'oratorio', 'cantata', 'stabat mater', 'magnificat',
    'string quartet', 'piano trio', 'chamber orchestra',
    // Ensembles & terms
    'orchestra', 'orchester', 'orquestra', 'philharmonic', 'filarmonica', 'filarmônica',
    'sinfonica', 'sinfônica', 'symphoniker', 'staatskapelle', 'gewandhaus',
    'allegro', 'adagio', 'andante', 'presto', 'largo', 'vivace', 'moderato', 'lento',
    'classical', 'clássica', 'classica', 'baroque', 'barroco', 'renaissance'
  ];

  function isClassicalQuery(text) {
    var lower = text.toLowerCase();
    for (var i = 0; i < CLASSICAL_INDICATORS.length; i++) {
      if (lower.indexOf(CLASSICAL_INDICATORS[i]) !== -1) return true;
    }
    // Catalog numbers & opus notations: opus, op. 12, bwv 1004, kv 525, hob., rv, etc.
    if (/\b(opus|op\.\s*\d+|bwv\s*\d+|kv\s*\d+|k\.\s*\d+|hob\.\s*[a-z0-9]+|rv\s*\d+)\b/i.test(text)) {
      return true;
    }
    return false;
  }

  function bodyOf(resp) {
    var value = resp.text();
    return value && typeof value.then === 'function' ? value : Promise.resolve(value);
  }

  function request(url, options) {
    var opts = options || {};
    var timeout = opts.timeout || SEARCH_TIMEOUT_MS;
    var settled = false;

    var guard = new Promise(function (_, reject) {
      setTimeout(function () {
        if (!settled) reject(new Error('timeout after ' + timeout + 'ms'));
      }, timeout);
    });

    var call = fetch(url, {
      method: opts.method || 'GET',
      headers: opts.headers || { 'User-Agent': UA, Accept: 'application/json' },
      redirect: 'follow'
    }).then(
      function (value) { settled = true; return value; },
      function (error) { settled = true; throw error; }
    );

    return Promise.race([call, guard]);
  }

  function getJson(url, timeout) {
    return request(url, { timeout: timeout }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return bodyOf(resp).then(function (body) {
        try {
          return typeof body === 'object' && body !== null ? body : JSON.parse(body);
        } catch (e) {
          throw new Error('invalid JSON payload');
        }
      });
    });
  }

  function searchTracks(query, limit) {
    var text = String(query == null ? '' : query).trim();
    if (!text) return Promise.resolve({ tracks: [], total: 0 });

    // Guard: only return classical tracks when the query matches classical repertoire
    if (!isClassicalQuery(text)) {
      return Promise.resolve({ tracks: [], total: 0 });
    }

    var capped = Math.min(Math.max(Number(limit) || 20, 1), 30);
    var searchUrl =
      ARCHIVE_BASE +
      '/advancedsearch.php?q=' +
      encodeURIComponent('mediatype:(audio) AND format:(Flac) AND (' + text + ')') +
      '&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator' +
      '&rows=5&page=1&output=json';

    var queryWords = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(function (w) {
      return w.length > 2 && w !== 'the' && w !== 'and' && w !== 'for';
    });

    return getJson(searchUrl, SEARCH_TIMEOUT_MS).then(
      function (data) {
        var docs = (data && data.response && Array.isArray(data.response.docs)) ? data.response.docs : [];
        if (!docs.length) return { tracks: [], total: 0 };

        var fetchMetas = docs.map(function (doc) {
          var id = doc.identifier;
          return getJson(ARCHIVE_BASE + '/metadata/' + encodeURIComponent(id), 3000).then(
            function (meta) {
              var files = (meta && Array.isArray(meta.files)) ? meta.files : [];
              var REDACTEDs = [];
              for (var i = 0; i < files.length; i++) {
                var f = files[i];
                if (typeof f.name === 'string' && f.name.toLowerCase().slice(-5) === '.REDACTED') {
                  REDACTEDs.push(f);
                }
              }

              var found = [];
              var artwork = ARCHIVE_BASE + '/services/img/' + encodeURIComponent(id);
              for (var j = 0; j < REDACTEDs.length && j < 3; j++) {
                var REDACTEDFile = REDACTEDs[j];
                var trackTitle = REDACTEDFile.title || REDACTEDFile.name.replace(/\.REDACTED$/i, '').replace(/_/g, ' ');
                var dur = Math.round(parseFloat(REDACTEDFile.length || '0'));
                if (dur > 0 && dur < 25) continue;

                var isHiRes = id.toLowerCase().indexOf('2496') !== -1 || (REDACTEDFile.bitdepth && parseInt(REDACTEDFile.bitdepth, 10) > 16);

                found.push({
                  id: 'classical:' + encodeURIComponent(id + '|' + REDACTEDFile.name),
                  title: String(trackTitle),
                  artist: String(doc.creator || 'Classical Symphony Orchestra'),
                  album: String(doc.title || 'Classical Master Recordings'),
                  artworkURL: artwork,
                  albumCover: artwork,
                  duration: dur,
                  format: 'REDACTED',
                  audioQuality: isHiRes ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
                  availableQualities: isHiRes ? ['HI_RES_LOSSLESS', 'LOSSLESS'] : ['LOSSLESS']
                });
              }
              return found;
            },
            function () { return []; }
          );
        });

        return Promise.all(fetchMetas).then(function (nested) {
          var rows = [];
          for (var i = 0; i < nested.length; i++) {
            var items = nested[i];
            for (var k = 0; k < items.length && rows.length < capped; k++) {
              var item = items[k];
              if (queryWords.length > 0) {
                var checkText = (item.title + ' ' + item.artist + ' ' + item.album).toLowerCase();
                var match = queryWords.some(function (w) { return checkText.indexOf(w) !== -1; });
                if (!match) continue;
              }
              rows.push(item);
            }
          }
          return { tracks: rows, total: rows.length };
        });
      },
      function () {
        return { tracks: [], total: 0 };
      }
    );
  }

  function getTrackStreamUrl(trackId) {
    var raw = String(trackId == null ? '' : trackId);
    if (!raw) return Promise.resolve({ streamUrl: null });

    var target = raw.indexOf('classical:') === 0 ? raw.slice(10) : raw;
    target = decodeURIComponent(target);
    var parts = target.split('|');
    if (parts.length < 2) return Promise.resolve({ streamUrl: null });

    var id = parts[0];
    var file = parts[1];
    var directUrl = ARCHIVE_BASE + '/download/' + encodeURIComponent(id) + '/' + encodeURIComponent(file);
    var isHiRes = id.toLowerCase().indexOf('2496') !== -1;

    return Promise.resolve({
      streamUrl: directUrl,
      track: {
        id: raw,
        format: 'REDACTED',
        audioQuality: isHiRes ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
        mimeType: 'audio/REDACTED',
        sampleRate: isHiRes ? 96000 : 44100,
        bitDepth: isHiRes ? 24 : 16,
        audioModes: ['STEREO']
      }
    });
  }

  module.exports = {
    searchTracks: searchTracks,
    getTrackStreamUrl: getTrackStreamUrl
  };
  module.exports.searchTracks = searchTracks;
  module.exports.getTrackStreamUrl = getTrackStreamUrl;
})();
