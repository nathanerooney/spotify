import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Auth, WindowsTokenStore } from '../src/auth.mjs';
import { Spotify, validateDraft } from '../src/spotify.mjs';

const trackId = 'a'.repeat(22), playlistId = 'b'.repeat(22);
const uri = `spotify:track:${trackId}`;
const account = { id: 'test-account' };
const testAuth = { session: async () => ({ token: 'test-only-token', scope: 'test-login' }) };
const draft = { name: 'Reviewed test', uris: [uri] };
function harness({ count = 0, failAdd = false, wrongReadback = false } = {}) {
  const calls = [], contents = [];
  let writes = 0;
  const fetcher = async (url, options) => {
    const path = url.pathname, body = options.body && JSON.parse(options.body);
    calls.push({ path, method: options.method, body });
    let data;
    if (path.endsWith('/me')) data = account;
    else if (path.includes('/tracks/')) data = { uri: 'spotify:track:' + path.split('/').at(-1), type: 'track', name: 'Selected', artists: [], is_playable: true };
    else if (path.endsWith('/me/playlists') && options.method === 'POST') { writes++; data = { id: playlistId }; }
    else if (path.endsWith('/items') && options.method === 'POST') {
      if (failAdd) throw new Error('timeout');
      contents.push(...body.uris); data = { snapshot_id: 'stable' };
    } else if (path.endsWith('/items')) data = { items: (wrongReadback ? [] : contents).map(u => ({ track: { uri: u } })), next: null };
    else if (path.endsWith(`/playlists/${playlistId}`)) data = { id: playlistId, name: 'Reviewed test', snapshot_id: 'stable' };
    else throw new Error(`Unexpected path: ${path}`);
    return Response.json(data);
  };
  const client = new Spotify(testAuth, fetcher);
  return { client, calls, contents, get writes() { return writes; } };
}

test('invalid and unresolved selections cannot create a plan', () => {
  assert.throws(() => validateDraft({ name: 'x', uris: ['unresolved'] }), /track URI/);
  assert.throws(() => validateDraft({ name: 'x', uris: [] }), /1–1000/);
});
test('planning makes no writes and preserves exact input order', async () => {
  const h = harness();
  const result = await h.client.plan({ ...draft, uris: [uri, uri] });
  assert.equal(result.count, 2);
  assert.equal(result.public, false);
  assert.equal(h.calls.every(c => c.method === 'GET'), true);
});
test('112 selections reuse 36 recent search matches and recheck the account on every plan', async () => {
  const tracks = Array.from({ length: 112 }, (_, i) => {
    const id = String(i).padStart(22, '0');
    return { id, uri: 'spotify:track:' + id, type: 'track', is_playable: true, name: 'Title ' + i,
      artists: [{ name: 'Artist' }], album: { name: 'Album' }, duration_ms: 180000 };
  });
  let searches = 0, lookups = 0, checks = 0, token = 'first';
  const client = new Spotify({ session: async () => ({ token, scope: token }) }, async url => {
    if (url.pathname.endsWith('/me')) { checks++; return Response.json(account); }
    if (url.pathname.endsWith('/search')) {
      searches++;
      const track = tracks[Number(url.searchParams.get('q'))];
      return Response.json({ tracks: { items: [track], total: 1 } });
    }
    lookups++;
    return Response.json(tracks[Number(url.pathname.split('/').at(-1))]);
  });
  for (let i = 0; i < 36; i++) await client.search(String(i));
  await client.search('0');
  const input = { ...draft, uris: tracks.map(t => t.uri).reverse() };
  for (let i = 0; i < 2; i++) assert.deepEqual((await client.plan(input)).tracks.map(t => t.uri), input.uris);
  assert.deepEqual([searches, lookups, checks], [36, 76, 2]);
  token = 'second';
  await client.plan({ ...draft, uris: input.uris.slice(0, 1) });
  assert.equal(lookups, 77);
});
test('relinked search results cannot validate a track and 429 stops subsequent calls', async () => {
  let calls = 0;
  const client = new Spotify(testAuth, async url => {
    calls++;
    if (url.pathname.endsWith('/me')) return Response.json(account);
    if (url.pathname.endsWith('/search')) return Response.json({ tracks: { items: [{
      id: trackId, uri, type: 'track', is_playable: true, name: 'Title', artists: [{ name: 'Artist' }],
      album: { name: 'Album' }, duration_ms: 100000, linked_from: { uri: 'other' },
    }] } });
    return new Response(null, { status: 429, headers: { 'Retry-After': '120' } });
  });
  await client.search('title');
  await assert.rejects(client.plan(draft), /Retry-After: 120/);
  await assert.rejects(client.search('other'), /No request sent/);
  assert.equal(calls, 3);
});
test('creation batches at 100, reads back exact order, and consumes the plan', async () => {
  const h = harness();
  const selected = [...Array(102).fill(uri), 'spotify:track:' + 'c'.repeat(22)];
  const p = await h.client.plan({ ...draft, uris: selected });
  const result = await h.client.create(p.digest);
  assert.equal(result.status, 'verified');
  assert.equal(result.count, 103);
  assert.deepEqual(h.contents, selected);
  assert.deepEqual(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/items')).map(c => c.body.uris.length), [100, 3]);
  assert.equal(h.calls.find(c => c.path.endsWith('/me/playlists') && c.method === 'POST').body.public, false);
  await assert.rejects(h.client.create(p.digest), /already attempted/);
});
test('concurrent create cannot execute a plan twice', async () => {
  const h = harness(); const p = await h.client.plan(draft);
  const results = await Promise.allSettled([h.client.create(p.digest), h.client.create(p.digest)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(h.writes, 1);
});
test('account switch prevents writes', async () => {
  const h = harness(); const p = await h.client.plan(draft);
  h.client.me = async () => ({ id: 'another-account' });
  await assert.rejects(h.client.create(p.digest), /account changed/);
  assert.equal(h.writes, 0);
});
test('partial write is visible and never retried', async () => {
  const h = harness({ failAdd: true }); const p = await h.client.plan(draft);
  await assert.rejects(h.client.create(p.digest), /was created; 0 track additions acknowledged.*outcome is unknown/);
  assert.equal(h.calls.filter(c => c.method === 'POST' && c.path.endsWith('/items')).length, 1);
  await assert.rejects(h.client.create(p.digest), /already attempted/);
});
test('readback mismatch is not reported as success', async () => {
  const h = harness({ wrongReadback: true }); const p = await h.client.plan(draft);
  await assert.rejects(h.client.create(p.digest), /Readback did not match/);
});
test('expiry prevents writes', async () => {
  const h = harness(); const p = await h.client.plan(draft);
  h.client.plans.get(p.digest).expires = 0;
  await assert.rejects(h.client.create(p.digest), /expired/);
  assert.equal(h.writes, 0);
});
test('pagination cannot send bearer tokens to another host', async () => {
  const h = harness();
  await assert.rejects(h.client.request('https://example.com/v1/items'), /Unexpected/);
  assert.equal(h.calls.length, 0);
});
test('rate limits expose retry interval and are not retried', async () => {
  let count = 0;
  const s = new Spotify(testAuth, async () => { count++; return new Response('', { status: 429, headers: { 'retry-after': '60' } }); });
  await assert.rejects(s.me(), /Retry-After: 60/);
  assert.equal(count, 1);
});
function testCache(t) {
  const root = '.codex-artifacts/cache-tests';
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'run-'));
  const file = join(dir, 'catalog.json');
  t.after(() => {
    for (const path of [file, file + '.retry']) {
      try { unlinkSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    rmdirSync(dir);
  });
  return file;
}

test('catalog survives a process restart and token rotation, with separate search and playback expiry', async t => {
  const file = testCache(t);
  const now = Date.now();
  let elapsed = 0;
  t.mock.method(Date, 'now', () => now + elapsed);
  let saved = { client_id: 'c'.repeat(32), access_token: 'access-secret', refresh_token: 'refresh-secret', expires_at: now + 3600000 };
  const auth = new Auth({ clientId: saved.client_id, store: { load: async () => saved, save: async x => { saved = x; } },
    fetcher: async () => Response.json({ access_token: 'access-rotated', refresh_token: 'refresh-rotated', expires_in: 3600 }) });
  const track = { id: trackId, uri, type: 'track', name: 'Selected', duration_ms: 123000, artists: [{ name: 'Soloist' }],
    album: { name: 'Record' }, is_playable: true, extra: 'ignored-field' };
  const calls = [];
  const fetcher = async url => {
    calls.push(url.pathname);
    if (url.pathname.endsWith('/me')) return Response.json(account);
    if (url.pathname.includes('/tracks/')) return Response.json(track);
    return Response.json({ tracks: { total: 1, items: [track] } });
  };
  const query = 'unpublished-query';
  const result = await new Spotify(auth, fetcher, file).search(query);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /access-secret|refresh-secret|ignored-field|unpublished-query/);
  const { scope } = await auth.session(true);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { Spotify } from './src/spotify.mjs';
    const auth = { session: async () => ({ scope: process.argv[2], token: 'rotated' }) };
    const client = new Spotify(auth, async () => { throw new Error('Unexpected request'); }, process.argv[1]);
    console.log(JSON.stringify(await client.search(process.argv[3])));
  `, file, scope, query], { encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), JSON.parse(JSON.stringify(result)));
  const client = new Spotify(auth, fetcher, file);
  const plan = await client.plan(draft);
  assert.equal(plan.tracks[0].uri, uri);
  assert.deepEqual(calls, ['/v1/search', '/v1/me']);
  elapsed = 16 * 60000;
  const restarted = new Spotify(auth, fetcher, file);
  await assert.rejects(restarted.create(plan.digest), /missing/);
  await restarted.search(query);
  await restarted.plan(draft);
  assert.deepEqual(calls.slice(2), ['/v1/me', '/v1/tracks/' + trackId]);
  await new Spotify(testAuth, fetcher, file).search(query);
  assert.equal(calls.length, 5);
  elapsed = 25 * 3600000;
  await new Spotify(auth, fetcher, file).search(query);
  assert.equal(calls.length, 6);
});

test('restart honors a persistent cooldown until the retry deadline', async t => {
  const file = testCache(t);
  let now = Date.now(), calls = 0;
  t.mock.method(Date, 'now', () => now);
  const fetcher = async () => ++calls === 1
    ? new Response(null, { status: 429, headers: { 'retry-after': '300' } }) : Response.json(account);
  await assert.rejects(new Spotify(testAuth, fetcher, file).me(), /Retry-After: 300/);
  const client = new Spotify(testAuth, fetcher, file);
  now += 299000;
  await assert.rejects(client.me(), /No request sent/);
  assert.equal(calls, 1);
  now += 1000;
  assert.equal((await client.me()).id, account.id);
});

test('expired credentials refresh and preserve the refresh token', async () => {
  let saved = { client_id: 'c'.repeat(32), access_token: 'expired', refresh_token: 'test-refresh', expires_at: 0 };
  const auth = new Auth({ clientId: saved.client_id, store: { load: async () => saved, save: async x => { saved = x; } },
    fetcher: async () => Response.json({ access_token: 'new-test-token', expires_in: 3600 }) });
  assert.equal(await auth.token(), 'new-test-token');
  assert.equal(saved.refresh_token, 'test-refresh');
  assert.equal((await auth.status()).connected, true);
  assert.equal(JSON.stringify(await auth.status()).includes('new-test-token'), false);
});
test('login callback rejects wrong state then accepts PKCE exchange', async () => {
  let saved;
  const auth = new Auth({ clientId: 'c'.repeat(32), store: { load: async () => saved, save: async x => { saved = x; } },
    fetcher: async (_url, options) => {
      assert.equal(options.body.get('grant_type'), 'authorization_code');
      assert.ok(options.body.get('code_verifier'));
      return Response.json({ access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600, scope: 'playlist-read-private playlist-modify-private' });
    } });
  try {
    const login = await auth.beginLogin();
    const authorize = new URL(login.authorizationUrl);
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    const bad = await fetch(`${login.redirectUri}?state=wrong&code=test`);
    assert.equal(bad.status, 400);
    assert.equal(saved, undefined);
    const good = await fetch(`${login.redirectUri}?${new URLSearchParams({ state: authorize.searchParams.get('state'), code: 'test' })}`);
    assert.equal(good.status, 200);
    assert.equal((await auth.status()).login, 'authorized');
  } finally { clearTimeout(auth.loginTimer); auth.server?.close(); }
});
test('Windows DPAPI roundtrip protects credentials without writing files', { skip: process.platform !== 'win32' }, () => {
  const store = new WindowsTokenStore();
  const encrypted = store.crypt('test-only-credential');
  assert.equal(encrypted.includes('test-only-credential'), false);
  assert.equal(store.crypt(encrypted, true), 'test-only-credential');
});

test('MCP exposes tools and reports missing configuration without contacting Spotify', () => {
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'connection_status', arguments: {} } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_playlist', arguments: {} } },
  ];
  const child = spawnSync(process.execPath, ['src/server.mjs'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, SPOTIFY_CLIENT_ID: '', MCP_DEBUG_LOG: '' },
    input: messages.map(m => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', timeout: 10000,
  });
  assert.equal(child.status, 0, child.stderr);
  const results = child.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(results.find(r => r.id === 1).result.tools.length, 8);
  assert.match(results.find(r => r.id === 2).result.content[0].text, /SPOTIFY_CLIENT_ID/);
  assert.equal(results.find(r => r.id === 3).result.isError, true);
});
