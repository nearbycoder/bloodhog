// The browser counter on a site that counts views only, in a real browser against the real program.
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { Server, wait } from './lib/server.mjs'
import { BROWSER, Web, fileTag, ready, tag } from './lib/browser.mjs'

let server, web, key
const GOALS = ['convert=/play', 'store=store.example/app/details?id=7', 'any=/docs/*', 'steam=steam://run/7']
const LINKS = `
  <a id="play" href="/play">play</a> <a id="play2" href="/play/?from=nav#top">play again</a>
  <a id="other" href="/about">about</a> <a id="playful" href="/playful">playful</a>
  <a id="store" href="https://www.store.example/app/details?hl=en&id=7" target="_blank"><b id="inner">get it</b></a>
  <a id="store8" href="https://store.example/app/details?id=8" target="_blank">another app</a>
  <a id="docs" href="/docs/a/b">docs</a> <a id="steam" href="steam://run/7">steam</a>
  <button id="buy" data-bh-event="buy" data-bh-plan="pro">buy</button>`

before(async () => {
  server = await Server.start()
  await server.login()
  key = await server.site('blog', { id_mode: 'views', goals: GOALS })
  web = await Web.open(server)
  web.put('news.example/', '<a id="go" href="http://blog.example/?utm_campaign=spring&gclid=SECRET-CLICK&email=ada@example.com&token=SECRET-TOKEN#SECRET-HASH">read</a>')
  web.put('news.example/plain', '<a id="go" href="http://blog.example/">read</a>')
  web.put('blog.example/', `<title>SECRET-TITLE</title>${tag(key)}${LINKS}`)
  web.put('blog.example/timed', `${tag(key, 'data-time')}<p style="height:3000px">long`)
  web.put('blog.example/about', `${tag(key)}<a id="home" href="/">home</a>`)
  web.put('blog.example/play', 'the target has no counter')
  web.put('blog.example/docs/a/b', `${tag(key)}<a id="next" href="/docs/c">next</a>`)
  web.put('blog.example/docs/c', 'docs')
})
after(async () => {
  await web?.close()
  await server?.remove()
})
beforeEach(() => web.fresh())

/** A new profile that comes to the blog from a link on news.example. */
async function arrive(from = '/plain', options) {
  const person = await web.person(options)
  const page = await person.newPage()
  await page.goto('http://news.example' + from)
  await page.click('#go')
  await ready(page)
  await web.until(all => all.some(e => e.event === '$pageview'))
  return { person, page }
}

// A page the browser kept whole does not load again, so there is no load to wait for.
const back = page => page.evaluate(() => history.back())
const names = () => web.events.map(e => e.event)
const report = async (site, args) => {
  const a = await server.op('query', { sites: [site], interval: 'total', ...args })
  return a.rows.map(r => Object.fromEntries(a.cols.map((c, i) => [c, r[i]])))
}

test('nothing is stored or even looked up, and the body holds no id and nothing about the person', async () => {
  const person = await web.person()
  // Every way to keep something in a browser, watched before the page's first script.
  await person.addInitScript(() => {
    window.touched = []
    for (const name of ['getItem', 'setItem', 'removeItem', 'key', 'clear']) {
      const real = Storage.prototype[name]
      Storage.prototype[name] = function (...a) { window.touched.push(name); return real.apply(this, a) }
    }
    for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) {
      const real = Object.getOwnPropertyDescriptor(window, name)
      if (real) Object.defineProperty(window, name, { get() { window.touched.push(name); return real.get.call(this) } })
    }
    const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')
    Object.defineProperty(document, 'cookie', { get() { window.touched.push('cookie'); return cookie.get.call(this) }, set(v) { window.touched.push('cookie'); cookie.set.call(this, v) } })
  })
  const page = await person.newPage()
  await page.goto('http://news.example/')
  await page.click('#go')
  await ready(page)
  await page.evaluate(() => {
    const b = window.bloodhog
    b.consent(true)
    b.identify('SECRET-USER', { email: 'SECRET-MAIL' })
    b.group('company', 'SECRET-GROUP')
    b.reset()
    b.error(new Error('SECRET-ERROR'))
    b.capture('note', { size: 3 })
    setTimeout(() => { throw new Error('SECRET-THROW') })
  })
  await page.click('#buy')
  await web.until(all => all.some(e => e.event === 'note') && all.some(e => e.event === 'buy'))
  assert.deepEqual(await page.evaluate(() => window.touched), [])
  assert.deepEqual(await person.cookies(), [])
  const state = await person.storageState({ indexedDB: true })
  assert.deepEqual(state, { cookies: [], origins: [] })

  const calls = web.calls.filter(c => c.path === '/i')
  for (const c of calls) {
    assert.equal(c.status, 200)
    assert.ok(!/SECRET|ada@/.test(c.raw), c.raw)
    assert.equal(c.headers.cookie, undefined)
    assert.ok(!/SECRET/.test(c.headers.referer ?? ''))
  }
  assert.deepEqual(names().sort(), ['$pageview', 'buy', 'note'])
  for (const e of web.events) {
    assert.deepEqual(Object.keys(e).sort(), ['event', 'properties', 'timestamp', 'uuid', 'view_id'])
    assert.equal(e.view_id, web.events[0].view_id)
    assert.equal(e.properties.$referrer, 'http://news.example')
    assert.equal(e.properties.$current_url, 'http://blog.example/?utm_campaign=spring&gclid=1')
  }
  assert.deepEqual(web.events.find(e => e.event === 'buy').properties.plan, 'pro')

  const kept = await server.op('events', { site: 'blog' })
  const text = JSON.stringify(kept)
  assert.ok(!/SECRET|ada@|203\.0\.113|Mozilla/.test(text), text)
  await person.close()
})

test('the address of the page stays in the browser, whatever the site says about referrers', async () => {
  const open = { 'referrer-policy': 'unsafe-url' }
  web.put('blog.example/open', { headers: open, body: tag(key) })
  web.put('blog.example/open-file', { headers: open, body: fileTag(key) })
  for (const [path, cache] of [['/open', true], ['/open', false], ['/open-file', true]]) {
    web.forget()
    const person = await web.person()
    const page = await person.newPage()
    // Playwright turns the cache off with this, so `import` asks the server a second time.
    if (!cache) await page.route('http://nobody.example/', r => r.abort())
    await page.goto(`http://blog.example${path}?email=ada@example.com&token=SECRET`)
    await web.until(all => all.some(e => e.event === '$pageview'))
    assert.deepEqual([...new Set(web.calls.map(c => c.path))].sort(), ['/i', '/t.js'])
    if (!cache) assert.equal(web.calls.filter(c => c.path === '/t.js').length, 2)
    // WebKit names the host when it imports, never more.
    for (const c of web.calls) assert.match(c.headers.referer ?? '', /^(http:\/\/blog\.example\/)?$/, `${path} ${c.path}`)
    await person.close()
  }
})

test('the program for this mode has no word for a store or an id', async () => {
  const r = await fetch(`${server.url}/t.js?k=${key}`)
  const code = await r.text()
  assert.equal(r.status, 200)
  for (const word of ['localStorage', 'sessionStorage', 'cookie', 'indexedDB', 'caches', 'distinct_id', 'device_id', 'session_id', 'groups', '$set']) assert.ok(!code.includes(word), word)
})

test('every way to follow a link to a goal counts once, with the source of the view', async () => {
  const site = await server.site('ways', { id_mode: 'views', goals: GOALS })
  web.put('blog.example/', tag(site) + LINKS)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const ways = {
    click: [p => p.click('#play'), '/play'],
    middle: [p => p.click('#play', { button: 'middle' }), '/play'],
    keyboard: [async p => { await p.focus('#play'); await p.keyboard.press('Enter') }, '/play'],
    'new tab': [p => p.click('#play', { modifiers: [mod] }), '/play'],
    'with query and hash': [p => p.click('#play2'), '/play'],
    'another site, new tab, inner element': [p => p.click('#inner'), 'store.example/app/details?id=7'],
    'below a path': [p => p.click('#docs'), '/docs/*'],
    'another scheme': [p => p.evaluate(() => {
      const a = document.querySelector('#steam')
      // The test must not open a program.
      a.addEventListener('click', e => e.preventDefault())
      a.click()
    }), 'steam://run/7'],
  }
  for (const [name, [act, goal]] of Object.entries(ways)) {
    web.forget()
    const { person, page } = await arrive()
    await act(page)
    const all = await web.until(l => l.some(e => e.event === goal), name)
    const view = all.find(e => e.event === '$pageview')
    const hit = all.find(e => e.event === goal)
    assert.equal(hit.view_id, view.view_id, name)
    assert.equal(hit.properties.$referrer, 'http://news.example', name)
    await wait(50)
    assert.equal(web.events.filter(e => e.event === goal).length, 1, name)
    await person.close()
  }
  // Twice from one view, a link that only looks alike, another app, and the right button.
  web.forget()
  const { person, page } = await arrive()
  // Some browsers open the second one in the same tab.
  await page.evaluate(() => addEventListener('auxclick', e => e.preventDefault()))
  await page.click('#play', { button: 'middle' })
  await page.click('#play', { button: 'middle' })
  await page.click('#store8')
  await page.click('#play', { button: 'right' })
  await page.click('#playful')
  await wait(300)
  assert.deepEqual(names().filter(n => n !== '$pageview'), ['/play'])
  await person.close()
  // Somebody who opened the site directly and did not go on.
  const direct = await web.person()
  await (await direct.newPage()).goto('http://blog.example/')
  await web.until(l => l.filter(e => e.event === '$pageview').length === 2)
  await direct.close()

  const rows = await report('ways', { kind: 'web', by: 'referrer', events: ['@convert'] })
  const news = rows.find(r => Object.values(r).includes('news.example'))
  assert.equal(news.views, 9, JSON.stringify(rows))
  assert.equal(news.converted, 6, JSON.stringify(rows))
  assert.equal(rows.reduce((n, r) => n + r.converted, 0), 6)
  const counted = await server.op('query', { sites: ['ways'], kind: 'trend', measure: 'events', events: ['@convert'], by: 'referrer', interval: 'total' })
  assert.match(JSON.stringify(counted), /news\.example/)
  assert.match(counted.notes.join(' '), /links followed from pages with the counter/)
  const overview = await server.op('overview', { sites: ['ways'] })
  assert.match(overview.notes.join(' '), /conversions are views that led to @convert.*links followed/s)
  assert.ok(!overview.cols.includes('visitors'))
  assert.equal(overview.rows[0][overview.cols.indexOf('conversions')], 6)
  web.put('blog.example/', `<title>SECRET-TITLE</title>${tag(key)}${LINKS}`)
})

test('a click right before the page goes away is not lost, also on a slow network', async () => {
  web.delay = 400
  for (let i = 0; i < 5; i++) {
    const person = await web.person()
    const page = await person.newPage()
    await page.goto('http://news.example/plain')
    await page.click('#go')
    await ready(page)
    // The first view has no answer yet when the click comes.
    await page.click('#play')
    await page.waitForURL('**/play')
    // Closing the tab at once is the hardest case.
    await page.close()
    await web.until(all => all.filter(e => e.event === '/play').length === i + 1 && all.filter(e => e.event === '$pageview').length === i + 1, `round ${i}`)
    await wait(450)
    await person.close()
  }
  const answers = () => web.calls.filter(c => c.path === '/i').map(c => c.status)
  for (const end = Date.now() + 5_000; answers().includes(0) && Date.now() < end;) await wait(20)
  assert.ok(answers().every(status => status === 200), answers().join())
})

test('a view that did not come from the source again does not count for it', async () => {
  const site = await server.site('again', { id_mode: 'views' })
  web.put('blog.example/', `${tag(site)}<a id="other" href="/about">about</a>`)
  web.put('blog.example/about', `${tag(site)}<a id="home" href="/">home</a>`)
  const { person, page } = await arrive('/')
  await page.reload()
  await web.until(l => l.length === 2)
  await page.click('#other')
  await web.until(l => l.length === 3)
  await back(page)
  await web.until(l => l.length === 4)
  // Routes of an app with one page.
  await page.evaluate(() => { history.pushState({}, '', '/a?tab=1'); history.replaceState({}, '', '/a?tab=2'); history.pushState({}, '', '/a?tab=3#x') })
  await web.until(l => l.length === 5)
  await page.evaluate(() => history.pushState({}, '', '/b'))
  await web.until(l => l.length === 6)
  await back(page)
  const all = await web.until(l => l.length === 7)
  await wait(100)
  assert.equal(web.events.length, 7)
  assert.equal(new Set(all.map(e => e.view_id)).size, 7)
  assert.deepEqual(all.map(e => e.properties.$current_url), ['http://blog.example/?utm_campaign=spring&gclid=1', 'http://blog.example/', 'http://blog.example/about', 'http://blog.example/', 'http://blog.example/a', 'http://blog.example/b', 'http://blog.example/a'])
  const rows = await report('again', { kind: 'web', by: 'referrer' })
  assert.equal(rows.find(r => Object.values(r).includes('news.example')).views, 1, JSON.stringify(rows))
  assert.equal(rows.reduce((n, r) => n + r.views, 0), 7)
  await person.close()
})

test('a page the browser kept whole is a new view when it comes back', { skip: BROWSER === 'webkit' || BROWSER === 'firefox' }, async () => {
  web.put('blog.example/', `${tag(key)}<script>addEventListener('pageshow', e => { window.kept = e.persisted })</script><a id="other" href="/about">about</a>`)
  web.put('blog.example/about', `${tag(key)}<a id="home" href="/">home</a>`)
  const { person, page } = await arrive()
  await page.click('#other')
  await web.until(l => l.length === 2)
  await back(page)
  const all = await web.until(l => l.length === 3)
  assert.equal(await page.evaluate(() => window.kept), true, 'the counter must not keep a page out of the cache')
  assert.equal(all[2].properties.$referrer, 'http://blog.example')
  assert.notEqual(all[2].view_id, all[0].view_id)
  await person.close()
})

test('time is off by default. When it is on, only time in use counts', async () => {
  const { person, page } = await arrive()
  await page.mouse.move(5, 5)
  await wait(300)
  await page.goto('http://blog.example/play')
  await wait(200)
  assert.deepEqual(names(), ['$pageview'])
  await person.close()

  await web.fresh()
  const other = await web.person()
  const timed = await other.newPage()
  await timed.clock.install()
  await timed.goto('http://blog.example/timed')
  await ready(timed)
  await timed.mouse.move(50, 50)
  // The page moves by itself under a mouse that rests.
  await timed.evaluate(() => setInterval(() => scrollBy(0, 5), 500))
  // Somebody looks for 60 seconds, then leaves the desk for ten minutes with the page open.
  for (let i = 0; i < 11; i++) await timed.clock.runFor(60_000)
  await timed.mouse.move(90, 90)
  await timed.clock.runFor(10_000)
  // While WebKit unloads a page, Playwright's false `performance.now()` runs ahead of its false `Date`
  // by all the time that was made up. So there the page only hears that it goes away.
  if (BROWSER === 'webkit') await timed.evaluate(() => dispatchEvent(new Event('pagehide')))
  else await timed.goto('http://blog.example/play')
  const all = await web.until(l => l.filter(e => e.event === '$pageleave').length >= 2)
  await wait(100)
  const spent = web.events.filter(e => e.event === '$pageleave')
  assert.ok(spent.every(e => e.view_id === all[0].view_id))
  const total = spent.reduce((n, e) => n + e.properties.engaged_ms, 0)
  assert.ok(total >= 69_000 && total <= 73_000, `${total} ms in ${spent.length} reports`)
  await other.close()
})
