'use strict';

// Arweave Audio module: audio transactions on Arweave via its public
// GraphQL gateway. Restored from the pre-cleanup module set, rewritten
// readable. Quality comes from the transaction content type only.

const GRAPHQL = 'https://arweave.net/graphql';
const GATEWAY = 'https://arweave.net';

async function queryTransactions(first) {
  const query = 'query { transactions(tags: [{ name: "Content-Type", values: ["audio/flac", "audio/mpeg", "audio/ogg"] }], first: ' + first + ') { edges { node { id tags { name value } } } } }';
  const res = await fetch(GRAPHQL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error('Arweave request failed: HTTP ' + res.status);
  const data = await res.json();
  const edges = data && data.data && data.data.transactions ? data.data.transactions.edges : [];
  return Array.isArray(edges) ? edges.map((e) => e.node).filter(Boolean) : [];
}

function tagValue(node, name) {
  const tags = Array.isArray(node.tags) ? node.tags : [];
  const hit = tags.find((t) => String(t.name).toLowerCase() === name);
  return hit ? String(hit.value) : '';
}

function buildTrack(node) {
  const type = tagValue(node, 'content-type');
  const isFlac = type.includes('flac');
  return {
    id: 'arweave_audio_' + node.id,
    title: tagValue(node, 'title') || 'Arweave audio ' + node.id.slice(0, 8),
    artist: tagValue(node, 'artist') || 'Unknown artist',
    album: 'Arweave',
    duration: 0,
    coverUrl: '',
    format: isFlac ? 'flac' : 'mp3',
    audioQuality: isFlac ? 'LOSSLESS' : 'HIGH',
    qualities: isFlac ? ['LOSSLESS', 'HIGH'] : ['HIGH'],
    audioModes: ['STEREO'],
    source: 'arweave_audio',
    streamUrl: GATEWAY + '/' + node.id
  };
}

async function searchTracks(query, limit) {
  const q = String(query || '').trim().toLowerCase();
  const max = Math.max(1, Math.min(Number(limit) || 20, 50));
  if (!q) return { tracks: [], total: 0 };
  const nodes = await queryTransactions(50);
  const words = q.split(/\s+/).filter(Boolean);
  const tracks = nodes
    .filter((n) => tagValue(n, 'title') || tagValue(n, 'artist'))
    .map(buildTrack)
    .filter((t) => words.every((w) => (t.title + ' ' + t.artist).toLowerCase().includes(w)))
    .slice(0, max);
  return { tracks, total: tracks.length };
}

async function getTrackStreamUrl(id) {
  const txId = String(id || '').replace(/^arweave_audio_/, '');
  if (!/^[A-Za-z0-9_-]{20,}$/.test(txId)) return null;
  return { streamUrl: GATEWAY + '/' + txId, quality: 'Arweave gateway file (format from transaction)' };
}

module.exports = { searchTracks, getTrackStreamUrl };
