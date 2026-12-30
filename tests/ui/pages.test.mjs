// Drives the pages in a real Chrome, as somebody who uses them. Run it with scripts/ui.sh.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { OWNER, PASSWORD, SETUP, Server, wait } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { openRow, PAGES, signIn, STICKS_OUT, UNCLEAR } from './pages.mjs'
import { COUNTRY, seed } from './seed.mjs'

let b, s, keys, page

before(async () => {
  ;[b, s] = await Promise.all([Browser.start(), Server.start({ env: COUNTRY })])
  await s.login()
  keys = (await seed(s.url, s.token, { days: 60 })).keys
  page = await b.page()
  await signIn(page, s.url, OWNER, PASSWORD)
})

after(async () => {
  await b?.stop()
  await s?.remove()
})

const event = (key, name, properties = {}, more = {}) => s.post('/v1/events', { batch: [{ event: name, distinct_id: 'visitor-of-a-test', properties, ...more }] }, { authorization: `Bearer ${key}` })
const clean = p => { const all = p.problems.splice(0); assert.deepEqual(all, []) }

test('from the setup token to the first event of a new site', async () => {
  const fresh = await Server.start()
  const p = await b.page()
  try {
    await p.go(`${fresh.url}/sites/anything`)
    assert.equal(await p.run('location.pathname'), '/setup')
    const fill = async token => {
      await p.run(`for (const e of document.querySelectorAll('form input:not([type=hidden])')) e.value = ''`)
      await p.fill('input[name=token]', token)
      await p.fill('input[name=email]', OWNER)
      await p.fill('input[name=password]', PASSWORD)
      await p.after(() => p.click('main form button'))
    }
    await fill('a-wrong-setup-token')
    assert.match(await p.text('.note.bad'), /setup token/i)
    assert.equal(await p.run(`document.querySelector('input[name=email]').value`), OWNER, 'what was typed is kept')
    assert.equal(await p.run(`document.querySelector('input[name=password]').value`), '')
    p.problems.length = 0
    await fill(SETUP)
    assert.match(await p.text('h1'), /first site/i)

    // A name that gives no id is refused with a way out.
    await p.fill('input[name=name]', '—')
    await p.after(() => p.click('main form .button'))
    assert.match(await p.text('.tell.bad'), /Choose the id yourself/)
    assert.equal(await p.run(`document.querySelector('input[name=slug]').checkVisibility()`), true)
    p.problems.length = 0
    await p.run(`document.querySelector('input[name=name]').value = ''`)
    await p.fill('input[name=name]', 'My <b>app</b>')
    await p.fill('input[name=domain]', 'app.example')
    await p.click('input[value=cookieless]')
    await p.after(() => p.click('main form .button'))
    assert.match(await p.text('h1'), /^My <b>app<\/b>$/)
    const [tag, plain, snippet] = await p.run(`[...document.querySelectorAll('.copy pre')].map(e => e.textContent.trim())`)
    const key = /bhp_[\w-]+/.exec(tag)[0]
    assert.equal(tag, `<script referrerpolicy="no-referrer">(async u=>{try{await fetch(u,{referrerPolicy:"no-referrer"});await import(u)}catch{}})("${fresh.url}/t.js?k=${key}")</script>`)
    assert.equal(plain, `<script async crossorigin="anonymous" referrerpolicy="no-referrer" src="${fresh.url}/t.js?k=${key}"></script>`, 'for sites that allow no inline script')
    assert.ok(snippet.includes(`posthog.init('${key}'`) && snippet.includes(`api_host: '${fresh.url}'`), snippet)
    assert.match(await p.text('.wait'), /Waiting for the first event/)

    const sent = await fresh.post('/i', { api_key: key, event: 'job_finished', distinct_id: 'user-1' })
    assert.equal(sent.status, 200)
    await p.until(`document.querySelector('.wait.done')`, 9_000)
    assert.match(await p.text('.wait'), /first event is here/)
    // It has its answer, so it stops asking.
    const asked = `performance.getEntriesByType('resource').filter(e => e.name.includes('/ui/wait/')).length`
    const n = await p.run(asked)
    await wait(4_600)
    assert.equal(await p.run(asked), n)
    await p.after(() => p.click('.wait .button'))
    assert.match(await p.text('.stats'), /Events\s*1/)
    clean(p)
  } finally {
    p.close()
    await fresh.remove()
  }
})

test('the sign-in has the typefaces of the website, and the hog looks away while a password is typed', async () => {
  const p = await b.page({ width: 390, height: 844 })
  await p.go(`${s.url}/login`)
  assert.deepEqual(await p.run(`document.fonts.ready.then(f => [...f].filter(x => x.status === 'loaded').map(x => x.family).sort())`), ['Bagel', 'Familjen'])
  const eyes = () => p.run(`['.eyes', '.lids'].map(e => getComputedStyle(document.querySelector('.hog ' + e)).opacity)`)
  assert.equal(await p.run('document.activeElement.name'), 'email')
  assert.deepEqual(await eyes(), ['1', '0'])
  await p.run(`document.querySelector('input[type=password]').focus()`)
  assert.deepEqual(await eyes(), ['0', '1'])
  assert.deepEqual(await p.run(STICKS_OUT), [])
  clean(p)
  p.close()
})

test('every page fits wide and narrow, names its fields and breaks no rule of its policy', async () => {
  // Once more with letters as wide as on Linux, where it is narrow.
  for (const [width, wide] of [[1440], [1280], [1024], [768], [390], [360], [320], [390, true], [320, true]]) {
    await page.wide(wide ?? false)
    await page.look({ width })
    for (const [name, where] of PAGES) {
      await page.go(s.url + where)
      assert.equal(await page.run('location.pathname'), where.split('?')[0], 'still signed in')
      assert.deepEqual(await page.run(STICKS_OUT), [], `${name} at ${width}${wide ? ' with wide letters' : ''}`)
      if (width === 1440) assert.deepEqual(await page.run(UNCLEAR), [], name)
      if (name === 'not-found') page.problems.length = 0
    }
  }
  await page.wide(false)
  await page.look()
  clean(page)
})

test('a table that goes on beyond its box fades out there, until its end is in view', async () => {
  // How far the picture of each table fades at its left and right edge.
  const fades = `[...document.querySelectorAll('.scroll')].filter(e => e.getClientRects().length).map(e => {
    const style = getComputedStyle(e)
    return { hidden: e.scrollWidth - e.clientWidth, masked: style.maskImage !== 'none', left: parseFloat(style.getPropertyValue('--left')) || 0, right: parseFloat(style.getPropertyValue('--right')) || 0 }
  })`
  for (const [where, least] of [['/reports?kind=retention&site=fieldnotes&e=$pageview&interval=day', 1], ['/sites/fieldnotes/settings', 0], ['/sites/fieldnotes', 0]]) {
    await page.look({ width: 390 })
    await page.go(s.url + where)
    const start = await page.run(fades)
    const wide = start.filter(x => x.hidden > 1)
    assert.ok(wide.length >= least, `${where} has a table to scroll`)
    for (const x of start) assert.ok(x.hidden > 1 ? x.masked && x.right >= 20 && x.left === 0 : x.right === 0, `${where}: ${JSON.stringify(x)}`)
    await page.run(`document.querySelectorAll('.scroll').forEach(e => e.scrollTo(1e6, 0))`)
    await page.run(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))`)
    for (const x of await page.run(fades)) if (x.hidden > 1) assert.ok(x.right < 1 && x.left >= 20, `${where} at its end: ${JSON.stringify(x)}`)
  }
  await page.look()
  await page.go(`${s.url}/reports?kind=retention&site=fieldnotes&e=$pageview&interval=day`)
  for (const x of await page.run(fades)) assert.ok(x.hidden <= 1 && x.right === 0, JSON.stringify(x))
})

test('the domain of a site opens it in a new tab, from its page and from the overview', async () => {
  const link = `(e => e && [e.protocol, e.target, e.rel, e.firstChild.textContent === e.host + e.pathname.replace(/\\/$/, '')])`
  for (const where of ['/sites/fieldnotes', '/?view=table']) {
    await page.go(s.url + where)
    assert.deepEqual(await page.run(`${link}(document.querySelector('main a.out'))`), ['https:', '_blank', 'noopener noreferrer', true], where)
  }
  clean(page)
})

test('retention of everybody is empty for periods that no group has finished', async () => {
  // Sixty days of traffic in a range of twelve months: most weeks are from before the first event.
  await page.go(`${s.url}/reports?kind=retention&site=fieldnotes&e=$pageview&interval=week&from=365d`)
  const [head, all, ...groups] = await page.run(`[...document.querySelector('table.heat').rows].map(r => [...r.cells].map(c => c.textContent.trim()))`)
  assert.equal(all[0], 'Everybody')
  assert.ok(groups.length >= 2 && head.length >= 3, 'there is something to weigh')
  for (let i = 2; i < head.length; i++) {
    const over = groups.filter(g => /%$/.test(g[i]))
    assert.ok(over.length, `${head[i]} is there although no group has finished it`)
    assert.match(all[i], /%$/)
  }
  clean(page)
})

test('every range can be read and pressed on the narrowest phone', async () => {
  for (const wide of [false, true]) {
    await page.wide(wide)
    for (const width of [620, 430, 390, 375, 360, 320]) {
      await page.look({ width })
      for (const where of ['/', '/sites/fieldnotes?from=365d', '/settings']) {
        await page.go(s.url + where)
        const cut = await page.run(`[...document.querySelectorAll('.seg a')].filter(e => e.getClientRects().length).filter(e => {
          const r = document.createRange(), box = e.closest('.seg').getBoundingClientRect()
          r.selectNodeContents(e)
          const text = r.getBoundingClientRect()
          return text.right > box.right - 2 || text.left < box.left + 2 || e.scrollWidth > e.clientWidth
        }).map(e => e.innerText)`)
        assert.deepEqual(cut, [], `${where} at ${width}${wide ? ' in a wide font' : ''}`)
      }
    }
  }
  await page.wide(false)
  await page.look()
})

test('a site that counts views never speaks of visitors and has no report it cannot answer', async () => {
  await page.go(`${s.url}/sites/ferry-times`)
  const text = await page.text('main')
  assert.doesNotMatch(text, /visitor|bounce|visits|people/i)
  assert.match(text, /Views\s+[\d,]{4,}/)
  assert.match(text, /Views per day/)
  await page.go(`${s.url}/reports?kind=retention&site=ferry-times&e=book_click`)
  assert.match(await page.text('main'), /views only/)
  page.problems.length = 0
  await page.go(`${s.url}/sites/fieldnotes`)
  assert.match(await page.text('main'), /Visitors per day/)
})

test('the chart tells its values to a pointer, to the keyboard and in a table', async () => {
  await page.go(`${s.url}/sites/fieldnotes`)
  assert.equal(await page.text('.chart .tip'), null)
  const box = await page.box('.over')
  await page.move(box.x + box.w * 0.5, box.y + 90)
  await page.until(`document.querySelector('.chart .tip')`)
  const middle = await page.text('.chart .tip')
  assert.match(middle, /\w{3}, \w{3} \d+/)
  assert.match(middle, /\d+\s+Visitors/)
  // The box stands beside the line it speaks about, and within the plot, at both ends too.
  for (const width of [1440, 390]) {
    await page.look({ width })
    for (const part of [0.02, 0.3, 0.6, 0.98]) {
      const plot = await page.box('.over')
      const x = plot.x + plot.w * part
      await page.move(x, plot.y + 60)
      await page.until(`Math.abs((document.querySelector('.cu line')?.getBoundingClientRect().x ?? 0) - ${x}) < ${plot.w / 20}`)
      const tip = await page.box('.chart .tip')
      const gap = part < 0.5 ? tip.x - x : x - (tip.x + tip.w)
      assert.ok(gap > -plot.w / 25 && gap < 60, `the box is ${gap} px from the line at ${part} of ${width}`)
      assert.equal(await page.run(`[...document.querySelectorAll('.chart .tip .k')].filter(e => e.scrollWidth > e.clientWidth + 1).length`), 0)
      assert.ok(tip.x >= 0 && tip.x + tip.w <= width, `the box is cut off at ${part} of ${width}`)
    }
  }
  await page.look()
  await page.move(5, 5)
  await page.until(`getComputedStyle(document.querySelector('.chart .tip')).visibility === 'hidden'`)

  await page.run(`document.querySelector('.over').focus()`)
  await page.key('Escape')
  await page.until(`!document.querySelector('.chart .tip')`)
  await page.key('ArrowLeft')
  await page.until(`document.querySelector('.chart .tip')`)
  assert.match(await page.text('.chart .tip'), /so far/, 'the first press shows the newest day')
  await page.key('ArrowLeft')
  await page.until(`!document.querySelector('.chart .tip').innerText.includes('so far')`)
  const picked = await page.text('.chart .tip')
  const spoken = await page.run(`document.querySelector('.over').getAttribute('aria-valuetext')`)
  const value = /(\d+)\s+Visitors/.exec(picked)[1]
  assert.ok(spoken.includes(`${value} Visitors`), spoken)
  const day = picked.split('\n')[0].trim()
  const row = await page.run(`[...document.querySelectorAll('.nums tbody tr')].find(r => r.cells[0].textContent.startsWith(${JSON.stringify(day)})).cells[1].textContent`)
  assert.equal(row, value)
  await page.key('Escape')
  await page.until(`!document.querySelector('.chart .tip')`)
  clean(page)
})

test('a site is found while typing, also by its domain, and nothing found says so', async () => {
  await page.go(`${s.url}/?view=table`)
  const names = `[...document.querySelectorAll('.site')].filter(e => e.offsetParent).map(e => e.innerText)`
  assert.equal((await page.run(names)).length, 8)
  await page.fill('main input[name=q]', 'ferrytimes.ex')
  await page.until(`${names}.length === 1`)
  assert.deepEqual(await page.run(names), ['Ferry Times'])
  await page.type('zzz')
  await page.until(`${names}.length === 0`)
  assert.match(await page.text('main'), /no site|nothing/i)
  await page.after(() => page.key('Enter'))
  assert.match(await page.run('location.search'), /q=ferrytimes\.exzzz/)
  clean(page)
})

test('live numbers move by themselves, and what an event says is only text', async () => {
  await page.go(`${s.url}/sites/lantern`)
  const evil = '<img src=x onerror=alert(1)>'
  assert.equal((await event(keys.lantern, evil, { $current_url: 'https://lantern.example/<script>alert(2)</script>', $referrer: 'https://"><svg onload=alert(3)>.example/' }, { source: 'web' })).status, 200)
  await page.until(`document.querySelector('.live').innerText.includes(${JSON.stringify(evil)})`, 14_000)
  await page.go(`${s.url}/sites/lantern?from=today`)
  assert.ok((await page.text('main')).includes(evil))
  assert.equal(await page.run(`document.querySelectorAll('main img, main script, main [onerror], main [onload]').length`), 0)
  await page.go(`${s.url}/reports?site=lantern&e=${encodeURIComponent('"><script>alert(4)</script>')}&from=today`)
  assert.equal(await page.run(`document.querySelectorAll('main script').length`), 0)
  page.problems.splice(0).forEach(p => assert.doesNotMatch(p, /Content Security Policy/))
})

test('without the script the numbers, the filters and the forms still work', async () => {
  const p = await b.page({ script: false })
  // Reading the page needs its own script, so this asks the server for the same page.
  const cookie = (await page.send('Network.getCookies', { urls: [s.url] })).cookies.map(c => `${c.name}=${c.value}`).join('; ')
  const get = async where => (await fetch(s.url + where, { headers: { cookie, accept: 'text/html' } })).text()
  const site = await get('/sites/fieldnotes')
  assert.match(site, /<table class="nums">/)
  assert.match(site, /<path class="l s1"/)
  assert.match(site, /href="\/sites\/fieldnotes\?from=7d"/)
  // The rest of the page is about all sites, whatever the list is searched for.
  const found = (await get('/?q=kite')).split('id="sites"')[1].split('class="dock')[0]
  assert.match(found, />Kite</)
  assert.doesNotMatch(found, />Fieldnotes</)
  assert.match(await get('/sites/new-idea/settings?open=tag&first=1'), /<noscript>.*Check again/)
  await signInWithoutScript(p)
  p.close()
})

async function signInWithoutScript(p) {
  await p.go(`${s.url}/login`)
  // Keys only: the first field has the focus already.
  await p.type(OWNER)
  await p.key('Tab')
  await p.type(PASSWORD)
  await p.after(() => p.key('Enter'))
  const { entries, currentIndex } = await p.send('Page.getNavigationHistory')
  assert.equal(new URL(entries[currentIndex].url).pathname, '/')
}

test('a filter from a list narrows everything and can be taken away', async () => {
  await page.go(`${s.url}/sites/fieldnotes?compare=no`)
  const all = await page.text('.stat strong')
  await page.after(() => page.run(`[...document.querySelectorAll('.tab a.cut')].find(a => a.innerText === '/pricing').click()`))
  assert.match(await page.text('.chip'), /page=\/pricing/)
  assert.notEqual(await page.text('.stat strong'), all)
  await page.after(() => page.click('.chip'))
  assert.equal(await page.text('.stat strong'), all)
  await page.go(`${s.url}/sites/fieldnotes?where=nonsense`)
  assert.match(await page.text('.note.bad'), /nonsense/)
  assert.equal(await page.text('.stat strong'), all, 'the page stays usable')
  page.problems.length = 0
})

test('a menu opens, takes a choice by keyboard and by mouse, and stays within the window', async () => {
  const menu = 'select[name=by]', open = `document.querySelector('${menu}').matches(':open')`
  for (const height of [900, 420]) {
    const p = await b.page({ width: 1280, height })
    await signIn(p, s.url, OWNER, PASSWORD)
    await p.go(`${s.url}/reports?kind=trend&site=fieldnotes&e=$pageview&by=browser`)
    await p.click(menu)
    await p.until(open)
    const seen = await p.run(`(() => { const r = document.querySelector('${menu} option:checked').getBoundingClientRect(); return [r.top >= 0, r.bottom <= innerHeight, r.width > 200] })()`)
    assert.deepEqual(seen, [true, true, true], `the choice is in view in a window ${height} high`)
    await p.key('ArrowUp')
    await p.key('Enter')
    await p.until(`!(${open})`)
    assert.equal(await p.run(`document.querySelector('${menu}').value`), 'device_type')
    await p.click(menu)
    await p.until(open)
    await p.click(`${menu} option[value=country]`)
    await p.until(`!(${open})`)
    await p.after(() => p.click('main form .button'))
    assert.equal(await p.run(`new URL(location).searchParams.get('by')`), 'country')
    clean(p)
    p.close()
  }
})

test('a token is shown once with the command for Claude Code, and it works', async () => {
  await page.go(`${s.url}/settings/account`)
  await openRow(page, 'token')
  await page.fill('#token input[name=name]', 'Claude Code')
  await page.after(() => page.click('#token .button'))
  const text = await page.text('.once')
  const token = /bh_[\w-]+/.exec(text)[0]
  assert.ok(text.includes(`claude mcp add --transport http bloodhog ${s.url}/mcp --header "Authorization: Bearer ${token}"`), text)
  const ask = () => s.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' })
  assert.equal((await ask()).status, 200)
  await page.go(`${s.url}/settings/account`)
  assert.ok(!(await page.run('document.documentElement.outerHTML')).includes(token))
  await page.after(() => page.run(`document.querySelector('[aria-label="Revoke Claude Code"]').click()`))
  assert.match(await page.text('main'), /The token is revoked/)
  assert.equal((await ask()).status, 401)
  clean(page)
})

test('deleting a site asks once more, names what goes and wants its id', async () => {
  await s.site('short-lived')
  await page.go(`${s.url}/sites/short-lived/settings?open=delete`)
  await page.after(() => page.click('#delete .button'))
  assert.match(await page.text('#delete .quest'), /Delete short-lived\?/i)
  await page.fill('#delete input[name=id]', 'another')
  await page.after(() => page.click('#delete .quest .button'))
  assert.match(await page.text('#delete .err'), /That is not the id/)
  assert.equal(await page.run('document.activeElement.name'), 'id')
  assert.equal((await page.run(`fetch('/sites/short-lived').then(r => r.status)`)), 200, 'nothing is gone yet')
  await page.run(`document.querySelector('#delete input[name=id]').value = ''`)
  await page.fill('#delete input[name=id]', 'short-lived')
  await page.after(() => page.click('#delete .quest .button'))
  assert.match(await page.text('main'), /The site and all its data are deleted/)
  assert.equal(await page.run(`fetch('/sites/short-lived').then(r => r.status)`), 404)
  page.problems.length = 0
})

test('somebody who may only read sees no way to change things, and is refused when they try', async () => {
  await s.op('schema')
  const made = await fetch(`${s.url}/api/v1/login`, { method: 'POST', body: JSON.stringify({ email: OWNER, password: PASSWORD }), headers: { 'content-type': 'application/json' } })
  const cookie = made.headers.get('set-cookie').split(';')[0]
  const add = await fetch(`${s.url}/settings/people`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ do: 'add', email: 'reader@example.com', password: 'another long password', role: 'viewer', sites: 'kite' }), headers: { cookie, origin: s.url } })
  assert.equal(add.status, 303)
  const p = await b.page()
  await signIn(p, s.url, 'reader@example.com', 'another long password')
  assert.deepEqual(await p.run(`[...document.querySelectorAll('.tile .n')].map(e => e.innerText)`), ['Kite'])
  assert.doesNotMatch(await p.text('main'), /Add a site/)
  await p.go(`${s.url}/sites/kite`)
  assert.doesNotMatch(await p.text('main'), /Newest events/, 'single events need persons:read')
  assert.equal(await p.run(`fetch('/sites/fieldnotes').then(r => r.status)`), 404)
  assert.equal(await p.run(`fetch('/sites/kite/settings', { method: 'POST', body: new URLSearchParams({ do: 'archive' }) }).then(r => r.status)`), 403)
  await p.after(() => p.click('.who button'))
  assert.equal(await p.run('location.pathname'), '/login')
  p.close()
})
