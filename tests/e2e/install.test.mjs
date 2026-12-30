// The code in docs/install.md does what the text says.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ORIGIN, fileTag, tag as pageTag } from './lib/browser.mjs'
import { Server, plainEnv } from './lib/server.mjs'

const here = import.meta.dirname
const guide = fs.readFileSync(path.join(here, '..', '..', 'docs', 'install.md'), 'utf8')
const blocks = [...guide.matchAll(/```(\w+)\n(.*?)```/gs)].map(([, kind, code]) => ({ kind, code }))
const block = (kind, part) => {
  const all = blocks.filter(b => b.kind === kind && b.code.includes(part))
  assert.equal(all.length, 1, `one ${kind} block with ${part}`)
  return all[0].code
}

let server
before(async () => {
  server = await Server.start()
  await server.login()
})
after(() => server?.remove())

test('the examples for servers store their event, once', async () => {
  await server.site('back', { id_mode: 'persistent' })
  const key = await server.secretKey('back')
  const env = { ...plainEnv(), BLOODHOG_URL: server.url, BLOODHOG_KEY: key }
  const runs = [
    ['deploy_finished', '/bin/sh', ['-e', '-c', block('sh', 'deploy_finished')]],
    ['purchase', 'python3', ['-c', block('python', 'def capture')]],
    ['report_made', process.execPath, ['--input-type=module', '-e', block('js', 'report_made')]],
    ['invited', process.execPath, ['--input-type=module', '-e', block('js', 'posthog-node')]],
  ]
  for (const [event, program, args] of runs) {
    const r = spawnSync(program, args, { cwd: here, env, encoding: 'utf8' })
    assert.equal(r.status, 0, `${event}: ${r.stderr}`)
  }
  const { rows } = await server.op('schema', { sites: ['back'] })
  assert.deepEqual(Object.fromEntries(rows.map(r => [r[0], r[1]])), Object.fromEntries(runs.map(r => [r[0], 1])))
  const paid = await server.op('query', { kind: 'revenue', sites: ['back'], traffic: 'all' })
  assert.match(JSON.stringify(paid.rows), /19\.99/)
})

test('the commands work in the order of the guide, and their goals are links the counter gets', async () => {
  const commands = blocks.filter(b => b.kind === 'sh').flatMap(b => b.code.trim().split('\n')).filter(l => l.startsWith('bloodhog '))
  assert.ok(commands.length >= 4)
  for (const line of commands) {
    const args = [...line.matchAll(/'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2]).slice(1)
    const r = await server.cli(args)
    assert.equal(r.code, 0, `${line}: ${r.err}`)
  }
  for (const [site, places] of [['my-site', ['/play', 'store.example/app/42']], ['my-project', ['/my-project/play']]]) {
    const { rows } = await server.op('sites', { site })
    const key = rows.find(r => r[0] === 'prod public key')[1]
    const code = await (await fetch(`${server.url}/t.js?k=${key}`)).text()
    assert.ok(code.includes(`"m":"views","g":${JSON.stringify(places)}`), site)
  }
})

test('the guide names the tag that a site shows', async () => {
  const key = await server.site('shown')
  const rows = Object.fromEntries((await server.op('sites', { site: 'shown' })).rows)
  const tag = block('html', 'await import(u)').trim()
  assert.equal(rows.install.replace(key, 'KEY').replace(/https?:\/\/[^/]+/, 'https://stats.example.com'), tag)
  // The browser tests run what the guide says.
  const plain = html => html.replace(ORIGIN, 'https://stats.example.com').replace(/ +>/, '>').replace(/<script +/, '<script ').replace('<script >', '<script>')
  assert.equal(plain(pageTag('KEY')), tag)
  assert.equal(plain(fileTag('KEY')), block('html', 'crossorigin').trim())
})
