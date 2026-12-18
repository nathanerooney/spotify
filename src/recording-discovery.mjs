import { readFileSync, readdirSync } from 'node:fs';

const spotifyId = /^[A-Za-z0-9]{22}$/;
const normalize = value => String(value ?? '').normalize('NFKD').toLowerCase()
  .replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, '');
const titleKey = title => normalize(title?.split(/\s[-–—]\s|\s*\(/u)[0]);
const releaseKey = row => normalize(row.releaseKey ?? (row.edition?.includes(' · ') ? row.edition.split(' · ')[0] : ''));
export const recordingQuery = row => (typeof row.spotifyQuery === 'string' && row.spotifyQuery.trim()) ||
  (row.artist + ' ' + row.title).trim().slice(0, 250).trim();
const asArray = value => Array.isArray(value) ? value : [];
const isrcKey = value => {
  const key = normalize(value);
  return /^[a-z]{2}[a-z0-9]{3}\d{7}$/.test(key) ? key : '';
};
function identifier(value, kind) {
  if (typeof value !== 'string') return;
  const id = value.match(new RegExp('^(?:spotify:' + kind + ':|https://open\\.spotify\\.com/' + kind + '/)([a-zA-Z0-9]{22})(?:[?#].*)?$'))?.[1] ?? value;
  return spotifyId.test(id) ? id : undefined;
}
const uri = value => {
  const id = identifier(value, 'track');
  return id && 'spotify:track:' + id;
};
const tracks = row => [...new Set([
  row.spotifyTrackId, row.spotifyTrackUrl, ...asArray(row.spotifyTrackIds),
  row.spotify?.uri, ...asArray(row.additionalSpotify).map(track => track.uri),
  ...asArray(row.tracks).map(track => track.uri),
].map(uri).filter(Boolean))];

function getJson(root, name) {
  try { return JSON.parse(readFileSync(new URL(name, root), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

// The repository's reviewed selections are the durable index. Spotify response
// pages are temporary evidence and are never promoted to a recording-ID match.
export function loadRecordingIndex(root = new URL('../jazz-history/', import.meta.url), { beforeVolume = Infinity } = {}) {
  const reviewed = [];
  for (const row of getJson(root, 'catalog.json')?.recordings ?? []) reviewed.push(row);
  for (const folder of readdirSync(root).sort()) {
    const match = /^volume-(\d+)$/.exec(folder);
    if (!match || Number(match[1]) >= beforeVolume) continue;
    for (const name of ['spotify-matching', 'year-end-matching', 'year-end-preview']) {
      const file = folder + '/' + name + '.json';
      for (const row of getJson(root, file)?.entries ?? []) {
        if (row.status === 'previewed' || row.status === 'matched' || row.status === 'verified' ||
            (name === 'year-end-matching' && row.spotify)) reviewed.push({ ...row, file });
      }
    }
  }
  return reviewed;
}

export function estimateDiscovery(recordings, { reviewed = [], pages = [] } = {}) {
  if (!Array.isArray(recordings) || !recordings.length || recordings.length > 2000 ||
      recordings.some(row => !row || typeof row.id !== 'string' || !row.id.trim() ||
        typeof row.title !== 'string' || !titleKey(row.title) ||
        typeof row.artist !== 'string' || !normalize(row.artist))) {
    throw new Error('Supply 1–2000 recordings with id, title and artist.');
  }
  const byRecording = new Map(), byRelease = new Map(), byTitle = new Map(), byIsrc = new Map();
  const seenPages = new Set(), albumPages = new Map();
  const append = (map, key, value) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  };
  for (const prior of reviewed) {
    if (!tracks(prior).length) continue;
    append(byRecording, prior.id, prior);
    const albumId = identifier(prior.spotifyAlbumId ?? prior.spotify?.albumId, 'album');
    if (albumId) append(byRelease, releaseKey(prior), albumId);
  }
  for (const page of pages) {
    if (page.query && page.limit === 10 && page.offset === 0) seenPages.add(page.query);
    if (page.albumId) append(albumPages, page.albumId, page);
    for (const candidate of page.candidates ?? []) {
      if (!uri(candidate.uri)) continue;
      append(byTitle, titleKey(candidate.title), candidate);
      append(byIsrc, isrcKey(candidate.isrc), candidate);
    }
  }

  const albumRequests = new Map(), releaseGroups = new Map(), searches = new Map();
  const rows = recordings.map(row => {
    const base = { id: row.id, title: row.title, artist: row.artist };
    const excluded = new Set(asArray(row.excludeUris).map(uri));
    const explicit = tracks(row);
    const saved = new Map();
    for (const prior of byRecording.get(row.id) ?? []) {
      const uris = tracks(prior);
      if (!uris.some(value => excluded.has(value))) saved.set(uris.join(','), uris);
    }
    if (explicit.length && !explicit.some(value => excluded.has(value))) return { ...base, status: 'supplied', uris: explicit };
    if (saved.size === 1) return { ...base, status: 'reviewed', uris: saved.values().next().value };
    if (saved.size > 1) return { ...base, status: 'conflict', orders: [...saved.values()] };

    const release = releaseKey(row);
    const priorAlbums = new Set(byRelease.get(release));
    const albumId = identifier(row.spotifyAlbumId ?? row.spotifyAlbumUrl ?? row.spotify?.albumId, 'album') ??
      (priorAlbums.size === 1 ? priorAlbums.values().next().value : undefined);
    const album = albumPages.get(albumId) ?? [];
    const artist = normalize(row.artist);
    const isrc = isrcKey(row.isrc);
    const leads = new Map();
    for (const c of [...byIsrc.get(isrc) ?? [], ...byTitle.get(titleKey(row.title)) ?? []]) {
      const candidateUri = uri(c.uri);
      if (excluded.has(candidateUri)) continue;
      const sameIsrc = isrc && isrc === isrcKey(c.isrc);
      const sameArtist = asArray(c.artists).some(name => {
        const credit = normalize(name);
        return credit === artist || (credit.length > 4 && artist.includes(credit));
      });
      if (!sameIsrc && !sameArtist && !(albumId && c.albumId === albumId)) continue;
      const score = (sameIsrc ? 4 : 0) + (albumId && c.albumId === albumId ? 2 : 0) + (sameArtist ? 1 : 0);
      if (!leads.has(candidateUri) || leads.get(candidateUri).score < score) {
        leads.set(candidateUri, {
          uri: candidateUri, title: c.title, artists: c.artists, album: c.album, albumId: c.albumId,
          discNumber: c.discNumber, trackNumber: c.trackNumber, durationMs: c.durationMs, isrc: c.isrc, score,
        });
      }
    }
    const candidates = [...leads.values()].sort((a, b) => b.score - a.score);
    let offset = 0;
    while (offset !== null) {
      const page = album.find(item => item.offset === offset);
      if (!page || (page.nextOffset !== null && !(page.nextOffset > offset))) break;
      offset = page.nextOffset;
    }
    if (albumId && offset !== null && !candidates.some(candidate => candidate.albumId === albumId)) {
      append(albumRequests, albumId + ':' + offset, { albumId, offset, id: row.id });
      return { ...base, status: 'albumLookup', candidates };
    }
    if (candidates.length) return { ...base, status: 'candidateReview', candidates };
    const query = recordingQuery(row);
    if (seenPages.has(query)) return { ...base, status: 'searched', query };
    if (release && !albumId) append(releaseGroups, release, { id: row.id, query });
    else append(searches, query, row.id);
    return { ...base, status: 'searchLookup', query };
  });

  const grouped = [...releaseGroups.values()].filter(group => group.length > 1);
  for (const group of releaseGroups.values()) {
    if (group.length === 1) append(searches, group[0].query, group[0].id);
  }
  const albumLookups = [...albumRequests.values()].map(group => ({
    albumId: group[0].albumId, offset: group[0].offset, recordingIds: group.map(row => row.id),
  }));
  const releaseSeeds = grouped.map(group => ({ query: group[0].query, recordingIds: group.map(row => row.id) }));
  const individualSearches = [...searches].map(([query, recordingIds]) => ({ query, recordingIds }));
  const counts = {};
  for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
  return {
    counts,
    firstPass: { albumPages: albumLookups.length, releaseSearches: releaseSeeds.length, trackSearches: individualSearches.length },
    albumLookups, releaseSeeds, individualSearches, rows,
    note: 'Run album lookups and release seeds first. Review candidates and re-estimate before individual searches. Counts exclude follow-ups, playability validation and playlist writes.',
  };
}
