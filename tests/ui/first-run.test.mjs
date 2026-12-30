// The way from a new server to an answer for an agent, as one person walks it: the setup token of the log,
// a site that counts views only, its snippet in a page on another port, a view with its source, a click on
// the play link, a token, and the same question over MCP. Every number is compared with a count made here.
import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, test } from 'node:test'
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { openRow } from './pages.mjs'

const GAME = 'tinygame.example', NEWS = 'news.example', FORUM = 'forum.example'
let b, s, page, web, port, tag, token
/** What happened in the test page: views by the site they came from, and clicks on the play link. */
const truth = { views: {}, plays: {} }
const sum = o => Object.values(o).reduce((n, x) => n + x, 0)
const add = (o, k) => { o[k] = (o[k] ?? 0) + 1 }

before(async () => {
  ;[b, s] = await Promise.all([
    Browser.start({ hosts: [GAME, NEWS, FORUM] }),
    // Without a token in the settings, the server makes one and writes it to its log.
    Server.start({ env: { BLOODHOG_SETUP_TOKEN: undefined } }),
  ])
  web = http.createServer((req, res) => {
    const host = req.headers.host.split(':')[0]
    const body = host === NEWS || host === FORUM ? `<a id="go" href="http://${GAME}:${port}/">a tiny game</a>`
      : req.url === '/play' ? '<title>the game, without the snippet</title>'
        : `<!doctype html><html><head><title>Tiny game</title>${tag}</head><body><a id="play" href="/play">Play</a></body></html>`
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body)
  })
  await new Promise(r => web.listen(0, '127.0.0.1', r))
  port = web.address().port
  page = await b.page()
})

after(async () => {
  await b?.stop()
  await s?.remove()
  web?.closeAllConnections()
  web?.close()
})

const clean = p => assert.deepEqual(p.problems.splice(0), [])
const main = () => page.text('main')

/** Until the server counts everything that happened so far. A slow machine needs a moment, and a page that is closed
    before its event was sent takes the event with it. */
async function arrived() {
  const wants = sum(truth.views) + sum(truth.plays)
  const ask = { kind: 'trend', sites: ['tiny-game'], measure: 'events', interval: 'total' }
  await page.until(`fetch('/api/v1/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(ask))} })
    .then(r => r.json()).then(a => a.rows?.[0]?.at(-1) >= ${wants})`, 15_000)
}

/** Somebody new, with an empty cache, who comes to the game from `from` and may play. */
async function visit(from, plays) {
  const p = await b.page({ person: true })
  try {
    await p.go(from ? `http://${from}:${port}/` : `http://${GAME}:${port}/`)
    if (from) await p.after(() => p.click('#go'))
    await p.until('window.bloodhog?.capture')
    add(truth.views, from ?? '')
    if (plays) {
      await p.after(() => p.click('#play'))
      assert.equal(await p.run('location.pathname'), '/play')
      add(truth.plays, from ?? '')
    }
    assert.deepEqual((await p.send('Network.getCookies')).cookies, [], 'views mode leaves no cookie')
    assert.equal(await p.run('localStorage.length + sessionStorage.length'), 0)
    p.problems = p.problems.filter(x => !x.includes('favicon.ico'))
    clean(p)
    await arrived()
  } finally { p.close() }
}

/** The rows of the list under a heading of the site page: [name, numbers...]. */
const list = (title, tab = 0) => page.run(`(() => {
  const panel = [...document.querySelectorAll('main section, main .panel')].find(e => e.querySelector('h2')?.textContent === ${JSON.stringify(title)})
  const box = panel.querySelectorAll('.tab')[${tab}] ?? panel
  return [...box.querySelectorAll('tbody tr')].map(r => [...r.cells].map(c => c.textContent.trim()))
})()`)
const stat = name => page.run(`[...document.querySelectorAll('.stat')].find(e => e.querySelector('.name').textContent === ${JSON.stringify(name)})?.querySelector('strong').textContent ?? null`)

test('the setup token of the log makes the first user and leads to the first site', async () => {
  const setup = /setup token (\S+)/.exec(s.log)[1]
  await page.go(s.url)
  assert.equal(await page.run('location.pathname'), '/setup')
  await page.fill('input[name=token]', setup)
  await page.fill('input[name=email]', OWNER)
  await page.fill('input[name=password]', PASSWORD)
  await page.after(() => page.click('main form button'))
  assert.match(await page.text('h1'), /first site/i)
  await page.fill('input[name=name]', 'Tiny Game')
  await page.fill('input[name=domain]', GAME)
  await page.click('input[value=views]')
  await page.after(() => page.click('main form .button'))
  assert.match(await page.text('h1'), /^Tiny Game$/)
  tag = await page.text('.copy pre')
  assert.ok(tag.trim().includes(`("${s.url}/t.js?k=bhp_`), tag)
  assert.match(await page.text('.wait'), /Waiting for the first event/)
  clean(page)
})

test('a try on localhost shows up as development, and not among the real numbers', async () => {
  const p = await b.page({ person: true })
  await p.go(`http://localhost:${port}/`)
  await page.until(`document.querySelector('.wait.done')`, 9_000)
  assert.match(await page.text('.wait'), /The first event is here in Development/)
  await page.after(() => page.click('.wait .button'))
  assert.equal(await page.run(`new URLSearchParams(location.search).get('env')`), 'dev')
  assert.equal(await stat('Views'), '1')
  await page.go(`${s.url}/sites/tiny-game`)
  assert.match(await main(), /No event has arrived yet[\s\S]*data in Development/)
  p.close()
  clean(page)
})

test('a view appears with its source, and a click on the play link counts for that source', async () => {
  // The old address of the install page still leads there.
  await page.go(`${s.url}/sites/tiny-game/install`)
  await openRow(page, 'goal-new')
  await page.fill('#goal-new input[name=goal]', 'convert')
  await page.fill('#goal-new input[name=event]', '/play')
  await page.after(() => page.click('#goal-new .button'))
  assert.match(await page.text('#goal-convert'), /Saved\. Open pages count it within 10 minutes/)

  await visit(NEWS, false)
  await page.go(`${s.url}/sites/tiny-game`)
  assert.equal(await stat('Views'), '1')
  assert.equal(await stat('@convert'), '0')
  assert.deepEqual((await list('Where they come from', 1)).map(r => r.slice(0, 3)), [[NEWS, '1', '0']])

  // The panel at the end of the page follows by itself.
  await visit(NEWS, true)
  await page.until(`[...document.querySelectorAll('.live tr')].some(r => r.innerText.includes('/play'))`, 14_000)
  for (const [from, plays] of [[NEWS, true], [NEWS, false], [FORUM, true], [FORUM, false], [null, false], [null, true]]) await visit(from, plays)

  await page.go(`${s.url}/sites/tiny-game`)
  assert.equal(await stat('Views'), String(sum(truth.views)))
  assert.equal(await stat('@convert'), String(sum(truth.plays)))
  const rows = await list('Where they come from', 1)
  for (const from of [NEWS, FORUM]) assert.deepEqual(rows.find(r => r[0] === from)?.slice(1, 3), [String(truth.views[from]), String(truth.plays[from])], JSON.stringify(rows))
  assert.deepEqual(rows.find(r => r[0].startsWith('Direct'))?.slice(1, 3), [String(truth.views['']), String(truth.plays[''])], JSON.stringify(rows))
  assert.equal(rows.reduce((n, r) => n + Number(r[1]), 0), sum(truth.views))
  assert.doesNotMatch(await main(), /visitor|people/i)
  clean(page)
})

test('an agent gets a token from the page and the same numbers over MCP', async () => {
  await page.go(`${s.url}/settings/account?open=token`)
  await page.fill('#token input[name=name]', 'My agent')
  await page.after(() => page.click('#token .button'))
  token = /bh_[\w-]+/.exec(await page.text('.once'))[0]
  const mcp = async (method, params) => {
    const r = await s.post('/mcp', { jsonrpc: '2.0', id: 1, method, params }, { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' })
    const text = await r.text()
    assert.equal(r.status, 200, text)
    return JSON.parse(text.startsWith('{') ? text : /^data: (.*)$/m.exec(text)[1]).result
  }
  const names = (await mcp('tools/list')).tools.map(t => t.name)
  assert.ok(names.includes('overview') && names.includes('query'), names.join())
  assert.ok(!names.includes('sites_write'), 'the usual token changes nothing')

  const ask = async (name, args) => {
    const r = await mcp('tools/call', { name, arguments: args })
    assert.ok(!r.isError, r.content[0].text)
    // Rows of a compact table, after its heading.
    return r.content[0].text.split('\n').filter(l => l.includes('|')).map(l => l.split('|'))
  }
  const cell = (rows, first, col) => rows.find(r => r[0] === first)?.[rows[0].indexOf(col)]
  const all = await ask('overview', {})
  assert.equal(cell(all, 'tiny-game', 'views'), String(sum(truth.views)), JSON.stringify(all))
  assert.equal(cell(all, 'tiny-game', 'conversions'), String(sum(truth.plays)), JSON.stringify(all))

  const question = { kind: 'trend', sites: ['tiny-game'], measure: 'events', by: 'referrer', interval: 'total' }
  const views = await ask('query', { ...question, events: ['$pageview'] })
  const plays = await ask('query', { ...question, events: ['@convert'] })
  for (const from of [NEWS, FORUM]) {
    assert.equal(views.find(r => r[0] === from)?.at(-1), String(truth.views[from]), JSON.stringify(views))
    assert.equal(plays.find(r => r[0] === from)?.at(-1), String(truth.plays[from]), JSON.stringify(plays))
  }
  // What a site without visitors cannot say is refused with the reason, not answered with a zero.
  const refused = await mcp('tools/call', { name: 'query', arguments: { kind: 'retention', sites: ['tiny-game'], events: ['$pageview'] } })
  assert.ok(refused.isError && /views/.test(refused.content[0].text), refused.content[0].text)
  clean(page)
})
