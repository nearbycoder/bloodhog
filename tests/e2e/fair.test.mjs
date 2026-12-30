// A key in a page is public. Whoever takes one and sends whatever costs the most must not keep the other sites
// from recording, nor the small requests of the same site.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { after, test } from 'node:test'
import zlib from 'node:zlib'
import { Server, wait } from './lib/server.mjs'

/** Longer than this no request of somebody else may wait. Before there were shares it was up to 46 seconds. */
const LONGEST_MS = 2_000

let s
after(() => s?.remove())

const at = () => new Date(Date.now() - 1_000).toISOString()
const upTo = (n, f) => Array.from({ length: n }, (_, i) => f(i))
const event = (name, who, properties = {}, more = {}) => ({ event: name, uuid: crypto.randomUUID(), distinct_id: who, timestamp: at(), properties, ...more })
const pack = (api_key, batch) => zlib.gzipSync(JSON.stringify({ api_key, batch }), { level: 1 })
/** Each caller has its own address, as behind a proxy. */
const post = async (body, from) => {
  const r = await fetch(`${s.url}/batch/`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': from }, body })
  await r.text()
  return r.status
}

/** Sends one event after another until `stop`, and notes what became of them. */
function trickle(key, from) {
  const seen = { sent: 0, bad: [], longest: 0, run: true }
  seen.done = (async () => {
    while (seen.run) {
      const began = performance.now()
      const status = await post(JSON.stringify({ api_key: key, batch: [event('small', 'somebody')] }), from)
      seen.longest = Math.max(seen.longest, performance.now() - began)
      seen.sent++
      if (status !== 200) seen.bad.push(status)
      await wait(10)
    }
  })()
  return seen
}

const text = 'https://a.example/?token=x&next=http://b.example/@me '
const abuse = {
  'large errors of nothing but addresses': key => upTo(4, () => pack(key, upTo(60, i => event('$exception', 'x', { $exception_list: [{ type: 'E', value: text.repeat(18_000) }], i })))),
  'many properties of one person': key => {
    const long = '\n'.repeat(9_000)
    return upTo(6, q => pack(key, upTo(1_000, i => event('$set', 'one', { $set: { [`big${(q * 1_000 + i) % 450}`]: long, small: i } }))))
  },
  'new people with many properties each': key => upTo(6, q => pack(key, upTo(1_000, i => event('$set', `p${q}-${i}`, { $set: Object.fromEntries(upTo(200, n => [`a${n}`, q])) })))),
}

test('a key that is abused in any way keeps neither other sites nor its own visitors waiting', async t => {
  s = await Server.start()
  await s.login()
  const loud = await s.site('loud', { id_mode: 'persistent' })
  const quiet = await s.site('quiet', { id_mode: 'persistent' })
  let small = 0
  for (const [name, make] of Object.entries(abuse)) {
    await t.test(name, async () => {
      const bodies = make(loud)
      const other = trickle(quiet, '203.0.113.1'), same = trickle(loud, '203.0.113.2')
      await wait(200)
      const said = await Promise.all(bodies.map(b => post(b, '198.51.100.9')))
      other.run = same.run = false
      await Promise.all([other.done, same.done])
      small += other.sent
      for (const status of said) assert.ok([200, 429, 503].includes(status), `the abuser got ${status}`)
      for (const [who, seen] of Object.entries({ other, same })) {
        assert.deepEqual(seen.bad, [], `${who} site was refused`)
        assert.ok(seen.longest < LONGEST_MS, `a small request of the ${who} site took ${Math.round(seen.longest)} ms`)
      }
    })
  }
  assert.deepEqual((await s.op('query', { kind: 'trend', sites: ['quiet'], measure: 'events', events: ['small'], interval: 'total' })).rows.map(r => r.at(-1)), [small])
})

test('what an app kept for days without a network is taken at once', async () => {
  const key = await s.site('phone', { id_mode: 'persistent' })
  const batches = upTo(4, q => pack(key, upTo(1_000, i => event('step', `user-${q}`, { note: crypto.randomBytes(6_000).toString('hex'), i }))))
  assert.deepEqual(await Promise.all(batches.map(b => post(b, '203.0.113.3'))), [200, 200, 200, 200])
})
