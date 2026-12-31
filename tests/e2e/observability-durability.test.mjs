// Exercise both an old database and the single-file backup/restore path. All sites and secrets
// belong to temporary instances. Supply BLOODHOG_PREVIOUS_BIN for the cross-release check.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { BIN, OWNER, PASSWORD, Server, run, tempFolder } from './lib/server.mjs'
import { exception, sendErrors } from './lib/issues.mjs'

const site = 'rally', fingerprint = 'collision'
const selected = { site, fingerprint }
const fmt = answer => Object.fromEntries(answer.cols.map((k, i) => [k, answer.rows[0]?.[i]]))
const settings = { action: 'set', sites: [site], flag: 'physics', enabled: true, variants: ['fast=100'], where: ['person.plan=pro'], payload: '{"rate":2}' }

async function add(s) {
  await s.op('issues_write', { ...selected, version: 0, priority: 'high', assignee: 'team', status: 'ignored' })
  await s.op('flags_write', { ...settings, enabled: false, payload: '{"rate":1}' })
  await s.op('flags_write', { ...settings, version: 1 })
  await s.op('sourcemaps_write', {
    action: 'upload', site, release: '1.4.0', file: '/assets/physics.js',
    map: JSON.stringify({ version: 3, sources: ['src/physics.ts'], mappings: ';'.repeat(91) + 'UAGIA', names: ['impact'] }),
  })
}
async function check(s, key) {
  const issue = fmt(await s.op('issues', { sites: [site], fingerprint, status: 'all' }))
  assert.equal(issue.status, 'ignored')
  assert.equal(issue.priority, 'high')
  assert.equal(issue.assignee, 'team')
  assert.equal(issue.version, 1)
  const trace = fmt(await s.op('trace', selected))
  assert.match(trace.stack, /impact src\/physics\.ts:4:5/)
  const res = await s.post('/flags/?v=2', { token: key, distinct_id: 'visitor', person_properties: { plan: 'pro' } })
  const flags = await res.json()
  assert.equal(flags.featureFlags.physics, 'fast')
  assert.deepEqual(JSON.parse(flags.featureFlagPayloads.physics), { rate: 2 })
  const history = await s.op('flags', { sites: [site], flag: 'physics', history: true })
  assert.deepEqual(history.rows.map(row => ['version', 'state', 'payload'].map(name => row[history.cols.indexOf(name)])), [
    [2, 'current', settings.payload], [1, 'saved', '{"rate":1}'],
  ])
  return issue.events
}

test('a backup contains maps, flags, triage and traces, and deleting a restored site deletes its metadata', async t => {
  const s = await Server.start()
  t.after(() => s.remove())
  await s.login()
  const key = await s.site(site, { id_mode: 'persistent' })
  await sendErrors(s, key, exception(fingerprint))
  await add(s)
  const made = await s.cli(['--json', 'backup'])
  assert.equal(made.code, 0, made.err)
  const file = JSON.parse(made.out).rows[0][0]
  assert.equal((await run(['backup', '--check', file])).code, 0)
  const folder = tempFolder()
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  fs.mkdirSync(path.join(folder, 'data'))
  const data = path.join(folder, 'data', 'bloodhog.db')
  fs.copyFileSync(file, data)
  const inspect = () => {
    const db = new DatabaseSync(data, { readOnly: true })
    try {
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok')
      return ['issue', 'source', 'flag'].map(prefix => db.prepare('SELECT count(*) n FROM meta WHERE k GLOB ?').get(prefix + ':*').n)
    } finally { db.close() }
  }
  const [issues, maps, flags] = inspect()
  assert.equal(issues, 1)
  assert.equal(maps, 2)
  assert.ok(flags >= 2, 'the copy must include active payloads and saved versions')
  const copy = await Server.start({ folder })
  copy.token = s.token
  try {
    assert.equal(await check(copy, key), 1)
    assert.equal(JSON.parse(fmt(await copy.op('trace', selected)).replay)[0][1], 'navigate')
    const args = { action: 'delete', site }
    const preview = await copy.op('sites_write', args)
    const confirm = /confirm=(\S+)/.exec(preview.notes.join(' '))[1]
    await copy.op('sites_write', { ...args, confirm })
    await copy.site(site, { id_mode: 'persistent' })
    for (const [op, args] of [['flags', { sites: [site] }], ['flags', { sites: [site], flag: 'physics', history: true }], ['sourcemaps', { site }], ['issues', { sites: [site], status: 'all' }]]) {
      assert.deepEqual((await copy.op(op, args)).rows, [])
    }
  } finally { await copy.stop() }
  assert.deepEqual(inspect(), [0, 0, 0])
  assert.equal(await check(s, key), 1)
})

if (process.env.BLOODHOG_PREVIOUS_BIN) test('read previous errors and preserve new settings through a binary rollback and upgrade', async t => {
  process.env.BLOODHOG_BIN = process.env.BLOODHOG_PREVIOUS_BIN
  const { Server: Previous } = await import('./lib/server.mjs?previous')
  process.env.BLOODHOG_BIN = BIN
  const older = await Previous.start()
  t.after(() => older.remove())
  await older.login()
  const key = await older.site(site, { id_mode: 'persistent' })
  await sendErrors(older, key, exception(fingerprint, { replay: false }))
  assert.equal((await older.stop()).code, 0)
  const s = new Server(older.folder, {})
  s.port = older.port
  s.config = older.config
  await s.boot()
  t.after(() => s.remove())
  s.token = older.token
  assert.equal(fmt(await s.op('issues', { sites: [site] })).events, 1)
  assert.match(fmt(await s.op('trace', selected)).stack, /physics.js:92:11/)
  const login = await s.cli(['login', s.url, '--email', OWNER], { input: PASSWORD + '\n' })
  assert.equal(login.code, 0, login.err)
  s.token = JSON.parse(fs.readFileSync(path.join(s.config, 'config.json'), 'utf8')).token
  await add(s)
  assert.equal(await check(s, key), 1)
  await sendErrors(s, key, exception(fingerprint, { ts: Date.now() - 5000 }))
  assert.equal((await s.stop()).code, 0)
  await older.boot()
  try {
    await sendErrors(older, key, exception(fingerprint, { ts: Date.now() - 3000, replay: false }))
  } finally { assert.equal((await older.stop()).code, 0) }
  await s.boot()
  assert.equal(await check(s, key), 3)
})
