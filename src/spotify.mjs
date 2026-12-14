import { createHash } from 'node:crypto';
import { CatalogCache } from './catalog-cache.mjs';

const idPattern = /^[A-Za-z0-9]{22}$/;
export function spotifyId(value) {
  if (!idPattern.test(value ?? '')) throw new Error('Expected a 22-character Spotify ID.');
  return value;
}
export function validateDraft(input) {
  if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100) throw new Error('Playlist name must contain 1–100 characters.');
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 300)) throw new Error('Description must be at most 300 characters.');
  if (!Array.isArray(input.uris) || !input.uris.length || input.uris.length > 1000) throw new Error('Supply 1–1000 explicitly selected track URIs.');
  for (const uri of input.uris) if (typeof uri !== 'string' || !/^spotify:track:[A-Za-z0-9]{22}$/.test(uri)) throw new Error('Every entry must be a Spotify track URI. Resolve ambiguous recordings before planning.');
  return { name: input.name.trim(), description: input.description ?? '', public: false, uris: [...input.uris] };
}
const trackSummary = track => ({ uri: track.uri, title: track.name, artists: track.artists?.map(a => a.name),
  album: track.album?.name, albumReleaseDate: track.album?.release_date, durationMs: track.duration_ms,
  isrc: track.external_ids?.isrc, playable: track.is_playable, restrictions: track.restrictions,
  url: track.external_urls?.spotify });

export class Spotify {
  constructor(auth, fetcher = fetch, cacheFile) {
    this.auth = auth;
    this.fetcher = fetcher;
    this.plans = new Map();
    this.catalog = new CatalogCache(cacheFile);
  }
  async request(path, { method = 'GET', body } = {}, refreshed = false) {
    const url = new URL(path, 'https://api.spotify.com/v1/');
    if (url.origin !== 'https://api.spotify.com' || !url.pathname.startsWith('/v1/')) throw new Error('Unexpected Spotify API URL.');
    const retryAt = this.catalog.retryAt;
    if (retryAt > Date.now()) {
      throw new Error(`Spotify HTTP 429 cooldown; Retry-After: ${Math.ceil((retryAt - Date.now()) / 1000)} seconds. No request sent.`);
    }
    const { token, scope } = await this.auth.session();
    // Availability depends on the session. Account checks and playlist snapshots always go to Spotify.
    const catalogRead = method === 'GET' && (path.startsWith('search?') || path.startsWith('tracks/'));
    const cached = catalogRead && this.catalog.get(scope, path);
    if (cached) return cached;
    let response;
    try {
      response = await this.fetcher(url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
    } catch {
      throw new Error(method === 'GET' ? 'Spotify request failed or timed out.' : 'Spotify write outcome is unknown; inspect the account before retrying.');
    }
    // Never replay writes after a timeout, rate limit, or other uncertain outcome.
    if (response.status === 401 && method === 'GET' && !refreshed) {
      await this.auth.token(true);
      return this.request(path, { method, body }, true);
    }
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      if (Number.isFinite(seconds) && seconds > 0) this.catalog.defer(seconds);
    }
    if (!response.ok) throw new Error(`Spotify HTTP ${response.status}${response.status === 429 ? `; Retry-After: ${response.headers.get('retry-after') ?? 'not supplied'} seconds` : ''}. No write was retried.`);
    const result = response.status === 204 ? null : await response.json();
    if (catalogRead) this.catalog.remember(scope, path, result);
    return result;
  }
  async me() { const me = await this.request('me'); return { id: me.id, name: me.display_name, url: me.external_urls?.spotify }; }
  async search(query, limit = 10, offset = 0) {
    if (typeof query !== 'string' || !query.trim() || query.length > 500) throw new Error('Supply a search query of 1–500 characters.');
    if (!Number.isInteger(limit) || limit < 1 || limit > 10 || !Number.isInteger(offset) || offset < 0 || offset > 1000) throw new Error('Search limit must be 1–10 and offset 0–1000.');
    const result = await this.request(`search?${new URLSearchParams({ q: query, type: 'track', limit, offset })}`);
    return { candidates: result.tracks.items.map(trackSummary), total: result.tracks.total,
      warning: 'Candidates only. Album release dates do not prove historical recording dates or takes.' };
  }
  async playlists(offset = 0) {
    if (!Number.isInteger(offset) || offset < 0) throw new Error('Offset must be a nonnegative integer.');
    const result = await this.request(`me/playlists?limit=50&offset=${offset}`);
    return { items: result.items.map(p => ({ id: p.id, name: p.name, owner: p.owner?.id, url: p.external_urls?.spotify })), total: result.total, nextOffset: result.next ? offset + result.items.length : null };
  }
  async playlist(id) {
    spotifyId(id);
    const before = await this.request(`playlists/${id}`);
    const items = [];
    let next = `playlists/${id}/items?limit=50`;
    while (next) {
      const page = await this.request(next);
      items.push(...page.items);
      next = page.next;
    }
    const after = await this.request(`playlists/${id}`);
    if (before.snapshot_id !== after.snapshot_id) throw new Error('Playlist changed while reading; request a new snapshot.');
    return { id, name: after.name, snapshotId: after.snapshot_id, url: after.external_urls?.spotify, items };
  }
  async plan(input) {
    const draft = validateDraft(input);
    const account = await this.me();
    const tracks = [];
    for (const uri of draft.uris) {
      const track = await this.request(`tracks/${uri.split(':')[2]}`);
      if (track.is_playable === false || track.restrictions || track.is_local || track.type !== 'track') throw new Error(`Track cannot be used: ${uri}`);
      if (track.uri !== uri) throw new Error(`Spotify relinked ${uri}; explicitly review the returned recording before selecting it.`);
      tracks.push(trackSummary(track));
    }
    const plan = { ...draft, accountId: account.id };
    const digest = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
    this.plans.set(digest, { plan, expires: Date.now() + 30 * 60000, state: 'planned' });
    return { digest, expiresInMinutes: 30, account, name: draft.name, description: draft.description, public: false, count: tracks.length, tracks,
      instruction: 'Review exact recordings and order with the user. Pass this digest to create_playlist only after approval. This creates a NEW private playlist.' };
  }
  async create(digest) {
    const saved = this.plans.get(digest);
    if (!saved || saved.state !== 'planned' || saved.expires < Date.now()) throw new Error('Plan is missing, expired, or already attempted. Make a fresh plan.');
    // Claim before the first await so simultaneous calls cannot create duplicate playlists.
    saved.state = 'attempted';
    const { plan } = saved;
    if ((await this.me()).id !== plan.accountId) throw new Error('Spotify account changed since review.');
    const { name, description, public: isPublic, uris } = plan;
    const playlist = await this.request('me/playlists', { method: 'POST', body: { name, description, public: isPublic } });
    const id = spotifyId(playlist.id);
    let acknowledged = 0;
    try {
      for (let offset = 0; offset < uris.length; offset += 100) {
        await this.request(`playlists/${id}/items`, { method: 'POST', body: { uris: uris.slice(offset, offset + 100) } });
        acknowledged = Math.min(offset + 100, uris.length);
      }
      const readback = await this.playlist(id);
      const actual = readback.items.map(entry => (entry.item ?? entry.track)?.uri);
      if (JSON.stringify(actual) !== JSON.stringify(uris)) throw new Error('Readback did not match the selected tracks and exact order.');
      saved.state = 'verified';
      return { status: 'verified', id, url: playlist.external_urls?.spotify, count: actual.length, snapshotId: readback.snapshotId };
    } catch (error) {
      throw new Error(`Playlist ${id} was created; ${acknowledged} track additions acknowledged. ${error.message} Inspect it before taking further action.`);
    }
  }
}
