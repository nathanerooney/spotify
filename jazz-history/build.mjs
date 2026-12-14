import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { validateDraft } from '../src/spotify.mjs';

// Positions refer only to the saved Spotify snapshot. All outgoing selections use exact URIs.
export function assemble(source) {
  const { tracks, entries, extra } = source;
  const byPosition = new Map(tracks.map(t => [t.position, t]));
  const used = new Set();
  function take(position) {
    if (!byPosition.has(position) || used.has(position)) throw Error('Missing or reused playlist position ' + position);
    used.add(position);
    return byPosition.get(position);
  }
  const sequence = [], held = [];
  for (const [index, entry] of entries.entries()) {
    if (entry.n !== index + 1) throw Error('Sequence gap at ' + (index + 1));
    const current = entry.position === null ? null : take(entry.position);
    const proposed = entry.candidate ?? current;
    sequence.push({ entry, current, proposed, kind: !proposed ? 'Open' : current ? 'Existing' : 'Candidate' });
    for (const addition of extra.filter(t => t.after === entry.n)) {
      const track = take(addition.position);
      sequence.push({ entry: addition, current: track, proposed: track, kind: 'Addition' });
    }
  }
  for (const other of extra.filter(t => t.after === null)) held.push({ ...take(other.position), note: other.note });
  if (used.size !== tracks.length || used.size !== byPosition.size) throw Error('The snapshot has unaccounted or duplicate positions.');
  const uris = sequence.flatMap(t => t.proposed ? [t.proposed.uri] : []);
  if (new Set(uris).size !== uris.length) throw Error('Repeated Spotify URI in the proposed sequence. Review before building.');
  validateDraft({ name: source.name, uris });
  return { sequence, held, uris };
}

const cell = s => String(s ?? '').replaceAll('|', '&#124;').replace(/[\r\n]+/g, ' ');
const link = t => '[' + cell(t.title) + '](https://open.spotify.com/track/' + t.uri.split(':').at(-1) + ')';
function report(source, { sequence, held, uris }) {
  const lines = [
    '# ' + source.name + ' — listening order',
    '',
    '[Spotify playlist](https://open.spotify.com/playlist/' + source.playlistId + ') · [Workbook](' + source.workbook + ') · Reviewed ' + source.asOf,
    '',
    'The guide numbers come from column A of **' + source.sheet + '**. Add one for the Excel row. Spotify positions refer to the saved playlist on the review date.',
    '',
    'The draft has **' + uris.length + ' linked tracks** plus ' + sequence.filter(x => !x.proposed).length + ' open slots. It keeps ' + sequence.filter(x => x.kind === 'Addition').length + ' proposed additions in the sequence. Another ' + held.length + ' tracks remain below for review.',
    '',
    '**Existing** indicates a likely match by title and artist. **Candidate** links a possible addition. **Open** means no suitable match was located. The guide provides the dates. A track link alone cannot confirm a specific session or take.',
    '',
    '## Listening sequence',
    '',
    '| Guide | Spotify | Date | Requested recording | Artist | Status | Spotify selection | Review notes |',
    '|---:|---:|---|---|---|---|---|---|'
  ];
  for (const { entry: e, current, proposed, kind } of sequence) {
    const replacement = current && proposed.uri !== current.uri;
    const note = [e.note, replacement ? 'Current ' + link(current) + '. Proposed alternative below.' : ''].filter(Boolean).join(' ');
    lines.push('| ' + [e.n ?? '+', e.position ?? '—', e.date ?? '—', e.title ?? current.title, e.artist ?? current.artist,
      replacement ? 'Check version' : kind, proposed ? link(proposed) : '—', note].map(cell).join(' | ') + ' |');
  }
  lines.push('', '## Candidates and version checks', '', 'These are listening leads. The target descriptions come from the workbook.', '',
    '| Guide | Recording requested | Candidate on Spotify | Release |', '|---:|---|---|---|');
  for (const e of source.entries.filter(x => x.candidate || x.position === null)) {
    const t = e.candidate;
    lines.push('| ' + [e.n, e.title + ' — ' + e.version, t ? link(t) + ' — ' + t.artist : 'Open', t?.album ?? '—'].map(cell).join(' | ') + ' |');
  }
  lines.push('', '## Other tracks on the original playlist', '', 'These stay on the original playlist. Review them separately before deciding which to include in a new edition.', '',
    '| Spotify | Recording | Artist | Notes |', '|---:|---|---|---|');
  for (const t of held) lines.push('| ' + [t.position,link(t),t.artist,t.note].map(cell).join(' | ') + ' |');
  return lines.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = resolve(process.argv[2] ?? 'jazz-history/volume-01/selection.json');
  const source = JSON.parse(readFileSync(path, 'utf8'));
  const digest = createHash('sha256').update(readFileSync(resolve(dirname(path), source.workbook))).digest('hex');
  if (digest !== source.sha256) throw Error('The reference workbook changed. Reconcile its rows before using saved mappings.');
  const draft = assemble(source);
  if (process.argv[3] === '--json') {
    const slots = draft.sequence.map(({entry,kind,proposed}) => ({guide: entry.n ?? null, kind, uri: proposed?.uri ?? null}));
    console.log(JSON.stringify({ name: source.name, snapshot: source.snapshot, slots, held: draft.held.map(t => t.uri) }, null, 2));
  } else process.stdout.write(report(source, draft));
}
