// Real SDKs and the bodies of real browsers, and what happens to bad input.
import test, { after, before, describe } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { PostHog } from 'posthog-node'
import { PostHog as PostHog4 } from 'posthog-node-4'
import { Server, run } from './lib/server.mjs'
import { recorded, replay } from './lib/recorded.mjs'
import { sendRaw } from './lib/traffic.mjs'
import { groupBy } from './lib/count.mjs'

let server
before(async () => {
  server = await Server.start()
  await server.login()
})
after(() => server?.remove())

const counts = async site => Object.fromEntries((await server.op('schema', { sites: [site] })).rows.map(r => [r[0], r[1]]))
const total = async (site, args) => (await server.op('query', { kind: 'trend', sites: [site], interval: 'total', from: '7d', ...args })).rows[0]?.[1] ?? 0
const setting = async (site, name) => (await server.op('sites', { site })).rows.filter(r => r[0].startsWith(name)).map(r => r[1])
const one = (event, more = {}) => ({ uuid: crypto.randomUUID(), event, id: 'user-1', at: Date.now() - 60_000, source: 'web', props: {}, ...more })

describe('posthog-js from a browser', () => {
  let key, sent
  before(async () => {
    key = await server.site('web-shop', { id_mode: 'persistent', domains: ['shop.example.com'] })
    sent = recorded('posthog-js-1.467.17', key)
    for (const r of sent) {
      const got = await replay(server, r)
      assert.equal(got.status, 200, `${r.path}: ${got.said}`)
      assert.equal(got.headers['access-control-allow-origin'], '*')
      if (!r.path.startsWith('/flags')) assert.equal(got.said, '{"status":1,"results":{}}')
    }
  })

  test('every event is there once', async () => {
    const wanted = Object.fromEntries([...groupBy(sent.flatMap(r => r.events), e => e.event)].map(([k, v]) => [k, v.length]))
    assert.deepEqual(await counts('web-shop'), wanted)
    for (const r of sent) assert.equal((await replay(server, r)).status, 200)
    assert.deepEqual(await counts('web-shop'), wanted, 'after every request was sent again')
  })

  test('the visitor who signed in is one person, and after a reset another', async () => {
    // posthog-js itself told that a program drove the browser, so the default leaves the visit out.
    assert.equal(await total('web-shop', {}), 0)
    assert.equal(await total('web-shop', { traffic: 'all' }), 2)
    const web = await server.op('query', { kind: 'web', sites: ['web-shop'], traffic: 'all' })
    assert.equal(web.rows.reduce((n, r) => n + r[2], 0), 2, 'views')
    assert.equal(web.rows.reduce((n, r) => n + r[3], 0), 2, 'sessions')
  })

  test('the visit knows where it came from, and the address lost its secrets', async () => {
    const by = async name => (await server.op('query', { kind: 'web', sites: ['web-shop'], traffic: 'all', by: name })).rows.map(r => r[0])
    assert.ok((await by('utm_source')).includes('spring-news'))
    assert.deepEqual((await by('page')).sort(), ['/checkout', '/pricing'])
    const said = JSON.stringify(await server.op('events', { site: 'web-shop', limit: 500 }))
    for (const secret of ['Cj0abc', 'ada%40example.com', 'gclid']) assert.ok(!said.includes(secret), secret)
  })

  test('money and errors arrive with their meaning', async () => {
    const money = await server.op('query', { kind: 'revenue', sites: ['web-shop'], traffic: 'all', interval: 'total' })
    assert.equal(money.rows[0][1], '49.99 EUR')
    const errors = await server.op('query', { kind: 'errors', sites: ['web-shop'], traffic: 'all' })
    assert.equal(errors.rows.length, 1)
    assert.match(errors.rows[0][2], /boom/)
  })

  test('a browser may send from any site, and reads its settings', async () => {
    const pre = await fetch(`${server.url}/i/v0/e/`, { method: 'OPTIONS', headers: { origin: 'https://shop.example.com', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } })
    assert.ok(pre.status === 204 || pre.status === 200)
    assert.equal(pre.headers.get('access-control-allow-origin'), '*')
    assert.equal(pre.headers.get('access-control-allow-credentials'), null)
    const config = await (await fetch(`${server.url}/array/${key}/config`)).json()
    assert.equal(config.hasFeatureFlags, false)
    assert.equal((await fetch(`${server.url}/api/v1/ops`, { headers: { origin: 'https://evil.example' } })).headers.get('access-control-allow-origin'), null)
  })
})

describe('posthog-node', () => {
  for (const [version, SDK] of [['4', PostHog4], ['6', PostHog]]) {
    test(`version ${version}: capture, identify, alias, groups, errors and flags`, async () => {
      const site = `backend-${version}`
      const client = new SDK(await server.site(site, { id_mode: 'persistent' }), { host: server.url, flushAt: 100, flushInterval: 0 })
      const errors = []
      client.on('error', e => errors.push(e))
      client.capture({ distinctId: 'user_1', event: 'invoice paid', properties: { value: 12.5, currency: 'USD', transaction_id: 'inv_1' } })
      client.capture({ distinctId: 'user_1', event: 'api_used', groups: { company: 'acme' } })
      client.capture({ distinctId: 'user_2', event: 'api_used', groups: { company: 'acme' } })
      client.identify({ distinctId: 'user_1', properties: { $set: { plan: 'pro' } } })
      client.alias({ distinctId: 'user_1', alias: 'old-1' })
      client.groupIdentify({ groupType: 'company', groupKey: 'acme', properties: { name: 'Acme' } })
      // Version 4 reads source files first, and its shutdown forgets an error that is not queued yet.
      const queued = new Promise(done => client.on('capture', m => { if (m.event === '$exception') done() }))
      client.captureException(new Error('payment failed'), 'user_1')
      await queued
      assert.deepEqual(await client.getAllFlags('user_1'), {})
      await client.shutdown()
      assert.deepEqual(errors, [])
      const got = await counts(site)
      assert.equal(got.api_used, 2)
      assert.equal(got.$exception, 1)
      assert.equal(await total(site, { events: ['api_used'] }), 2)
      assert.equal(await total(site, { events: ['api_used'], actor: 'group:company' }), 1)
      assert.equal(await total(site, { events: ['api_used'], where: ['person.plan=pro'] }), 1)
    })
  }

  test('a wrong key is an error the program sees', async () => {
    const client = new PostHog('bhp_wrong', { host: server.url, flushAt: 100, flushInterval: 0, fetchRetryCount: 0 })
    const errors = []
    client.on('error', e => errors.push(e))
    client.capture({ distinctId: 'u', event: 'lost' })
    await client.shutdown().catch(e => errors.push(e))
    assert.equal(errors.length > 0, true)
  })
})

describe('the command line as a client', () => {
  test('capture sends one event', async () => {
    const env = { BLOODHOG_KEY: await server.site('scripts', { preset: 'cli', id_mode: 'persistent' }), BLOODHOG_URL: server.url }
    for (const user of ['ada', 'bob', 'ada']) {
      const r = await run(['capture', 'command_run', '--user', user, '--prop', 'name=build', '--prop', 'took_ms=12'], { env })
      assert.equal(r.code, 0, r.err)
      assert.match(r.out, /^stored [0-9a-f-]{36}\n$/)
    }
    assert.equal(await total('scripts', { events: ['@active'] }), 2)
    assert.equal(await total('scripts', { events: ['command_run'], measure: 'sum:props.took_ms' }), 36)
    const wrong = await run(['capture', 'x', '--key', 'bhp_wrong'], { env })
    assert.notEqual(wrong.code, 0)
    assert.match(wrong.err, /key/)
  })
})

describe('bad input', () => {
  let key
  before(async () => { key = await server.site('strict', { id_mode: 'persistent' }) })

  test('one bad event does not cost the others, and the site shows why it was dropped', async () => {
    const good = one('kept'), bad = one('', {}), big = one('big', { props: { blob: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'x'.repeat(8_000)])) } })
    const r = await sendRaw(server, key, [good, bad, big], 'native')
    assert.equal(r.status, 200)
    const { results } = await r.json()
    assert.deepEqual(Object.keys(results).sort(), [bad.uuid, big.uuid].sort())
    assert.deepEqual(await counts('strict'), { kept: 1 })
    assert.match((await setting('strict', 'prod 2')).join('\n'), /1 dropped: blank_event/)
  })

  test('the same event in two shapes and two requests counts once', async () => {
    const e = one('paid once')
    const all = await Promise.all(['native', 'v0', 'gzip', 'form', 'base64', 'native'].map(via => sendRaw(server, key, [e], via)))
    assert.deepEqual(all.map(r => r.status), all.map(() => 200))
    assert.equal((await counts('strict'))['paid once'], 1)
  })

  test('garbage, unknown keys and unknown paths are refused, and nothing of it is stored', async () => {
    const before = await counts('strict')
    const status = async (where, body, headers) => (await server.post(where, body, headers)).status
    assert.equal(await status('/batch/', { api_key: 'bhp_wrong', batch: [{ event: 'x' }] }), 401)
    assert.equal(await status(`/i?k=${key}`, '{"batch":['), 400)
    assert.equal(await status(`/i?k=${key}`, crypto.randomBytes(2_000)), 400)
    assert.equal(await status(`/i?k=${key}`, Buffer.concat([Buffer.from([0x1f, 0x8b, 8, 0]), crypto.randomBytes(500)])), 400)
    assert.equal(await status('/nowhere', '{}'), 404)
    assert.deepEqual(await counts('strict'), before)
  })

  test('a site in views mode stores nobody, whatever a client sends', async () => {
    const quiet = await server.site('quiet', { id_mode: 'views' })
    const view = (id, n) => one('$pageview', { id, device: id, session: crypto.randomUUID(), url: `https://quiet.example.com/${n}` })
    const r = await sendRaw(server, quiet, [view('a', 1), view('a', 2), view('b', 1), one('$identify', { id: 'ada', anon: 'a' })])
    assert.equal(r.status, 200)
    assert.match(await r.text(), /views_only/)
    assert.equal(await total('quiet', { events: ['$pageview'], measure: 'events' }), 3)
    await assert.rejects(server.op('query', { kind: 'trend', sites: ['quiet'], events: ['$pageview'] }), e => /view/.test(e.body))
    for (const row of (await server.op('events', { site: 'quiet' })).rows) assert.equal(row[2], null)
  })
})
