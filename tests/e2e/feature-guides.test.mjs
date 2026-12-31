// The integration guides are executable examples, using local keys and disposable services only.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { execute } from './lib/examples.mjs'
import { Server } from './lib/server.mjs'

function sample(page, contains) {
  const md = fs.readFileSync(new URL('../../docs/' + page + '.md', import.meta.url), 'utf8')
  const blocks = [...md.matchAll(/```sh\n(.*?)```/gs)].filter(m => m[1].includes(contains))
  assert.equal(blocks.length, 1, contains)
  return blocks[0][1]
}

test('the crash, triage and release map examples reach the original source location', async t => {
  const s = await Server.start()
  t.after(() => s.remove())
  await s.login()
  await s.site('rally', { id_mode: 'persistent', tags: ['games'] })
  const key = await s.secretKey('rally')
  const run = marker => execute(s, key, sample('errors', marker))
  const response = JSON.parse(run('/v1/events'))
  assert.equal(response.status, 1)
  const example = run('--sort events')
  assert.match(example, /load-save/)
  assert.match(example, /loadSavedGame.*save\.js:92:11/)
  assert.match(example, /resolved/)
  const folder = path.join(s.folder, 'dist', 'assets')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'save.js.map'), JSON.stringify({ version: 3, mappings: ';'.repeat(91) + 'UAGIA', names: ['load'], sources: ['src/save.ts'] }))
  assert.match(run('sourcemaps-write upload'), /src\/save\.ts:4:5/)
})

test('the flag examples preview and publish, then restore a previous configuration under review', async t => {
  const s = await Server.start()
  t.after(() => s.remove())
  await s.login()
  const key = await s.site('rally', { id_mode: 'persistent' })
  const run = code => execute(s, key, code)
  run(sample('flags', 'flags-write set physics'))
  const [history, preview, confirm] = sample('flags', '--from-version').trim().split('\n')
  assert.match(run(history), /classic=50,fast=50/)
  const match = /confirm=(\S+)/.exec(run(preview))
  assert.ok(match)
  run(confirm.replace('TOKEN', match[1]))
  const state = await s.op('flags', { sites: ['rally'], flag: 'physics', config_only: true })
  assert.equal(state.rows[0][state.cols.indexOf('enabled')], 'false')
  assert.equal(state.rows[0][state.cols.indexOf('version')], 3)
  const live = sample('flags', 'flags-watch').replace('http://127.0.0.1:8080', s.url).replace('YOUR_PUBLIC_KEY', key).replace('--context -', '--context - --once')
  assert.equal(JSON.parse(run(live)).physics.state, 'off')
  const calls = sample('flags', 'curl -N').trim().split('\n')
  const post = JSON.parse(run(calls.slice(0, 2).join('\n')))
  assert.ok(post.bloodhogRevision)
  assert.equal(JSON.parse(run(calls.at(-1))).revision, post.bloodhogRevision)
})
