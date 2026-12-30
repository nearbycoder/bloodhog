// What one request costs must not depend on how many ids a site has collected.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { after, test } from 'node:test'
import { Server, wait } from './lib/server.mjs'

const IDS = 60_000, LOGINS = 1_000

let s
after(() => s?.remove())

test('a thousand people sign in at once on a site with sixty thousand ids', async () => {
  s = await Server.start()
  await s.login()
  const key = await s.site('app', { id_mode: 'persistent' })
  const send = async events => {
    const batch = events.map(([event, distinct_id, properties = {}]) => ({ event, uuid: crypto.randomUUID(), distinct_id, timestamp: new Date(Date.now() - 1_000).toISOString(), properties: { $lib: 'web', ...properties } }))
    for (;;) {
      const r = await s.post('/batch/', { api_key: key, batch })
      const said = await r.text()
      if (r.status === 200) return
      // Taking events in has a limit, which is not what this test is about.
      assert.ok([429, 503].includes(r.status), `${r.status} ${said}`)
      await wait(50)
    }
  }
  const upTo = (n, f) => Array.from({ length: n }, (_, i) => f(i))
  await send(upTo(LOGINS, i => ['login', `user-${i}`]))
  for (let from = 0; from < IDS; from += 1_000) await send(upTo(1_000, i => ['visit', `anon-${from + i}`, { $device_id: `anon-${from + i}`, $is_identified: false }]))
  await s.op('schema')

  const began = performance.now()
  await send(upTo(LOGINS, i => ['$identify', `user-${i}`, { $anon_distinct_id: `anon-${i * (IDS / LOGINS)}` }]))
  const took = performance.now() - began
  // Reading every id for each of them took more than four seconds, and one lookup each takes a tenth of one.
  assert.ok(took < 1_500, `it took ${Math.round(took)} ms`)

  // Both ids of everybody do the same, and they count once.
  await send(upTo(LOGINS, i => ['seen', `user-${i}`]))
  await send(upTo(LOGINS, i => ['seen', `anon-${i * (IDS / LOGINS)}`]))
  const count = async (measure, event) => (await s.op('query', { kind: 'trend', sites: ['app'], measure, events: [event], interval: 'total' })).rows.map(r => r.at(-1))
  assert.deepEqual(await count('events', 'seen'), [2 * LOGINS])
  assert.deepEqual(await count('users', 'seen'), [LOGINS])
  assert.deepEqual(await count('users', 'visit'), [IDS])
})
