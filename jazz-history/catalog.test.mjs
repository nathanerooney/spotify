import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { audit, catalog, poolReport, prepare, review as currentReview, search, selectVolume, volumes as currentVolumes } from './catalog.mjs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n','\n');
const pool = JSON.parse(read('volume-02/source.json'));
// Earlier preview tests exercise the original release orders and snapshots.
const volumes = structuredClone(currentVolumes);
const baseline = JSON.parse(read('Jazz-History-01-20.json'));
const originalSnapshots = {
  "10": "AAAAAVR8P4cFdP5VdWXBc1/flMntQ4aN",
  "12": "AAAAAV0gDE2PvLLKj95FdffC1VzakVW6",
  "13": "AAAAAWsg6MdUD/1cZb/7ONliJfe75c1K",
  "14": "AAAAAY9MWaCII/tfd0nCX+zAY+dxuGhD",
  "15": "AAAAAZA7y3pgcldVQr7Gy1uRPF4YvzXM",
  "19": "AAAAAYIZymg719U7UUrcs2D1+lonnMJY",
  "20": "AAAAAssoTrlygnuZwCwvw9jyrF6adJJF",
  "04": "AAAAA/ruhrxOKNhi9IdWBFFAmYDxHAJ2",
  "05": "AAAAAX5RweHaCnF/GjHkPGwUhl6hVwTQ",
  "09": "AAAAAea9KWpxwXz66vOo8jL15sGSfFTK"
};
for (const [key, snapshotId] of Object.entries(originalSnapshots)) {
  const { name, entries } = baseline.volumes[Number(key)-1];
  Object.assign(volumes[key], { name, snapshotId, order: entries.map(e => e.id) });
}
const review = key => currentReview(key, volumes[key], '2026-12-15');

test('year-end catalog preserves chronological sequence and matches verified playlists', () => {
  const latest = JSON.parse(read('Jazz-History-01-20-year-end.json'));
  const ids = data => data.volumes.flatMap(v => v.entries.map(e => e.id));
  assert.deepEqual(ids(latest), [...ids(baseline), '1956-12-31-the-blues-train']);
  for (const key of Object.keys(originalSnapshots)) {
    const v = latest.volumes[Number(key)-1];
    const live = currentVolumes[key];
    assert.equal(live.name, v.name);
    assert.deepEqual(live.order, v.entries.map(e => e.id));
    const uris = v.entries.flatMap(e => [e.spotify, ...e.additionalSpotify ?? []].filter(Boolean).map(t => t.uri));
    assert.deepEqual(prepare(live).payload.uris, uris);
    assert.equal(uris.length, v.spotifyCount);
  }
});

test('the consolidated export through Volume 26 matches each published order and retains its gaps', () => {
  const earlier = JSON.parse(read('Jazz-History-01-20-year-end.json'));
  const latest = JSON.parse(read('Jazz-History-01-26.json'));
  assert.deepEqual(latest.volumes.slice(0, 20), earlier.volumes);
  assert.deepEqual(latest.volumes.slice(20).map(v => v.volume), [21, 22, 23, 24, 25, 26]);
  assert.deepEqual([latest.entryCount, latest.spotifyCount, latest.localOnlyCount, latest.gapCount],
    [2777, 2618, 2, 165]);
  for (const v of latest.volumes.slice(20)) {
    const approved = JSON.parse(read('volume-' + v.volume + '/year-end-preview.json'));
    const live = currentVolumes[v.volume];
    const expected = approved.entries.flatMap(e => e.tracks.map(t => t.uri));
    const exported = v.entries.flatMap(e => [e.spotify, ...e.additionalSpotify ?? []].filter(Boolean).map(t => t.uri));
    const gaps = approved.entries.filter(e => !e.tracks.length).map(e => e.id);
    assert.equal(live.snapshotId, approved.publication.snapshotId);
    assert.equal(live.playlistId, approved.publication.playlistId);
    assert.equal(v.playlistUrl, approved.publication.playlistUrl);
    assert.deepEqual(live.order, approved.entries.map(e => e.id));
    assert.deepEqual(v.entries.map(e => e.id), live.order);
    assert.deepEqual(exported, expected);
    assert.deepEqual(prepare(live), {
      payload: { name: approved.name, description: approved.description, uris: expected },
      omitted: gaps,
    });
    assert.deepEqual(v.entries.filter(e => e.medium === 'Gap').map(e => e.id), gaps);
    assert.equal(v.spotifyCount, approved.publication.verifiedTrackCount);
  }
});

const first = volumes['01'], second = volumes['02'];

test('the Spotify order reproduces the verified comparison with local choices kept separate', () => {
  const order = read('volume-01/comparison-order.md').split('## Review of all')[0];
  const expected = [...order.matchAll(/^\| \d+ \| .*?open\.spotify\.com\/track\/(\w{22})/gm)].map(m => 'spotify:track:' + m[1]);
  const {payload, omitted} = prepare(first);
  assert.equal(expected.length, 103);
  assert.deepEqual(payload.uris, expected);
  assert.deepEqual(omitted, ['jh-060','jh-083']);
  const rows = selectVolume(first);
  assert.deepEqual(rows.filter(t => t.guide).map(t => t.guide),Array.from({length:100},(_,i) => i+1));
  assert.deepEqual(rows.filter(t => t.local).map(t => t.guide), [60,75,83]);
  const files = rows.flatMap(t => t.local ?? []).map(f => '../.local/audio/' + f.file);
  assert.deepEqual(files,read('volume-01/local-recordings.m3u8').split('\n').filter(s => s.startsWith('../')));
  assert.match(files[1], /Part I\.mp3$/);
  assert.match(files[2], /Part II\.mp3$/);
  assert.equal(rows.find(t => t.guide === 75).spotify.uri,expected[77]);
});

test('Volume 2 follows the cutoff, matches Spotify review and avoids repeated transfers', () => {
  const rows = selectVolume(second);
  assert.equal(rows.length,107);
  assert.equal(rows[73].title,'Mississippi Mud');
  assert.deepEqual(rows.slice(76,78).map(t => t.edition),['OKeh 8571, W400507','OKeh 8571, W400508']);
  assert.equal(rows[81].title,'Thou Swell');
  assert.equal(rows[0].date,'1925-11-18');
  assert.equal(rows.at(-1).date,'1928-12-29');
  const links = [...read('volume-02/spotify-order.md').matchAll(/open\.spotify\.com\/track\/(\w{22})/g)];
  assert.deepEqual(prepare(second).payload.uris,links.map(m => 'spotify:track:' + m[1]));
  assert.deepEqual(rows.filter(r => r.title === 'West End Blues').map(r => r.date),['1928-06-11','1928-06-28']);
  const dates = rows.map(t => t.date);
  assert.deepEqual(dates,dates.toSorted());
  assert.deepEqual(rows.filter(t => t.date === '1926-02-26').map(t => t.title),
    ['Georgia Grind','Heebie Jeebies','Cornet Chop Suey','Muskrat Ramble']);
  assert.equal(rows[4].title,'Trouble in Mind');
  const old = selectVolume(first).flatMap(t => t.spotify ? [t.spotify] : []);
  assert.equal(rows.some(r => old.some(t => t.uri === r.spotify.uri || (t.isrc && t.isrc === r.spotify.isrc))),false);
  assert.deepEqual(prepare(second).omitted,[]);
});

test('source audit distinguishes repeated transfers from new interpretations', () => {
  const rows = audit(pool,second,[first]);
  assert.equal(rows.length,163);
  assert.match(rows[27].flags.join(),/Earlier URI/);
  assert.match(rows[57].flags.join(),/Earlier ISRC/);
  assert.match(rows[5].flags.join(),/Earlier title only/);
  assert.match(rows[98].flags.join(),/Unavailable/);
  assert.equal(rows.some(row => row.flags.some(f => f.startsWith('Selected #'))),true);
  assert.equal(search('36241-3')[0].spotify.title,'The Chant (Take 3)');
  assert.equal(search('Rhapsody in Blue')[0].local.length,2);
  assert.equal(search('Wang Wang Blues')[0].evidence.includes('Whiteman'),true);
});

test('bad references, repeats and unavailable selections fail before export', () => {
  const volume = {...second,order:second.order.slice(0,2)};
  const data = {...catalog,recordings:structuredClone(selectVolume(volume))};
  assert.throws(() => prepare({...volume,order:['missing']}),/Unknown recording/);
  assert.throws(() => prepare({...volume,order:volume.order.concat(volume.order[0])}),/Repeated recording/);
  data.recordings[1].spotify.uri = data.recordings[0].spotify.uri;
  assert.throws(() => prepare(volume,data),/Repeated Spotify URI/);
  data.recordings[1].spotify.playable = false;
  assert.throws(() => prepare(volume,data),/Unverified availability/);
});

test('Volume 3 follows Volume 2 in date order and matches the verified Spotify sequence', () => {
  const volume = volumes['03'];
  const rows = selectVolume(volume);
  assert.equal(rows.length,122);
  assert.deepEqual(['1929','1930','1931','1932'].map(y => rows.filter(t => t.date.startsWith(y)).length),[35,32,28,27]);
  assert.equal(rows[0].date,'1929-01-16');
  assert.equal(rows.at(-1).date,'1932-12-13');
  assert.ok(rows[0].date > selectVolume(second).at(-1).date);
  const dates = rows.map(r => r.date);
  assert.deepEqual(dates,[...dates].sort());
  const earlier = [first,second].flatMap(v => selectVolume(v)).filter(r => r.spotify);
  for (const field of ['uri','isrc']) {
    const seen = new Set(earlier.map(r => r.spotify[field]).filter(Boolean));
    for (const row of rows) {
      const key = row.spotify[field];
      assert.ok(key && !seen.has(key),row.id);
      seen.add(key);
    }
  }
  const links = [...read('volume-03/spotify-order.md').matchAll(/open\.spotify\.com\/track\/(\w{22})/g)];
  assert.deepEqual(prepare(volume).payload.uris,links.map(m => 'spotify:track:' + m[1]));
  assert.equal(read('volume-03/listening.md'),review('03'));
});

test('Volume 4 preserves the approved Spotify order and the separate Goodman side', () => {
  const volume = volumes['04'], rows = selectVolume(volume);
  const exported = JSON.parse(read('Jazz-History-01-04.json'));
  const preview = JSON.parse(read('volume-04/spotify-preview.json'));
  const {payload,omitted} = prepare(volume);
  assert.equal(rows.length,112);
  assert.equal(payload.uris.length,111);
  assert.deepEqual(omitted,['1934-05-14-moonglow']);
  assert.match(rows[29].artist,/Ethel Waters/);
  assert.equal(rows[46].id,omitted[0]);
  assert.deepEqual(payload.uris,preview.recordings.filter(r=>r.spotify).map(r=>r.spotify.uri));
  assert.deepEqual(rows.map(r=>r.date),rows.map(r=>r.date).sort());
  assert.equal(read('volume-04/listening.md'),review('04'));
  const entries = exported.volumes.flatMap(v=>v.entries);
  assert.equal(entries.length,446);
  assert.equal(entries.filter(r=>r.spotify).length,443);
  assert.equal(entries.filter(r=>r.medium==='Local MP3').length,2);
  assert.deepEqual(exported.volumes[3].entries.map(r=>r.spotify?.uri),rows.map(r=>r.spotify?.uri));
  assert.deepEqual(exported.volumes[3].entries.filter(r=>r.spotify).map(r=>r.spotifyPosition),payload.uris.map((_,i)=>i+1));
});

test('Volume 5 matches the approved preview and keeps the Ellington gap before Carnegie Hall', () => {
  const volume = volumes['05'], rows = selectVolume(volume);
  const {payload, omitted} = prepare(volume);
  const preview = JSON.parse(read('volume-05/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-05.json'));
  const fifth = exported.volumes[4];
  assert.deepEqual(exported.volumes.slice(0,4), JSON.parse(read('Jazz-History-01-04.json')).volumes);
  assert.equal(rows.length,108);
  assert.equal(payload.uris.length,107);
  assert.deepEqual(omitted,['1938-01-13-steppin-into-swing-society']);
  assert.equal(rows[101].id,omitted[0]);
  assert.deepEqual(payload.uris,preview.recordings.map(r=>r.uri));
  assert.deepEqual(fifth.entries.map(r=>r.id),volume.order);
  assert.deepEqual(fifth.entries.map(r=>r.spotifyPosition),rows.map((r,i)=>r.spotify ? i+1-Number(i>101) : null));
  assert.deepEqual(fifth.entries.filter(r=>r.spotify).map(r=>r.spotify.uri),payload.uris);
  assert.equal(fifth.durationMs,preview.durationMs);
  assert.equal(read('volume-05/listening.md'),review('05'));
});

test('Volume 6 preserves the first five volumes and skips four gaps in Spotify order', () => {
  const volume = volumes['06'], rows = selectVolume(volume);
  const {payload, omitted} = prepare(volume);
  const preview = JSON.parse(read('volume-06/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-06.json'));
  const sixth = exported.volumes[5];
  assert.deepEqual(exported.volumes.slice(0,5), JSON.parse(read('Jazz-History-01-05.json')).volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.localOnlyCount, exported.gapCount], [669,661,2,6]);
  assert.equal(rows.length,115);
  assert.equal(payload.uris.length,111);
  assert.deepEqual(omitted,[19,37,48,62].map(n=>rows[n-1].id));
  assert.deepEqual(payload.uris,preview.recordings.map(r=>r.uri));
  assert.deepEqual(sixth.entries.map(r=>r.id),volume.order);
  assert.deepEqual(sixth.entries.map(r=>r.spotifyPosition),rows.map((_,i)=>preview.recordings.find(t=>t.guide===i+1)?.position ?? null));
  assert.deepEqual(sixth.entries.filter(r=>r.spotify).map(r=>r.spotify.uri),payload.uris);
  assert.equal(sixth.durationMs,preview.durationMs);
  assert.equal(sixth.playlistUrl,'https://open.spotify.com/playlist/'+volume.playlistId);
  assert.equal(read('volume-06/listening.md'),review('06'));
});

test('Volume 7 preserves the previous export and matches the verified Spotify positions', () => {
  const volume = volumes['07'], rows = selectVolume(volume);
  const {payload, omitted} = prepare(volume);
  const preview = JSON.parse(read('volume-07/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-07.json'));
  const seventh = exported.volumes[6];
  assert.deepEqual(exported.volumes.slice(0,6), JSON.parse(read('Jazz-History-01-06.json')).volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.localOnlyCount, exported.gapCount], [791,781,2,8]);
  assert.equal(rows.length,122);
  assert.equal(payload.uris.length,120);
  assert.deepEqual(omitted,[rows[0].id, rows[6].id]);
  assert.deepEqual(payload.uris,preview.recordings.map(r=>r.uri));
  assert.deepEqual(seventh.entries.map(r=>r.id),volume.order);
  assert.deepEqual(seventh.entries.map(r=>r.spotifyPosition),rows.map((_,i)=>preview.recordings.find(t=>t.guide===i+1)?.position ?? null));
  assert.deepEqual(seventh.entries.filter(r=>r.spotify).map(r=>r.spotify.uri),payload.uris);
  assert.equal(seventh.durationMs,preview.durationMs);
  assert.equal(seventh.playlistUrl,preview.verification.playlistUrl);
  assert.equal(read('volume-07/listening.md'),review('07'));
});

test('Volume 8 preserves both Lunceford sides at one verified Spotify position', () => {
  const volume = volumes['08'], rows = selectVolume(volume);
  const preview = JSON.parse(read('volume-08/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-08.json'));
  const eighth = exported.volumes[7];
  const {payload, omitted} = prepare(volume);
  assert.deepEqual(exported.volumes.slice(0,7), JSON.parse(read('Jazz-History-01-07.json')).volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.localOnlyCount,
    exported.gapCount, exported.sharedSideCount], [885,865,2,17,1]);
  assert.equal(rows.length,94);
  assert.equal(payload.uris.length,84);
  assert.deepEqual(payload.uris,preview.tracks.map(t=>t.uri));
  assert.deepEqual(omitted,[1,3,18,22,28,40,41,75,92].map(n=>rows[n-1].id));
  assert.equal(volume.snapshotId,preview.verification.snapshotId);
  assert.equal(eighth.playlistUrl,preview.verification.playlistUrl);
  assert.deepEqual(eighth.entries.map(r=>r.id),volume.order);
  assert.deepEqual(eighth.entries.filter(r=>r.spotify).map(r=>r.spotify.uri),payload.uris);
  assert.deepEqual(eighth.entries.map(r=>r.spotifyPosition),
    rows.map((_,i)=>preview.tracks.find(t=>t.guides.includes(i+1))?.position ?? null));
  assert.equal(eighth.entries[10].medium,'Shared');
  assert.equal(eighth.entries[10].durationMs,null);
  assert.equal(eighth.entries.reduce((sum,r)=>sum+(r.durationMs??0),0),15568007);
  assert.equal(eighth.durationMs,preview.durationMs);
  assert.throws(()=>prepare({...volume,order:volume.order.filter(id=>id!==rows[9].id)}),/Invalid combined side/);
  assert.equal(read('volume-08/listening.md'),review('08'));
});

test('Volume 9 expands the Waller V-Disc into two consecutive verified tracks', () => {
  const volume = volumes['09'], rows = selectVolume(volume);
  const {payload, omitted} = prepare(volume);
  const preview = JSON.parse(read('volume-09/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-09.json'));
  const ninth = exported.volumes[8];
  assert.deepEqual(exported.volumes.slice(0,8), JSON.parse(read('Jazz-History-01-08.json')).volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.localOnlyCount,
    exported.gapCount, exported.sharedSideCount, exported.additionalTrackCount], [988,960,2,26,1,1]);
  assert.equal(rows.length,103);
  assert.equal(payload.uris.length,95);
  assert.deepEqual(payload.uris,preview.tracks.map(t=>t.uri));
  assert.deepEqual(omitted,[1,2,3,40,41,57,61,100,101].map(n=>rows[n-1].id));
  assert.equal(volume.snapshotId,preview.verification.snapshotId);
  assert.equal(ninth.playlistUrl,preview.verification.playlistUrl);
  assert.deepEqual(ninth.entries.map(r=>r.id),volume.order);
  assert.deepEqual(ninth.entries.flatMap(r=>r.spotify?[r.spotify,...(r.additionalSpotify??[])]:[])
    .map(t=>t.uri),payload.uris);
  assert.deepEqual(ninth.entries[16].spotifyPositions,[14,15]);
  assert.equal(ninth.entries[16].durationMs,333077);
  assert.equal(ninth.entries[17].spotifyPosition,16);
  assert.equal(search(payload.uris[14])[0].id,rows[16].id);
  assert.equal(ninth.entries.reduce((sum,r)=>sum+(r.durationMs??0),0),23876274);
  assert.equal(ninth.durationMs,preview.durationMs);
  assert.equal(read('volume-09/listening.md'),review('09'));
  const data = {...catalog,recordings:structuredClone(rows)};
  data.recordings[16].additionalSpotify[0].playable = false;
  assert.throws(()=>prepare(volume,data),/Unverified availability/);
});

test('Volume 10 counts both Honeydripper sides once in the verified sequence', () => {
  const volume = volumes['10'], {payload, omitted} = prepare(volume);
  const preview = JSON.parse(read('volume-10/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-10.json'));
  const tenth = exported.volumes[9];
  assert.deepEqual(exported.volumes.slice(0,9), JSON.parse(read('Jazz-History-01-09.json')).volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.localOnlyCount,
    exported.gapCount, exported.sharedSideCount, exported.additionalTrackCount], [1087,1048,2,36,2,1]);
  assert.deepEqual(omitted,[5,42,43,48,49,59,60,61,62,63].map(n=>volume.order[n-1]));
  assert.equal(volume.snapshotId,preview.verification.snapshotId);
  assert.equal(tenth.playlistUrl,preview.verification.playlistUrl);
  assert.equal(payload.uris.length,88);
  assert.deepEqual(payload.uris,preview.tracks.map(t=>t.uri));
  assert.deepEqual(tenth.entries.map(r=>r.id),volume.order);
  assert.deepEqual(tenth.entries.filter(r=>r.spotify).map(r=>r.spotify.uri),payload.uris);
  assert.deepEqual(tenth.entries.map(r=>r.spotifyPosition),
    tenth.entries.map(r=>preview.tracks.find(t=>t.guides.includes(r.position))?.position ?? null));
  assert.equal(tenth.entries[37].medium,'Shared');
  assert.equal(tenth.entries[37].listeningUrl,tenth.entries[36].spotify.url);
  assert.equal(tenth.entries[37].durationMs,null);
  assert.equal(tenth.entries.reduce((sum,r)=>sum+(r.durationMs??0),0),16315772);
  assert.equal(tenth.durationMs,preview.durationMs);
  assert.equal(read('volume-10/listening.md'),review('10'));
});

test('Volume 11 closes with both verified parts of Happy Go Lucky Local', () => {
  const volume = volumes['11'], {payload, omitted} = prepare(volume);
  const preview = JSON.parse(read('volume-11/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-11.json'));
  const eleventh = exported.volumes[10];
  assert.deepEqual(exported.volumes.slice(0,10), JSON.parse(read('Jazz-History-01-10.json')).volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.localOnlyCount,
    exported.gapCount, exported.sharedSideCount, exported.additionalTrackCount], [1189,1148,2,39,2,2]);
  assert.deepEqual(omitted,[81,95,96].map(n=>volume.order[n-1]));
  assert.equal(volume.snapshotId,preview.verification.snapshotId);
  assert.equal(eleventh.playlistUrl,preview.verification.playlistUrl);
  assert.equal(payload.uris.length,100);
  assert.deepEqual(payload.uris,preview.tracks.map(t=>t.uri));
  assert.deepEqual(eleventh.entries.map(r=>r.id),volume.order);
  assert.deepEqual(eleventh.entries.flatMap(r=>r.spotify?[r.spotify,...(r.additionalSpotify??[])]:[])
    .map(t=>t.uri),payload.uris);
  assert.deepEqual(eleventh.entries[101].spotifyPositions,[99,100]);
  assert.equal(eleventh.entries.reduce((sum,r)=>sum+(r.durationMs??0),0),19147041);
  assert.equal(eleventh.durationMs,preview.durationMs);
});

test('Volume 12 preserves both split recordings and all three research passes', () => {
  const volume = volumes['12'], {payload, omitted} = prepare(volume);
  const preview = JSON.parse(read('volume-12/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-12.json'));
  const {entries, playlistUrl, durationMs} = exported.volumes[11];
  assert.deepEqual(exported.volumes.slice(0,11), JSON.parse(read('Jazz-History-01-11.json')).volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.localOnlyCount,
    exported.gapCount, exported.sharedSideCount, exported.additionalTrackCount], [1313,1263,2,50,2,4]);
  assert.deepEqual(omitted,[4,11,18,53,56,65,73,74,82,98,106].map(n=>volume.order[n-1]));
  assert.equal(volume.snapshotId,preview.verification.snapshotId);
  assert.equal(playlistUrl,preview.verification.playlistUrl);
  assert.equal(payload.uris.length,115);
  assert.deepEqual(payload.uris,preview.tracks.map(t=>t.uri));
  assert.deepEqual(entries.map(r=>r.id),volume.order);
  assert.deepEqual(entries.flatMap(r=>r.spotify?[r.spotify,...(r.additionalSpotify??[])]:[])
    .map(t=>t.uri),payload.uris);
  assert.deepEqual(entries[74].spotifyPositions,[67,68]);
  assert.deepEqual(entries[94].spotifyPositions,[87,88]);
  assert.equal(entries.filter(r=>r.pass===3).length,18);
  assert.equal(entries.reduce((sum,r)=>sum+(r.durationMs??0),0),22942392);
  assert.equal(durationMs,preview.durationMs);
});

test('Volume 13 export preserves the verified Spotify sequence and open entries', () => {
  const volume = volumes['13'];
  const preview = JSON.parse(read('volume-13/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-13.json'));
  const current = exported.volumes[12];
  const {payload, omitted} = prepare(volume);
  assert.deepEqual(exported.volumes.slice(0,12), JSON.parse(read('Jazz-History-01-12.json')).volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.gapCount], [1427,1355,72]);
  assert.equal(omitted.length,22);
  assert.equal(payload.uris.length,92);
  assert.deepEqual(payload.uris,preview.tracks.map(track=>track.uri));
  assert.deepEqual(current.entries.map(row=>row.id),volume.order);
  assert.deepEqual(current.entries.filter(row=>row.spotify).map(row=>row.spotify.uri),payload.uris);
  assert.equal(current.playlistUrl,preview.verification.playlistUrl);
  assert.equal(current.durationMs,18519038);
});

test('Volume 14 includes the verified Birdland broadcast at Spotify position 23', () => {
  const volume = volumes['14'];
  const preview = JSON.parse(read('volume-14/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-14.json'));
  const current = exported.volumes[13];
  const {payload, omitted} = prepare(volume);
  assert.deepEqual(exported.volumes.slice(0,13), JSON.parse(read('Jazz-History-01-13.json')).volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.gapCount], [1544,1460,84]);
  assert.equal(omitted.length,12);
  assert.equal(payload.uris.length,105);
  assert.deepEqual(payload.uris,preview.tracks.map(track=>track.uri));
  assert.deepEqual(current.entries.map(row=>row.id),volume.order);
  assert.deepEqual(current.entries.filter(row=>row.spotify).map(row=>row.spotify.uri),payload.uris);
  assert.equal(current.entries[27].spotifyPosition,23);
  assert.equal(current.entries[27].spotify.isrc,'USFB20600526');
  assert.equal(current.playlistUrl,preview.verification.playlistUrl);
  assert.equal(current.durationMs,22567721);
});

test('Volume 15 preserves the three Powell takes and both multi-track suites', () => {
  const volume = volumes['15'];
  const preview = JSON.parse(read('volume-15/spotify-preview.json'));
  const exported = JSON.parse(read('Jazz-History-01-15.json'));
  const current = exported.volumes[14];
  const {payload, omitted} = prepare(volume);
  assert.deepEqual(exported.volumes.slice(0,14), JSON.parse(read('Jazz-History-01-14.json')).volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.gapCount], [1654,1560,98]);
  assert.equal(omitted.length,14);
  assert.equal(payload.uris.length,100);
  assert.deepEqual(payload.uris,preview.tracks.map(track=>track.uri));
  assert.deepEqual(current.entries.map(row=>row.id),volume.order);
  assert.deepEqual(current.entries.flatMap(row=>row.spotify?[row.spotify,...(row.additionalSpotify??[])]:[]).map(track=>track.uri),payload.uris);
  assert.deepEqual(preview.tracks.slice(39,42).map(track=>track.isrc),['USBN29800295','USBN29800296','USBN29800297']);
  assert.equal(current.entries[100].spotifyPositions.length,4);
  assert.equal(current.entries[102].spotifyPositions.length,2);
  assert.equal(current.playlistUrl,preview.verification.playlistUrl);
  assert.equal(current.durationMs,20445571);
});

test('saved listening guides and source audit reflect current selections', () => {
  for (const key of ['01','02']) assert.equal(read('volume-'+key+'/listening.md'),review(key));
  assert.equal(read('volume-02/candidates.md'),poolReport('02'));
});

test('Volume 16 preserves the approved order, guide 8a and ten gaps', () => {
  const volume = volumes['16'];
  const exported = JSON.parse(read('Jazz-History-01-16.json'));
  const previous = JSON.parse(read('Jazz-History-01-15.json'));
  const current = exported.volumes.at(-1);
  const {payload, omitted} = prepare(volume);
  assert.deepEqual(exported.volumes.slice(0, -1), previous.volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.gapCount], [1749, 1645, 108]);
  assert.deepEqual([current.count, payload.uris.length, omitted.length], [95, 85, 10]);
  assert.deepEqual(current.entries.map(row => row.id), volume.order);
  assert.deepEqual(current.entries.filter(row => row.spotify).map(row => row.spotify.uri), payload.uris);
  assert.equal(current.entries.find(row => row.position === '8a').spotifyPosition, 6);
  assert.equal(current.entries.find(row => row.position === 12).spotifyPosition, 10);
  assert.equal(current.playlistUrl, 'https://open.spotify.com/playlist/' + volume.playlistId);
});

test('Volume 17 preserves the approved Parker masters and nine gaps', () => {
  const volume = volumes['17'];
  const exported = JSON.parse(read('Jazz-History-01-17.json'));
  const previous = JSON.parse(read('Jazz-History-01-16.json'));
  const current = exported.volumes.at(-1);
  const {payload, omitted} = prepare(volume);
  assert.deepEqual(exported.volumes.slice(0, -1), previous.volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.gapCount], [1838, 1725, 117]);
  assert.deepEqual([current.count, payload.uris.length, omitted.length], [89, 80, 9]);
  assert.deepEqual(current.entries.map(row => row.id), volume.order);
  assert.deepEqual(current.entries.filter(row => row.spotify).map(row => row.spotify.uri), payload.uris);
  assert.match(current.entries.find(row => row.position === 39).edition, /1238-7/);
  assert.match(current.entries.find(row => row.position === 54).edition, /1249-3/);
  assert.equal(current.playlistUrl, 'https://open.spotify.com/playlist/' + volume.playlistId);
});

test('Volume 18 preserves the approved alternates and four gaps', () => {
  const volume = volumes['18'];
  const exported = JSON.parse(read('Jazz-History-01-18.json'));
  const previous = JSON.parse(read('Jazz-History-01-17.json'));
  const current = exported.volumes.at(-1);
  const {payload, omitted} = prepare(volume);
  assert.deepEqual(exported.volumes.slice(0, -1), previous.volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.gapCount], [1933, 1816, 121]);
  assert.deepEqual([current.count, payload.uris.length, omitted.length], [95, 91, 4]);
  assert.deepEqual(current.entries.map(row => row.id), volume.order);
  assert.deepEqual(current.entries.filter(row => row.spotify).map(row => row.spotify.uri), payload.uris);
  assert.match(current.entries.find(row => row.position === 21).spotify.title, /Take 1/);
  assert.match(current.entries.find(row => row.position === 85).spotify.title, /Take 2/);
  assert.match(current.entries.find(row => row.position === 87).spotify.title, /Alternate Take/);
  assert.equal(current.playlistUrl, 'https://open.spotify.com/playlist/' + volume.playlistId);
});

test('Volume 19 preserves the original My Babe and four open editions', () => {
  const volume = volumes['19'];
  const exported = JSON.parse(read('Jazz-History-01-19.json'));
  const previous = JSON.parse(read('Jazz-History-01-18.json'));
  const current = exported.volumes.at(-1);
  const {payload, omitted} = prepare(volume);
  assert.deepEqual(exported.volumes.slice(0, -1), previous.volumes);
  assert.deepEqual([exported.entryCount, exported.spotifyCount, exported.gapCount], [2024, 1903, 125]);
  assert.deepEqual([current.count, payload.uris.length, omitted.length], [91, 87, 4]);
  assert.deepEqual(current.entries.map(row => row.id), volume.order);
  assert.deepEqual(current.entries.filter(row => row.spotify).map(row => row.spotify.uri), payload.uris);
  assert.equal(payload.uris[5], 'spotify:track:2ZCQoIJW9Urato1nPIjJc9');
  assert.match(current.entries.at(-1).spotify.title, /Complete Take 1/);
  assert.ok(volume.description.length <= 300);
  assert.equal(current.playlistUrl, 'https://open.spotify.com/playlist/' + volume.playlistId);
});
