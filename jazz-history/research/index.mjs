import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const readJson = async (relativePath) =>
  JSON.parse(await readFile(new URL(relativePath, import.meta.url), 'utf8'));

const [people, sources, catalog] = await Promise.all([
  readJson('../people/index.json'),
  readJson('./sources.json'),
  readJson('../catalog.json'),
]);

await Promise.all(Object.values(sources).map(({ notes }) =>
  readFile(new URL('../' + notes.split('#')[0], import.meta.url))
));

const claims = (await Promise.all(people.filter(({ facts }) => facts).map(
  async ({ id, facts }) => {
    const records = await readJson('../people/' + facts);
    for (const record of records) {
      assert.ok(record.people.includes(id), `${record.id} must reference profile ${id}`);
    }
    return records;
  }
))).flat();

const byId = new Map();
const relationships = new Map();
const recordingIds = new Set(catalog.recordings.map(({ id }) => id));
const statuses = new Set([
  'documented', 'reported', 'corroborated', 'recollection', 'disputed', 'inferred', 'unverified',
]);

for (const record of claims) {
  const { id, date, claim, status, evidence, recordings = [] } = record;
  assert.ok(id && claim && statuses.has(status), `Invalid claim ${id}`);
  assert.ok(!byId.has(id), `Duplicate claim ${id}`);
  if (date !== undefined) {
    const fullDate = date.length === 4 ? date + '-01-01' : date.length === 7 ? date + '-01' : date;
    const parsed = new Date(fullDate + 'T00:00:00Z');
    assert.ok(
      /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(date) &&
      Number.isFinite(parsed.valueOf()) &&
      parsed.toISOString().slice(0, 10) === fullDate,
      `Invalid date on ${id}`,
    );
  }
  assert.ok(evidence.length > 0, `Missing evidence on ${id}`);
  for (const { source, locator } of evidence) {
    assert.ok(Object.hasOwn(sources, source) && locator, `Invalid evidence ${source} on ${id}`);
  }
  for (const recording of recordings) {
    assert.ok(recordingIds.has(recording), `Unknown recording ${recording} on ${id}`);
  }
  byId.set(id, record);
  const entities = new Set([...record.people, ...(record.organizations ?? []), ...(record.places ?? [])]);
  for (const entity of entities) {
    assert.match(entity, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `Invalid entity on ${id}`);
    if (!relationships.has(entity)) relationships.set(entity, []);
    relationships.get(entity).push(id);
  }
}

const chronology = claims.filter(({ date }) => date)
  .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  .map(({ id, date }) => ({ id, date }));
const [entityId] = process.argv.slice(2);
if (entityId) assert.ok(relationships.has(entityId), `Unknown entity ${entityId}`);
const result = entityId
  ? relationships.get(entityId).map((id) => byId.get(id))
  : {
      chronology,
      undated: claims.filter(({ date }) => !date).map(({ id }) => id),
      relationships: Object.fromEntries([...relationships].sort(([a], [b]) => a.localeCompare(b))),
    };

console.log(JSON.stringify(result, null, 2));
