import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { validateDraft } from '../src/spotify.mjs';

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
export const catalog = read('catalog.json');
export const volumes = read('volumes.json');
const tracks = r => r.spotify ? [r.spotify, ...(r.additionalSpotify ?? [])] : [];
const normalized = s => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const titleKey = title => normalized(title.replace(/\s+(?:- |\(|\[).+$/, ''));
const link = (text, uri) => '[' + text.replaceAll('|', '&#124;') + '](https://open.spotify.com/track/' + uri.split(':').at(-1) + ')';

export function selectVolume(volume, data = catalog) {
  const index = new Map();
  for (const r of data.recordings) {
    if (!r.id || index.has(r.id)) throw Error('Missing or duplicate recording ID ' + r.id);
    if (!data.sources[r.ref] || (r.research && !data.research[r.research])) throw Error('Missing evidence for ' + r.id);
    index.set(r.id, r);
  }
  const rows = volume.order.map(id => {
    if (!index.has(id)) throw Error('Unknown recording ' + id);
    return index.get(id);
  });
  if (new Set(rows).size !== rows.length) throw Error('Repeated recording in volume');
  return rows;
}

// Omitted recordings are reported separately. Only the explicit Spotify selections enter the MCP payload.
export function prepare(volume, data = catalog) {
  const rows = selectVolume(volume, data);
  const omitted = rows.filter((r,i) => {
    if (!r.combinedWith) return !r.spotify;
    const previous = rows[i-1];
    if (r.spotify || !previous?.spotify || previous.id !== r.combinedWith)
      throw Error('Invalid combined side ' + r.id);
    return false;
  }).map(r => r.id);
  const uris = rows.flatMap(r => tracks(r).map(t => {
    if (t.playable !== true) throw Error('Unverified availability for ' + r.id);
    return t.uri;
  }));
  if (new Set(uris).size !== uris.length) throw Error('Repeated Spotify URI');
  const {name, description} = volume;
  validateDraft({name, description, uris});
  return {payload: {name, description, uris}, omitted};
}

export function search(query) {
  const key = normalized(query);
  if (!key) throw Error('Supply a title, artist, URI, code, date or matrix');
  return catalog.recordings.filter(r => [r.id,r.title,r.artist,r.date,r.edition,r.unavailable,
    ...tracks(r).flatMap(t => [t.title,t.album,t.uri,t.isrc,...(t.artists ?? [])])]
    .some(value => value && normalized(value).includes(key)))
    .map(r => ({...r, source: catalog.sources[r.ref], evidence: catalog.research[r.research],
      volumes: Object.keys(volumes).filter(v => volumes[v].order.includes(r.id))}));
}

export function verifyAudio(rows) {
  return rows.flatMap(r => (r.local ?? []).map(t => {
    const file = new URL('.local/audio/' + encodeURIComponent(t.file), import.meta.url);
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (hash !== t.sha256) throw Error('Local audio changed for ' + t.file);
    return t.file;
  }));
}

// Title matches prompt listening review only. ISRCs identify releases across URIs imperfectly.
export function audit(pool, current, previous) {
  const selected = selectVolume(current);
  const prior = previous.flatMap(v => selectVolume(v));
  return pool.tracks.map(t => {
    const flags = [];
    const chosen = selected.find(r => tracks(r).some(x => x.uri === t.uri));
    if (chosen) flags.push('Selected #' + (selected.indexOf(chosen) + 1));
    const replacement = current.replaces?.[t.pos];
    if (replacement) {
      const i = selected.findIndex(r => r.id === replacement);
      if (i < 0) throw Error('Unknown replacement ' + replacement);
      flags.push('Different transfer at #' + (i + 1));
    }
    if (t.playable === false) flags.push('Unavailable');
    const same = prior.find(r => tracks(r).some(x => x.uri === t.uri));
    const code = t.isrc && prior.find(r => tracks(r).some(x => x.isrc === t.isrc));
    const titles = prior.filter(r => titleKey(r.title) === titleKey(t.title) ||
      tracks(r).some(x => titleKey(x.title) === titleKey(t.title)));
    if (same) flags.push('Earlier URI ' + same.id);
    else if (code) flags.push('Earlier ISRC ' + code.id);
    else if (titles.length) flags.push('Earlier title only · ' + titles.map(r => r.id).join(', '));
    const others = pool.tracks.filter(u => u.pos !== t.pos && (u.uri === t.uri ||
      (t.isrc && u.isrc === t.isrc) || titleKey(u.title) === titleKey(t.title)));
    if (others.length) flags.push('Compare source ' + others.map(u => u.pos).join(', '));
    return {track:t, flags};
  });
}

export function review(key, volume = volumes[key], asOf = catalog.asOf) {
  const rows = selectVolume(volume);
  const {payload, omitted} = prepare(volume);
  const minutes = Math.round(rows.flatMap(tracks).reduce((sum,t) => sum + t.durationMs,0) / 60000);
  const lines = ['# ' + volume.name,'',
    rows.length + ' recording choices · ' + payload.uris.length + ' Spotify tracks · ' + minutes + ' minutes on Spotify · ' + asOf,'',
    'Dates and editions describe the historical target. Track links open the selected transfer. Each source link gives the basis for the choice. Spotify metadata alone cannot establish a take.',''];
  if (omitted.length) lines.push('Outside the Spotify sequence · ' + omitted.join(', ') +
    (rows.some(r => !r.spotify && r.listeningUrl) ? '. See the separate listening link in the table.' :
      rows.some(r => r.local?.length) ? '. Use the local links in the table.' : '. No matching Spotify transfer was found.'),'');
  lines.push('| Guide order | Spotify | Date | Recording | Artist | Edition | Evidence | Listening notes |',
    '|---:|---:|---|---|---|---|---|---|');
  let play = 0;
  for (const [i,r] of rows.entries()) {
    const url = catalog.sources[r.ref];
    const source = '[' + r.ref + '](' + (url.startsWith('https:') ? url : '../' + url) + ')';
    const files = (r.local ?? []).map((f,n) => '[Local' + (r.local.length > 1 ? ' part ' + (n+1) : '') +
      '](../.local/audio/' + encodeURIComponent(f.file) + ')');
    if (r.listeningUrl) files.push('[Listen separately](' + r.listeningUrl + ')');
    const parts = tracks(r.combinedWith ? rows[i-1] : r);
    const names = parts.map(t => link(parts.length > 1 ? t.title : r.title,t.uri));
    const title = [names.join(' / ') || r.title, ...files].join(' · ');
    const position = r.combinedWith ? play + ' (shared)' : parts.map(() => ++play).join(' + ') || '—';
    lines.push('| ' + [i+1,position,r.date,title,r.artist,r.edition,source,
      r.note ?? catalog.research[r.research] ?? ''].join(' | ') + ' |');
  }
  return lines.join('\n') + '\n';
}

export function poolReport(key) {
  const pool = read('volume-' + key + '/source.json');
  const prior = Object.keys(volumes).filter(k => Number(k) < Number(key)).map(k => volumes[k]);
  const rows = audit(pool, volumes[key], prior);
  return ['# Candidate review · Volume ' + key,'',
    '[' + pool.name + '](https://open.spotify.com/playlist/' + pool.id + ') · ' + rows.length + ' source positions · ' + pool.asOf,'',
    'Selected numbers refer to the [listening draft](listening.md). Earlier URI means the identical Spotify track. An ISRC match is a recording-code lead. Similar titles can represent different performances. Unreviewed tracks remain in the pool.','',
    '| Source | Recording | Spotify artist | Review |','|---:|---|---|---|',
    ...rows.map(({track:t,flags}) => '| ' + [t.pos,link(t.title,t.uri),t.artists.join(', '),flags.join(' · ') || 'Pending'].join(' | ') + ' |')
  ].join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [key, mode, ...rest] = process.argv.slice(2);
  if (key === '--find') console.log(JSON.stringify(search([mode,...rest].join(' ')),null,2));
  else if (!Object.hasOwn(volumes,key)) throw Error('Choose a volume number such as 01 or 02');
  else if (!mode) process.stdout.write(review(key));
  else if (mode === '--audit') process.stdout.write(poolReport(key));
  else if (mode === '--local') console.log(verifyAudio(selectVolume(volumes[key])));
  else if (mode === '--spotify') {
    const {payload,omitted} = prepare(volumes[key]);
    if (omitted.length) console.error('Outside Spotify: ' + omitted.join(', '));
    console.log(JSON.stringify(payload,null,2));
  } else throw Error('Unknown option ' + mode);
}
