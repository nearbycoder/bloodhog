// Black-box check of the native Blood flag client. It needs a project key, never a user token.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { BIN, plainEnv, run, Server, wait } from './lib/server.mjs'

async function setup(t) {
  const s = await Server.start()
  t.after(() => s.remove())
  await s.login()
  const key = await s.site('arcade', { id_mode: 'persistent' })
  const env = { BLOODHOG_KEY: key, BLOODHOG_URL: s.url }
  const change = (flag, args) => s.op('flags_write', { action: 'set', sites: ['arcade'], flag, ...args })
  return { s, env, change }
}

const context = JSON.stringify({ distinct_id: 'test-only', person_properties: { plan: 'gold' } })

test('a server can check one or several flags over stdin, without an authenticated management client', async t => {
  const { s, env, change } = await setup(t)
  await change('course', { enabled: true, where: ['person.plan=gold'], variants: ['river=100'], payload: '{"laps":3}' })
  const once = async input => run(['--json', 'flags-watch', 'course,unknown', '--once', '--context', '-'], { env, input })
  const result = await once(context)
  assert.equal(result.code, 0, result.err)
  assert.deepEqual(JSON.parse(result.out.trim()), {
    course: { state: 'variant', value: 'river', payload: { laps: 3 } },
    unknown: { state: 'missing', value: false, payload: null },
  })
  assert.equal(JSON.parse((await once('{"consent":false}')).out).course.state, 'off')
  for (const bad of ['{"bad":"secret"}', 'not valid', '[]', '{"device_id":"a","device_id":"b"}']) {
    const r = await once(bad)
    assert.ok(r.code !== 0)
    assert.doesNotMatch(r.err, /secret|bhp_|test-only/)
  }
  const wrong = await run(['flags-watch', 'course', '--once'], { env: { ...env, BLOODHOG_KEY: await s.secretKey('arcade') } })
  assert.ok(wrong.code !== 0)
  assert.doesNotMatch(wrong.err, /bhs_/)
})

test('a running Blood server client sees variant, payload, disable, delete, restart and recovery as JSON lines', async t => {
  const { s, env, change } = await setup(t)
  await change('course', { enabled: false })
  const p = spawn(BIN, ['--json', 'flags-watch', 'course,hud', '--context', '-'], { env: plainEnv(env), stdio: ['pipe', 'pipe', 'pipe'] })
  p.stdin.end(context)
  let error = ''
  p.stderr.on('data', b => { error += b })
  const messages = []
  const lines = createInterface({ input: p.stdout })
  lines.on('line', line => messages.push(line))
  t.after(() => { lines.close(); p.kill() })
  const next = async (ms = 6500) => {
    for (const end = Date.now() + ms; Date.now() < end && !messages.length && p.exitCode === null; await wait(30)) {}
    assert.ok(messages.length, 'no watch message, exit=' + p.exitCode + ', stderr=' + error)
    return JSON.parse(messages.shift())
  }
  assert.equal((await next()).course.state, 'off')
  await change('other', { enabled: true })
  await wait(400)
  assert.equal(messages.length, 0, 'an unrelated flag should not trigger a callback')
  await change('course', { enabled: true, where: ['person.plan=gold'], variants: ['forest=100'] })
  assert.equal((await next()).course.value, 'forest')
  await change('course', { payload: '{\n"laps": 4\n}' })
  assert.deepEqual((await next()).course.payload, { laps: 4 })
  await change('course', { enabled: false })
  assert.equal((await next()).course.value, false)
  const deletion = { action: 'delete', sites: ['arcade'], flag: 'course' }
  const preview = await s.op('flags_write', deletion)
  const confirm = /confirm=(\S+)/.exec(preview.notes.join(' '))[1]
  await s.op('flags_write', { ...deletion, confirm })
  assert.equal((await next()).course.state, 'missing')
  await s.stop('SIGKILL')
  assert.equal((await next(10000)).course.state, 'unavailable')
  await s.boot()
  await change('hud', { enabled: true })
  assert.equal((await next(12000)).hud.value, true)
  assert.equal(error, '')
})
