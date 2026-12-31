// The browser counter when something is in its way: the page must not notice, and nothing counts twice.
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Server, wait } from './lib/server.mjs'
import { BROWSER, ORIGIN, Web, fileTag, ready, tag } from './lib/browser.mjs'
import { blood, build } from '../../js/build.mjs'

const root = path.join(import.meta.dirname, '..', '..')
let server, web
const key = {}

before(async () => {
  server = await Server.start()
  await server.login()
  web = await Web.open(server)
  for (const mode of ['views', 'persistent']) {
    key[mode] = await server.site(mode, { id_mode: mode, goals: ['convert=/play'] })
    for (const where of ['/', '/two', '/three', '/play']) web.put(`${mode}.example${where}`, `${tag(key[mode])}<a id="play" href="/play">play</a>`)
  }
})
after(async () => {
  await web?.close()
  await server?.remove()
})
beforeEach(() => web.fresh())

const count = async (site, event = '$pageview') => {
  const a = await server.op('query', { sites: [site], kind: 'trend', measure: 'events', events: [event], interval: 'total' })
  return a.rows[0]?.at(-1) ?? 0
}

/** A page of `site` that gets the script, but whose events go wrong. */
async function visit(site, mode) {
  web.mode = mode
  web.only = '/i'
  const person = await web.person()
  const page = await person.newPage()
  await page.goto(`http://${site}.example/`)
  await ready(page)
  return { person, page }
}

test('server away for a while: nothing is lost, nothing counts twice, and it is not asked all the time', async () => {
  for (const mode of ['down', 503, 429]) {
    const was = await count('views')
    web.forget()
    const { person, page } = await visit('views', mode)
    await page.evaluate(() => { for (let i = 0; i < 30; i++) bloodhog.capture('note', { i }) })
    await wait(1500)
    assert.ok(web.calls.filter(c => c.path === '/i').length <= 2, 'one try, then a pause')
    web.mode = 'pass'
    await web.until(() => web.calls.some(c => c.path === '/i' && c.status === 200), `${mode}`)
    await wait(100)
    assert.equal(await count('views') - was, 1, `${mode}`)
    assert.equal(web.events.length, 31, `${mode}`)
    assert.deepEqual(person.trouble, [])
    await person.close()
  }
  assert.equal(await count('views', 'note'), 90)
})

test('an answer that is lost does not make anything count twice', async () => {
  const was = await count('views')
  const { person } = await visit('views', 'deaf')
  await web.until(l => l.length === 1)
  await wait(100)
  web.mode = 'pass'
  await web.until(() => web.sent.length === 2, 'the second try')
  await wait(100)
  assert.equal(web.events.length, 1)
  assert.equal(await count('views') - was, 1)
  await person.close()
})

test('persistent: pages seen while the server was away arrive with the next page, once', async () => {
  const was = await count('persistent')
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://persistent.example/')
  await web.until(l => l.length === 1)
  await wait(50)
  // The browser has the script for ten minutes.
  web.only = '/i'
  web.mode = 'down'
  for (const where of ['two', 'three', 'two']) {
    await page.goto(`http://persistent.example/${where}`)
    await ready(page)
  }
  await page.goto('http://persistent.example/none')
  assert.ok(await page.evaluate(() => Object.keys(localStorage).length > 1), 'they wait in storage')
  web.mode = 'pass'
  await page.goto('http://persistent.example/three')
  for (let i = 0; i < 40 && await count('persistent') - was < 5; i++) await wait(50)
  await wait(100)
  assert.equal(await count('persistent') - was, 5)
  // The last thing a page sends has no reader for the answer, so the next page sends it again.
  await page.goto('http://persistent.example/')
  await ready(page)
  await page.evaluate(() => bloodhog.capture('end'))
  await web.until(l => l.some(e => e.event === 'end'))
  await wait(100)
  const left = web.events.filter(e => e.event === '$pageleave')
  assert.equal(await count('persistent', '$pageleave'), left.length)
  await person.close()
})

test('a server that never answers does not hold up the page', async () => {
  web.mode = 'hang'
  const watch = `<script>for (const [on, name] of [[document, 'DOMContentLoaded'], [window, 'load']]) on.addEventListener(name, () => { window[name] = performance.now() })</script>`
  web.put('views.example/slow', `${tag(key.views)}${watch}<a id="play" href="/play">play</a>`)
  web.put('views.example/slow-file', `${fileTag(key.views)}${watch}`)
  const person = await web.person()
  const page = await person.newPage()
  // The tag that needs no inline script holds up `load`, as the guide says, and nothing before it.
  await page.goto('http://views.example/slow-file', { waitUntil: 'domcontentloaded' })
  assert.ok(await page.evaluate(() => window.DOMContentLoaded) < 1500)
  await page.goto('http://views.example/slow', { waitUntil: 'load', timeout: 3000 })
  await wait(100)
  assert.ok(web.calls.some(c => c.path === '/t.js' && c.status === 0), 'the script was asked for and did not come')
  const [ready, load] = await page.evaluate(() => [window.DOMContentLoaded, window.load])
  assert.ok(ready < 1500 && load < 1500, `${ready} ${load}`)
  await page.click('#play', { noWaitAfter: true })
  await page.waitForURL('**/play', { waitUntil: 'commit' })
  assert.deepEqual(person.trouble, [])
  await person.close()
})

test('a policy that forbids the server: the page works and is not asked again and again', async () => {
  const reports = []
  const policy = `default-src 'self' 'unsafe-inline'; script-src 'unsafe-inline' ${ORIGIN}`
  web.put('views.example/strict', { headers: { 'content-security-policy': policy }, body: `${fileTag(key.views)}<script>window.blocked = 0; document.addEventListener('securitypolicyviolation', () => { window.blocked++ })</script><a id="play" href="/play">play</a>` })
  web.put('views.example/stricter', { headers: { 'content-security-policy': "default-src 'self' 'unsafe-inline'" }, body: `${tag(key.views)}<a id="play" href="/play">play</a>` })
  const person = await web.person()
  const page = await person.newPage()
  page.on('pageerror', e => reports.push(e))
  await page.goto('http://views.example/strict')
  await ready(page)
  await page.evaluate(() => bloodhog.capture('note'))
  await wait(2800)
  assert.equal(await page.evaluate(() => window.blocked), 1)
  assert.equal(web.events.length, 0)
  await page.click('#play')
  await page.waitForURL('**/play')
  await page.goto('http://views.example/stricter')
  assert.equal(await page.evaluate(() => typeof window.bloodhog), 'undefined')
  await page.click('#play')
  await page.waitForURL('**/play')
  assert.deepEqual([reports, person.trouble], [[], []])
  await person.close()
  // The policy docs/install.md gives is enough.
  web.put('views.example/right', { headers: { 'content-security-policy': `default-src 'none'; script-src ${ORIGIN}; connect-src ${ORIGIN}` }, body: fileTag(key.views) })
  web.put('views.example/nonce', { headers: { 'content-security-policy': `default-src 'none'; script-src 'nonce-r4nd0m' ${ORIGIN}; connect-src ${ORIGIN}` }, body: tag(key.views, 'nonce="r4nd0m"') })
  const other = await web.person()
  for (const where of ['right', 'nonce']) {
    web.forget()
    await (await other.newPage()).goto(`http://views.example/${where}`)
    await web.until(l => l.length === 1, where)
  }
  await other.close()
})

test('the server never gets a cookie of the site, not even one for the whole domain', async () => {
  // The usual place for the server is below the site's own domain.
  for (const [where, how] of [['/', tag], ['/file', fileTag]]) {
    web.put(`shop.stats.example${where}`, { headers: { 'set-cookie': 'session=SECRET; Domain=stats.example; Path=/' }, body: how(key.views) })
  }
  const person = await web.person()
  const page = await person.newPage()
  for (const where of ['/', '/file']) {
    web.forget()
    await page.goto(`http://shop.stats.example${where}`)
    await ready(page)
    await web.until(l => l.length === 1, where)
    assert.match(await page.evaluate(() => document.cookie), /SECRET/)
    assert.ok(web.calls.length > 0)
    for (const c of web.calls) assert.equal(c.headers.cookie, undefined, `${where} ${c.path}`)
  }
  await person.close()
})

test('the script is cached after the first page, including when the tag waits for it before import', { skip: BROWSER === 'webkit' && 'its test profile keeps no cache' }, async () => {
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://views.example/')
  await ready(page)
  // Firefox can use separate cache entries for the first cross-origin fetch and module import.
  // Both entries must be reused when opening another page on the same site.
  const before = web.calls.filter(c => c.path === '/t.js').length
  assert.ok(before === 1 || (BROWSER === 'firefox' && before === 2), before)
  await page.goto('http://views.example/two')
  await ready(page)
  await web.until(l => l.length === 2)
  assert.equal(web.calls.filter(c => c.path === '/t.js').length, before)
  await person.close()
})

test('a proxy that does not name the visitor: views, pages and sources are there, and the reason is told', async () => {
  web.address = null
  const site = await server.site('hidden', { goals: ['convert=/play'] })
  for (const where of ['/', '/play']) web.put(`hidden.example${where}`, `${tag(site)}<a id="play" href="/play">play</a>`)
  for (let i = 0; i < 2; i++) {
    const person = await web.person()
    const page = await person.newPage()
    await page.goto('http://hidden.example/?utm_source=news.example')
    await ready(page)
    await page.click('#play')
    await page.waitForURL('**/play')
    await ready(page)
    await web.until(l => l.filter(e => e.event === '$pageview').length === 2 * (i + 1))
    await person.close()
  }
  const ask = (args, col) => server.op('query', { kind: 'web', sites: ['hidden'], ...args }).then(a => [Object.fromEntries(a.rows.map(r => [r[0], r[a.cols.indexOf(col)]])), a.notes.join('\n')])
  const [pages, notes] = await ask({ by: 'page' }, 'views')
  assert.deepEqual([pages['/'], pages['/play']], [2, 2])
  assert.match(notes, /4 page loads of hidden came without a visitor.*X-Forwarded-For/)
  assert.deepEqual((await ask({ by: 'utm_source', events: ['@convert'] }, 'converted'))[0]['news.example'], 2)
  const over = async col => { const a = await server.op('overview', { sites: ['hidden'] }); return a.rows[0][a.cols.indexOf(col)] }
  assert.deepEqual([await over('views'), await over('conversions'), await over('rate')], [4, 2, 0.5])
  const said = server.log.split('\n').filter(l => l.includes('hidden counts visitors, but their address does not arrive'))
  assert.equal(said.length, 1, server.log)
  assert.match(said[0], /requests have no X-Forwarded-For/)

  // Then the proxy is set up. One visitor who does not reach the goal takes nothing away from it.
  web.address = '203.0.113.7'
  const page = await (await web.person()).newPage()
  await page.goto('http://hidden.example/')
  await web.until(l => l.filter(e => e.event === '$pageview').length === 5)
  assert.deepEqual([await over('visitors'), await over('views'), await over('conversions'), await over('rate')], [1, 5, 2, 0.4])
  assert.deepEqual((await ask({ by: 'utm_source', events: ['@convert'] }, 'converted'))[0]['news.example'], 2)
})

test('a page with hostile surroundings', async () => {
  // Without a working fetch nothing can be counted. The page must not hear of it.
  web.put('persistent.example/no-fetch', `<script>window.fetch = () => { throw new Error('no fetch here') }; window.addEventListener('error', () => { window.failed = true })</script>${tag(key.persistent)}`)
  web.put('persistent.example/odd', `<script>
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError') } })
    window.fetch = () => { throw new Error('no fetch here') }
    window.addEventListener('click', e => { window.clicks = (window.clicks || 0) + 1 })
    const real = history.pushState
    history.pushState = function () { window.pushed = true; return real.apply(this, arguments) }
  </script>${fileTag(key.persistent)}<a id="play" href="/play" data-bh-event="go">play</a><a id="bad" href="http://[bad">bad</a>`)
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://persistent.example/no-fetch')
  await wait(100)
  assert.deepEqual(await page.evaluate(() => [window.failed, typeof window.bloodhog]), [undefined, 'undefined'])
  await page.goto('http://persistent.example/odd')
  await ready(page)
  await page.evaluate(() => {
    bloodhog.identify('ann')
    bloodhog.reset()
    bloodhog.consent(false)
    bloodhog.capture()
    bloodhog.push()
    bloodhog.error()
    history.pushState({ a: 1 }, '', '/odd2')
  })
  await page.evaluate(() => document.querySelector('#bad').addEventListener('click', e => e.preventDefault()))
  await page.click('#bad')
  assert.deepEqual(await page.evaluate(() => [window.clicks, window.pushed, history.state]), [1, true, { a: 1 }])
  await page.click('#play')
  await page.waitForURL('**/play')
  assert.deepEqual(person.trouble, [])
  await person.close()
})

test('an unknown key is refused, and the page does not notice', async () => {
  const r = await fetch(`${server.url}/t.js?k=nope`)
  assert.equal(r.status, 401)
  assert.equal((await fetch(`${server.url}/t.js`)).status, 401)
  web.put('views.example/typo', `${tag('bhp_typo')}<a id="play" href="/play">play</a>`)
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://views.example/typo')
  await page.click('#play')
  await page.waitForURL('**/play')
  assert.deepEqual(person.trouble, [])
  await person.close()
})

test('the script is small, packed, kept for ten minutes, and new when the site changes', async () => {
  const get = (k, headers = {}) => fetch(`${server.url}/t.js?k=${k}`, { headers })
  const first = await get(key.views, { 'accept-encoding': 'gzip' })
  assert.equal(first.headers.get('content-encoding'), 'gzip')
  assert.equal(first.headers.get('cache-control'), 'public, max-age=600')
  assert.match(first.headers.get('content-type'), /^text\/javascript/)
  assert.equal(first.headers.get('access-control-allow-origin'), '*')
  assert.equal(first.headers.get('set-cookie'), null)
  const etag = first.headers.get('etag')
  assert.equal((await get(key.views, { 'if-none-match': etag })).status, 304)
  const goal = 'x=/a"</script>'
  await server.op('sites_write', { action: 'update', site: 'views', goals: [goal] })
  const next = await get(key.views, { 'if-none-match': etag })
  assert.equal(next.status, 200)
  const settings = JSON.parse(/\((\{"k".*\})\);\n$/.exec(await next.text())[1])
  assert.deepEqual(settings.g.sort(), ['/a"</script>', '/play'])
  await server.op('sites_write', { action: 'update', site: 'views', goals: ['x='] })
})

test('what the program holds is what js/tracker.js gives', { skip: BROWSER !== 'chrome' && 'once is enough' }, async () => {
  const { text } = await blood()
  assert.equal(fs.readFileSync(path.join(root, 'pkg/wire/tracker_js.blood'), 'utf8'), text, 'run node js/build.mjs')
  const kinds = [...fs.readFileSync(path.join(root, 'pkg/wire/channel.blood'), 'utf8').split('priv const CLICKS')[1].split('\n]')[0].matchAll(/\("(\w+)",/g)].map(m => m[1])
  assert.ok(kinds.length > 20)
  const list = /'(gclid [^']+)'/.exec(fs.readFileSync(path.join(root, 'js/tracker.js'), 'utf8'))[1].split(' ')
  assert.deepEqual(list, kinds)
  assert.ok((await build(true)).length < (await build(false)).length)
})
