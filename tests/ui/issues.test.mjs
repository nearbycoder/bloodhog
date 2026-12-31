// Error inbox and occurrence-level evidence in a real signed-in browser.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { execute } from '../e2e/lib/examples.mjs'
import { OWNER, PASSWORD, Server, wait } from '../e2e/lib/server.mjs'
import { exception, sendErrors } from '../e2e/lib/issues.mjs'
import { Browser } from './browser.mjs'
import { signIn, STICKS_OUT, UNCLEAR } from './pages.mjs'

let browser, server, key
const fingerprint = 'collide|physics*'
const detail = '/errors?site=rally&issue=' + encodeURIComponent(fingerprint)
const visit = (p, path) => p.go(server.url + path)
const follow = (p, selector) => p.after(() => p.click(selector))
const form = action => 'form:has(input[name=do][value="' + action + '"]) button'
async function open(t, options) {
  const p = await browser.page(options)
  t.after(() => p.close())
  await signIn(p, server.url, OWNER, PASSWORD)
  return p
}
const text = p => p.text('main')
const fit = async p => {
  const msg = await p.run('location.href + " at " + innerWidth')
  assert.deepEqual(await p.run(STICKS_OUT), [], msg)
  assert.deepEqual(await p.run(UNCLEAR), [], msg)
}

before(async () => {
  ;[browser, server] = await Promise.all([Browser.start(), Server.start()])
  await server.login()
  key = await server.site('rally', { name: 'Night Rally', id_mode: 'persistent' })
  await server.op('flags_write', { action: 'set', sites: ['rally'], flag: 'physics', variants: ['fast=100'], enabled: true })
  await server.site('museum', { name: 'Museum', id_mode: 'views' })
  const other = await server.site('sandbox', { name: 'Sandbox', id_mode: 'persistent' })
  const now = Date.now() - 2000
  const crashes = Array.from({ length: 11 }, (_, i) => exception(fingerprint, {
    ts: now - 1_160_000 * i, release: i ? '1.3.' + (11 - i) : '1.4.0', replay: i === 0, user: 'player-' + i % 4,
  }))
  crashes[0].properties['$feature/physics'] = 'fast'
  crashes[1].properties['$feature/physics'] = false
  await sendErrors(server, key, ...crashes, exception('render', { ts: now - 4_000_000, kind: 'ReferenceError', message: 'Scene is not defined' }))
  await sendErrors(server, other, exception('other', { ts: now - 800_000, kind: 'RangeError', message: 'Maximum call stack size exceeded' }))
})
after(async () => {
  await browser?.stop()
  await server?.remove()
})

test('open an issue, inspect a cause chain and play a replay, select older occurrences and keep filters', async t => {
  const p = await open(t)
  await follow(p, '.menu a[href="/errors"]')
  assert.match(await text(p), /13 occurrences in 3 issues across 2 sites/)
  assert.equal(await p.run('document.querySelectorAll("a.issue-row").length'), 3)
  await fit(p)
  if (process.env.ISSUE_SHOTS) await p.shot(process.env.ISSUE_SHOTS + '/inbox.png')
  await p.fill('.issue-filters [name=q]', 'velocity')
  await follow(p, '.issue-filters button')
  assert.equal(await p.run('document.querySelectorAll("a.issue-row").length'), 1)
  await follow(p, 'a.issue-row')
  assert.match(await text(p), /Stack trace/)
  assert.match(await text(p), /Caused by/)
  assert.match(await text(p), /findPlayer/)
  assert.doesNotMatch(await text(p), /redact-me|player-0/)
  assert.match(await p.text('.stack-frames li'), /collide[\s\S]*physics\.js:92:11/)
  assert.deepEqual(await p.run('Array.from(document.querySelectorAll(".stack-frames li .frame-function"), el => el.textContent)'), ['collide', 'gameLoop', 'requestFrame', 'findPlayer'])
  await fit(p)
  await p.until('document.querySelector(".replay-controls button") !== null')
  await p.click('.replay-controls button:nth-of-type(3)')
  await p.until('document.querySelector(".replay-now").textContent.includes("Scroll to 35%")')
  assert.equal(await p.run('document.querySelector(".replay-window progress").value'), 35)
  await p.click('.replay-steps li:nth-child(3) button')
  await p.until('document.querySelector(".replay-window circle") !== null')
  assert.equal(await p.run('document.querySelector(".replay-window circle").getAttribute("cx")'), '240')
  if (process.env.ISSUE_SHOTS) await p.shot(process.env.ISSUE_SHOTS + '/detail.png')
  await p.click('.replay-steps li:first-child button')
  await p.click('.replay-controls button')
  await p.until('document.querySelector(".replay-controls button").textContent === "Pause"')
  await p.click('.replay-controls button')
  const paused = await p.text('.replay-now')
  await wait(750)
  assert.equal(await p.text('.replay-now'), paused)
  await p.click('.replay-controls button:last-child')
  assert.equal(await p.text('.replay-controls button:last-child'), '2×')
  await p.click('.replay-controls button')
  await p.until('document.querySelector(".replay-controls button").textContent === "Replay"')
  assert.match(await p.text('.replay-now'), /Exception/)
  await follow(p, '.issue-sample:nth-child(2)')
  assert.match(await text(p), /No interaction replay/)
  assert.match(await p.text('.issue-context'), /1\.3\.10/)
  await follow(p, '.issue-pages a:last-child')
  assert.equal(await p.run('document.querySelectorAll(".issue-sample").length'), 3)
  await follow(p, '.issue-pages a:first-child')
  assert.equal(await p.run('document.querySelectorAll(".issue-sample").length'), 8)
  await follow(p, '.issue-path a:first-child')
  assert.equal(await p.run('document.querySelector(".issue-filters [name=q]").value'), 'velocity')
  assert.equal(await p.run('document.querySelectorAll("a.issue-row").length'), 1)
  assert.deepEqual(p.problems, [])
})

test('an occurrence, a specific variant and the flag link back to each other', async t => {
  const p = await open(t, { script: false })
  await visit(p, detail)
  assert.match(await p.text('.issue-flag-list'), /physics[\s\S]*fast/)
  await follow(p, '.issue-flag-list a:last-child')
  assert.equal(await p.run('document.querySelectorAll("a.issue-row").length'), 1)
  assert.match(await text(p), /1 occurrence in 1 issue/)
  await follow(p, 'a.issue-row')
  await follow(p, '.issue-flag-list a:first-child')
  assert.match(await p.text('h1'), /physics/)
  await follow(p, 'a[href^="/errors?"][href*="where="]')
  assert.match(await text(p), /2 occurrences in 1 issue/)
  assert.deepEqual(p.problems, [])
})

test('triage without script, refuse stale edits, detect a regression and explicitly reopen an ignored issue', async t => {
  const p = await open(t, { script: false })
  await visit(p, detail)
  assert.match(await p.text('.replay-steps'), /Click at 60%, 30%/)
  await p.run('document.querySelector("select[name=priority]").value="critical"')
  await p.fill('[name=assignee]', 'Physics team')
  await p.fill('[name=note]', 'Fixed by <script>window.injected = true</script>')
  await follow(p, form('edit'))
  assert.match(await text(p), /Triage details saved/)
  assert.equal(await p.run('document.querySelector("textarea").value'), 'Fixed by <script>window.injected = true</script>')
  const other = await open(t)
  await visit(other, detail)
  assert.equal(await other.run('!!window.injected'), false)
  await follow(p, form('resolved'))
  assert.equal(await p.text('.issue-state'), 'Resolved')
  await follow(other, form('ignored'))
  assert.equal(await other.text('.issue-state'), 'Resolved')
  assert.match(await other.text('[role=alert]'), /changed/i)
  await sendErrors(server, key, exception(fingerprint, { ts: Date.now(), release: '2.0.0' }))
  await wait(25)
  await visit(p, '/errors?status=regressed')
  assert.match(await text(p), /Regressed/)
  assert.match(await text(p), /Critical[\s\S]*Physics team/)
  await follow(p, 'a.issue-row')
  await follow(p, form('ignored'))
  assert.equal(await p.text('.issue-state'), 'Ignored')
  await follow(p, form('open'))
  assert.equal(await p.text('.issue-state'), 'Open')
  assert.deepEqual(p.problems, [])
})

test('the setup samples queue the original error and store a readable test frame', async t => {
  const p = await open(t)
  await visit(p, '/errors?site=rally&setup=1')
  const snippet = label => p.run('document.querySelector(\'pre[aria-label="' + label + '"]\').textContent')
  const error = new Error('demo')
  const window = {}
  runInNewContext(await snippet('Capture a handled error'), { window, error })
  assert.equal(window.bloodhog[0][0], 'error')
  assert.equal(window.bloodhog[0][1], error)
  const serverKey = await server.secretKey('rally')
  assert.match(execute(server, serverKey, await snippet('Send a test error')), /stored/)
  const trace = await server.op('trace', { site: 'rally', fingerprint: 'test-load-save', traffic: 'all' })
  assert.equal(trace.rows[0][trace.cols.indexOf('release')], '1.4.0')
  assert.match(trace.rows[0][trace.cols.indexOf('stack')], /loadSave .*game\.js:92:11/)
  assert.deepEqual(p.problems, [])
})

test('setup, empty sites, filters, the issue and trace all fit small screens and wide fonts', async t => {
  const p = await open(t)
  await visit(p, '/errors?site=museum')
  assert.match(await text(p), /only counts views/)
  await visit(p, '/errors')
  await follow(p, '.head a[href*="setup="]')
  assert.equal(await p.run('document.getElementById("capture").open'), true)
  await sendErrors(server, key, exception('long', {
    message: 'VeryLongMessage'.repeat(45), kind: 'ApplicationError'.repeat(9), file: 'https://race.example/' + 'bundle-'.repeat(90) + '.js',
  }))
  for (const wide of [false, true]) {
    await p.wide(wide)
    for (const path of ['/errors?site=rally&setup=1', '/errors?site=rally&issue=long', detail]) {
      await visit(p, path)
      await p.run('document.querySelectorAll("main details").forEach(el => { el.open = true })')
      for (const width of [1440, 1061, 1060, 851, 850, 661, 660, 420, 390, 320]) {
        await p.look({ width, dark: wide })
        await fit(p)
        if (process.env.ISSUE_SHOTS && width === 390 && !path.includes('long')) await p.shot(process.env.ISSUE_SHOTS + '/mobile-' + (path === detail ? 'trace' : 'list') + '-' + wide + '.png')
      }
    }
  }
  assert.deepEqual(p.problems, [])
})

test('copy and select stable occurrence links across fresh arrivals, pagination, triage and new source maps', async t => {
  const p = await open(t)
  const base = Date.now() - 60_000
  const crash = (i, ts = base - 1000 * i) => {
    const e = exception('sample|pin*', { ts, release: 'bundle-' + i, message: 'Landing failed ' + i, user: 'never-share-' + i })
    e.properties['$feature/physics'] = 'fast'
    return e
  }
  const batch = Array.from({ length: 11 }, (_, i) => crash(i))
  await sendErrors(server, key, ...batch)
  const filters = ['props.$feature/physics=fast', 'browser=Chrome']
  const page = '/errors?site=rally&issue=sample%7Cpin%2A&status=all&from=24h&q=Landing&back=*&traffic=all&where=' + filters.map(encodeURIComponent).join('&where=')
  const location = () => p.run('window.location.href')
  const selected = () => p.text('.issue-sample[aria-current]')
  await visit(p, page)
  assert.match(await selected(), /bundle-0/)
  const first = await p.run('document.querySelector(".issue-sample").href')
  assert.equal(await p.text('.stack-heading button:last-child'), 'Copy link')
  await p.run('Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async s=>{window.copied=s}}});true')
  await p.click('.stack-heading button:last-child')
  await p.until('!!window.copied')
  assert.equal(await p.run('window.copied'), first)
  await follow(p, '.issue-sample:nth-child(2)')
  const pin = await location()
  const q = new URL(pin).searchParams
  assert.equal(q.get('occurrence'), '1')
  assert.match(q.get('stamp'), /^[a-f0-9]{24}$/)
  assert.match(q.get('older'), /^e\d+-0\.[a-f0-9]{8}$/)
  assert.deepEqual(q.getAll('where'), filters)
  assert.equal(q.get('from'), '24h')
  assert.equal(q.get('back'), '*')
  assert.equal(q.get('traffic'), 'all')
  assert.equal(q.get('q'), 'Landing')
  assert.doesNotMatch(decodeURIComponent(pin), /never-share-|bundle-|redact-me|Landing failed|race\.example|device-/)
  assert.equal(pin.includes(batch[1].uuid), false)
  assert.match(await selected(), /bundle-1/)
  await follow(p, '.issue-pages a:last-child')
  assert.equal(new URL(await location()).searchParams.has('stamp'), false)
  await follow(p, '.issue-sample:nth-child(2)')
  const older = await location()
  assert.match(await selected(), /bundle-9/)
  await sendErrors(server, key, crash(12, base + 500))
  await server.op('sourcemaps_write', {
    action: 'upload', site: 'rally', release: 'bundle-1', file: '/assets/physics.js',
    map: JSON.stringify({ version: 3, sources: ['src/player.ts'], names: ['hit'], mappings: ';'.repeat(91) + 'UAGIA' }),
  })
  await p.go(older)
  assert.match(await selected(), /bundle-9/)
  await p.go(first)
  assert.match(await selected(), /bundle-0/)
  await p.go(pin)
  assert.match(await selected(), /bundle-1/)
  assert.match(await p.text('.stack-error'), /Landing failed 1/)
  assert.match(await p.text('.frame-original'), /src\/player\.ts:4:5/)
  await follow(p, form('resolved'))
  assert.match(await selected(), /bundle-1/)
  assert.equal(new URL(await location()).searchParams.get('stamp'), q.get('stamp'))
  await follow(p, '.issue-pages a:first-child')
  assert.match(await selected(), /bundle-12/)
  assert.equal(new URL(await location()).searchParams.has('stamp'), false)
  assert.equal(new URL(await location()).searchParams.has('older'), false)
  await follow(p, '.issue-path a:first-child')
  const inbox = new URL(await location()).searchParams
  assert.equal(inbox.get('q'), 'Landing')
  assert.deepEqual(inbox.getAll('where'), filters)
  for (const k of ['site', 'issue', 'older', 'occurrence', 'stamp']) assert.equal(inbox.has(k), false)

  // A backfill in the exact selected millisecond displaced the row at this offset.
  await sendErrors(server, key, crash(13, base - 1000))
  await p.go(pin)
  assert.match(await text(p), /Occurrence unavailable/)
  assert.equal(await selected(), null)
  assert.equal(await p.run('!!document.querySelector(".issue-stack, .replay-steps, .issue-context")'), false)
  await follow(p, '.issue-evidence a')
  assert.match(await selected(), /bundle-12/)
  assert.deepEqual(p.problems, [])
})

test('legacy offsets resolve once without script, bad pins fail closed and personal filters stay out of Copy link', async t => {
  const p = await open(t, { script: false })
  const path = '/errors?site=rally&issue=legacy'
  const ts = Date.now() - 5_000
  await sendErrors(server, key, exception('legacy', { ts, release: 'one' }), exception('legacy', { ts: ts + 500, release: 'two' }))
  await visit(p, path + '&occurrence=1')
  const resolved = await p.run('location.href')
  assert.match(resolved, /stamp=[a-f0-9]{24}/)
  await sendErrors(server, key, exception('legacy', { ts: ts + 1000, release: 'three' }))
  await p.go(resolved)
  assert.match(await p.text('.issue-sample[aria-current]'), /one/)
  await p.go(resolved.replace(/stamp=[a-f0-9]{24}/, 'stamp=' + '0'.repeat(24)))
  assert.match(await text(p), /Occurrence unavailable/)
  assert.equal(await p.run('!!document.querySelector(".issue-stack")'), false)
  await visit(p, path + '&where=user%3Dtest-player')
  assert.match(await p.text('.stack-heading'), /Copy trace/)
  assert.doesNotMatch(await p.text('.stack-heading'), /Copy link/)
  assert.deepEqual(p.problems, [])
})
