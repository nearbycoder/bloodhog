// Exercise the real HTTP streaming path, the same browser module people receive and its server import.
import test, { before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createFlagClient } from '../../js/flags.mjs'
import { BIN, OWNER, PASSWORD, Server, plainEnv, wait } from './lib/server.mjs'
import { ORIGIN, Web, tag, fileTag, ready } from './lib/browser.mjs'

let server, web
const keys = {}
before(async () => {
  // Our test dashboard and games run on separate, local HTTP hosts via Web.
  server = await Server.start({ env: { BLOODHOG_SECURE_COOKIES: '0' } })
  await server.login()
  web = await Web.open(server)
  for (const mode of ['persistent', 'consent', 'views', 'cookieless']) {
    keys[mode] = await server.site(mode, { id_mode: mode, domains: [mode + '.example'] })
  }
})
after(async () => {
  await web?.close()
  await server?.remove()
})
beforeEach(() => web.fresh())

async function pageFor(t, mode = 'persistent', { init, script = tag } = {}) {
  const host = mode + '.example'
  web.put(host + '/', script(keys[mode]) + '<output id="flag">loading</output>')
  const person = await web.person()
  t.after(() => person.close())
  if (init) await person.addInitScript(init)
  const page = await person.newPage()
  await page.goto('http://' + host + '/?skip=should-not-be-sent')
  await ready(page)
  await web.until(events => events.some(e => e.event === '$pageview'))
  return page
}

const set = (flag, edit = {}, site = 'persistent') => server.op('flags_write', { action: 'set', sites: [site], flag, ...edit })
const remove = async flag => {
  const args = { action: 'delete', sites: ['persistent'], flag }
  const preview = await server.op('flags_write', args)
  const confirm = /confirm=(\S+)/.exec(preview.notes.join(' '))[1]
  await server.op('flags_write', { ...args, confirm })
}
const calls = path => web.calls.filter(c => c.path === path)
const until = async (check, why, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(25)) if (await check()) return
  throw Error(why)
}
const visible = (page, result) => page.waitForFunction(value => document.getElementById('flag').textContent === value, result, { timeout: 5000 })
const watch = (page, key) => page.evaluate(key => {
  window.changes = []
  window.stopFlag = bloodhog.watchFlag(key, (value, payload) => {
    changes.push([value, payload])
    document.getElementById('flag').textContent = '' + value
  }, { plan: 'pro' })
}, key)

test('confirming a flip on the dashboard changes a running game and Blood server together', async t => {
  await set('ranked', { enabled: false })
  const operator = await web.person()
  t.after(() => operator.close())
  const admin = await operator.newPage()
  admin.setDefaultTimeout(6000)
  await admin.goto(ORIGIN + '/login')
  await admin.fill('input[name=email]', OWNER)
  await admin.fill('input[name=password]', PASSWORD)
  await admin.click('main form button')
  await admin.waitForURL(url => !url.pathname.startsWith('/login'))
  const detail = ORIGIN + '/features?site=persistent&env=prod&flag=ranked'
  await admin.goto(detail)
  const connections = n => until(async () => {
    await admin.goto(detail)
    return parseInt(await admin.textContent('.flag-connections strong'), 10) === n
  }, 'expected ' + n + ' live connections to this site and environment')
  await connections(0)
  // Two unrelated streams must never contribute to this count, even when one shares the token.
  const others = new AbortController()
  t.after(() => others.abort())
  for (const [token, origin] of [[keys.consent, 'http://consent.example'], [keys.persistent, 'http://localhost:3000']]) {
    const res = await fetch(server.url + '/flags/live/?token=' + token, { headers: { origin }, signal: others.signal })
    assert.equal(res.status, 200)
    await res.body.getReader().read()
  }
  const game = await pageFor(t)
  await watch(game, 'ranked')
  const worker = spawn(BIN, ['--json', 'flags-watch', 'ranked'], {
    env: plainEnv({ BLOODHOG_URL: server.url, BLOODHOG_KEY: keys.persistent }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const snapshots = []
  const lines = createInterface({ input: worker.stdout })
  lines.on('line', line => snapshots.push(JSON.parse(line).ranked.value))
  t.after(() => { lines.close(); worker.kill() })
  await visible(game, 'false')
  await until(() => snapshots[0] === false, 'missing initial server value')
  await connections(2)
  for (const target of [true, false]) {
    await admin.click('.flag-switch button')
    await admin.waitForSelector('.flag-review button')
    assert.match(await admin.textContent('.flag-review .flag-connections'), /2 live connections/)
    assert.equal(snapshots.at(-1), !target, 'a review must not publish')
    assert.equal(await game.evaluate(() => changes.at(-1)[0]), !target)
    await admin.click('.flag-review button')
    await game.bringToFront()
    await visible(game, String(target))
    await until(() => snapshots.at(-1) === target, 'server disagrees with the game')
  }
  assert.equal(worker.exitCode, null)
  assert.deepEqual(snapshots, [false, true, false])
  assert.deepEqual(await game.evaluate(() => changes.map(([v]) => v)), snapshots)
  assert.equal(web.events.filter(e => e.event === '$pageview').length, 1)
  worker.kill()
  await connections(1)
  await game.evaluate(() => stopFlag())
  await connections(0)
  assert.deepEqual(operator.trouble, [])
  assert.deepEqual(game.context().trouble, [])
})

test('one live stream per page, stable one-off reads, typed payloads, exposure dedupe and unsubscribe', async t => {
  await set('halo', { enabled: true, where: ['person.plan=pro'], variants: ['gold=100'], payload: '{"hp":5}' })
  await set('map', { enabled: false })
  const page = await pageFor(t)
  assert.equal(calls('/flags.js').length, 0)
  assert.equal(calls('/flags/live/').length, 0)
  const single = await page.evaluate(() => Promise.all([bloodhog.flag('halo', { plan: 'pro' }), bloodhog.flagPayload('halo', { plan: 'pro' }), bloodhog.flag('map', { plan: 'pro' })]))
  assert.deepEqual(single, ['gold', { hp: 5 }, false])
  assert.equal(calls('/flags/').length, 1)
  assert.equal(calls('/flags/live/').length, 0)
  assert.deepEqual(JSON.parse(calls('/flags/')[0].raw).flag_keys.sort(), ['halo', 'map'])
  await watch(page, 'halo')
  await page.evaluate(() => { window.stopMap = bloodhog.watchFlag('map', value => { window.mapValue = value }, { plan: 'pro' }) })
  await visible(page, 'gold')
  await page.waitForFunction(() => window.mapValue === false)
  await until(() => calls('/flags/live/')[0]?.status === 200, 'the subscription never opened')
  assert.equal(calls('/flags/live/').length, 1)
  assert.ok(!calls('/flags/live/')[0].query.includes('pro'))
  assert.ok(!JSON.stringify(calls('/flags/').map(c => c.headers)).includes('should-not-be-sent'))
  await set('halo', { payload: '{"hp":9}' })
  await page.waitForFunction(() => window.changes.at(-1)?.[1]?.hp === 9)
  await set('map', { enabled: true })
  await page.waitForFunction(() => window.mapValue === true)
  await set('halo', { enabled: false })
  await visible(page, 'false')
  await set('halo', { enabled: true })
  await visible(page, 'gold')
  await remove('halo')
  await visible(page, 'false')
  assert.deepEqual(await page.evaluate(() => changes), [
    ['gold', { hp: 5 }], ['gold', { hp: 9 }], [false, null], ['gold', { hp: 9 }], [false, null],
  ])
  await page.evaluate(() => { stopFlag(); stopMap(); dispatchEvent(new Event('online')) })
  await web.until(events => events.filter(e => e.event === '$feature_flag_called').length >= 6)
  const used = web.events.filter(e => e.event === '$feature_flag_called')
  assert.deepEqual(used.filter(e => e.properties.$feature_flag === 'halo').map(e => e.properties.$feature_flag_response), ['gold', 'gold', false, 'gold'])
  assert.equal(used.some(e => JSON.stringify(e).includes('"plan"')), false)
  assert.equal(calls('/flags/live/').length, 1)
  const count = calls('/flags/').length
  await set('halo', { enabled: true })
  await wait(600)
  assert.equal(calls('/flags/').length, count)
  assert.deepEqual(page.context().trouble, [])
})

test('a server process watches with different player contexts and receives delete, recreate and payload updates', async t => {
  const errors = [], pro = [], free = []
  const c = createFlagClient(server.url, keys.persistent, { onError: e => errors.push(e.message) })
  t.after(() => c.close())
  const facts = plan => ({ distinct_id: 'player-' + plan, person_properties: { plan } })
  const stop = c.watch('night', facts('pro'), (v, p) => pro.push([v, p]))
  c.watch('night', facts('free'), (v, p) => free.push([v, p]))
  await until(() => pro.length && free.length, 'missing initial decisions')
  await set('night', { enabled: true, where: ['person.plan=pro'], payload: '["blue"]' })
  await until(() => pro.length === 2, 'no activation')
  await remove('night')
  await until(() => pro.length === 3, 'no removal')
  await set('night', { enabled: true, payload: '42' })
  await until(() => pro.length === 4 && free.length === 2, 'no replacement')
  assert.deepEqual(pro, [[false, null], [true, ['blue']], [false, null], [true, 42]])
  assert.deepEqual(free, [[false, null], [true, 42]])
  stop()
  await set('night', { enabled: false })
  await until(() => free.length === 3, 'no deactivation')
  assert.equal(pro.length, 4)
  assert.equal((await c.get('night', facts('pro'))).value, false)
  assert.deepEqual(errors, [])
})

test('a server watcher fails closed during an outage and follows the same key after restart', async t => {
  const instance = await Server.start()
  t.after(() => instance.remove())
  await instance.login()
  const key = await instance.site('relay', { id_mode: 'persistent' })
  const write = enabled => instance.op('flags_write', { action: 'set', sites: ['relay'], flag: 'race', enabled })
  await write(true)
  const c = createFlagClient(instance.url, key)
  t.after(() => c.close())
  const revisions = [], values = []
  c.onRevision(stamp => revisions.push(stamp))
  c.watch('race', { distinct_id: 'worker-3' }, value => values.push(value))
  await until(() => revisions[0] && values[0] === true, 'missing first watch result')
  await instance.stop('SIGKILL')
  await until(() => revisions.at(-1) === '' && values.at(-1) === false, 'client kept a stale decision', 10000)
  assert.equal((await c.get('race')).available, false)
  await instance.boot()
  await until(() => revisions.at(-1) && values.at(-1) === true, 'client did not recover after restart', 12000)
  await write(false)
  await until(() => values.at(-1) === false, 'client missed a change after the restart')
  assert.deepEqual(values, [true, false, true, false])
})

test('no stable identifiers, properties or exposures before consent or after withdrawal', async t => {
  await set('consent-flag', { enabled: true, where: ['person.plan=pro'] }, 'consent')
  const page = await pageFor(t, 'consent', { script: fileTag })
  await watch(page, 'consent-flag')
  await visible(page, 'false')
  const query = () => JSON.parse(calls('/flags/').at(-1).raw)
  assert.deepEqual(query(), { token: keys.consent, consent: false, flag_keys: ['consent-flag'] })
  await page.evaluate(() => { bloodhog.consent(true) })
  await visible(page, 'true')
  assert.ok(query().distinct_id)
  await page.evaluate(() => { bloodhog.consent(false) })
  await visible(page, 'false')
  await until(() => query().consent === false, 'no public check after withdrawal')
  assert.deepEqual(query(), { token: keys.consent, consent: false, flag_keys: ['consent-flag'] })
  await page.evaluate(() => { stopFlag(); dispatchEvent(new Event('online')) })
  assert.equal(web.events.filter(e => e.event === '$feature_flag_called').length, 0)
  assert.deepEqual(page.context().trouble, [])
})

test('withdrawing consent in another tab refreshes a watcher and discards the old player facts', async t => {
  await set('tabs', { enabled: true, where: ['person.plan=pro'] }, 'consent')
  const p = await pageFor(t, 'consent')
  await p.evaluate(() => { bloodhog.consent(true); bloodhog.identify('first-player') })
  await watch(p, 'tabs')
  await visible(p, 'true')
  const peer = await p.context().newPage()
  await peer.goto('http://consent.example/')
  await ready(peer)
  await peer.evaluate(() => bloodhog.consent(false))
  await p.bringToFront()
  await visible(p, 'false')
  const query = () => JSON.parse(calls('/flags/').at(-1).raw)
  await until(() => query().consent === false, 'no public check after withdrawal in another tab')
  assert.deepEqual(query(), { token: keys.consent, consent: false, flag_keys: ['tabs'] })
  await p.evaluate(() => { bloodhog.consent(true); bloodhog.identify('second-player') })
  await until(() => query().distinct_id === 'second-player', 'no evaluation for the new player')
  assert.equal(query().person_properties, undefined)
  await p.evaluate(() => bloodhog.refreshFlags())
  await wait(200)
  assert.deepEqual(await p.evaluate(() => changes), [[true, null], [false, null]])
  await p.evaluate(() => stopFlag())
  assert.deepEqual(p.context().trouble, [])
})

test('a proxy that refuses the stream falls back to revision checks, then reconnects', async t => {
  await set('proxy', { enabled: false })
  web.only = '/flags/live/'
  web.mode = 503
  const page = await pageFor(t)
  await watch(page, 'proxy')
  await visible(page, 'false')
  await until(() => calls('/flags/revision/').some(x => x.status === 200), 'did not fall back')
  await set('proxy', { enabled: true })
  await visible(page, 'true')
  web.mode = 'pass'
  await until(() => calls('/flags/live/').some(x => x.status === 200), 'did not reconnect', 10000)
  await set('proxy', { enabled: false })
  await visible(page, 'false')
  assert.deepEqual(await page.evaluate(() => changes), [[false, null], [true, null], [false, null]])
  await page.evaluate(() => stopFlag())
})

test('a busy server gives the retry time and intervening edits coalesce into one fresh result', async t => {
  await set('limited', { enabled: true, payload: '1' })
  const page = await pageFor(t)
  web.mode = 429
  web.only = '/flags/'
  web.retryAfter = 2
  await watch(page, 'limited')
  await visible(page, 'false')
  const first = calls('/flags/')[0]
  assert.equal(first.status, 429)
  web.mode = 'pass'
  await set('limited', { payload: '2' })
  await wait(320)
  await set('limited', { payload: '3' })
  await wait(320)
  assert.equal(calls('/flags/').length, 1, 'an edit ignored Retry-After')
  await visible(page, 'true')
  const requests = calls('/flags/')
  assert.equal(requests.length, 2)
  assert.ok(requests[1].at - first.at >= 1990)
  assert.deepEqual(await page.evaluate(() => changes), [[false, null], [true, 3]])
  await page.evaluate(() => stopFlag())
  assert.deepEqual(page.context().trouble, [])
})

test('a failed lazy module import recovers without reloading the page and can be cancelled', async t => {
  await set('boot', { enabled: true })
  const page = await pageFor(t)
  web.only = '/flags.js'
  web.mode = 503
  await watch(page, 'boot')
  await visible(page, 'false')
  assert.equal(calls('/flags/').length, 0)
  assert.equal(calls('/flags/live/').length, 0)
  web.mode = 'pass'
  await visible(page, 'true')
  assert.deepEqual(await page.evaluate(() => changes), [[false, null], [true, null]])
  assert.equal(calls('/flags.js').length, 2)
  await page.evaluate(() => stopFlag())
  const second = await pageFor(t)
  web.mode = 503
  await watch(second, 'boot')
  await visible(second, 'false')
  await second.evaluate(() => stopFlag())
  web.mode = 'pass'
  const n = calls('/flags.js').length
  await wait(2300)
  assert.equal(calls('/flags.js').length, n)
  assert.deepEqual(await second.evaluate(() => changes), [[false, null]])
})

test('origin, key, environment and project isolation also apply to the live endpoint', async () => {
  const url = server.url + '/flags/live?token='
  const secret = await server.secretKey('persistent')
  for (const [key, origin] of [['bad-key', ''], [keys.persistent, 'https://unrelated.example'], [secret, '']]) {
    const res = await fetch(url + key, { headers: { origin }, signal: AbortSignal.timeout(3000) })
    assert.ok([401, 403].includes(res.status), res.status)
  }
  const listen = async (key, origin) => {
    const r = await fetch(url + key, { headers: { origin }, signal: AbortSignal.timeout(7000) })
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-type'), /text\/event-stream/)
    assert.equal(r.headers.get('access-control-allow-origin'), '*')
    const reader = r.body.getReader()
    return {
      async read() {
        const line = new TextDecoder().decode((await reader.read()).value).trim()
        assert.match(line, /^data: ?\{"revision":"[0-9a-f]{32}"\}$/)
        return JSON.parse(line.slice(5)).revision
      },
      close: () => reader.cancel(),
    }
  }
  const a = await listen(keys.persistent, 'https://persistent.example')
  const dev = await listen(keys.persistent, 'http://localhost:5173')
  try {
    const initial = await a.read()
    const local = await dev.read()
    assert.notEqual(local, initial)
    await set('isolated', { enabled: true })
    const current = await a.read()
    assert.notEqual(current, initial)
    assert.equal(current, (await (await server.post('/flags/?v=2', { token: keys.persistent })).json()).bloodhogRevision)
    await set('isolated', { enabled: true, env: 'dev' })
    const latest = await dev.read()
    assert.notEqual(latest, current)
    assert.notEqual(latest, local)
  } finally { await a.close(); await dev.close() }
})

test('errors keep recently evaluated outcomes only, update on flips and drop deleted flags', async t => {
  await set('season', { enabled: true, variants: ['spring=100'], payload: '{"tint":"green"}', where: ['person.plan=pro'] })
  await set('new-hud', { enabled: false })
  const page = await pageFor(t)
  await watch(page, 'season')
  await visible(page, 'spring')
  await page.evaluate(() => bloodhog.flag('new-hud'))
  const fail = async fingerprint => {
    await page.evaluate(fingerprint => {
      bloodhog.error(new Error(fingerprint), { $exception_fingerprint: fingerprint })
      dispatchEvent(new Event('online'))
    }, fingerprint)
    await web.until(events => events.some(e => e.properties.$exception_fingerprint === fingerprint))
    const trace = await server.op('trace', { site: 'persistent', fingerprint })
    assert.doesNotMatch(JSON.stringify(trace), /green|"plan"|should-not-be-sent/)
    return JSON.parse(trace.rows[0][trace.cols.indexOf('flags')] || '{}')
  }
  assert.deepEqual(await fail('before-flip'), { season: 'spring', 'new-hud': false })
  await set('season', { enabled: false })
  await visible(page, 'false')
  assert.deepEqual(await fail('after-flip'), { season: false, 'new-hud': false })
  await remove('season')
  await page.evaluate(() => bloodhog.flag('season'))
  assert.deepEqual(await fail('after-delete'), { 'new-hud': false })
  const related = await server.op('issues', { sites: ['persistent'], where: ['props.$feature/season=spring'] })
  assert.equal(related.total, 1)
  assert.ok(related.rows[0].includes('before-flip'))
  await page.evaluate(() => { stopFlag(); bloodhog.reset() })
  assert.deepEqual(await fail('after-reset'), {})
  assert.deepEqual(page.context().trouble, [])
})

for (const entry of ['identify', 'storage']) test('switching players by ' + entry + ' clears the prior groups, replay, outcomes and targeting', async t => {
  await set('private-session', { enabled: true, where: ['person.plan=pro', 'group.company=blue'] })
  const page = await pageFor(t, 'persistent', { script: key => fileTag(key, 'data-replay') + '<button>Action</button>' })
  await page.evaluate(() => {
    bloodhog.identify('player-a')
    bloodhog.group('company', 'blue')
    bloodhog.identify('player-a', { plan: 'pro' })
  })
  await watch(page, 'private-session')
  await visible(page, 'true')
  await page.click('button')
  const immediately = await page.evaluate(([kind, key]) => {
    const error = name => bloodhog.error(new Error(name), { $exception_fingerprint: name })
    error('before-switch')
    if (kind === 'identify') bloodhog.identify('player-b')
    // Another tab has written this, but this window has not received its storage event yet.
    else localStorage.setItem('bh_' + key, JSON.stringify({ user: 'player-b', id: 'other-device' }))
    error('after-switch')
    dispatchEvent(new Event('online'))
    return changes.at(-1)[0]
  }, [entry, keys.persistent])
  assert.equal(immediately, false, 'clear the previous decision before fetching for the next account')
  await web.until(events => events.filter(e => e.event === '$exception').length === 2)
  const event = name => web.events.find(e => e.properties.$exception_fingerprint === name)
  const first = event('before-switch'), next = event('after-switch')
  assert.equal(first.groups.company, 'blue')
  assert.equal(first.properties['$feature/private-session'], true)
  assert.ok(first.properties.$exception_replay.some(s => s[1] === 'click'))
  assert.equal(next.distinct_id, 'player-b')
  assert.equal(next.groups, undefined)
  assert.equal(next.properties['$feature/private-session'], undefined)
  assert.equal(next.properties.$exception_replay, undefined)
  assert.notEqual(first.device_id, next.device_id)
  assert.notEqual(first.session_id, next.session_id)
  assert.ok(!web.events.some(e => e.distinct_id === 'player-b' && e.properties.$anon_distinct_id === first.device_id))
  await visible(page, 'false')
  await until(() => JSON.parse(calls('/flags/').at(-1).raw).distinct_id === 'player-b', 'no evaluation for player B')
  const query = JSON.parse(calls('/flags/').at(-1).raw)
  assert.equal(query.distinct_id, 'player-b')
  assert.equal(query.groups, undefined)
  assert.equal(query.person_properties, undefined)
  await page.evaluate(() => stopFlag())
  assert.deepEqual(page.context().trouble, [])
})

test('a quota failure cannot reinstate the previous account or attribute a profile update to it', async t => {
  await set('quota', { enabled: true, where: ['user=first', 'person.plan=pro'] })
  const page = await pageFor(t, 'persistent', { script: key => fileTag(key, 'data-replay') + '<button>Test</button>' })
  await page.evaluate(() => bloodhog.identify('first'))
  await watch(page, 'quota')
  await visible(page, 'true')
  await page.click('button')
  const next = 'second-' + 'b'.repeat(300)
  await page.evaluate(([key, id]) => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, v) {
      if (k === 'bh_' + key) throw new DOMException('Full', 'QuotaExceededError')
      return original.call(this, k, v)
    }
    bloodhog.identify(id, { score: 42 })
    bloodhog.error(new Error('quota-test'))
    dispatchEvent(new Event('online'))
  }, [keys.persistent, next])
  await web.until(events => events.some(e => e.event === '$exception'))
  const second = web.events.find(e => e.event === '$identify' && e.properties.$set?.score === 42)
  assert.equal(second.distinct_id, next)
  const failure = web.events.find(e => e.event === '$exception')
  assert.equal(failure.distinct_id, next)
  assert.equal(failure.properties.$exception_replay, undefined)
  assert.equal(failure.properties['$feature/quota'], undefined)
  await visible(page, 'false')
  await until(() => JSON.parse(calls('/flags/').at(-1).raw).distinct_id === next, 'no check for the new account after failed write')
  assert.deepEqual(await page.evaluate(() => changes), [[true, null], [false, null]])
  await page.evaluate(() => stopFlag())
  assert.deepEqual(page.context().trouble, [])
})

for (const mode of ['consent', 'persistent']) test(mode + ' discards queued errors when another window revokes and regrants before events arrive', async t => {
  const site = mode + '.example'
  await set('grants', { enabled: true, where: ['person.plan=pro'] }, mode)
  const page = await pageFor(t, mode, { script: key => fileTag(key, 'data-replay') + '<button>Test</button>' })
  await page.evaluate(() => { bloodhog.consent(true); bloodhog.identify('before') })
  web.put(site + '/other', fileTag(keys[mode], 'data-manual'))
  await page.evaluate(() => {
    const frame = document.createElement('iframe')
    frame.src = '/other'
    document.body.append(frame)
    window.peer = frame.contentWindow
  })
  await page.waitForFunction(() => !!peer.bloodhog?.capture)
  await watch(page, 'grants')
  await visible(page, 'true')
  await page.click('button')
  await page.evaluate(() => {
    // Same-origin windows share storage synchronously. No storage event can run in this task.
    bloodhog.error(new Error('discard'), { $exception_fingerprint: 'discard' })
    peer.bloodhog.consent(false)
    peer.bloodhog.consent(true)
    peer.bloodhog.identify('after')
    bloodhog.error(new Error('keep'), { $exception_fingerprint: 'keep' })
    dispatchEvent(new Event('online'))
  })
  await web.until(events => events.some(e => e.properties.$exception_fingerprint === 'keep'))
  await page.evaluate(() => { stopFlag(); dispatchEvent(new Event('online')) })
  const failures = web.events.filter(e => e.event === '$exception')
  assert.deepEqual(failures.map(e => e.properties.$exception_fingerprint), ['keep'])
  assert.equal(failures[0].distinct_id, 'after')
  assert.equal(failures[0].properties.$exception_replay, undefined)
  assert.equal(failures[0].properties['$feature/grants'], undefined)
  assert.deepEqual(page.context().trouble, [])
})

test('a delayed decision received before the storage event cannot affect the new account', async t => {
  await set('switch-pending', { enabled: true, where: ['person.plan=pro'] })
  const page = await pageFor(t)
  await page.evaluate(() => bloodhog.identify('first-account'))
  web.delay = 550
  await watch(page, 'switch-pending')
  await until(() => calls('/flags/').length > 0, 'no initial request')
  web.delay = 0
  await page.evaluate(key => localStorage.setItem('bh_' + key, JSON.stringify({ user: 'next-account' })), keys.persistent)
  await page.waitForFunction(() => changes.length > 0)
  assert.deepEqual(await page.evaluate(() => changes), [[false, null]])
  await page.evaluate(() => { stopFlag(); dispatchEvent(new Event('online')) })
  await web.until(events => events.some(e => e.event === '$feature_flag_called'))
  const exposures = web.events.filter(e => e.event === '$feature_flag_called')
  assert.deepEqual(exposures.map(e => [e.distinct_id, e.properties.$feature_flag_response]), [['next-account', false]])
  assert.deepEqual(page.context().trouble, [])
})

test('changing membership invalidates only the properties of the old group', async t => {
  await set('team-upgrade', { enabled: true, where: ['group.team.tier=gold'] })
  const page = await pageFor(t)
  await page.evaluate(() => {
    bloodhog.group('team', 'east')
    bloodhog.group('company', 'blue')
    window.results = []
    window.stopTeam = bloodhog.watchFlag('team-upgrade', v => results.push(v), { plan: 'pro' },
      { team: { tier: 'gold' }, company: { size: 8 } })
  })
  await page.waitForFunction(() => results[0] === true)
  await page.evaluate(() => bloodhog.group('team', 'west'))
  const query = () => JSON.parse(calls('/flags/').at(-1).raw)
  await until(() => query().groups.team === 'west', 'no check for the new team')
  assert.deepEqual(query().group_properties, { company: { size: 8 } })
  assert.deepEqual(query().person_properties, { plan: 'pro' })
  await page.waitForFunction(() => results[1] === false)
  await page.evaluate(() => stopTeam())
  assert.deepEqual(page.context().trouble, [])
})

test('group rules follow identity changes, and an old response cannot cross a logout', async t => {
  await set('party', { enabled: true, where: ['group.company=blue', 'group.company.size>=5'] })
  const page = await pageFor(t)
  await page.evaluate(() => {
    bloodhog.identify('player-a')
    bloodhog.group('company', 'blue')
    window.results = []
    window.stopParty = bloodhog.watchFlag('party', v => results.push(v), {}, { company: { size: 7 } })
  })
  await page.waitForFunction(() => window.results?.[0] === true)
  await page.evaluate(() => bloodhog.group('company', 'red'))
  await page.waitForFunction(() => results[1] === false)
  web.delay = 550
  const before = calls('/flags/').length
  await page.evaluate(() => bloodhog.group('company', 'blue'))
  await until(() => calls('/flags/').length > before, 'no delayed request')
  web.delay = 0
  await page.evaluate(() => bloodhog.reset())
  await until(() => calls('/flags/').length > before + 1, 'no request after reset')
  const loggedOut = JSON.parse(calls('/flags/').at(-1).raw)
  assert.equal(loggedOut.groups, undefined)
  assert.equal(loggedOut.group_properties, undefined)
  assert.notEqual(loggedOut.distinct_id, 'player-a')
  await wait(750)
  assert.deepEqual(await page.evaluate(() => results), [true, false])
  await page.evaluate(() => stopParty())
  assert.deepEqual(page.context().trouble, [])
})

test('opt-out signals restrict evaluations and the views-only counter has no flag transport', async t => {
  await set('privacy', { enabled: true, where: ['person.plan=pro'] })
  for (const init of [
    () => Object.defineProperty(navigator, 'doNotTrack', { value: '1' }),
    () => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true }),
  ]) {
    const p = await pageFor(t, 'persistent', { init })
    assert.equal(await p.evaluate(() => bloodhog.flag('privacy', { plan: 'pro' })), false)
    assert.deepEqual(JSON.parse(calls('/flags/').at(-1).raw), { consent: false, flag_keys: ['privacy'], token: keys.persistent })
    assert.equal(await p.evaluate(() => localStorage.length), 0)
    await p.close()
  }
  const modules = calls('/flags.js').length
  const p = await pageFor(t, 'views')
  assert.equal(await p.evaluate(() => typeof bloodhog.watchFlag), 'undefined')
  assert.equal(calls('/flags.js').length, modules)
  assert.equal(web.events.some(e => e.event === '$feature_flag_called'), false)
})

test('a third-party SDK can watch revisions and refresh after archive and restore', async t => {
  const site = 'rev-client'
  const key = await server.site(site, { id_mode: 'persistent' })
  await set('switch', { enabled: true }, site)
  const c = createFlagClient(server.url, key)
  t.after(() => c.close())
  const revisions = [], values = []
  const stop = c.onRevision(revision => revisions.push(revision))
  c.watch('switch', {}, value => values.push(value))
  await until(() => revisions.length === 1 && values.length === 1, 'no initial revision')
  await server.op('sites_write', { action: 'archive', site })
  await until(() => revisions.at(-1) === '' && values.at(-1) === false, 'client retained a revoked value')
  await server.op('sites_write', { action: 'restore', site })
  await until(() => revisions.at(-1) && values.at(-1) === true, 'client did not recover')
  stop()
  await set('switch', { enabled: false }, site)
  await until(() => values.at(-1) === false, 'no final change')
  assert.equal(revisions.length, 3)
  assert.deepEqual(values, [true, false, true, false])
})
