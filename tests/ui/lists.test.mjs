// What the lists of a site's page leave out: never a row that is larger than one they show, and they say how many.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { after, before, test } from 'node:test'
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { signIn } from './pages.mjs'

const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
let b, s, page

before(async () => {
  ;[b, s] = await Promise.all([Browser.start(), Server.start()])
  await s.login()
  page = await b.page()
  await signIn(page, s.url, OWNER, PASSWORD)
})

after(async () => {
  await b?.stop()
  await s?.remove()
})

const load = (path, from = '', event = '$pageview', properties = {}, view = crypto.randomUUID()) => ({
  event, view_id: view, uuid: crypto.randomUUID(), timestamp: new Date(Date.now() - 600_000).toISOString(),
  properties: { $lib: 'web', $current_url: `https://lists.example${path}`, $referrer: from && `https://${from}/`, ...properties },
})

/** Without an address nobody can tell who it was. */
async function send(key, events, address) {
  for (let i = 0; i < events.length; i += 500) {
    const r = await s.post('/batch/', { api_key: key, batch: events.slice(i, i + 500) }, { 'user-agent': AGENT, ...address && { 'x-forwarded-for': address } })
    assert.equal(r.status, 200, await r.text())
  }
}

/** The rows of the list below a tab or a title, as `[name, number]`, and what it says about the others. */
const list = name => page.run(`(() => {
  const label = [...document.querySelectorAll('.tabs label')].find(e => e.textContent === ${JSON.stringify(name)})
  const at = label ? label.parentElement.querySelectorAll('.tab')[[...label.parentElement.querySelectorAll('label')].indexOf(label)]
    : [...document.querySelectorAll('h3')].find(e => e.textContent === ${JSON.stringify(name)}).parentElement
  return { rows: [...at.querySelectorAll('tbody tr')].map(r => [r.cells[0].textContent.trim(), Number(r.cells[1].textContent.replaceAll(',', ''))]), more: at.querySelector('.more')?.textContent ?? '', text: at.textContent }
})()`)

test('where only some visitors are known, a list has the rows with the largest numbers', async () => {
  const key = await s.site('partly', { domains: ['lists.example'], goals: ['convert=buy'] })
  const from = Array.from({ length: 30 }, (_, i) => ({ name: `from-${i}.example.net`, path: `/page-${i}`, known: i % 5, loose: i * 7 % 11 }))
  from.push({ name: 'huge.example.org', path: '/huge', known: 0, loose: 60 })
  await send(key, from.flatMap(x => Array.from({ length: x.loose }, () => load(x.path, x.name))))
  let n = 0
  await Promise.all(from.flatMap(x => Array.from({ length: x.known }, () => send(key, [load(x.path, x.name)], `203.0.113.${++n}`))))

  await page.go(`${s.url}/sites/partly?from=7d`)
  assert.match(await page.text('main'), /Visitors or views/)
  const count = Object.fromEntries(from.flatMap(x => [[x.name, x.known + x.loose], [x.path, x.known + x.loose]]))
  const largest = from.map(x => x.known + x.loose).sort((a, b) => b - a)
  const seen = largest.filter(x => x > 0).length
  for (const name of ['Source', 'Page', 'First page']) {
    const { rows, more } = await list(name)
    assert.deepEqual(rows.map(r => r[1]), largest.slice(0, 10), name)
    for (const [what, number] of rows) assert.equal(number, count[what], what)
    assert.equal(more, `and ${seen - 10} more`, name)
  }
  // What the numbers are is said in full, on every screen and in a wide font too.
  for (const font of ['', 'Verdana, "DejaVu Sans", sans-serif']) {
    for (const width of [1440, 1101, 1024, 768, 390, 320]) {
      await page.look({ width })
      const heads = await page.run(`(() => {
        document.documentElement.style.fontFamily = ${JSON.stringify(font)}
        return [...document.querySelectorAll('.list thead th')].filter(e => e.getClientRects().length && e.textContent === 'Visitors or views').map(e => [e.scrollWidth - e.clientWidth, e.scrollHeight - e.clientHeight])
      })()`)
      assert.equal(heads.length, 4, 'three lists and the goals')
      for (const cut of heads) assert.ok(cut[0] <= 0 && cut[1] <= 0, `the title is cut by ${cut} px at ${width} in ${font || 'the font of the system'}`)
    }
  }
  await page.look()
  const live = await page.run(`[...document.querySelectorAll('.live-panel .list')].at(-1).innerText`)
  assert.match(live, /\/huge\s+60/)
  const { rows } = await s.op('query', { kind: 'web', sites: ['partly'], by: 'referrer', from: '7d', limit: 1 })
  assert.equal(rows[0][0], 'huge.example.org')
  assert.deepEqual(page.problems.splice(0), [])
})

test('where nobody is told apart a list is about views, also when somebody only sent how fast a page was', async () => {
  const key = await s.site('nameless', { domains: ['lists.example'] })
  const twice = Array.from({ length: 3 }, () => crypto.randomUUID())
  await send(key, [
    ...twice.flatMap(view => [load('/twice', '', '$pageview', {}, view), load('/twice', '', '$pageview', {}, view), load('/no-view', '', 'click', {}, view)]),
    ...Array.from({ length: 5 }, () => load('/once')),
  ])
  await send(key, [load('/once', '', '$web_vitals')], '203.0.113.200')
  await page.go(`${s.url}/sites/nameless?from=7d`)
  assert.doesNotMatch(await page.text('main'), /Visitors or views/)
  const { rows, more } = await list('Page')
  assert.deepEqual([rows, more], [[['/twice', 6], ['/once', 5]], ''])
  assert.match(await page.run(`[...document.querySelectorAll('.live-panel .list')].at(-1).innerText`), /\/twice\s+6\s+\/once\s+5/)
  assert.deepEqual(page.problems.splice(0), [])
})

test('a goal has its sources also when more than a thousand others are larger', async () => {
  const key = await s.site('many-sources', { id_mode: 'views', domains: ['lists.example'], goals: ['convert=buy'] })
  const view = crypto.randomUUID()
  await send(key, [
    ...Array.from({ length: 2_200 }, (_, i) => load('/', `from-${i % 1_100}.example.net`)),
    ...['$pageview', 'buy'].map(event => load('/', 'niche.example.org', event, {}, view)),
  ])
  await page.go(`${s.url}/sites/many-sources?from=7d`)
  const found = await list('Sources of @convert')
  assert.deepEqual(found.rows, [['niche.example.org', 1]], found.text)
  assert.match(found.text, /of 1$/)
  assert.equal((await list('Source')).more, 'and 1,091 more')
  assert.deepEqual(page.problems.splice(0), [])
})

test('pages that only sent their time are not among those a list leaves out', async () => {
  const key = await s.site('only-time', { id_mode: 'views', domains: ['lists.example'] })
  await send(key, [
    ...Array.from({ length: 1_100 }, (_, i) => load(`/page-${i}`)),
    ...Array.from({ length: 30 }, (_, i) => load(`/left-${i}`, '', '$pageleave', { engaged_ms: 4_000 })),
  ])
  await page.go(`${s.url}/sites/only-time?from=7d`)
  const { rows, more } = await list('Page')
  assert.deepEqual([rows.length, more], [10, 'and 1,090 more'])
  assert.deepEqual(page.problems.splice(0), [])
})

test('a goal counts on the day it happened, in every number and list, also when the visit began the day before', async () => {
  const day = 86_400_000, midnight = Math.floor(Date.now() / day) * day - 3 * day
  const [before, after] = [midnight - day, midnight].map(t => new Date(t).toISOString().slice(0, 10))
  for (const mode of ['views', 'persistent']) {
    const site = `late-${mode}`, key = await s.site(site, { id_mode: mode, domains: ['lists.example'], tz: 'UTC', goals: ['convert=buy'] })
    await send(key, Array.from({ length: 10 }, (_, i) => {
      const view = crypto.randomUUID(), from = i < 6 ? 'large.example.org' : 'small.example.org'
      const who = mode === 'views' ? {} : { distinct_id: crypto.randomUUID(), session_id: crypto.randomUUID() }
      const at = (event, ms) => ({ ...load('/', from, event, {}, view), ...who, timestamp: new Date(midnight + ms).toISOString() })
      // Ten come before midnight. One reaches the goal at once and five after midnight.
      return [at('$pageview', -20_000), ...i === 9 ? [at('buy', -5_000)] : [], ...i < 5 ? [at('buy', 20_000)] : []]
    }).flat())
    for (const [date, reached, from, share, of] of [[before, 1, 'small.example.org', '25.0%', 'of 4'], [after, 5, 'large.example.org', '–', '']]) {
      const what = `${mode} on ${date}`, range = { sites: [site], from: date, to: date }
      const ask = async (q, col) => { const a = await s.op('query', { ...range, events: ['@convert'], ...q }); return a.rows.map(r => r[a.cols.indexOf(col)]).filter(n => n) }
      assert.deepEqual(await ask({ kind: 'web' }, 'converted'), [reached], what)
      assert.deepEqual(await ask({ kind: 'web', by: 'referrer' }, 'converted'), [reached], what)
      assert.deepEqual(await ask({ kind: 'trend', measure: 'conversions', interval: 'total' }, 'conversions'), [reached], what)
      const all = await s.op('overview', range)
      assert.equal(all.rows[0][all.cols.indexOf('conversions')], reached, what)

      await page.go(`${s.url}/sites/${site}?from=${date}&to=${date}`)
      const shown = await page.run(`({
        number: [...document.querySelectorAll('.stat')].find(e => e.textContent.includes('@convert')).querySelector('strong').textContent,
        goal: document.querySelector('.goals tbody td').textContent,
        sources: [...document.querySelectorAll('.goals-panel .pair > :last-child tbody tr')].map(r => [...r.cells].map(c => c.textContent.trim())),
      })`)
      assert.deepEqual(shown, { number: String(reached), goal: String(reached), sources: [[from, String(reached), of]] }, what)
      // A day with nothing but a goal of a site that counts views looks like one of a backend, which has no lists.
      if (mode === 'views' && date === after) continue
      const rows = await page.run(`[...[...document.querySelectorAll('.tab')].find(e => e.querySelector('thead th')?.textContent === 'Source').querySelectorAll('tbody tr')].map(r => [...r.cells].map(c => c.textContent.trim()))`)
      assert.deepEqual(rows.filter(r => r[2] !== '0').map(r => [r[0], ...r.slice(2)]), [[from, String(reached), share]], what)
    }
  }
  assert.deepEqual(page.problems.splice(0), [])
})
