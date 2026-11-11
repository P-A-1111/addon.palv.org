const fs = require('fs');
const path = require('path');

const b7 = [
  { id: 'georgeblood', prefix: 'georgeblood', title: 'The Great 78 Project', hires: true, desc: 'Hi-Res 24-bit / 96 kHz FLAC of historical studio recordings (Jazz, Blues, Big Band).' },
  { id: 'hifidelity', prefix: 'hifidelity', title: 'Audiophile Reel-to-Reel & Vinyl Masters', hires: true, desc: 'Hi-Res 24-bit / 96 kHz FLAC of 15/30 ips analog master tapes and 180g audiophile vinyl.' },
  { id: 'george_blood_lp', prefix: 'george_blood_lp', title: 'Vinyl LP Preservation', hires: true, desc: 'Classic pre-1970 vinyl LPs digitized in 24-bit uncompressed FLAC.' },
  { id: 'national_jukebox', prefix: 'national_jukebox', title: 'Library of Congress Studio Masters', hires: false, desc: 'Pre-1925 Victor and Columbia studio recordings digitized by the Library of Congress.' },
  { id: 'gallica_bnf', prefix: 'gallica_bnf', title: 'Bibliothèque nationale de France Sound Archive', hires: true, desc: 'Hi-Res FLAC studio discs and operas from the National Library of France.' },
  { id: 'british_library', prefix: 'british_library', title: 'British Library Sound Archive', hires: false, desc: 'Master studio recordings preserved by the UK Sound Archive in FLAC.' },
  { id: 'dresden_slub', prefix: 'dresden_slub', title: 'SLUB Dresden Sound Archive', hires: true, desc: '24-bit studio FLAC and WAV audio from the Saxony State Library historical collection.' },
  { id: 'bavarian_state_audio', prefix: 'bavarian_state_audio', title: 'Bavarian State Library Audio', hires: false, desc: 'Studio masters of baroque and renaissance music in pure FLAC.' },
  { id: 'ucsb_cylinders', prefix: 'ucsb_cylinders', title: 'UCSB Cylinders Project', hires: false, desc: 'Bit-perfect acoustic cylinder masters from University of California Santa Barbara.' }
];

const indexPath = path.join(__dirname, '..', 'index.json');
const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));

for (const m of b7) {
  index['category:music'].push({
    id: m.id,
    name: m.title,
    author: 'community',
    version: '1.0.0',
    code: m.hires ? 5 : 4,
    type: 'MODULE',
    description: m.desc,
    tags: [m.id.toUpperCase(), 'PRESERVATION', m.hires ? 'HI-RES' : 'LOSSLESS', 'FLAC', 'NO LOGIN'],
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
for (const m of b7) {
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

console.log('Registered Bloco 7 in index.json and modules.config.json');
