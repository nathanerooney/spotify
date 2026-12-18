import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateDiscovery } from '../src/recording-discovery.mjs';
import { Spotify } from '../src/spotify.mjs';

const albumId = 'A'.repeat(22);
const track = letter => 'spotify:track:' + letter.repeat(22);
const row = (id, title = id) => ({ id, title, artist: 'The Jazz Trio' });

test('recognizes stable IDs and split sides, and exposes conflicts for review', () => {
  const reviewed = [
    { ...row('split'), tracks: [{ uri: track('B') }, { uri: track('C') }] },
    { ...row('conflict'), spotify: { uri: track('D') } },
    { ...row('conflict'), spotify: { uri: track('E') } },
  ];
  const plan = estimateDiscovery([row('split'), row('conflict'), {
    ...row('new'), spotifyTrackUrl: 'https://open.spotify.com/track/' + 'F'.repeat(22) + '?si=example',
  }], { reviewed });
  assert.deepEqual(plan.rows.map(entry => entry.status), ['reviewed', 'conflict', 'supplied']);
  assert.deepEqual(plan.rows[0].uris, [track('B'), track('C')]);
  assert.deepEqual(plan.rows[2].uris, [track('F')]);
});

test('queues one page for a shared album and searches just the remaining gap after review', () => {
  const input = ['First', 'Second'].map(id => ({ ...row(id), spotifyAlbumId: albumId }));
  const first = estimateDiscovery(input);
  assert.deepEqual(first.albumLookups, [{ albumId, offset: 0, recordingIds: ['First', 'Second'] }]);
  assert.equal(first.firstPass.trackSearches, 0);
  const page = { albumId, offset: 0, nextOffset: null,
    candidates: [{ uri: track('B'), albumId, title: 'First - remastered', artists: ['The Jazz Trio'] }] };
  const next = estimateDiscovery(input, { pages: [page] });
  assert.deepEqual(next.rows.map(entry => entry.status), ['candidateReview', 'searchLookup']);
  assert.deepEqual(next.individualSearches, [{ query: 'The Jazz Trio Second', recordingIds: ['Second'] }]);
  assert.equal(estimateDiscovery([{ ...input[0], excludeUris: [track('B')] }], { pages: [page] })
    .rows[0].status, 'searchLookup');
});

test('groups release searches and reuses candidates under the same authorization scope offline', async () => {
  const inputs = ['First', 'Second'].map(id => ({ ...row(id), releaseKey: 'Original LP' }));
  assert.equal(estimateDiscovery(inputs).firstPass.releaseSearches, 1);
  let scope = 'test-scope';
  const spotify = new Spotify({ catalogScope: async () => scope }, () => assert.fail('unexpected Spotify request'));
  spotify.catalog.rememberPage(scope, 'search?q=Other+Query&type=track&limit=10&offset=0', { tracks: {
    items: [{ uri: track('B'), name: 'Second', artists: [{ name: 'The Jazz Trio' }] }], total: 1,
  } });
  const next = await spotify.discoveryEstimate(inputs, []);
  assert.deepEqual(next.rows.map(entry => entry.status), ['searchLookup', 'candidateReview']);
  scope = 'other-scope';
  assert.equal((await spotify.discoveryEstimate(inputs, [])).firstPass.releaseSearches, 1);
  assert.deepEqual(spotify.diagnostics().countsSinceServerStart, {});
});
