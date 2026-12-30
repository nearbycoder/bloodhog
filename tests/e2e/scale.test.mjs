// What one request costs must not depend on how many ids a site has collected, and what a page costs not on how many
// lists it has.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { after, test } from 'node:test'
import { OWNER, PASSWORD, Server, wait } from './lib/server.mjs'

const IDS = 60_000, LOGINS = 1_000

let s, big
after(async () => { await s?.remove(); await big?.remove() })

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

test('the page of a site with many page loads takes the time of a few reports, not of one for each list', async () => {
  big = await Server.start()
  await big.login()
  const key = await big.site('big', { id_mode: 'views', goals: ['convert=buy'] })
  const LOADS = 200_000, DAYS = 300, now = Date.now()
  const loads = Array.from({ length: LOADS / 500 }, (_, i) => i)
  const load = n => {
    const base = { view_id: crypto.randomUUID(), timestamp: new Date(now - 60_000 - Math.floor(n / LOADS * DAYS * 86_400_000)).toISOString() }
    const properties = { $lib: 'web', $current_url: `https://big.example/page-${n % 1_300}`, $referrer: n % 3 ? `https://from-${n % 40}.example/` : '' }
    return [{ event: '$pageview', uuid: crypto.randomUUID(), ...base, properties }, ...(n % 10 ? [] : [{ event: 'buy', uuid: crypto.randomUUID(), ...base, properties }])]
  }
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let i = loads.pop(); i !== undefined; i = loads.pop()) {
      const batch = Array.from({ length: 500 }, (_, k) => load(i * 500 + k)).flat()
      for (;;) {
        const r = await big.post('/batch/', { api_key: key, batch })
        await r.text()
        if (r.status === 200) break
        assert.ok([429, 503].includes(r.status), String(r.status))
        await wait(50)
      }
    }
  }))
  const login = await fetch(`${big.url}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: big.url }, body: new URLSearchParams({ email: OWNER, password: PASSWORD }) })
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  const page = async () => {
    const r = await fetch(`${big.url}/sites/big?from=365d`, { headers: { cookie } })
    assert.equal(r.status, 200)
    return r.text()
  }
  // The fastest of several runs, so that other work on the machine does not count.
  const best = async f => {
    let least = Infinity
    for (let i = 0; i < 7; i++) { const at = performance.now(); await f(); least = Math.min(least, performance.now() - at) }
    return least
  }
  const one = await best(() => big.op('query', { kind: 'web', sites: ['big'], from: '365d', by: 'channel', events: ['@convert'] }))
  const all = await best(page)
  // It was twelve times as long when each list went through all page loads by itself.
  assert.ok(all < one * 7, `the page took ${Math.round(all)} ms, one report ${Math.round(one)} ms`)
  const html = await page()
  for (const text of ['Where they come from', 'What they look at', 'What they use', 'Sources of @convert', '200,000', '20,000', 'and 1,290 more']) assert.ok(html.includes(text), text)
  assert.ok(!html.includes('took too long') && !html.includes('MiB of memory'))
})
