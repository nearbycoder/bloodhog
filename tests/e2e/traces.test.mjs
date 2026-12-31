// Use a real browser and SDK. Inspect both what leaves a site and what a read-only report returns.
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { PostHog } from 'posthog-node'
import { Server } from './lib/server.mjs'
import { Web, fileTag, ready, tag } from './lib/browser.mjs'
import { exception, sendErrors } from './lib/issues.mjs'

const keys = {}
let server, web
before(async () => {
  server = await Server.start()
  await server.login()
  web = await Web.open(server)
  for (const mode of ['persistent', 'consent', 'cookieless', 'views']) {
    keys[mode] = await server.site(mode, { id_mode: mode })
  }
})
after(async () => {
  await web?.close()
  await server?.remove()
})
beforeEach(() => web.fresh())

const pageFor = async (t, { mode = 'persistent', options = 'data-replay', init, script = tag } = {}) => {
  const host = mode + '.example'
  web.put(host + '/', script(keys[mode], options + ' data-release="winter-1.0"') + [
    '<button id="shot">shoot</button>',
    '<form><input name="private"><button type="button" id="join">secret form</button></form>',
    '<aside data-bh-private><button id="skip">secret button</button></aside>',
    '<div style="height:2000px"></div>',
    '<script>function collide() { return new TypeError("impact") }</script>',
  ].join('\n'))
  const person = await web.person()
  t.after(() => person.close())
  if (init) await person.addInitScript(init)
  const page = await person.newPage()
  await page.goto('http://' + host + '/')
  await ready(page)
  await web.until(events => events.some(e => e.event === '$pageview'))
  return page
}

const flush = async page => page.evaluate(() => dispatchEvent(new Event('online')))
const capture = async (page, key) => {
  await page.evaluate(k => bloodhog.error(new Error(k), { $exception_fingerprint: k }), key)
  await flush(page)
  return (await web.until(events => events.some(e => e.properties.$exception_fingerprint === key)))
    .find(e => e.properties.$exception_fingerprint === key).properties
}
const trace = async (site, fingerprint) => {
  const { cols, rows } = await server.op('trace', { site, fingerprint, traffic: 'all' })
  assert.equal(rows.length, 1)
  return Object.fromEntries(cols.map((column, i) => [column, rows[0][i]]))
}

test('the browser, REST and CLI keep cause order and a bounded timeline without private fields', async t => {
  const page = await pageFor(t)
  await page.click('#shot')
  await page.fill('input', 'private@example.org')
  await page.click('#join')
  await page.click('#skip')
  await page.evaluate(() => {
    document.getElementById('shot').click() // Synthetic, so ignore it.
    history.pushState({}, '', '/play?token=secret')
    window.scrollTo(0, 500)
  })
  await page.waitForFunction(() => window.scrollY > 100)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await page.evaluate(() => {
    const cause = collide()
    const outer = new Error('collision private@example.org', { cause })
    cause.cause = outer
    bloodhog.error(outer, { $exception_fingerprint: 'collision|blue', private: 'never project me' })
  })
  await flush(page)
  const all = await web.until(events => events.some(e => e.event === '$exception'))
  assert.ok(all.every(e => e.event === '$exception' || !e.properties.$exception_replay))
  const props = all.find(e => e.event === '$exception').properties
  assert.deepEqual(props.$exception_list.map(e => e.type), ['Error', 'TypeError'])
  assert.equal(props.$exception_list.at(-1).truncated, true)
  assert.equal(props.$exception_list[1].stacktrace.frames.at(-1).function, 'collide')
  const steps = props.$exception_replay
  assert.deepEqual(steps.map(s => s[1]), ['navigate', 'click', 'navigate', 'scroll'])
  assert.deepEqual(steps.map(s => s.length), [2, 4, 2, 3])
  for (const [i, [ms, , ...positions]] of steps.entries()) {
    assert.ok(ms >= 0 && ms <= (i ? steps[i - 1][0] : 60000) && ms % 100 === 0)
    assert.ok(positions.every(n => n >= 0 && n <= 100 && n % 5 === 0))
  }
  const row = await trace('persistent', 'collision|blue')
  assert.deepEqual(JSON.parse(row.replay), steps)
  assert.equal(row.release, 'winter-1.0')
  assert.equal(row.source, 'web')
  assert.equal(row.handled, 'true')
  assert.equal(row.page, 'persistent.example/play')
  assert.match(row.stack, /Caused by TypeError: impact/)
  assert.match(row.stack, /at collide \(http:\/\/persistent\.example\/:\d+:\d+\) \[app\]/)
  assert.doesNotMatch(JSON.stringify(row), /private|secret|never project/)
  const cli = await server.cli(['trace', 'persistent', 'collision|blue', '--full', '--traffic', 'all'])
  assert.equal(cli.code, 0, cli.err)
  assert.match(cli.out, /Caused by TypeError: impact/)
  assert.doesNotMatch(cli.out, /private|secret|never project/)
})

test('no replay after sixty seconds, cap at 24 actions and clear on logout', async t => {
  const page = await pageFor(t, { script: fileTag, options: 'data-replay="true"' })
  const button = await page.locator('#shot').boundingBox()
  for (let i = 0; i < 30; i++) await page.mouse.click(button.x + 2, button.y + 2)
  const props = await capture(page, 'many')
  assert.equal(props.$exception_replay.length, 24)
  assert.ok(JSON.stringify(props.$exception_replay).length < 1024)
  assert.ok(props.$exception_replay.every(s => s[1] === 'click'))
  await page.evaluate(() => {
    const later = performance.now() + 61000
    Object.defineProperty(performance, 'now', { value: () => later })
  })
  assert.equal((await capture(page, 'expired')).$exception_replay, undefined)
  await page.click('#shot')
  await page.evaluate(() => bloodhog.reset())
  assert.equal((await capture(page, 'logged-out')).$exception_replay, undefined)
})

test('logging out preserves an explicit refusal across a reload on a persistent site', async t => {
  const page = await pageFor(t)
  await page.evaluate(() => { bloodhog.consent(false); bloodhog.reset() })
  await page.reload()
  await ready(page)
  await page.click('#shot')
  const failure = await capture(page, 'refused-on-logout')
  const e = web.events.find(e => e.properties.$exception_fingerprint === 'refused-on-logout')
  assert.equal(e.consent, false)
  assert.equal(e.device_id, undefined)
  assert.equal(e.distinct_id, undefined)
  assert.equal(failure.$exception_replay, undefined)
  assert.deepEqual(await page.evaluate(() => Object.values(localStorage)), ['{"yes":false}'])
})

test('a second window can withdraw consent even when a long account identifier exceeds quota', async t => {
  const page = await pageFor(t, { mode: 'consent' })
  await page.evaluate(() => { bloodhog.consent(true); bloodhog.identify('first') })
  web.put('consent.example/other', fileTag(keys.consent, 'data-manual'))
  await page.evaluate(() => {
    const frame = document.createElement('iframe')
    frame.src = '/other'
    document.body.append(frame)
    window.peer = frame.contentWindow
  })
  await page.waitForFunction(() => !!peer.bloodhog?.capture)
  await page.evaluate(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, value) {
      if (value.length > 300) throw new DOMException('Full', 'QuotaExceededError')
      return set.call(this, k, value)
    }
    bloodhog.identify('second-' + 'b'.repeat(300))
  })
  await page.click('#shot')
  await page.evaluate(() => {
    bloodhog.error(new Error('queued'), { $exception_fingerprint: 'quota-queued' })
    peer.bloodhog.consent(false)
    // The app may keep its login even after the visitor withdraws analytics consent.
    bloodhog.identify('private-name', { plan: 'private-plan' })
    bloodhog.group('team', 'private-team')
    bloodhog.error(new Error('after'), { $exception_fingerprint: 'quota-after' })
    dispatchEvent(new Event('online'))
  })
  const all = await web.until(events => events.some(e => e.properties.$exception_fingerprint === 'quota-after'))
  const failures = all.filter(e => e.event === '$exception')
  assert.deepEqual(failures.map(e => e.properties.$exception_fingerprint), ['quota-after'])
  const q = { site: 'consent', fingerprint: 'quota-after', traffic: 'all' }
  assert.equal((await server.op('trace', q)).rows.length, 1)
  for (const filter of ['id_kind=user', 'person.plan=private-plan', 'group.team=private-team']) {
    assert.equal((await server.op('trace', { ...q, where: [filter] })).rows.length, 0, filter)
  }
  assert.equal(failures[0].consent, false)
  assert.equal(failures[0].device_id, undefined)
  assert.equal(failures[0].distinct_id, undefined)
  assert.equal(failures[0].groups, undefined)
  assert.equal(failures[0].properties.$exception_replay, undefined)
  assert.doesNotMatch(JSON.stringify(all), /private-name|private-plan|private-team/)
  assert.equal(await page.evaluate(() => localStorage.length), 0)
})

test('a login after a reload cannot undo a withdrawal on a consent site', async t => {
  const page = await pageFor(t, { mode: 'consent' })
  await page.evaluate(() => { bloodhog.consent(true); bloodhog.consent(false) })
  await page.reload()
  await ready(page)
  await page.evaluate(() => {
    bloodhog.identify('private-name', { plan: 'private-plan' })
    bloodhog.group('team', 'private-team')
  })
  await capture(page, 'no-grant')
  assert.equal(await page.evaluate(() => localStorage.length), 0)
  await page.evaluate(() => bloodhog.consent(true))
  await capture(page, 'new-grant')
  assert.doesNotMatch(JSON.stringify(web.events), /private-name|private-plan|private-team/)
  await page.evaluate(() => { bloodhog.identify('rejoined'); bloodhog.group('team', 'blue') })
  await capture(page, 'rejoined')
  const e = web.events.find(e => e.properties.$exception_fingerprint === 'rejoined')
  assert.equal(e.distinct_id, 'rejoined')
  assert.equal(e.groups.team, 'blue')
  const trace = await server.op('trace', { site: 'consent', fingerprint: 'rejoined', traffic: 'all', where: ['id_kind=user', 'group.team=blue'] })
  assert.equal(trace.rows.length, 1)
})

test('without room for the consent record the counter suppresses personal context', async t => {
  const page = await pageFor(t, { mode: 'consent', init: () => {
    Storage.prototype.setItem = function () { throw new DOMException('Full', 'QuotaExceededError') }
  } })
  await page.evaluate(() => {
    bloodhog.consent(true)
    bloodhog.identify('private-name', { plan: 'private-plan' })
    bloodhog.group('team', 'private-team')
  })
  await page.click('#shot')
  await capture(page, 'no-storage')
  const e = web.events.find(e => e.properties.$exception_fingerprint === 'no-storage')
  assert.equal(e.device_id, undefined)
  assert.equal(e.distinct_id, undefined)
  assert.equal(e.groups, undefined)
  assert.equal(e.properties.$exception_replay, undefined)
  assert.doesNotMatch(JSON.stringify(web.events), /private-name|private-plan|private-team/)
  assert.equal(await page.evaluate(() => localStorage.length), 0)
})

test('a previous persistent identity does not follow a site into consent mode', async t => {
  const page = await pageFor(t, { mode: 'consent' })
  await page.evaluate(key => {
    localStorage.setItem('bh_' + key, JSON.stringify({ id: 'previous-device', user: 'previous-account', groups: { team: 'previous-team' } }))
  }, keys.consent)
  await page.reload()
  await ready(page)
  await capture(page, 'awaiting-consent')
  await page.evaluate(() => bloodhog.consent(true))
  await capture(page, 'new-consent')
  const e = web.events.find(e => e.properties.$exception_fingerprint === 'new-consent')
  assert.ok(e.device_id && e.device_id === e.distinct_id)
  assert.doesNotMatch(JSON.stringify(web.events), /previous-device|previous-account|previous-team/)
})

for (const reason of ['unreadable', 'malformed']) test('discard private context if a consent record becomes ' + reason, async t => {
  const page = await pageFor(t, { mode: 'consent' })
  await page.evaluate(() => { bloodhog.consent(true); bloodhog.identify('known-player') })
  await page.click('#shot')
  await page.evaluate(([key, reason]) => {
    bloodhog.error(new Error('queued'), { $exception_fingerprint: 'queued' })
    if (reason === 'malformed') localStorage.setItem('bh_' + key, '{')
    else Storage.prototype.getItem = () => { throw new DOMException('Denied', 'SecurityError') }
    bloodhog.identify('next-player', { plan: 'private-plan' })
    bloodhog.group('team', 'private-team')
  }, [keys.consent, reason])
  await capture(page, reason)
  const failures = web.events.filter(e => e.event === '$exception')
  assert.deepEqual(failures.map(e => e.properties.$exception_fingerprint), [reason])
  assert.equal(failures[0].distinct_id, undefined)
  assert.equal(failures[0].properties.$exception_replay, undefined)
  assert.doesNotMatch(JSON.stringify(web.events), /next-player|private-plan|private-team/)
})

test('browser-local files never select an unrelated bare source map', async t => {
  const page = await pageFor(t)
  const map = JSON.stringify({ version: 3, sources: ['src/web.ts'], names: ['jump'], mappings: ';'.repeat(91) + 'UAGIA' })
  await server.op('sourcemaps_write', { action: 'upload', site: 'persistent', file: 'engine.js', release: 'winter-1.0', map })
  await page.evaluate(() => {
    for (const [name, path] of [['local', 'file:///Users/player/private/engine.js'], ['web', 'engine.js']]) {
      bloodhog.error({ name: 'GameError', message: name, stack: '    at collide (' + path + ':92:11)' },
        { $exception_fingerprint: 'location-' + name })
    }
  })
  await flush(page)
  const all = await web.until(events => events.filter(e => e.event === '$exception').length === 2)
  assert.doesNotMatch(JSON.stringify(all), /Users|player\/private/)
  assert.match((await trace('persistent', 'location-web')).stack, /jump src\/web\.ts/)
  const local = (await trace('persistent', 'location-local')).stack
  assert.match(local, /engine\.js:92:11/)
  assert.doesNotMatch(local, /jump|src\/web\.ts/)
})

test('the browser clips long frames, omits inline sources and uses the error event location', async t => {
  const page = await pageFor(t, { options: '' })
  await page.evaluate(() => {
    const stack = [
      'GameError: invalid move',
      '    at inline (data:text/javascript,private:1:9)',
      '    at blob (blob:https://private:1:14)',
      '    at local (file:///home/private/engine.js:97:12)',
      '    at game (https://private@assets.example/board.js?signature=private:7:4)',
      ...Array.from({ length: 50 }, (_, i) => '    at loop (https://game.example/loop.js:' + i + ':8)'),
    ].join('\n')
    bloodhog.error({ name: 'GameError', message: 'invalid move', stack })
    dispatchEvent(new ErrorEvent('error', {
      message: 'script failed', filename: 'https://assets.example/init.js?session=private', lineno: 82, colno: 9,
    }))
  })
  await flush(page)
  const all = await web.until(events => events.filter(e => e.event === '$exception').length === 2)
  const [handled, automatic] = all.filter(e => e.event === '$exception').map(e => e.properties.$exception_list[0])
  assert.equal(handled.stacktrace.frames.length, 30)
  assert.equal(handled.truncated, true)
  assert.equal(handled.stacktrace.frames.at(-3).filename, 'file:///engine.js')
  assert.equal(handled.stacktrace.frames.at(-4).filename, 'https://assets.example/board.js')
  assert.equal(automatic.mechanism.handled, false)
  const frame = automatic.stacktrace.frames.at(-1)
  assert.deepEqual([frame.filename, frame.lineno, frame.colno], ['https://assets.example/init.js', 82, 9])
  assert.doesNotMatch(JSON.stringify([handled, automatic]), /private/)
})

test('wait for consent, discard on withdrawal and never put replay into the retry log', async t => {
  const page = await pageFor(t, { mode: 'consent' })
  await page.click('#shot')
  assert.equal((await capture(page, 'unset')).$exception_replay, undefined)
  await page.evaluate(() => bloodhog.consent(true))
  await page.click('#shot')
  const steps = (await capture(page, 'accepted')).$exception_replay
  assert.deepEqual(steps.map(s => s[1]), ['click'])
  assert.deepEqual(JSON.parse((await trace('consent', 'accepted')).replay), steps)
  web.mode = 'hang'
  web.only = '/i'
  const stored = await page.evaluate(() => {
    bloodhog.error(new Error('pending'))
    dispatchEvent(new Event('pagehide'))
    return JSON.stringify({ ...localStorage })
  })
  assert.match(stored, /pending/)
  assert.doesNotMatch(stored, /exception_replay/)
  await page.evaluate(() => bloodhog.consent(false))
  assert.equal(await page.evaluate(() => localStorage.length), 0)
  web.mode = 'pass'
  await page.click('#shot')
  assert.equal((await capture(page, 'withdrawn')).$exception_replay, undefined)
  await page.evaluate(() => bloodhog.consent(true))
  assert.equal((await capture(page, 'fresh')).$exception_replay, undefined)
})

test('a different tab revoking consent clears actions and waiting exceptions', async t => {
  const page = await pageFor(t, { mode: 'consent' })
  await page.evaluate(() => bloodhog.consent(true))
  const other = await page.context().newPage()
  await other.goto(page.url())
  await ready(other)
  await web.until(events => events.filter(e => e.event === '$pageview').length === 2)
  await other.click('#shot')
  await other.evaluate(key => {
    window.withdrawn = new Promise(resolve => addEventListener('storage', e => {
      if (e.key === 'bh_' + key && e.newValue === null) resolve()
    }))
    bloodhog.error(new Error('not yet sent'), { $exception_fingerprint: 'waiting' })
  }, keys.consent)
  await page.evaluate(() => bloodhog.consent(false))
  await other.evaluate(() => window.withdrawn)
  assert.equal((await capture(other, 'after-withdrawal')).$exception_replay, undefined)
  assert.ok(!web.sent.some(e => e.properties.$exception_fingerprint === 'waiting'))
})

for (const [reason, options] of [
  ['default', { options: '' }],
  ['false', { options: 'data-replay="false"' }],
  ['cookieless', { mode: 'cookieless' }],
  ['GPC', { init: () => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true }) }],
  ['DNT', { init: () => Object.defineProperty(navigator, 'doNotTrack', { value: '1' }) }],
]) {
  test('no timeline even with user consent for ' + reason, async t => {
    const page = await pageFor(t, options)
    await page.evaluate(() => bloodhog.consent(true))
    await page.click('#shot')
    const key = 'veto-' + reason
    assert.equal((await capture(page, key)).$exception_replay, undefined)
    assert.equal((await trace(options.mode || 'persistent', key)).replay, undefined)
  })
}

test('views-only never installs an exception collector', async t => {
  const page = await pageFor(t, { mode: 'views' })
  await page.click('#shot')
  await page.evaluate(() => { bloodhog.error(new Error('ignored')); bloodhog.page() })
  const all = await web.until(events => events.filter(e => e.event === '$pageview').length === 2)
  assert.ok(all.every(e => e.event !== '$exception' && !e.properties.$exception_replay))
  assert.equal(await page.evaluate(() => localStorage.length), 0)
})

test('a hashed build resolves to source and supports flag filters without accepting forged projections', async () => {
  const site = 'trace-builds'
  const key = await server.site(site, { id_mode: 'consent' })
  const file = '/assets/game.8f4052bb6d819ef267c60cd966f8073d.mjs'
  const release = 'game-2.1'
  const map = JSON.stringify({ version: 3, sources: ['src/game.ts'], names: ['jump'], mappings: ';'.repeat(91) + 'UAGIA' })
  await server.op('sourcemaps_write', { action: 'upload', site, file, release, map })
  const sample = id => exception(id, { release, file: 'https://cdn.example' + file + '?token=redact-me' })
  const [allow, deny, fake] = ['allow', 'deny', 'fake'].map(sample)
  for (const e of [allow, deny, fake]) e.properties.$exception_flags = { forged: true }
  for (const e of [allow, deny]) Object.assign(e.properties, {
    '$feature/skin': 'blue', '$feature/roll': false, '$feature/bounce': true,
    '$feature/invalid': { payload: 'redact-me' }, '$feature/email': 'private@example.com',
  })
  deny.consent = false
  await sendErrors(server, key, allow, deny, fake)
  const row = await trace(site, 'allow')
  assert.deepEqual(JSON.parse(row.flags), { bounce: true, roll: false, skin: 'blue' })
  assert.match(row.stack, /jump src\/game\.ts:4:5/)
  assert.ok(row.stack.includes(file))
  assert.doesNotMatch(JSON.stringify(row), /private|redact-me|forged|invalid/)
  for (const id of ['deny', 'fake']) assert.equal((await trace(site, id)).flags, undefined)
  const where = ['props.$feature/skin=blue', 'props.$feature/roll=false', 'props.$feature/bounce=true']
  const results = await server.op('issues', { sites: [site], where, traffic: 'all' })
  assert.deepEqual(results.rows.map(r => r[results.cols.indexOf('fingerprint')]), ['allow'])
  const filtered = { site, fingerprint: 'allow', traffic: 'all' }
  assert.equal((await server.op('trace', { ...filtered, where })).rows.length, 1)
  assert.equal((await server.op('trace', { ...filtered, where: ['props.$feature/skin=red'] })).rows.length, 0)
})

test('a real Node SDK stack survives restart without locals, source text or a person id', async () => {
  const key = await server.site('node-game', { id_mode: 'persistent' })
  const sdk = new PostHog(key, { host: server.url, flushAt: 100, flushInterval: 0 })
  const queued = new Promise(resolve => sdk.on('capture', e => { if (e.event === '$exception') resolve() }))
  function movePlayer() { return new RangeError('player is outside board') }
  sdk.captureException(movePlayer(), { distinctId: 'user-78123', properties: { $release: 'game-2.0' } })
  await queued
  await sdk.shutdown()
  const issues = await server.op('issues', { sites: ['node-game'], traffic: 'all' })
  assert.equal(issues.rows.length, 1)
  const fingerprint = issues.rows[0][issues.cols.indexOf('fingerprint')]
  const row = await trace('node-game', fingerprint)
  assert.equal(row.type, 'RangeError')
  assert.equal(row.message, 'player is outside board')
  assert.equal(row.release, 'game-2.0')
  assert.match(row.stack, /movePlayer \((?:tests\/e2e\/)?traces\.test\.mjs:\d+:\d+\)/)
  assert.doesNotMatch(JSON.stringify(row), /user-78123|movePlayer\(\)|\/Users\/|\/home\/|pre_context|context_line/)
  await server.stop()
  await server.boot()
  assert.deepEqual(await trace('node-game', fingerprint), row)
})
