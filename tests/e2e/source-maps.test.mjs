// Source mappings belong to a generated asset, release, site and environment together.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Server, OWNER, PASSWORD } from './lib/server.mjs'
import { openAdapters } from './lib/adapters.mjs'
import { exception, sendErrors } from './lib/issues.mjs'

const site = 'rally', file = '/assets/physics.js', release = '1.4.0', fingerprint = 'collision'
const upload = { action: 'upload', site, file, release }
const deletion = { ...upload, action: 'delete' }
const call = { site, fingerprint, full: true }
const source = (name = 'resolveImpact', secret = 'secret-code') => ({
  version: 3, file: 'game.min.js', sources: ['webpack:///src/physics.ts', '/Users/private/home/secrets.ts'],
  sourceRoot: 'https://third-party.invalid/private', sourcesContent: [secret, secret], names: [name, 'neverUsed'],
  // The first segment starts at generated line 92 column 11. Its original position is line 4 column 5.
  mappings: ';'.repeat(91) + 'UAGIA',
})
const mapping = (name, secret) => JSON.stringify(source(name, secret))
const stack = r => r.rows[0][r.cols.indexOf('stack')]
const confirm = result => /confirm=(\S+)/.exec(result.notes.join(' '))[1]

async function setup(t) {
  const s = await Server.start()
  t.after(() => s.remove())
  await s.login()
  const keys = await s.op('sites_write', { action: 'create', site, id_mode: 'persistent' })
  const prod = keys.rows.find(([k]) => k === 'prod public key')[1]
  const staging = keys.rows.find(([k]) => k === 'staging public key')[1]
  const other = await s.site('other', { id_mode: 'persistent' })
  for (const key of [prod, staging, other]) await sendErrors(s, key, exception(fingerprint))
  return { s, prod }
}

test('upload a local build, resolve previously captured stacks in all clients, strip source content and preserve through restart', async t => {
  const { s, prod } = await setup(t)
  const raw = stack(await s.op('trace', call))
  assert.match(raw, /^at collide .*physics.js:92:11/)
  const map = path.join(s.folder, 'game build.js.map')
  // The raw file is larger than the API upload cap. Only a tiny compact map can be sent.
  fs.writeFileSync(map, mapping('resolveImpact', 'secret-code'.repeat(450000)))
  const args = ['sourcemaps-write', 'upload', site, '--file', file, '--release', release, '--map', map]
  const created = await s.cli(['--json', ...args])
  assert.equal(created.code, 0, created.err.slice(0, 500))
  const first = JSON.parse(created.out).rows[0]
  assert.ok(first[2] > 50 && first[2] < 250)
  assert.deepEqual((await s.op('sourcemaps_write', { ...upload, map: mapping() })).rows[0], first)
  await assert.rejects(s.op('sourcemaps_write', { ...upload, map: mapping('other') }), e => e.status === 409)
  const mapped = stack(await s.op('trace', call))
  assert.match(mapped, /^at resolveImpact src\/physics\.ts:4:5 \[generated: collide .+physics\.js:92:11/)
  assert.doesNotMatch(mapped, /secret-code|neverUsed|private|third-party|redact-me/)
  for (const extra of [{ env: 'staging' }, { site: 'other' }]) assert.equal(stack(await s.op('trace', { ...call, ...extra })), raw)
  await sendErrors(s, prod, exception(fingerprint, { release: '1.4.1' }))
  assert.equal(stack(await s.op('trace', { ...call, where: ['release=1.4.1'] })), raw)
  assert.equal((await s.stop()).code, 0)
  for (const file of fs.readdirSync(s.data)) {
    const item = path.join(s.data, file)
    if (fs.statSync(item).isFile() && file.includes('.db')) assert.equal(fs.readFileSync(item).includes('secret-code'), false)
  }
  await s.boot()
  const adapters = await openAdapters(s)
  try {
    for (const [name, ask] of Object.entries(adapters.text)) {
      const t = await ask('trace', { ...call, where: ['release=1.4.0'] })
      assert.ok(t.ok && t.said.includes('src/physics.ts:4:5'), name + ' ' + t.said)
      const list = await ask('sourcemaps', { site })
      assert.match(list.said, /assets\/physics.js/)
      assert.doesNotMatch(list.said, /mappings|secret-code|neverUsed/)
    }
  } finally { await adapters.close() }
})

test('full URLs win, reviewed removals are bound to one artifact, and every fallback remains readable', async t => {
  const { s } = await setup(t)
  const target = 'https://race.example' + file
  const exact = { ...deletion, file: target }
  for (const [name, asset] of [['fromPath', file], ['fromUrl', target]]) await s.op('sourcemaps_write', { ...upload, file: asset, map: mapping(name) })
  assert.match(stack(await s.op('trace', call)), /fromUrl/)
  const list = await s.op('sourcemaps', { site, limit: 1 })
  assert.equal(list.total, 2)
  assert.notDeepEqual((await s.op('sourcemaps', { site, cursor: list.next })).rows, list.rows)
  const token = confirm(await s.op('sourcemaps_write', exact))
  await assert.rejects(s.op('sourcemaps_write', { ...deletion, confirm: token }), e => e.status === 409)
  await s.op('sourcemaps_write', { ...exact, confirm: token })
  assert.match(stack(await s.op('trace', call)), /fromPath/)
  await s.op('sourcemaps_write', { ...upload, file: target, map: mapping('newBuild') })
  await assert.rejects(s.op('sourcemaps_write', { ...exact, confirm: token }), e => e.status === 409)
  assert.match(stack(await s.op('trace', call)), /newBuild/)
  for (const a of [exact, deletion]) {
    const review = await s.op('sourcemaps_write', a)
    await s.op('sourcemaps_write', { ...a, confirm: confirm(review) })
  }
  assert.equal((await s.op('sourcemaps', { site })).total, 0)
  assert.match(stack(await s.op('trace', call)), /^at collide/)
})

test('root-relative scripts keep their own maps before and after restart, even with a competing basename', async t => {
  const { s, prod } = await setup(t)
  const older = '1.3.0'
  await sendErrors(s, prod,
    exception('assets', { file: '/assets/save.js?token=redact-me' }),
    exception('static', { file: '/static/save.js#redact-me' }),
    exception('bare', { file: 'save.js' }),
    exception('local', { file: '/home/private/game/save.js' }),
    exception('old-release', { file: 'save.js', release: older }),
  )
  const trace = async fingerprint => stack(await s.op('trace', { ...call, fingerprint }))
  const add = (file, name, version = release) => s.op('sourcemaps_write', { ...upload, release: version, file, map: mapping(name) })
  await add('save.js', 'fromName')
  await add('save.js', 'olderBuild', older)
  assert.match(await trace('assets'), /^at collide \(\/assets\/save\.js:92:11\)/)
  assert.match(await trace('static'), /^at collide \(\/static\/save\.js:92:11\)/)
  assert.match(await trace('bare'), /^at fromName /)
  assert.match(await trace('local'), /^at collide \(save\.js:92:11\)/)
  await add('/assets/save.js', 'fromAssets')
  await add('/static/save.js', 'fromStatic')
  const verify = async () => {
    assert.match(await trace('assets'), /^at fromAssets .+\[generated: collide \(\/assets\/save\.js:92:11\)\]/)
    assert.match(await trace('static'), /^at fromStatic .+\[generated: collide \(\/static\/save\.js:92:11\)\]/)
    assert.match(await trace('old-release'), /^at olderBuild /)
    assert.match(await trace('bare'), /^at fromName /)
    const generated = await trace('local')
    assert.match(generated, /^at collide \(save\.js:92:11\)/)
    assert.doesNotMatch(generated, /private|redact-me|generated:|fromName|fromStatic|fromAssets/)
  }
  await verify()
  assert.equal((await s.stop()).code, 0)
  await s.boot()
  await verify()
})

test('framework and custom web paths never borrow a bare map or another script directory', async t => {
  const { s, prod } = await setup(t)
  const trace = async fingerprint => stack(await s.op('trace', { ...call, fingerprint }))
  const add = (file, name) => s.op('sourcemaps_write', { ...upload, file, map: mapping(name) })
  const puzzle = '/games/puzzle/game.js'
  const board = '/games/board/game.js'
  const next = '/_next/static/chunks/game.js'
  await add('game.js', 'fromName')
  const local = exception('local', { file: '/home/private/game.js' })
  local.properties.$exception_list[0].stacktrace.frames.at(-1).bh_asset = 'name'
  const shortFirst = exception('short-first', { file: 'game.js?url=/foo/bar' })
  shortFirst.properties.$exception_list[0].stacktrace.frames.at(-1).abs_path = puzzle
  const pathFirst = exception('path-first', { file: 'game.js' })
  const frames = pathFirst.properties.$exception_list[0].stacktrace.frames
  frames[frames.length - 1] = { abs_path: board, ...frames.at(-1) }
  const raw = exception('board')
  delete raw.properties.$exception_list
  raw.properties.$exception_stack_trace = 'at collide (' + board + '?token=redact-me:92:11)'
  await sendErrors(s, prod,
    exception('bare', { file: 'game.js' }),
    exception('next', { file: next }),
    exception('puzzle', { file: puzzle + '#redact-me' }),
    exception('unregistered', { file: '/games/other/game.js' }),
    exception('sensitive', { file: '/games/private/game.js' }),
    local, raw, shortFirst, pathFirst,
  )
  const generated = async id => {
    const text = await trace(id)
    assert.match(text, /^at collide \(game\.js:92:11\)/)
    assert.doesNotMatch(text, /redact-me|generated:|fromName|bh_asset|private|\/games\/|\/home\//)
  }
  for (const id of ['local', 'sensitive', 'puzzle', 'board', 'unregistered', 'short-first', 'path-first']) await generated(id)
  assert.match(await trace('next'), /^at collide \(\/_next\/static\/chunks\/game\.js:92:11\)/)
  await add(next, 'fromNext')
  await add(puzzle, 'fromPuzzle')
  await generated('board')
  const fixture = path.join(s.folder, 'game.map')
  fs.writeFileSync(fixture, mapping('fromBoard'))
  const published = await s.cli(['sourcemaps-write', 'upload', site, '--file', board, '--release', release, '--map', fixture])
  assert.equal(published.code, 0, published.err)
  const verify = async () => {
    assert.match(await trace('bare'), /^at fromName /)
    assert.match(await trace('next'), /^at fromNext .+\[generated: collide \(\/_next\/static\/chunks\/game\.js:92:11\)\]/)
    for (const [id, method] of [['puzzle', 'fromPuzzle'], ['board', 'fromBoard'], ['short-first', 'fromPuzzle'], ['path-first', 'fromBoard']]) {
      const text = await trace(id)
      assert.ok(text.startsWith('at ' + method + ' src/physics.ts:4:5 [generated: collide (game.js:92:11)]'))
      assert.doesNotMatch(text, /\/games\/|redact-me|bh_asset/)
    }
    for (const id of ['local', 'sensitive', 'unregistered']) await generated(id)
  }
  await verify()
  assert.equal((await s.stop()).code, 0)
  await s.boot()
  await verify()
  const remove = { ...deletion, file: puzzle }
  await s.op('sourcemaps_write', { ...remove, confirm: confirm(await s.op('sourcemaps_write', remove)) })
  await generated('puzzle')
  await generated('short-first')
  assert.match(await trace('board'), /^at fromBoard /)
})

test('the CI upload scope cannot read traces or change settings and a report token cannot add a map', async t => {
  const { s } = await setup(t)
  const auth = await s.post('/api/v1/login', { email: OWNER, password: PASSWORD })
  const cookie = auth.headers.get('set-cookie').split(';')[0]
  const make = async (name, scopes) => {
    const r = await s.post('/api/v1/tokens', { name, scopes, sites: [site] }, { cookie, origin: s.url })
    assert.equal(r.status, 200, await r.clone().text())
    return (await r.json()).rows[0][0]
  }
  const reader = await make('reader', ['config:read', 'query:read'])
  const ci = await make('build', ['sourcemaps:write'])
  const args = { ...upload, map: mapping() }
  const refused = e => e.status === 403 || e.status === 404
  await assert.rejects(s.op('sourcemaps_write', args, reader), refused)
  await assert.rejects(s.op('sourcemaps_write', { ...args, site: 'other' }, ci), refused)
  await assert.rejects(s.op('flags_write', { action: 'set', sites: [site], flag: 'go', enabled: true }, ci), refused)
  await assert.rejects(s.op('trace', call, ci), refused)
  await s.op('sourcemaps_write', args, ci)
  assert.match(stack(await s.op('trace', call, reader)), /resolveImpact/)
  for (const invalid of [{ file: '/a.js?token=private' }, { file: '' }, { release: '' }, { map: 'not JSON' }, { map: '{"version":3,"sections":[]}' }, { map: JSON.stringify({ ...source(), mappings: 'A?A' }) }]) {
    await assert.rejects(s.op('sourcemaps_write', { ...args, ...invalid }, ci), e => e.status === 400)
  }
})
