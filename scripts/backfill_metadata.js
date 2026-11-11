const { DatabaseSync } = require('node:sqlite');
const dbPath = process.argv[2] || '/home/addon.palv.org/data/addon.db';
const db = new DatabaseSync(dbPath);

// Delete any archive tracks
const delRes = db.prepare("DELETE FROM trending_tracks WHERE track_id LIKE 'archive_%' OR track_id LIKE 'classical_%'").run();
console.log('Deleted archive/classical from trending:', delRes);

// Fetch all tracks with missing title or artist
const rows = db.prepare("SELECT track_id, title, artist, artwork_url FROM trending_tracks").all();
console.log(`Found ${rows.length} trending tracks to check.`);

async function fetchMetadata(trackId) {
  if (trackId.startsWith('netease_')) {
    const id = trackId.slice(8);
    try {
      const res = await fetch(`https://music.163.com/api/song/detail/?id=${id}&ids=%5B${id}%5D`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          'Referer': 'https://music.163.com/'
        },
        signal: AbortSignal.timeout(3500)
      });
      if (res.ok) {
        const d = await res.json();
        const s = d?.songs?.[0];
        if (s) {
          const title = s.name || '';
          const artist = (s.artists || []).map(a => a.name).filter(Boolean).join(', ');
          const pic = (s.album?.picUrl || '').replace(/^http:\/\//, 'https://');
          return { title, artist, pic };
        }
      }
    } catch (e) {}

    // Fallback meting
    try {
      const res2 = await fetch(`https://api.injahow.cn/meting/?server=netease&type=song&id=${id}`, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(3000)
      });
      if (res2.ok) {
        const list = await res2.json();
        const s = Array.isArray(list) ? list[0] : list;
        if (s && s.name) {
          return {
            title: s.name,
            artist: s.artist || '',
            pic: (s.pic || '').replace(/^http:\/\//, 'https://')
          };
        }
      }
    } catch (e) {}
  }
  return null;
}

async function run() {
  const updateStmt = db.prepare("UPDATE trending_tracks SET title = ?, artist = ?, artwork_url = ? WHERE track_id = ?");
  let updated = 0;

  for (const r of rows) {
    // Check if needs metadata update
    const needsTitle = !r.title || r.title === r.track_id || r.title === 'Master Audio Track' || r.title === 'Track';
    const needsArtist = !r.artist || r.artist === 'Artist' || r.artist === 'BitChord Lossless';
    const needsArtwork = !r.artwork_url;

    if (needsTitle || needsArtist || needsArtwork) {
      const meta = await fetchMetadata(r.track_id);
      if (meta && meta.title) {
        updateStmt.run(meta.title, meta.artist || 'Artist', meta.pic || '', r.track_id);
        updated++;
        console.log(`[${updated}] Updated: ${r.track_id} -> ${meta.title} - ${meta.artist}`);
      }
      await new Promise(res => setTimeout(res, 80)); // avoid rate limit
    }
  }

  console.log(`Done! Total updated: ${updated}`);
}

run();
