// Offline proposal against the last verified export and the four supplied drafts.
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const { volumes } = read('Jazz-History-01-20.json')
const saved = new Map(read('volume-21/spotify-matching.json').entries.map(e => [e.id, e]))
for (let volume = 21; volume <= 24; volume++) {
  const { order, recordings } = read(`volume-${volume}/draft.json`)
  const byId = new Map(recordings.map(e => [e.id, e]))
  assert.equal(new Set(order).size, order.length)
  const entries = order.map(id => {
    const entry = byId.get(id)
    assert.ok(entry, `Missing recording ${id}`)
    return entry
  })
  volumes.push({ volume, entries })
}

for (const { volume, entries } of volumes) {
  entries.forEach((e, i) => {
    e.sourceVolume = volume
    e.sourceGuide = i + 1
  })
}
const sequence = () => volumes.flatMap(v => v.entries.map(e => e.id))
const original = sequence()
const moves = []
for (const [i, current] of volumes.entries()) {
  const next = volumes[i + 1]
  const end = current.entries.at(-1).date
  if (!next || !/^\d{4}-12-(1[6-9]|2\d|3[01])$/.test(end)) continue
  const year = end.slice(0, 4)
  const carry = next.entries.filter(e => e.date.startsWith(year))
  for (const [j, entry] of carry.entries()) {
    assert.ok(next.entries[j] === entry && /^\d{4}-12-\d\d$/.test(entry.date) && entry.date >= end,
      `Review boundary manually at ${entry.id}`)
    moves.push({ from: next.volume, to: current.volume, id: entry.id, medium: entry.medium ?? saved.get(entry.id)?.status ?? 'pending' })
  }
  current.entries.push(...next.entries.splice(0, carry.length))
}
assert.deepEqual(sequence(), original)

const plans = volumes.map(({ volume, entries }) => {
  const start = entries[0].date.slice(0, 4)
  const end = entries.at(-1).date.slice(0, 4)
  const years = start === end ? start : start + '–' + end
  return { volume, name: 'Jazz History Vol. ' + String(volume).padStart(2, '0') + ' — ' + years,
    count: entries.length, entries }
})
const requested = process.argv[2]
if (requested === undefined) {
  console.log(JSON.stringify({ moves, volumes: plans.map(({ entries, ...summary }) => summary) }, null, 2))
} else {
  const plan = plans.find(v => v.volume === Number(requested))
  assert.ok(plan, 'Expected a volume from 1 to 24')
  const order = plan.entries.map(({ id, date, artist, title, sourceVolume, sourceGuide, medium, spotify }, i) => ({
    guide: i + 1, id, date, artist, title, sourceVolume, sourceGuide,
    status: medium ?? saved.get(id)?.status ?? 'pending',
    spotify: spotify ?? saved.get(id)?.spotify ?? null
  }))
  console.log(JSON.stringify({ name: plan.name, count: order.length, order }, null, 2))
}
