// Public decisions, private management and the actual client calls that count as exposures.
import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { request } from 'node:http'
import { PostHog } from 'posthog-node'
import { PostHog as PostHog4 } from 'posthog-node-4'
import { Server } from './lib/server.mjs'
import { openAdapters } from './lib/adapters.mjs'
import { recorded, replay } from './lib/recorded.mjs'

const flag = 'boss-music'
const which = { sites: ['shop'], flag }
const context = { distinct_id: 'player-1', person_properties: { plan: 'pro', level: 7 } }
const experiment = { action: 'set', ...which, version: 0, enabled: true, variants: ['quiet=40', 'loud=60'], where: ['person.plan=pro', 'props.level>=7'], payload: '{"gain":0.8}' }
const row = answer => Object.fromEntries(answer.cols.map((c, i) => [c, answer.rows[0][i]]))
const confirm = answer => /confirm=(\S+)/.exec(answer.notes[0])[1]

async function world(t, settings = {}) {
  const s = await Server.start()
  t.after(() => s.remove())
  await s.login()
  return { s, key: await s.site('shop', { id_mode: 'persistent', ...settings }) }
}

async function check(s, key, body = {}, headers = {}, path = '/flags/?v=2') {
  const r = await s.post(path, { token: key, ...body }, headers)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('access-control-allow-origin'), '*')
  assert.equal(r.headers.get('cache-control'), 'no-store')
  const result = await r.json()
  assert.equal(result.errorsWhileComputingFlags, false)
  assert.match(result.requestId, /^[a-f0-9-]{36}$/)
  assert.match(result.bloodhogRevision, /^[a-f0-9]{32}$/)
  return result
}

async function revision(s, key, headers = {}) {
  const r = await fetch(s.url + '/flags/revision/?token=' + key, { headers })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('access-control-allow-origin'), '*')
  assert.equal(r.headers.get('cache-control'), 'no-store')
  const result = await r.json()
  assert.deepEqual(Object.keys(result), ['revision'])
  assert.match(result.revision, /^[a-f0-9]{32}$/)
  return result.revision
}

test('PostHog Node 6 and 4 consume variants and JSON payloads, reporting exposures only when read', async t => {
  const { s, key } = await world(t)
  await s.op('flags_write', experiment)
  const options = { host: s.url, flushAt: 1, flushInterval: 0, fetchRetryCount: 0 }
  const paid = { personProperties: context.person_properties }
  const current = new PostHog(key, options)
  const legacy = new PostHog4(key, options)
  try {
    const snapshot = await current.evaluateFlags(context.distinct_id, paid)
    assert.deepEqual(await legacy.getAllFlagsAndPayloads(context.distinct_id, paid), {
      featureFlags: { [flag]: 'loud' }, featureFlagPayloads: { [flag]: { gain: 0.8 } },
    })
    assert.equal(row(await s.op('flags', which)).exposures_7d, 0)
    assert.equal(snapshot.getFlag(flag), 'loud')
    assert.deepEqual(snapshot.getFlagPayload(flag), { gain: 0.8 })
    assert.equal(await legacy.getFeatureFlag(flag, 'player-2', { personProperties: { plan: 'free' } }), false)
  } finally {
    await Promise.all([current.shutdown(), legacy.shutdown()])
  }
  const summary = row(await s.op('flags', which))
  assert.equal(summary.exposures_7d, 2)
  assert.equal(summary.outcomes, 'false=1, loud=1')
})

test('a real posthog-js request matches a browser and group, without returning its targeting rules', async t => {
  const { s, key } = await world(t, { domains: ['shop.example.com'] })
  await s.op('flags_write', { action: 'set', ...which, enabled: true, actor: 'group:company', where: ['host=shop.example.com', 'group.company=acct_77'] })
  const requests = recorded('posthog-js-1.467.17', key).filter(r => r.path.startsWith('/flags'))
  const answers = []
  for (const request of requests) {
    const r = await replay(s, request)
    assert.equal(r.status, 200)
    assert.doesNotMatch(r.said, /shop\.example\.com|acct_77|user_812|initial_current_url/)
    const body = JSON.parse(r.said)
    assert.equal(body.featureFlags[flag], body.flags[flag].value)
    answers.push(body.flags[flag].enabled)
  }
  assert.deepEqual(answers, [false, true, true, false])
  assert.equal(row(await s.op('flags', which)).exposures_7d, 0)
})

test('SDK formats, key filtering, config, invalid requests, private data and consent defaults', async t => {
  const { s, key } = await world(t)
  const config = s.url + '/array/' + key + '/config'
  assert.equal((await (await fetch(config)).json()).hasFeatureFlags, false)
  await s.op('flags_write', experiment)
  await s.op('flags_write', { action: 'set', sites: ['shop'], flag: 'switch', enabled: true })
  assert.equal((await (await fetch(config)).json()).hasFeatureFlags, true)
  assert.match(await (await fetch(config + '.js')).text(), /"hasFeatureFlags":true/)
  const subset = await check(s, key, { ...context, flag_keys_to_evaluate: [flag, 'missing', flag] }, {}, '/flags/?v=4&config=true')
  assert.equal(subset.hasFeatureFlags, true)
  assert.deepEqual(subset.featureFlags, { [flag]: 'loud' })
  assert.deepEqual(subset.featureFlagPayloads, { [flag]: experiment.payload })
  const detail = subset.flags[flag]
  assert.equal(detail.variant, 'loud')
  assert.equal(detail.value, 'loud')
  assert.equal(detail.metadata.version, 1)
  assert.equal(detail.metadata.payload, experiment.payload)
  assert.equal(detail.reason.code, 'condition_match')
  const legacy = await check(s, key, context, {}, '/decide/?v=3')
  assert.equal(legacy.hasFeatureFlags, true)
  assert.deepEqual(legacy.featureFlags, { [flag]: 'loud', switch: true })
  assert.deepEqual((await check(s, key, { ...context, flag_keys: [] })).flags, {})
  const disabled = await check(s, key, { disable_flags: true }, {}, '/flags?config=true')
  assert.deepEqual(disabled.flags, {})
  assert.equal(disabled.hasFeatureFlags, true)

  // A client guessing a known person's id cannot probe properties captured by analytics.
  const identify = { api_key: key, event: '$identify', properties: { distinct_id: context.distinct_id, $set: context.person_properties } }
  assert.equal((await s.post('/capture/', identify)).status, 200)
  const saved = await s.op('query', { kind: 'trend', sites: ['shop'], events: ['$identify'], where: ['person.plan=pro', 'person.level=7'], measure: 'events', interval: 'total' })
  assert.equal(saved.rows[0][1], 1)
  for (const [body, headers] of [
    [{ distinct_id: context.distinct_id }, {}], [{ person_properties: context.person_properties }, {}],
    [context, { 'Sec-GPC': '1' }], [context, { DNT: '1' }], [{ ...context, consent: 'denied' }, {}],
    [{ ...context, consent: false }, {}],
  ]) {
    const result = await check(s, key, body, headers)
    assert.deepEqual(result.featureFlags, { [flag]: false, switch: true })
    assert.deepEqual(result.featureFlagPayloads, {})
    assert.doesNotMatch(JSON.stringify(result), /gain|quiet|loud|player-1|person\.plan|props\.level/)
  }
  const other = await s.site('other')
  assert.deepEqual((await check(s, other, context)).flags, {})
  assert.equal((await s.post('/flags/', { api_key: key }, { authorization: 'Bearer ' + other })).status, 401)
  assert.equal((await s.post('/flags/', { token: 'bogus' })).status, 401)
  assert.equal((await s.post('/flags/', { token: key, flag_keys: 'music' })).status, 400)
  assert.equal((await s.post('/flags/', { token: key, person_properties: { x: 'a'.repeat(8193) } })).status, 400)
  const huge = JSON.stringify({ token: key, unknown: 'a'.repeat(65_536) })
  assert.equal((await s.post('/flags/', huge)).status, 413)
  assert.equal((await s.post('/flags/', gzipSync(huge))).status, 413)
  const chunked = await new Promise((done, failed) => {
    const req = request(s.url + '/decide/', { method: 'POST', headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' } }, res => {
      res.resume()
      res.on('end', () => done(res.statusCode))
    })
    req.on('error', failed)
    req.write(huge.slice(0, 32_000))
    req.end(huge.slice(32_000))
  })
  assert.equal(chunked, 413)
  await s.op('sites_write', { action: 'update', site: 'shop', id_mode: 'views' })
  assert.deepEqual((await check(s, key, context)).featureFlags, { [flag]: false, switch: true })
})

test('revisions match the returned definitions, follow local dev and persist across restarts', async t => {
  const { s, key } = await world(t, { domains: ['shop.example.com/games', '*.shop.example.com'] })
  const local = { origin: 'http://localhost:8765' }
  const keys = Object.fromEntries((await s.op('sites', { site: 'shop' })).rows)
  const dev = keys['dev public key']
  const staging = keys['staging public key']
  const initial = await revision(s, key)
  const localBefore = await revision(s, key, local)
  assert.equal(initial, (await check(s, key)).bloodhogRevision)
  assert.equal(localBefore, await revision(s, key, { origin: 'http://[::1]:8888' }))
  assert.equal(localBefore, await revision(s, dev))
  assert.notEqual(initial, localBefore)
  await s.op('flags_write', { action: 'set', sites: ['shop'], env: 'dev', flag: 'local', enabled: true })
  await s.op('flags_write', { action: 'set', sites: ['shop'], env: 'staging', flag: 'stage', enabled: true })
  assert.equal(initial, await revision(s, key))
  assert.notEqual(localBefore, await revision(s, key, local))
  assert.deepEqual((await check(s, key, {}, local)).featureFlags, { local: true })
  assert.deepEqual((await check(s, key, {}, { referer: 'http://game.local/play' })).featureFlags, { local: true })
  assert.deepEqual((await check(s, staging)).featureFlags, { stage: true })
  assert.deepEqual((await check(s, key)).featureFlags, {})
  await s.op('flags_write', experiment)
  const live = await revision(s, key)
  assert.notEqual(live, initial)
  assert.equal(live, (await check(s, key, context, { origin: 'https://shop.example.com' })).bloodhogRevision)
  assert.equal(live, await revision(s, key, { origin: 'https://sub.shop.example.com' }))
  const foreign = { origin: 'https://notshop.example.com' }
  assert.equal((await s.post('/flags/', { token: key }, foreign)).status, 401)
  assert.equal((await fetch(s.url + '/flags/revision?token=' + key, { headers: foreign })).status, 401)
  assert.equal((await fetch(s.url + '/flags/revision?token=' + key)).status, 200)
  assert.equal((await fetch(s.url + '/flags/revision?token=unknown')).status, 401)
  const options = await fetch(s.url + '/flags/revision', { method: 'OPTIONS', headers: { origin: 'https://shop.example.com', 'access-control-request-method': 'GET' } })
  assert.equal(options.status, 204)
  assert.equal(options.headers.get('access-control-allow-origin'), '*')
  await s.stop()
  await s.boot()
  assert.equal(live, await revision(s, key))
  assert.equal((await check(s, key, context)).featureFlagPayloads[flag], experiment.payload)
  const deletion = { action: 'delete', ...which }
  await s.op('flags_write', { ...deletion, confirm: confirm(await s.op('flags_write', deletion)) })
  assert.notEqual(live, await revision(s, key))
  await s.op('flags_write', { ...which, version: 0, action: 'set', enabled: true })
  const recreated = await check(s, key)
  assert.notEqual(recreated.bloodhogRevision, live)
  assert.equal(recreated.flags[flag].metadata.version, 2)
  assert.deepEqual(recreated.featureFlagPayloads, {})
  await s.op('sites_write', { action: 'archive', site: 'shop' })
  assert.equal((await fetch(s.url + '/flags/revision?token=' + key)).status, 401)
  assert.equal((await s.post('/flags/', { token: key })).status, 401)
})

test('a 100% rollout starts off in REST, CLI and MCP and changing a rollout never flips the switch', async t => {
  const { s, key } = await world(t)
  const adapters = await openAdapters(s)
  const expected = {}
  try {
    for (const [name, ask] of Object.entries(adapters.text)) {
      const draft = 'draft-' + Object.keys(expected).length
      const created = await ask('flags_write', { action: 'set', sites: ['shop'], flag: draft, rollout: 100 })
      assert.equal(created.ok, true, name + ': ' + created.said)
      expected[draft] = false
      const read = row(await s.op('flags', { sites: ['shop'], flag: draft, test: '{}', test_enabled: true }))
      assert.equal(read.enabled, 'false', name)
      assert.equal(read.rollout_pct, 100, name)
      assert.equal(read.test, 'true', name)
    }
  } finally { await adapters.close() }
  for (const path of ['/flags/?v=2', '/decide/?v=3']) {
    const decisions = await check(s, key, context, {}, path)
    assert.deepEqual(decisions.featureFlags, expected)
    assert.deepEqual(decisions.featureFlagPayloads, {})
  }
  const draft = { sites: ['shop'], flag: 'draft-0' }
  const set = edit => s.op('flags_write', { action: 'set', ...draft, ...edit })
  await set({ enabled: true, rollout: 0 })
  assert.equal((await check(s, key, context)).featureFlags[draft.flag], false)
  await set({ rollout: 100 })
  assert.equal((await check(s, key, context)).featureFlags[draft.flag], true)
  await set({ enabled: false, rollout: 5 })
  await set({ rollout: 100 })
  assert.equal((await check(s, key, context)).featureFlags[draft.flag], false)
})

test('CLI, REST and MCP use the same guarded changes and dry runs, including concurrent writes', async t => {
  const { s, key } = await world(t)
  const cli = (...args) => s.cli(['flags-write', 'set', flag, '--sites', 'shop', ...args])
  const first = await cli('--disabled', '--rollout', '100', '--version', '0', '--variants', 'quiet=40,loud=60', '--where', 'person.plan=pro', '--where', 'props.level>=7', '--payload', experiment.payload)
  assert.equal(first.code, 0, first.err)
  assert.equal((await cli('--rollout', '95')).code, 0)
  assert.equal(row(await s.op('flags', which)).enabled, 'false')
  assert.equal((await check(s, key, context)).flags[flag].value, false)
  const dry = { ...which, test: JSON.stringify(context), test_enabled: true }
  const result = row(await s.op('flags', dry))
  assert.equal(result.test, 'loud')
  assert.equal(result.exposures_7d, 0)
  const adapters = await openAdapters(s)
  try {
    const reference = await adapters.text['rest text']('flags', dry)
    for (const [name, ask] of Object.entries(adapters.text)) assert.deepEqual(await ask('flags', dry), reference, name)
    const change = { ...which, action: 'set', version: 2, enabled: true, review: true }
    const preview = await adapters.text['mcp http v1']('flags_write', change)
    assert.equal(preview.ok, true, preview.said)
    const token = /confirm=(\S+)/.exec(preview.said)[1]
    const done = await adapters.text['mcp stdio v2']('flags_write', { ...change, confirm: token })
    assert.equal(done.ok, true, done.said)
  } finally {
    await adapters.close()
  }
  assert.equal((await check(s, key, context)).flags[flag].value, 'loud')
  const writes = await Promise.allSettled([10, 20, 30, 40].map(rollout => s.op('flags_write', { action: 'set', ...which, version: 3, rollout })))
  assert.equal(writes.filter(x => x.status === 'fulfilled').length, 1)
  for (const r of writes.filter(x => x.status === 'rejected')) assert.equal(r.reason.status, 409)
  assert.equal(row(await s.op('flags', which)).version, 4)
  assert.equal((await cli('--no-enabled')).code, 0)
  assert.equal((await cli('--enabled', '--rollout', '100', '--clear', 'variants,where,payload')).code, 0)
  const cleared = await check(s, key)
  assert.equal(cleared.flags[flag].value, true)
  assert.deepEqual(cleared.featureFlagPayloads, {})
})

test('every concurrent response carries the revision for precisely its decision, even after a key rotation', async t => {
  const { s, key } = await world(t)
  const revisions = new Map()
  const writes = async () => {
    for (let version = 1; version <= 15; version++) {
      await s.op('flags_write', { action: 'set', ...which, enabled: version % 2 === 1, version: version - 1 })
      revisions.set(await revision(s, key), version)
    }
  }
  const results = []
  const read = async () => {
    for (let i = 0; i < 20; i++) results.push(await check(s, key))
  }
  revisions.set(await revision(s, key), 0)
  await Promise.all([writes(), read(), read()])
  assert.equal(revisions.size, 16)
  for (const response of results) {
    const version = revisions.get(response.bloodhogRevision)
    assert.equal(response.flags[flag]?.metadata?.version ?? 0, version)
    assert.equal(response.featureFlags[flag] ?? false, version % 2 === 1)
  }
  const change = async args => {
    const preview = await s.op('sites_write', args)
    return s.op('sites_write', { ...args, confirm: /confirm=(\S+)/.exec(preview.notes.join(' '))[1] })
  }
  const fresh = (await change({ action: 'rotate_key', site: 'shop' })).rows[0][0]
  assert.equal(await revision(s, fresh), await revision(s, key))
  await change({ action: 'block_key', site: 'shop', old_key: key })
  assert.equal((await fetch(s.url + '/flags/revision?token=' + key)).status, 401)
  assert.equal((await s.post('/flags/', { token: key })).status, 401)
  assert.equal((await fetch(s.url + '/array/' + key + '/config')).status, 401)
  assert.equal((await check(s, fresh)).flags[flag].metadata.version, 15)
})

test('history, restore review and confirmed publication agree across REST, CLI, MCP and the public SDK', async t => {
  const { s, key } = await world(t)
  await s.op('flags_write', experiment)
  const enabled = await check(s, key, context)
  assert.equal(enabled.flags[flag].value, 'loud')
  await s.op('flags_write', {
    action: 'set', ...which, version: 1, enabled: false, rollout: 17, actor: 'group:clan', clear: ['where', 'variants', 'payload'],
  })
  const disabled = await check(s, key, context)
  assert.equal(disabled.flags[flag].value, false)
  assert.equal(disabled.flags[flag].metadata.version, 2)
  assert.doesNotMatch(JSON.stringify(disabled), /gain|quiet|loud|person\.plan|group:clan|history/)
  await s.stop()
  await s.boot()
  const args = { ...which, history: true, test: JSON.stringify(context) }
  const history = await s.op('flags', args)
  assert.equal(history.total, 2)
  const rows = history.rows.map(cells => row({ cols: history.cols, rows: [cells] }))
  assert.deepEqual(rows.map(x => [x.state, x.version, x.test]), [['current', 2, 'false'], ['saved', 1, 'loud']])
  assert.equal(rows[0].actor, 'group:clan')
  assert.equal(rows[1].payload, experiment.payload)
  assert.match(rows[1].updated_utc, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
  assert.ok(!history.cols.includes('exposures_7d'))
  assert.doesNotMatch(JSON.stringify(history), /owner@example\.com/)
  const adapters = await openAdapters(s)
  try {
    assert.deepEqual(await adapters.json['cli --json']('flags', args), history)
    const reference = await adapters.text['rest text']('flags', args)
    assert.deepEqual(await adapters.text['mcp http v1']('flags', args), reference)
    const restore = { ...which, action: 'restore', from_version: 1, version: 2 }
    const preview = await adapters.text.cli('flags_write', restore)
    assert.equal(preview.ok, true, preview.said)
    assert.match(preview.said, /preview: restore/)
    assert.match(preview.said, /\|2\|current\|/)
    assert.match(preview.said, /\|1\|restore\|/)
    assert.equal(await revision(s, key), disabled.bloodhogRevision)
    const token = /confirm=(\S+)/.exec(preview.said)[1]
    const done = await adapters.text['mcp stdio v2']('flags_write', { ...restore, confirm: token })
    assert.equal(done.ok, true, done.said)
    await assert.rejects(s.op('flags_write', { ...restore, confirm: token }), { status: 409 })
  } finally {
    await adapters.close()
  }
  const restored = await check(s, key, context)
  assert.equal(restored.flags[flag].metadata.version, 3)
  assert.deepEqual(restored.featureFlags, enabled.featureFlags)
  assert.deepEqual(restored.featureFlagPayloads, enabled.featureFlagPayloads)
  assert.equal(restored.bloodhogRevision, await revision(s, key))
  assert.notEqual(restored.bloodhogRevision, enabled.bloodhogRevision)
  assert.notEqual(restored.bloodhogRevision, disabled.bloodhogRevision)
  assert.equal((await check(s, key, { distinct_id: 'player-1' })).featureFlags[flag], false)
  // A second restore also recovers the off switch and empty configuration.
  const undo = { ...which, action: 'restore', from_version: 2 }
  await s.op('flags_write', { ...undo, confirm: confirm(await s.op('flags_write', undo)) })
  const live = row(await s.op('flags', which))
  assert.equal(live.version, 4)
  assert.equal(live.enabled, 'false')
  assert.equal(live.rollout_pct, 17)
  assert.equal(live.actor, 'group:clan')
  assert.equal(live.exposures_7d, 0)
  for (const name of ['payload', 'variants', 'where']) assert.equal(live[name], undefined)
})

test('a racing edit and rollback cannot both win, and history never resurrects a retired flag', async t => {
  const { s, key } = await world(t)
  await s.op('flags_write', experiment)
  await s.op('flags_write', { action: 'set', ...which, enabled: false })
  const history = { ...which, history: true }
  const restore = { action: 'restore', ...which, version: 2, from_version: 1 }
  const preview = await s.op('flags_write', restore)
  const race = await Promise.allSettled([
    s.op('flags_write', { ...restore, confirm: confirm(preview) }),
    s.op('flags_write', { action: 'set', ...which, version: 2, rollout: 25 }),
  ])
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(race.find(r => r.status === 'rejected').reason.status, 409)
  const past = await s.op('flags', history)
  assert.deepEqual(past.rows.map(r => r[2]), [3, 2, 1])
  assert.equal((await check(s, key, context)).flags[flag].metadata.version, 3)
  const remove = { ...which, action: 'delete' }
  await s.op('flags_write', { ...remove, confirm: confirm(await s.op('flags_write', remove)) })
  assert.deepEqual((await s.op('flags', history)).rows, [])
  const old = { ...which, action: 'restore', from_version: 1 }
  await assert.rejects(s.op('flags_write', old), { status: 404 })
  await s.op('flags_write', { action: 'set', ...which, version: 0, enabled: false })
  await assert.rejects(s.op('flags_write', old), { status: 404 })
  const after = await s.op('flags', history)
  assert.deepEqual(after.rows.map(r => r[2]), [4])
  assert.doesNotMatch(JSON.stringify(after), /gain|person\.plan|quiet|loud/)
})
