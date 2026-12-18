import { readFileSync } from 'node:fs';
import { estimateDiscovery, loadRecordingIndex } from '../src/recording-discovery.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
function ordered(input) {
  if (Array.isArray(input)) return input;
  if (Array.isArray(input.entries)) return input.entries;
  if (!Array.isArray(input.recordings) || !Array.isArray(input.order)) {
    throw new Error('Expected an array of recordings, entries, or a draft with recordings and order.');
  }
  const byId = new Map(input.recordings.map(row => [row.id, row]));
  return input.order.map(id => {
    if (!byId.has(id)) throw new Error('Missing recording ' + id);
    return byId.get(id);
  });
}

function benchmark() {
  const dir = '.local/year-end/';
  const targets = read(dir + 'targets.json');
  const pages = [];
  for (let volume = 21; volume <= 26; volume++) {
    const rows = targets.filter(row => row.volume === volume);
    const reviewed = loadRecordingIndex(undefined, { beforeVolume: volume });
    if (volume === 21) {
      reviewed.push(...rows.filter(row => row.known).map(row => ({ id: row.id, spotify: row.known })));
    }
    const estimate = estimateDiscovery(rows, { reviewed, pages });
    const expected = new Map(read('jazz-history/volume-' + volume + '/year-end-preview.json')
      .entries.map(row => [row.id, row.tracks.map(track => track.uri)]));
    const exactCandidateLeads = estimate.rows.filter(row => {
      const uris = expected.get(row.id) ?? [];
      return row.status === 'candidateReview' && uris.length &&
        uris.every(uri => row.candidates.some(candidate => candidate.uri === uri));
    }).length;
    console.log(JSON.stringify({ volume, recordings: rows.length, priorCandidatePages: pages.length,
      counts: estimate.counts, firstPass: estimate.firstPass, exactCandidateLeads }));
    if (volume === 21) continue;
    for (const entry of Object.values(read(dir + 'candidates' + volume + '.json'))) {
      if (entry.candidates) pages.push({ candidates: entry.candidates });
      if (entry.page) pages.push(entry.page);
    }
  }
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--benchmark') benchmark();
else if (args.length && args.every(arg => !arg.startsWith('--'))) {
  console.log(JSON.stringify(estimateDiscovery(args.flatMap(file => ordered(read(file))), {
    reviewed: loadRecordingIndex(),
  }), null, 2));
} else {
  console.error('Usage: node jazz-history/estimate-spotify.mjs <draft.json> [another-draft.json …] | --benchmark');
  process.exitCode = 1;
}
