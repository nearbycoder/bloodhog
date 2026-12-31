// Error groups and traces are exposed as scoped operations, not raw per-person events.
import test from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, PASSWORD, Server, wait } from './lib/server.mjs'
import { exception, sendErrors } from './lib/issues.mjs'
import { openAdapters } from './lib/adapters.mjs'

const key = 'physics|*'
const selected = { site: 'rally', fingerprint: key }
const all = { sites: ['rally'], status: 'all' }
const row = a => Object.fromEntries(a.cols.map((name, i) => [name, a.rows[0]?.[i]]))
async function setup(t) {
  const s = await Server.start()
  t.after(() => s.remove())
  await s.login()
  const make = async site => {
    const result = await s.op('sites_write', { action: 'create', site, id_mode: 'persistent', tags: ['games'] })
    return Object.fromEntries(result.rows.map(([key, value]) => [key, value]))
  }
  const a = await make('rally')
  const b = await make('other')
  const prod = a['prod public key'], staging = a['staging public key']
  const now = Date.now() - 3_000
  await sendErrors(s, prod, exception(key, { ts: now, user: 'alice' }), exception(key, { ts: now - 100, user: 'bob' }), exception('physics', { ts: now - 200, replay: false, kind: 'SyntaxError', message: 'Expected expression', release: '1.2' }))
  await sendErrors(s, b['prod public key'], exception(key, { ts: now - 500, message: 'Other crash' }))
  await sendErrors(s, staging, exception(key, { ts: now - 300, message: 'Only in staging' }))
  return { s, prod, staging }
}

test('inbox, triage and sanitized trace agree across REST, CLI and every MCP transport', async t => {
  const { s } = await setup(t)
  const adapters = await openAdapters(s)
  try {
    const issues = { sites: ['tag:games'], sort: 'events', status: 'all' }
    const summary = await s.op('issues', issues)
    assert.equal(summary.total, 3)
    assert.deepEqual(summary.rows[0].slice(0, 7), ['rally', key, 'open', 'normal', 2, 2, 'TypeError'])
    assert.equal(row(await s.op('issues', { ...all, env: 'staging' })).message, 'Only in staging')
    assert.equal(row(await s.op('issues', { ...all, where: ['release=1.2'] })).fingerprint, 'physics')
    const truncated = await s.op('trace', { ...selected, full: true })
    const trace = row(truncated)
    assert.match(trace.stack, /^at collide .*physics\.js:92:11[\s\S]+Caused by RangeError/)
    assert.match(trace.stack, /at findPlayer .*state.js:45:1/)
    assert.deepEqual(JSON.parse(trace.replay)[2], [600, 'click', 60, 30])
    assert.doesNotMatch(JSON.stringify(truncated), /alice|bob|redact-me|Other crash|Only in staging|Expected expression/)
    for (const [operation, args] of [['issues', issues], ['trace', { ...selected, full: true }]]) {
      const ref = await adapters.text['rest text'](operation, args)
      assert.ok(ref.ok, ref.said)
      for (const [name, ask] of Object.entries(adapters.text)) assert.deepEqual(await ask(operation, args), ref, name)
      assert.deepEqual(await adapters.json['cli --json'](operation, args), await adapters.json.rest(operation, args))
    }
    const edit = { ...selected, version: 0, priority: 'critical', assignee: 'Release team', note: 'Inspect player lookup', status: 'resolved' }
    const saved = await adapters.text['mcp stdio v2']('issues_write', edit)
    assert.ok(saved.ok, saved.said)
    assert.equal(row(await s.op('issues', { ...all, search: 'release team' })).status, 'resolved')
    assert.equal((await adapters.text['mcp http v1']('issues_write', edit)).ok, false)
    const opened = await adapters.json['cli --json']('issues_write', { ...selected, version: 1, status: 'open' })
    assert.equal(row(opened).version, 2)
    assert.equal(row(opened).priority, 'critical')
    assert.equal(row(opened).assignee, 'Release team')
    assert.equal(row(await s.op('issues', { ...all, env: 'staging' })).version, 0)
    assert.equal(row(await s.op('issues', { sites: ['other'] })).version, 0)
  } finally { await adapters.close() }
})

test('restart, concurrent edits, a delayed batch, a regression, ignored issues and literal fingerprints', async t => {
  const { s, prod } = await setup(t)
  const results = await Promise.allSettled(['one', 'two'].map(assignee => s.op('issues_write', { ...selected, version: 0, assignee, status: 'resolved' })))
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1)
  assert.equal(results.find(x => x.status === 'rejected').reason.status, 409)
  assert.equal((await s.stop()).code, 0)
  await s.boot()
  await sendErrors(s, prod, exception(key, { ts: Date.now() - 3_600_000 }))
  const get = async () => row(await s.op('issues', { ...all, fingerprint: key }))
  const saved = await get()
  assert.equal(saved.status, 'resolved')
  assert.equal(saved.version, 1)
  assert.equal(saved.events, 3)
  assert.equal((await s.op('trace', selected)).rows.length, 3)
  await sendErrors(s, prod, exception(key, { ts: Date.now(), message: 'Velocity returned' }))
  await wait(20)
  assert.equal((await get()).status, 'regressed')
  assert.equal(row(await s.op('issues', { ...all, status: 'regressed' })).events, 4)
  await s.op('issues_write', { ...selected, status: 'ignored', version: 1 })
  await sendErrors(s, prod, exception(key, { ts: Date.now() }))
  await wait(20)
  assert.equal((await get()).status, 'ignored')
  assert.equal((await s.op('issues', { sites: ['rally'] })).total, 1)
  assert.equal((await s.op('issues', { ...all, fingerprint: '*' })).total, 0)
  await assert.rejects(s.op('issues_write', { ...selected, fingerprint: '*', status: 'resolved' }), e => e.status === 404)
  await assert.rejects(s.op('issues_write', { ...selected, note: 'x'.repeat(1001) }), e => e.status === 400)
})

test('site scopes, read permissions and CSRF apply to replay, triage and the signed-in inbox', async t => {
  const { s } = await setup(t)
  const login = await s.post('/api/v1/login', { email: OWNER, password: PASSWORD })
  const cookie = login.headers.get('set-cookie').split(';')[0]
  async function mint(name, scopes) {
    const r = await s.post('/api/v1/tokens', { name, scopes, sites: ['rally'] }, { cookie, origin: s.url })
    assert.equal(r.status, 200, await r.clone().text())
    return (await r.json()).rows[0][0]
  }
  const reader = await mint('observe', ['query:read'])
  const editor = await mint('triage', ['issues:write'])
  const forbidden = e => e.status === 403 || e.status === 404
  assert.equal((await s.op('issues', {}, reader)).total, 2)
  assert.equal((await s.op('trace', selected, reader)).rows.length, 2)
  await assert.rejects(s.op('trace', { ...selected, site: 'other' }, reader), forbidden)
  await assert.rejects(s.op('events', { site: 'rally' }, reader), forbidden)
  await assert.rejects(s.op('issues_write', { ...selected, status: 'resolved' }, reader), forbidden)
  await assert.rejects(s.op('issues_write', { ...selected, status: 'resolved', site: 'other' }, editor), forbidden)
  await assert.rejects(s.op('issues', {}, editor), forbidden)
  const page = s.url + '/errors?site=rally&issue=' + encodeURIComponent(key)
  assert.match((await fetch(page, { redirect: 'manual' })).headers.get('location'), /^\/login/)
  const rejected = await fetch(page, { method: 'POST', headers: { cookie, origin: 'https://foreign.example', 'content-type': 'application/x-www-form-urlencoded' }, body: 'do=resolved&version=0', redirect: 'manual' })
  assert.equal(rejected.status, 403)
  const privateEdit = { status: 'ignored', note: 'needs private release key', assignee: 'operator@example.com' }
  await s.op('issues_write', { ...selected, version: 0, ...privateEdit })
  const ack = await s.op('issues_write', { ...selected, version: 1, priority: 'critical' }, editor)
  assert.deepEqual(row(ack), { fingerprint: key, version: 2 })
  assert.doesNotMatch(JSON.stringify(ack), /private release|operator@|ignored|critical/)
  const adapters = await openAdapters(s, editor)
  try {
    const ack = await adapters.text['mcp stdio v2']('issues_write', { ...selected, version: 2, priority: 'high' })
    assert.ok(ack.ok, ack.said)
    assert.doesNotMatch(ack.said, /private release|operator@|ignored|high/)
    assert.deepEqual(row(await adapters.json['cli --json']('issues_write', { ...selected, version: 3, priority: 'normal' })), { fingerprint: key, version: 4 })
  } finally { await adapters.close() }
  const observed = row(await s.op('issues', { ...all, fingerprint: key }, reader))
  for (const [field, value] of Object.entries(privateEdit)) assert.equal(observed[field], value)
})

test('an inbox page and occurrence cursor are distinct and bound to their filters', async t => {
  const { s } = await setup(t)
  const inbox = await s.op('issues', { ...all, limit: 1 })
  const traces = await s.op('trace', { ...selected, limit: 1 })
  assert.ok(inbox.next && traces.next)
  const second = await s.op('issues', { ...all, cursor: inbox.next })
  assert.equal(second.rows.length, 1)
  assert.equal(row(second).fingerprint, 'physics')
  assert.equal((await s.op('trace', { ...selected, cursor: traces.next })).rows.length, 1)
  for (const [op, args] of [['trace', { ...selected, cursor: inbox.next }], ['issues', { ...all, cursor: traces.next }], ['trace', { ...selected, cursor: traces.next, fingerprint: 'physics' }], ['issues', { ...all, cursor: inbox.next, status: 'active' }]]) {
    await assert.rejects(s.op(op, args), e => /cursor/i.test(e.message))
  }
})
