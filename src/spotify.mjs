import { createHash } from 'node:crypto';
import { CatalogCache } from './catalog-cache.mjs';
import { estimateDiscovery, recordingQuery } from './recording-discovery.mjs';

const idPattern = /^[A-Za-z0-9]{22}$/;
const trackBatchSize = 100;
const playlistPageSize = 100;
const albumPageSize = 50;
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
  album: track.album?.name, albumId: track.album?.id, albumReleaseDate: track.album?.release_date,
  discNumber: track.disc_number, trackNumber: track.track_number, durationMs: track.duration_ms,
  isrc: track.external_ids?.isrc, playable: track.is_playable, restrictions: track.restrictions,
  url: track.external_urls?.spotify });

function assertSelectable(track, uri) {
  if (!track || track.is_playable === false || track.restrictions || track.is_local || track.type !== 'track') {
    throw new Error(`Track cannot be used: ${uri}`);
  }
  if (track.uri !== uri || track.linked_from) throw new Error(`Spotify relinked ${uri}; explicitly review the returned recording before selecting it.`);
}

export class Spotify {
  #queue = Promise.resolve();
  #counts = new Map();

  constructor(auth, fetcher = fetch, cacheFile) {
    this.auth = auth;
    this.fetcher = fetcher;
    this.plans = new Map();
    this.catalog = new CatalogCache(cacheFile);
  }
  count(endpoint, field) {
    if (!this.#counts.has(endpoint)) this.#counts.set(endpoint, { liveRequests: 0, cacheHits: 0 });
    this.#counts.get(endpoint)[field]++;
  }
  diagnostics() {
    const { retryAt, kind, reason } = this.catalog.cooldown;
    return { cooldown: { active: retryAt > Date.now(), retryAt: retryAt ? new Date(retryAt).toISOString() : null, kind, reason },
      countsSinceServerStart: structuredClone(Object.fromEntries(this.#counts)) };
  }
  async discoveryEstimate(recordings, reviewed) {
    // Reading the local authorization scope does not refresh authorization or call Spotify.
    const scope = await this.auth.catalogScope();
    const pages = this.catalog.discoveryPages(scope).map(({ albumId, offset, value }) => value.tracks
      ? { candidates: value.tracks.items.map(trackSummary) }
      : { albumId, offset, nextOffset: value.next ? offset + value.items.length : null,
        candidates: value.items.map(track => ({ ...trackSummary(track), albumId })) });
    // The previous cache format can still serve exact queries even though it has
    // no metadata to enumerate related pages.
    for (const row of Array.isArray(recordings) ? recordings.slice(0, 2000) : []) {
      if (!row || typeof row.title !== 'string' || typeof row.artist !== 'string') continue;
      const params = new URLSearchParams({ q: recordingQuery(row), type: 'track', limit: 10, offset: 0 });
      const path = 'search?' + params;
      const value = this.catalog.get(scope, path);
      if (value) pages.push({ query: params.get('q'), limit: 10, offset: 0, candidates: value.tracks.items.map(trackSummary) });
    }
    return estimateDiscovery(recordings, { reviewed, pages });
  }
  async request(path, { method = 'GET', body, expectedScope } = {}) {
    const url = new URL(path, 'https://api.spotify.com/v1/');
    if (url.origin !== 'https://api.spotify.com' || !url.pathname.startsWith('/v1/')) throw new Error('Unexpected Spotify API URL.');
    const route = url.pathname.slice('/v1/'.length).replaceAll(/\/[A-Za-z0-9]{22}(?=\/|$)/g, '/{id}');
    const endpoint = `${method} /${route}`;
    const cachePage = method === 'GET' && (route === 'search' || route === 'albums/{id}/tracks');
    const scope = cachePage ? await this.auth.catalogScope() : expectedScope;
    const cachePath = url.pathname.slice('/v1/'.length) + url.search;
    const readCache = () => cachePage && this.catalog.get(scope, cachePath);
    const cached = readCache();
    if (cached) {
      this.count(endpoint, 'cacheHits');
      return cached;
    }
    // Serialized misses recheck the cache and the cooldown after earlier requests finish.
    const pending = this.#queue.then(async () => {
      const hit = readCache();
      if (hit) {
        this.count(endpoint, 'cacheHits');
        return hit;
      }
      const result = await this.requestLive(url, { method, body, scope, endpoint });
      if (cachePage) this.catalog.rememberPage(scope, cachePath, result);
      return result;
    });
    this.#queue = pending.catch(() => {});
    return pending;
  }
  async requestLive(url, { method, body, scope, endpoint }, refreshed = false) {
    const { retryAt, kind } = this.catalog.cooldown;
    if (retryAt > Date.now()) {
      throw new Error(`Spotify HTTP 429 cooldown (${kind}); Retry-After: ${Math.ceil((retryAt - Date.now()) / 1000)} seconds. No request sent.`);
    }
    const session = await this.auth.session(refreshed);
    if (scope !== undefined && session.scope !== scope) throw new Error('Spotify login changed during this request.');
    let response;
    this.count(endpoint, 'liveRequests');
    try {
      response = await this.fetcher(url, { method, headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
    } catch {
      throw new Error(method === 'GET' ? 'Spotify request failed or timed out.' : 'Spotify write outcome is unknown; inspect the account before retrying.');
    }
    // Never replay writes after a timeout, rate limit, or other uncertain outcome.
    if (response.status === 401 && method === 'GET' && !refreshed) {
      return this.requestLive(url, { method, body, scope: session.scope, endpoint }, true);
    }
    if (response.status === 429) {
      const header = response.headers.get('retry-after');
      const seconds = /^\d+$/.test(header ?? '') && Number.isSafeInteger(Number(header)) ? Number(header) : null;
      const errorBody = await response.json().catch(() => null);
      const code = errorBody?.error?.reason;
      const reason = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : null;
      const limit = reason === 'QUOTA_EXCEEDED' ? 'quota' : errorBody?.error && !code ? 'rate_limit' : 'unknown';
      this.catalog.defer(seconds, limit, reason);
      throw new Error(`Spotify HTTP 429 (${reason ?? limit}); ${seconds === null ? 'Retry-After not supplied or invalid' : `Retry-After: ${seconds} seconds`}. No request was retried.`);
    }
    if (!response.ok) throw new Error(`Spotify HTTP ${response.status}. No write was retried.`);
    return response.status === 204 ? null : response.json();
  }
  async me(scope) { const me = await this.request('me', { expectedScope: scope }); return { id: me.id, name: me.display_name, url: me.external_urls?.spotify }; }
  async search(query, limit = 10, offset = 0) {
    if (typeof query !== 'string' || !query.trim() || query.length > 500) throw new Error('Supply a search query of 1–500 characters.');
    if (!Number.isInteger(limit) || limit < 1 || limit > 10 || !Number.isInteger(offset) || offset < 0 || offset > 1000) throw new Error('Search limit must be 1–10 and offset 0–1000.');
    const result = await this.request(`search?${new URLSearchParams({ q: query, type: 'track', limit, offset })}`);
    return { candidates: result.tracks.items.map(trackSummary), total: result.tracks.total,
      warning: 'Candidates only. Album release dates do not prove historical recording dates or takes.' };
  }
  async albumTracks(albumId, offset = 0) {
    spotifyId(albumId);
    if (!Number.isInteger(offset) || offset < 0) throw new Error('Offset must be a nonnegative integer.');
    const page = await this.request(`albums/${albumId}/tracks?limit=${albumPageSize}&offset=${offset}`);
    return { albumId, candidates: page.items.map(trackSummary), total: page.total,
      nextOffset: page.next ? offset + page.items.length : null,
      warning: 'Tracks on this release are candidates. Confirm the historical recording and take separately.' };
  }
  async playlists(offset = 0) {
    if (!Number.isInteger(offset) || offset < 0) throw new Error('Offset must be a nonnegative integer.');
    const result = await this.request(`me/playlists?limit=50&offset=${offset}`);
    return { items: result.items.map(p => ({ id: p.id, name: p.name, owner: p.owner?.id, url: p.external_urls?.spotify })), total: result.total, nextOffset: result.next ? offset + result.items.length : null };
  }
  async playlist(id, writtenSnapshot) {
    spotifyId(id);
    const snapshot = writtenSnapshot ?? (await this.request(`playlists/${id}`)).snapshot_id;
    const items = [];
    let next = `playlists/${id}/items?limit=${playlistPageSize}`;
    while (next) {
      const page = await this.request(next);
      items.push(...page.items);
      next = page.next;
    }
    const after = await this.request(`playlists/${id}`);
    if (snapshot !== after.snapshot_id) throw new Error('Playlist changed while reading; request a new snapshot.');
    return { id, name: after.name, snapshotId: after.snapshot_id, url: after.external_urls?.spotify, items };
  }
  async plan(input) {
    const draft = validateDraft(input);
    const scope = await this.auth.catalogScope();
    const account = await this.me(scope);
    const tracksById = new Map();
    const missing = [];
    const ids = draft.uris.map(uri => uri.slice('spotify:track:'.length));
    for (const id of new Set(ids)) {
      const cached = this.catalog.get(scope, `tracks/${id}`);
      if (cached) {
        assertSelectable(cached, `spotify:track:${id}`);
        this.count('GET /tracks', 'cacheHits');
        tracksById.set(id, cached);
      } else missing.push(id);
    }
    for (let offset = 0; offset < missing.length; offset += trackBatchSize) {
      const batch = missing.slice(offset, offset + trackBatchSize);
      const { tracks } = await this.request(`tracks?${new URLSearchParams({ ids: batch.join(',') })}`, { expectedScope: scope });
      if (!Array.isArray(tracks) || tracks.length !== batch.length) throw new Error('Spotify returned an unexpected track batch.');
      for (const [index, id] of batch.entries()) {
        const track = tracks[index];
        assertSelectable(track, `spotify:track:${id}`);
        tracksById.set(id, track);
      }
      this.catalog.rememberTracks(scope, tracks);
    }
    const tracks = ids.map(id => trackSummary(tracksById.get(id)));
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
    let snapshot;
    try {
      for (let offset = 0; offset < uris.length; offset += 100) {
        const added = await this.request(`playlists/${id}/items`, { method: 'POST', body: { uris: uris.slice(offset, offset + 100) } });
        snapshot = added?.snapshot_id;
        acknowledged = Math.min(offset + 100, uris.length);
      }
      const readback = await this.playlist(id, snapshot);
      const actual = readback.items.map(entry => (entry.item ?? entry.track)?.uri);
      if (JSON.stringify(actual) !== JSON.stringify(uris)) throw new Error('Readback did not match the selected tracks and exact order.');
      saved.state = 'verified';
      return { status: 'verified', id, url: playlist.external_urls?.spotify, count: actual.length, snapshotId: readback.snapshotId };
    } catch (error) {
      throw new Error(`Playlist ${id} was created; ${acknowledged} track additions acknowledged. ${error.message} Inspect it before taking further action.`);
    }
  }
}
