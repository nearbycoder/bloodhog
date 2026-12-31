// Build the public Blood examples outside the app workspace. No access to core, store or helpers.
// With Blood 0.0.28 and the packages fetched, BLOODHOG_BIN=... node --test tests/e2e/blood-clients.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import http from 'node:http'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { Server, plainEnv, tempFolder, wait, freePort } from './lib/server.mjs'

function example(t, name) {
  const directory = tempFolder()
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const pkg = name + 'client'
  const source = new URL('../../pkg/' + pkg + '/', import.meta.url)
  const md = readFileSync(new URL('../../docs/' + name + '-client.md', import.meta.url), 'utf8')
  const [settings, manifest, main, ...extra] = [...md.matchAll(/```blood\n(.*?)```/gs)].map(m => m[1].trim())
  // The flag guide shows grants to add to an existing workspace. The error guide shows a new workspace.
  const config = settings.startsWith('Workspace') ? settings :
    'Workspace {\n    toolchain: "0.0.28"\n    members: ["app", "flagclient"]\n    ' + settings + '\n}'
  mkdirSync(join(directory, 'app'))
  mkdirSync(join(directory, pkg))
  for (const file of readdirSync(source)) {
    if (file.endsWith('.blood')) copyFileSync(new URL(file, source), join(directory, pkg, file))
  }
  writeFileSync(join(directory, 'workspace.blood'), config + '\n')
  writeFileSync(join(directory, 'app/package.blood'), manifest + '\n')
  const blood = args => execFileSync('blood', args, { cwd: directory, encoding: 'utf8', timeout: 120000 })
  const build = (code = main) => {
    writeFileSync(join(directory, 'app/main.blood'), code + '\n')
    blood(['build', 'app', '--offline', '--frozen', '-o', 'example'])
    return join(directory, 'example')
  }
  blood(['pkg', 'lock', '--offline'])
  return { main, extra, build }
}

async function project(t) {
  const server = await Server.start()
  t.after(() => server.remove())
  await server.login()
  const key = await server.site('arcade', { id_mode: 'persistent' })
  const env = token => plainEnv({ BLOODHOG_URL: server.url, BLOODHOG_KEY: token })
  return { server, key, env }
}

test('the standalone error guide reports frames, flag context, delivery retries and a queued send', async t => {
  const demo = example(t, 'error')
  const { server, env } = await project(t)
  const secret = await server.secretKey('arcade')
  const send = code => {
    const child = spawnSync(demo.build(code), [], { env: env(secret), encoding: 'utf8', timeout: 10000 })
    assert.equal(child.status, 0, child.stderr.replaceAll(secret, '[redacted]'))
    assert.ok(!child.stdout.includes(secret) && !child.stderr.includes(secret))
  }
  const trace = () => server.op('trace', { site: 'arcade', fingerprint: 'load-save' })
  send(demo.main)
  const rows = await trace()
  const first = Object.fromEntries(rows.cols.map((label, i) => [label, rows.rows[0][i]]))
  assert.equal(first.source, 'server')
  assert.equal(first.release, '1.4.0')
  assert.match(first.stack, /read_save .*main\.blood:6:23[\s\S]*resume .*main\.blood:10:5/)
  assert.deepEqual(JSON.parse(first.flags), { 'save-format': 'compact' })
  const statement = 'client.send(report)?'
  assert.ok(demo.main.includes(statement))
  send(demo.main.replace(statement, statement + '\n                ' + statement))
  assert.equal((await trace()).rows.length, 2, 'retries share their report ID')
  send(demo.main.replace(statement, demo.extra[0]))
  assert.equal((await trace()).rows.length, 3)
})

test('the standalone server guide follows live changes with no admin credentials', async t => {
  const demo = example(t, 'flag')
  const binary = demo.build()
  const { server, key, env } = await project(t)
  const edit = enabled => server.op('flags_write', { action: 'set', sites: ['arcade'], flag: 'ranked-matches', where: ['person.region=eu'], enabled })
  await edit(false)
  const worker = spawn(binary, [], { env: env(key), stdio: ['ignore', 'ignore', 'pipe'] })
  const output = []
  const lines = createInterface({ input: worker.stderr })
  lines.on('line', line => output.push(line.replaceAll(key, '[redacted]')))
  t.after(() => { lines.close(); worker.kill() })
  const expect = async n => {
    for (const end = Date.now() + 8000; Date.now() < end && output.length < n && worker.exitCode === null; await wait(25)) {}
    assert.equal(output.length, n, output.join('\n'))
  }
  await expect(1)
  await edit(true)
  await expect(2)
  await edit(false)
  await expect(3)
  assert.deepEqual(output, ['Ranked matches disabled', 'Ranked matches enabled', 'Ranked matches disabled'])
})

test('the Blood service example handles local reads with a single upstream watch and recovers after an outage', async t => {
  const demo = example(t, 'flag')
  const port = await freePort()
  const binary = demo.build(demo.extra[0].replace('http.listen(8091)', 'http.listen(' + port + ')'))
  const { server, key, env } = await project(t)
  const set = (flag, edit) => server.op('flags_write', { action: 'set', sites: ['arcade'], flag, ...edit })
  await set('ranked-matches', { enabled: true })
  await set('physics', { enabled: true, variants: ['fast=100'] })

  // Count each upstream request while preserving streaming and abrupt termination.
  const paths = []
  const proxy = http.createServer((req, res) => {
    paths.push(req.url.split('?')[0])
    const up = http.request(server.url + req.url, { method: req.method, headers: req.headers }, back => {
      res.writeHead(back.statusCode, back.headers)
      back.on('error', () => res.destroy()).pipe(res)
    })
    up.on('error', () => res.destroy())
    res.on('close', () => up.destroy())
    req.pipe(up)
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const worker = spawn(binary, [], {
    env: { ...env(key), BLOODHOG_URL: 'http://127.0.0.1:' + proxy.address().port },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  worker.stderr.on('data', b => { stderr += b })
  t.after(() => {
    worker.kill('SIGKILL')
    proxy.close()
    proxy.closeAllConnections()
  })
  const read = async name => {
    const res = await fetch('http://127.0.0.1:' + port + '/' + name, { signal: AbortSignal.timeout(3000) })
    assert.equal(res.status, 200)
    return (await res.text()).trim()
  }
  const expect = async (name, value, ready = () => true) => {
    for (const end = Date.now() + 10000; worker.exitCode === null && Date.now() < end; await wait(30)) {
      if ((await read(name).catch(() => '')) === name + ' = ' + value && ready()) return
    }
    assert.fail('No ' + name + ' = ' + value + ' from local service. ' + stderr.replaceAll(key, '[redacted]'))
  }
  await expect('physics', 'fast', () => paths.includes('/flags/live/'))
  assert.deepEqual(paths, ['/flags/', '/flags/live/'])
  const reads = await Promise.all(Array.from({ length: 200 }, (_, i) => read(i % 2 ? 'ranked' : 'physics')))
  assert.ok(reads.every((v, i) => v === (i % 2 ? 'ranked = true' : 'physics = fast')))
  assert.deepEqual(paths, ['/flags/', '/flags/live/'], 'handlers must never evaluate over the network')
  await set('ranked-matches', { enabled: false })
  await expect('ranked', 'false')
  await set('physics', { variants: ['slow=100'] })
  await expect('physics', 'slow')
  assert.deepEqual(paths, ['/flags/', '/flags/live/', '/flags/', '/flags/'])
  await server.stop('SIGKILL')
  await expect('physics', 'unavailable')
  await server.boot()
  await expect('physics', 'slow')
  await set('ranked-matches', { enabled: true })
  await expect('ranked', 'true')
  assert.equal(stderr, '')
})
