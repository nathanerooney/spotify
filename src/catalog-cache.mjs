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

// Catalog candidates retain edition context and the fields needed for playlist eligibility.
function compact(t) {
  return {
    id: t.id, uri: t.uri, name: t.name, type: t.type, duration_ms: t.duration_ms,
    artists: t.artists?.map(({ name }) => ({ name })),
    album: { id: t.album?.id, name: t.album?.name, release_date: t.album?.release_date },
    disc_number: t.disc_number, track_number: t.track_number,
    external_ids: { isrc: t.external_ids?.isrc }, external_urls: { spotify: t.external_urls?.spotify },
    is_playable: t.is_playable, is_local: t.is_local, linked_from: Boolean(t.linked_from),
    restrictions: t.restrictions && { reason: t.restrictions.reason },
  };
}

export class CatalogCache {
  #entries;
  #cooldown = { retryAt: 0, kind: 'unknown', reason: null };
  constructor(file) {
    this.file = file;
  }

  get cooldown() {
    const state = this.file ? read(this.file + '.retry', this.#cooldown) : this.#cooldown;
    // Earlier versions wrote only the absolute deadline.
    return typeof state === 'number' ? { retryAt: state, kind: 'unknown', reason: null } : state;
  }

  defer(seconds, kind, reason) {
    const previous = this.cooldown;
    const retryAt = seconds === null ? 0 : Date.now() + seconds * 1000;
    if (previous.retryAt > Date.now() && previous.retryAt > retryAt) return;
    this.#cooldown = { retryAt, kind, reason };
    if (this.file) save(this.file + '.retry', this.#cooldown);
  }

  get(scope, path) {
    this.#entries ??= new Map(this.file ? read(this.file, []) : []);
    const hit = this.#entries.get(cacheKey(scope, path));
    if (hit && hit.expires > Date.now()) return structuredClone(hit.value);
  }

  discoveryPages(scope) {
    const prefix = cacheKey(scope, 'discovery');
    const entries = this.file ? read(this.file, []) : [...(this.#entries ?? [])];
    return entries.flatMap(([, item]) => item.expires > Date.now() && item.discovery?.scope === prefix
      ? [{ albumId: item.discovery.albumId, offset: item.discovery.offset, value: item.value }] : []);
  }

  rememberPage(scope, path, result) {
    const search = path.startsWith('search?');
    const page = search ? result?.tracks : result;
    if (!Array.isArray(page?.items)) return;
    const { items, total, next } = page;
    const value = { items: items.map(compact), total, ...(search ? {} : { next: Boolean(next) }) };
    const now = Date.now();
    const albumId = search ? undefined : path.split('/')[1];
    const offset = search ? undefined : Number(new URLSearchParams(path.split('?')[1]).get('offset'));
    const updates = new Map([[cacheKey(scope, path), {
      expires: now + searchTTL, value: search ? { tracks: value } : value,
      discovery: { scope: cacheKey(scope, 'discovery'), albumId, offset },
    }]]);
    // Album pages can contain simplified tracks. Fresh playability comes from track results.
    if (search) this.addTracks(updates, scope, items, now);
    this.saveEntries(updates, now);
  }

  rememberTracks(scope, tracks) {
    const now = Date.now();
    const updates = new Map();
    this.addTracks(updates, scope, tracks, now);
    this.saveEntries(updates, now);
  }

  addTracks(updates, scope, tracks, now) {
    for (const track of tracks) {
      if (track?.type !== 'track' || track.is_playable !== true || track.is_local || track.linked_from || track.restrictions) continue;
      if (!/^[a-zA-Z0-9]{22}$/.test(track.id) || track.uri !== 'spotify:track:' + track.id || !track.name || !track.artists?.length || !track.album?.name || !track.duration_ms) continue;
      updates.set(cacheKey(scope, 'tracks/' + track.id), { expires: now + trackTTL, value: compact(track) });
    }
  }

  saveEntries(updates, now) {
    if (!updates.size) return;
    const entries = this.file ? read(this.file, []) : [...(this.#entries ?? [])];
    const fresh = entries.filter(([key, item]) => item.expires > now && !updates.has(key));
    const next = fresh.concat([...updates]).slice(-1500);
    if (this.file) save(this.file, next);
    this.#entries = new Map(next);
  }
}
