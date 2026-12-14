import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const searchTTL = 24 * 60 * 60000;
const trackTTL = 15 * 60000;
const cacheKey = (scope, path) => createHash('sha256').update(scope).update(path).digest('hex');

function read(file, initial) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return initial;
    throw new Error(`Cannot read Spotify cache ${file} (${error.code ?? 'invalid JSON'}).`);
  }
}

function save(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  renameSync(temp, file);
}

// Keep only fields used by trackSummary and the playlist eligibility checks.
function compact(t) {
  return {
    id: t.id, uri: t.uri, name: t.name, type: t.type, duration_ms: t.duration_ms,
    artists: t.artists?.map(({ name }) => ({ name })),
    album: { name: t.album?.name, release_date: t.album?.release_date },
    external_ids: { isrc: t.external_ids?.isrc }, external_urls: { spotify: t.external_urls?.spotify },
    is_playable: t.is_playable, is_local: t.is_local, linked_from: Boolean(t.linked_from),
    restrictions: t.restrictions && { reason: t.restrictions.reason },
  };
}

export class CatalogCache {
  #entries;
  #retryAt = 0;
  constructor(file) {
    this.file = file;
  }

  get retryAt() {
    return this.file ? read(this.file + '.retry', 0) : this.#retryAt;
  }

  defer(seconds) {
    this.#retryAt = Math.max(this.retryAt, Date.now() + seconds * 1000);
    if (this.file) save(this.file + '.retry', this.#retryAt);
  }

  get(scope, path) {
    this.#entries ??= new Map(this.file ? read(this.file, []) : []);
    const hit = this.#entries.get(cacheKey(scope, path));
    if (hit && hit.expires > Date.now()) return structuredClone(hit.value);
  }

  remember(scope, path, result) {
    const search = path.startsWith('search?');
    if (search && !Array.isArray(result?.tracks?.items)) return;
    const now = Date.now();
    const updates = new Map();
    if (search) {
      const { items, total } = result.tracks;
      updates.set(cacheKey(scope, path), { expires: now + searchTTL, value: { tracks: { items: items.map(compact), total } } });
    }
    for (const track of search ? result.tracks.items : [result]) {
      if (track?.type !== 'track' || track.is_playable !== true || track.is_local || track.linked_from || track.restrictions) continue;
      if (!/^[a-zA-Z0-9]{22}$/.test(track.id) || track.uri !== 'spotify:track:' + track.id || !track.name || !track.artists?.length || !track.album?.name || !track.duration_ms) continue;
      const target = 'tracks/' + track.id;
      if (search || path === target) updates.set(cacheKey(scope, target), { expires: now + trackTTL, value: compact(track) });
    }
    if (!updates.size) return;
    const entries = this.file ? read(this.file, []) : [...this.#entries];
    const fresh = entries.filter(([key, item]) => item.expires > now && !updates.has(key));
    const next = fresh.concat([...updates]).slice(-1500);
    if (this.file) save(this.file, next);
    this.#entries = new Map(next);
  }
}
