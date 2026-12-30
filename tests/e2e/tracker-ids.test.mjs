// The browser counter in the modes that tell visitors apart: what is stored when, and who is counted.
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { Server, wait } from './lib/server.mjs'
import { Web, ready, tag } from './lib/browser.mjs'

let server, web
const key = {}

before(async () => {
  server = await Server.start()
  await server.login()
  web = await Web.open(server)
  for (const mode of ['persistent', 'consent', 'cookieless']) {
    key[mode] = await server.site(mode, { id_mode: mode, goals: ['convert=/play'] })
    for (const where of ['/', '/two', '/three', '/play']) web.put(`${mode}.example${where}`, `${tag(key[mode], 'data-release="1.2.0"')}<a id="play" href="/play">play</a>`)
  }
})
after(async () => {
  await web?.close()
  await server?.remove()
})
beforeEach(() => web.fresh())

const count = async (site, measure, event = '$pageview', more = {}) => {
  const a = await server.op('query', { sites: [site], kind: 'trend', measure, events: [event], interval: 'total', ...more })
  return a.rows[0]?.at(-1) ?? 0
}
const visits = async site => {
  const a = await server.op('query', { sites: [site], kind: 'sessions', interval: 'total' })
  return a.rows[0][a.cols.findIndex(c => /sessions|visits/.test(c))]
}
const views = n => web.until(all => all.filter(e => e.event === '$pageview').length === n, `${n} views`)
const stored = page => page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage }, cookie: document.cookie }))
const nothing = { local: {}, session: {}, cookie: '' }

test('persistent: one visitor and one visit over pages and tabs, with nothing in cookies', async () => {
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://persistent.example/')
  await views(1)
  await page.goto('http://persistent.example/two')
  await views(2)
  const tab = await person.newPage()
  await tab.goto('http://persistent.example/three')
  await views(3)
  await tab.click('#play')
  const all = await web.until(l => l.some(e => e.event === '/play') && l.filter(e => e.event === '$pageview').length === 4)
  assert.equal(new Set(all.map(e => e.distinct_id)).size, 1)
  assert.equal(new Set(all.map(e => e.session_id)).size, 1)
  assert.equal(new Set(all.map(e => e.uuid)).size, all.length)
  assert.ok(all.every(e => e.release === '1.2.0'))
  const kept = await stored(tab)
  assert.deepEqual(Object.keys(kept.local), ['bh_' + key.persistent])
  assert.deepEqual([kept.session, kept.cookie], [{}, ''])
  // 31 minutes later it is a new visit of the same visitor.
  await tab.evaluate(name => {
    const me = JSON.parse(localStorage[name])
    me.last -= 31 * 60_000
    localStorage[name] = JSON.stringify(me)
  }, 'bh_' + key.persistent)
  await tab.goto('http://persistent.example/')
  await views(5)
  const last = web.events.filter(e => e.event === '$pageview').at(-1)
  assert.equal(last.distinct_id, all[0].distinct_id)
  assert.notEqual(last.session_id, all[0].session_id)
  await person.close()
  const other = await web.person()
  await (await other.newPage()).goto('http://persistent.example/')
  await views(6)
  await other.close()
  assert.equal(await count('persistent', 'users'), 2)
  assert.equal(await count('persistent', 'events'), 6)
  assert.equal(await visits('persistent'), 3)
})

test('a login joins what came before it, and a logout makes the next person somebody else', async () => {
  const site = await server.site('members', { id_mode: 'persistent' })
  web.put('members.example/', tag(site))
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://members.example/')
  await views(1)
  await page.evaluate(() => {
    bloodhog.identify('ann', { plan: 'pro' })
    bloodhog.identify('ann')
    bloodhog.group('company', 7)
    bloodhog.capture('saved', { size: 3 })
  })
  let all = await web.until(l => l.some(e => e.event === 'saved'))
  assert.equal(all.filter(e => e.event === '$identify').length, 1)
  const saved = all.find(e => e.event === 'saved')
  assert.equal(saved.distinct_id, 'ann')
  assert.deepEqual(saved.groups, { company: '7' })
  // The next page still knows.
  await page.reload()
  await views(2)
  assert.equal(web.events.at(-1).distinct_id, 'ann')
  await page.evaluate(() => { bloodhog.reset(); bloodhog.capture('opened') })
  all = await web.until(l => l.some(e => e.event === 'opened'))
  const next = all.at(-1)
  assert.ok(next.distinct_id !== 'ann' && next.distinct_id !== all[0].distinct_id && !next.groups)
  assert.equal(await count('members', 'users', '$pageview'), 1)
  assert.equal(await count('members', 'users', 'opened'), 1)
  const people = await server.op('query', { sites: ['members'], kind: 'trend', measure: 'users', events: [], interval: 'total' })
  assert.equal(people.rows[0].at(-1), 2)
  await person.close()
})

test('consent: nothing is stored before a yes, a no takes everything away again', async () => {
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://consent.example/')
  await views(1)
  await page.goto('http://consent.example/two')
  await views(2)
  assert.deepEqual(await stored(page), nothing)
  for (const e of web.events) for (const field of ['distinct_id', 'device_id', 'session_id', 'consent']) assert.equal(e[field], undefined, `${field} of ${e.event} at ${e.properties.$current_url}`)

  await page.evaluate(() => { bloodhog.consent(true); bloodhog.capture('agreed') })
  let all = await web.until(l => l.some(e => e.event === 'agreed'))
  const agreed = all.at(-1)
  assert.ok(agreed.device_id && agreed.session_id && agreed.consent === true)
  assert.equal(all.filter(e => e.event === '$pageview').length, 2, 'a yes is not another view')
  await page.goto('http://consent.example/three')
  await views(3)
  assert.equal(web.events.at(-1).device_id, agreed.device_id)

  const tab = await person.newPage()
  await tab.goto('http://consent.example/')
  await views(4)
  await page.evaluate(() => { bloodhog.capture('never sent'); bloodhog.consent(false); bloodhog.identify('ann'); bloodhog.capture('refused') })
  all = await web.until(l => l.some(e => e.event === 'refused'))
  const refused = all.at(-1)
  assert.ok(!refused.distinct_id && !refused.device_id && !refused.session_id && refused.consent === false)
  assert.ok(!all.some(e => e.event === 'never sent'))
  // The other tab was open all the time and must not bring the id back.
  await tab.evaluate(() => bloodhog.capture('elsewhere'))
  all = await web.until(l => l.some(e => e.event === 'elsewhere'))
  assert.equal(all.at(-1).device_id, undefined)
  await page.close()
  await tab.goto('http://consent.example/two')
  await views(5)
  assert.deepEqual(await stored(tab), nothing)
  await person.close()
})

test('persistent: a no is remembered, and nothing but the no', async () => {
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://persistent.example/')
  await views(1)
  await page.evaluate(() => bloodhog.consent(false))
  await page.goto('http://persistent.example/two')
  await views(2)
  assert.equal(web.events.at(-1).distinct_id, undefined)
  assert.deepEqual((await stored(page)).local, { ['bh_' + key.persistent]: '{"yes":false}' })
  await person.close()
})

test('Global Privacy Control: nothing is stored until the visitor says yes', async () => {
  const person = await web.person({ extraHTTPHeaders: { 'sec-gpc': '1' } })
  await person.addInitScript(() => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true, configurable: true }))
  const page = await person.newPage()
  await page.goto('http://persistent.example/')
  await views(1)
  assert.deepEqual(await stored(page), nothing)
  assert.equal(web.events[0].distinct_id, undefined)
  await page.evaluate(() => bloodhog.consent(true))
  await page.goto('http://persistent.example/two')
  await views(2)
  assert.ok(web.events.at(-1).distinct_id)
  await person.close()
})

test('cookieless: nothing is stored, also after a yes, and one browser is one visitor for the day', async () => {
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://cookieless.example/')
  await views(1)
  await page.evaluate(() => bloodhog.consent(true))
  await page.goto('http://cookieless.example/two')
  await views(2)
  assert.deepEqual(await stored(page), nothing)
  assert.ok(web.events.every(e => !e.distinct_id && !e.device_id && !e.session_id))
  assert.equal(await count('cookieless', 'users'), 1)
  assert.equal(await visits('cookieless'), 1)
  await person.close()
})

test('errors, marked elements and forms', async () => {
  const site = await server.site('app', { id_mode: 'persistent' })
  web.put('app.example/', `${tag(site)}
    <button id="buy" data-bh-event="buy" data-bh-plan="pro"><i id="in">buy</i></button>
    <form id="form" data-bh-event="joined" data-bh-from="footer" action="/thanks"><input id="mail" name="mail" value="ada@example.com"><button id="join">join</button></form>
    <script>
      function broken() { throw new TypeError('cannot read item 12') }
      function rejects() { Promise.reject(new Error('refused')) }
    </script>`)
  web.put('app.example/thanks', 'thanks')
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://app.example/')
  await ready(page)
  await page.click('#in')
  // A click into a marked form is not yet a submit.
  await page.click('#mail')
  await page.evaluate(() => {
    setTimeout(() => broken())
    setTimeout(() => broken(), 5)
    rejects()
    bloodhog.error('just text', { step: 'pay' })
    window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop completed with undelivered notifications.' }))
    const circle = {}
    circle.self = circle
    bloodhog.capture('circle', circle)
    bloodhog.capture('after', { n: 1n })
    bloodhog.capture('fine')
  })
  let all = await web.until(l => l.some(e => e.event === 'fine'))
  assert.deepEqual(all.map(e => e.event).sort(), ['$exception', '$exception', '$exception', '$pageview', 'buy', 'fine'])
  const failures = all.filter(e => e.event === '$exception').map(e => e.properties.$exception_list[0])
  const thrown = failures.find(f => f.type === 'TypeError')
  assert.equal(thrown.value, 'cannot read item 12')
  assert.equal(thrown.mechanism.handled, false)
  assert.equal(thrown.stacktrace.frames.at(-1).function, 'broken')
  assert.equal(thrown.stacktrace.frames.at(-1).filename, 'http://app.example/')
  assert.ok(thrown.stacktrace.frames.at(-1).lineno > 1)
  assert.ok(failures.some(f => f.value === 'refused') && failures.some(f => f.value === 'just text' && f.mechanism.handled))
  await page.click('#join')
  await page.waitForURL('**/thanks*')
  all = await web.until(l => l.some(e => e.event === 'joined'))
  assert.equal(all.find(e => e.event === 'joined').properties.from, 'footer')
  assert.ok(!JSON.stringify(all.filter(e => e.event === 'joined')).includes('ada@'))
  const groups = await server.op('query', { sites: ['app'], kind: 'errors' })
  assert.equal(groups.rows.length, 3, JSON.stringify(groups.rows))
  await person.close()
})

test('calls made before the script arrives are kept, and data-manual leaves views to the page', async () => {
  const site = await server.site('manual', { id_mode: 'persistent' })
  web.put('manual.example/', `<script>window.bloodhog = window.bloodhog || []; bloodhog.push(['identify', 'ann']); bloodhog.push(['capture', 'early', { n: 1 }]); bloodhog.push(['nonsense'])</script>${tag(site, 'data-manual')}`)
  const person = await web.person()
  const page = await person.newPage()
  await page.goto('http://manual.example/?utm_source=news.example')
  let all = await web.until(l => l.some(e => e.event === 'early'))
  assert.equal(all.find(e => e.event === 'early').distinct_id, 'ann')
  await page.evaluate(() => { history.pushState({}, '', '/x'); bloodhog.page() })
  all = await views(1)
  await wait(50)
  assert.equal(all.filter(e => e.event === '$pageview').length, 1)
  // The script in the page twice counts once.
  await page.evaluate(src => new Promise(r => { const s = document.createElement('script'); s.src = src; s.onload = r; document.head.append(s) }), `http://stats.example/t.js?k=${site}`)
  await page.evaluate(() => bloodhog.page())
  await views(2)
  assert.deepEqual(person.trouble, [])
  await person.close()
})
