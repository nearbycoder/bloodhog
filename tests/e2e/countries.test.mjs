// Where visitors are: from the address the proxy names, without another service and without keeping the address.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { PostHog } from 'posthog-node'
import { Server } from './lib/server.mjs'

// A registry in Amsterdam, a university in Tokyo and a name server: they have had these addresses for decades.
const DUTCH = '193.0.6.139', DUTCH_6 = '2001:67c:2e8::1', JAPANESE = '133.11.0.1', AMERICAN = '8.8.8.8'

/** Events and how many of them each country has. */
const lands = async (s, site, more = {}) => {
  const r = await s.op('query', { kind: 'trend', sites: [site], measure: 'events', interval: 'total', by: 'country', traffic: 'all', ...more })
  return Object.fromEntries(r.rows)
}
const page = { event: '$pageview', source: 'web', properties: { $current_url: 'https://shop.example/' } }
const send = async (s, key, event, headers) => {
  // A report ends just before now.
  const r = await s.post('/v1/events', { timestamp: new Date(Date.now() - 1_000).toISOString(), ...event }, { authorization: `Bearer ${key}`, ...headers })
  assert.deepEqual([r.status, await r.json()], [200, { status: 1, results: {} }])
}
const from = (...addresses) => ({ 'x-forwarded-for': addresses.join(', ') })

describe('without any setting', () => {
  let s
  before(async () => { s = await Server.start(); await s.login() })
  after(() => s?.remove())

  for (const id_mode of ['views', 'cookieless', 'consent', 'persistent']) {
    test(`a site in the mode ${id_mode} knows the countries of its visitors`, async () => {
      const key = await s.site(`mode-${id_mode}`, { id_mode })
      for (const address of [DUTCH, `${DUTCH}:51234`, DUTCH_6, `[${DUTCH_6}]:443`, `::ffff:${DUTCH}`, JAPANESE, AMERICAN]) await send(s, key, page, from(address))
      assert.deepEqual(await lands(s, `mode-${id_mode}`), { NL: 5, JP: 1, US: 1 })
    })
  }

  test('only the address the proxy saw counts, not what the visitor writes in front of it', async () => {
    const key = await s.site('forged')
    await send(s, key, page, from(JAPANESE, DUTCH))
    assert.deepEqual(await lands(s, 'forged'), { NL: 1 })
  })

  test('private, reserved and impossible addresses have no country and cost nothing', async () => {
    const key = await s.site('strange')
    const strange = ['10.0.0.1', '192.168.1.1', '127.0.0.1', '100.64.0.1', '169.254.1.1', '203.0.113.9', '255.255.255.255', '0.0.0.0', '::', '::1', 'fd00::1', 'fe80::1%en0', '2001:db8::1', '::ffff:10.0.0.1',
      'unknown', '1.2.3', '999.1.1.1', '8.8.8.8.8', '::ffff:999.1.1.1', ':'.repeat(5_000), '1'.repeat(20_000), '[', '[]:1', '%00', '-1']
    const began = performance.now()
    for (const address of strange) await send(s, key, page, from(address))
    assert.ok(performance.now() - began < 5_000)
    await send(s, key, page, {})
    assert.deepEqual(await lands(s, 'strange'), { '(none)': strange.length + 1 })
  })

  test('a backend does not give its own country to its users, but can name their address', async () => {
    await s.site('backend')
    const secret = await s.secretKey('backend')
    const event = (name, properties = {}, more = {}) => ({ event: name, distinct_id: 'user-1', source: 'server', properties, ...more })
    await send(s, secret, event('plain'), from(AMERICAN))
    // A backend that passes on what happened in a browser is still the one who calls.
    await send(s, secret, { ...page, event: 'passed_on' }, from(AMERICAN))
    await send(s, secret, event('named', { $ip: JAPANESE }), from(AMERICAN))
    await send(s, secret, { ...page, event: 'named', properties: { ...page.properties, $ip: DUTCH_6 } }, from(AMERICAN))
    await send(s, secret, event('said', { $geoip_country_code: 'PT', $ip: JAPANESE }), from(AMERICAN))
    const of = name => lands(s, 'backend', { events: [name] })
    assert.deepEqual([await of('plain'), await of('passed_on'), await of('named'), await of('said')], [{ '(none)': 1 }, { '(none)': 1 }, { JP: 1, NL: 1 }, { PT: 1 }])
  })

  test('posthog-node looks nothing up unless told to, as with PostHog', async () => {
    const host = s.url, key = await s.site('sdk')
    for (const [event, options] of [['quiet', {}], ['asked', { disableGeoip: false }]]) {
      const client = new PostHog(key, { host, flushAt: 100, flushInterval: 0, ...options })
      client.capture({ distinctId: 'user-1', event, properties: { $ip: JAPANESE }, timestamp: new Date(Date.now() - 1_000) })
      await client.shutdown()
    }
    assert.deepEqual([await lands(s, 'sdk', { events: ['quiet'] }), await lands(s, 'sdk', { events: ['asked'] })], [{ '(none)': 1 }, { JP: 1 }])
  })

  test('no address is on the disk or in the log', async () => {
    assert.match(s.log, /countries come from the table of \d{4}-\d\d-\d\d/)
    const said = JSON.stringify(await s.op('events', { site: 'backend', limit: 100 }))
    await s.stop()
    const kept = fs.readdirSync(s.data, { recursive: true }).map(f => path.join(s.data, f)).filter(f => fs.statSync(f).isFile()).map(f => fs.readFileSync(f, 'latin1'))
    assert.ok(kept.some(text => text.includes('passed_on')), 'the events themselves can be read')
    for (const address of [DUTCH, DUTCH_6, JAPANESE, AMERICAN]) for (const text of [said, s.log, ...kept]) assert.ok(!text.includes(address), address)
  })
})

test('a header of the proxy wins, unless it does not know', async t => {
  const s = await Server.start({ env: { BLOODHOG_COUNTRY_HEADER: 'CF-IPCountry' } })
  t.after(() => s.remove())
  await s.login()
  const key = await s.site('cdn')
  const secret = await s.secretKey('cdn')
  const of = async (said, k = key) => {
    const event = `e_${said.toLowerCase()}_${k === key}`
    await send(s, k, { ...page, event }, { ...from(DUTCH), 'cf-ipcountry': said })
    return Object.keys(await lands(s, 'cdn', { events: [event] }))[0]
  }
  assert.equal(await of('DE'), 'DE')
  assert.equal(await of('XX'), 'NL')
  assert.equal(await of('T1'), '(none)', 'the address of a Tor relay says nothing about who is behind it')
  assert.equal(await of('nonsense'), 'NL')
  assert.equal(await of('FR', secret), '(none)', 'the header is about the backend')
  await send(s, key, { ...page, event: 'bare' }, from(DUTCH))
  assert.deepEqual(await lands(s, 'cdn', { events: ['bare'] }), { NL: 1 })
})

test('BLOODHOG_COUNTRY=off asks no table, and a header still counts', async t => {
  const s = await Server.start({ env: { BLOODHOG_COUNTRY: 'off', BLOODHOG_COUNTRY_HEADER: 'X-Country' } })
  t.after(() => s.remove())
  await s.login()
  const key = await s.site('quiet')
  await send(s, key, page, from(DUTCH))
  await send(s, key, page, { ...from(DUTCH), 'x-country': 'SE' })
  assert.deepEqual(await lands(s, 'quiet'), { '(none)': 1, SE: 1 })
  assert.doesNotMatch(s.log, /table of/)
})
