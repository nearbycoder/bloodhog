// The overview: all sites together, a line for each, and every site as small charts or a table. With 130 made-up sites,
// with three, with one, with none, and with twelve visitors in all.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { OWNER, PASSWORD, Server, wait } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { seedWorld } from './crowd.mjs'
import { signIn, STICKS_OUT, UNCLEAR } from './pages.mjs'
import { COUNTRY } from './seed.mjs'

let b, page
const worlds = {}

before(async () => {
  b = await Browser.start()
  await Promise.all(['crowd', 'few', 'quiet', 'one', 'none'].map(async world => {
    const s = worlds[world] = await Server.start({ env: COUNTRY })
    await s.login()
    await seedWorld(s.url, s.token, world, { days: 60, scale: 0.3 })
  }))
  page = await b.page()
  await signIn(page, worlds.crowd.url, OWNER, PASSWORD)
})

after(async () => {
  await b?.stop()
  await Promise.all(Object.values(worlds).map(s => s?.remove()))
})

const clean = p => { const all = p.problems.splice(0); assert.deepEqual(all, []) }
const where = p => p.run('decodeURIComponent(location.pathname + location.search)')
const names = (p, list) => p.run(`[...document.querySelectorAll(${JSON.stringify(list)})].map(e => e.querySelector('.n, .site').innerText)`)
const picked = p => p.run(`Object.fromEntries([...document.querySelectorAll('.main .names li')].map(e => [e.querySelector('.n').innerText, [...e.classList].find(c => /^c\\d$/.test(c))]))`)
const tile = name => `[...document.querySelectorAll('.tile')].find(e => e.querySelector('.n').innerText === ${JSON.stringify(name)})`
const topOf = (p, el) => p.run(`Math.round(${el}.getBoundingClientRect().top)`)

/** Runs `look` in a new page that is signed in to a world. */
async function inside(world, look, options) {
  const p = await b.page()
  try {
    await signIn(p, worlds[world].url, OWNER, PASSWORD)
    if (options) await p.look(options)
    await look(p, worlds[world].url)
    clean(p)
  } finally {
    p.close()
  }
}

test('the largest sites are on the chart, and every list says so in the same colours', async () => {
  await page.go(`${worlds.crowd.url}/`)
  const top = await names(page, '.sites-in .qq')
  assert.equal(top.length, 12)
  assert.deepEqual(Object.keys(await picked(page)).sort(), top.slice(0, 5).sort())
  assert.equal(await page.run(`document.querySelectorAll('.sites-in .box.on').length`), 5)
  assert.equal(await page.run(`document.querySelectorAll('.tile.put').length`), 5)
  assert.equal(await page.run(`document.querySelectorAll('.dock .pick').length`), 5)
  assert.match(await page.text('.sites-in .others'), /^1\d\d other sites/)
  // The shares of all rows are the whole.
  const shares = await page.run(`[...document.querySelectorAll('.sites-in .part')].reduce((n, e) => n + parseFloat(e.innerText), 0)`)
  assert.ok(Math.abs(shares - 100) < 0.8, `${shares}%`)
  assert.equal(await page.run(`document.querySelectorAll('.tile').length`), 30)
  await page.after(() => page.click('.every .all'))
  assert.ok(await page.run(`document.querySelectorAll('.tile').length`) > 100)
  clean(page)
})

test('a click on a total shows that number everywhere, and keeps range and picks', async () => {
  await page.go(`${worlds.crowd.url}/?from=7d&s=kelp-docs.3~amber-shop.1`)
  await page.after(() => page.click('.metrics a:nth-child(2)'))
  assert.equal(await where(page), '/?from=7d&metric=views&s=kelp-docs.3~amber-shop.1')
  assert.match(await page.text('#together h2'), /^Views a day/)
  assert.equal(await page.text('#rising .soft'), 'Views')
  assert.deepEqual(await picked(page), { 'Kelp Docs': 'c3', 'Amber Shop': 'c1' })
  await page.after(() => page.click('.metrics a:nth-child(4)'))
  assert.match(await page.text('#largest h2'), /^Highest/)
  assert.match(await page.text('#largest .hint'), /^Sites with \d+ visitors or more$/)
  // A tag limits all of it, and the sites that are not in it leave the chart.
  await page.click('.labels summary')
  await page.after(() => page.click('.labels a[href*="tag=docs"]'))
  assert.ok((await names(page, '.tile')).every(n => n.endsWith('Docs')))
  assert.ok(Object.keys(await picked(page)).every(n => n.endsWith('Docs')))
  clean(page)
})

test('a pick far down the page changes the chart and leaves everything where it was', async () => {
  await page.go(`${worlds.crowd.url}/`)
  const name = (await names(page, '.tile'))[20], it = tile(name)
  await page.run(`${it}.scrollIntoView({ block: 'center', behavior: 'instant' })`)
  const was = await topOf(page, it)
  assert.ok(await page.run('scrollY') > 1000)
  await page.after(() => page.run(`${it}.querySelector('.box').click()`))
  assert.ok(Math.abs(await topOf(page, it) - was) <= 2, 'the tile did not move')
  assert.equal(await page.run(`${it}.classList.contains('put')`), true)
  assert.equal((await picked(page))[name], 'c6')
  assert.match(await page.text('.dock .button'), /^Compare 6 sites$/)
  // The same for a choice that leads to this part, which has its name in the address for a page without a script.
  await page.run(`document.querySelector('.every').scrollIntoView({ block: 'start', behavior: 'instant' })`)
  const at = await topOf(page, `document.querySelector('.every')`)
  await page.after(() => page.click('.every .seg a:nth-child(2)'))
  assert.equal(await topOf(page, `document.querySelector(".every")`), at)
  assert.equal(await page.run('location.hash'), '')
  clean(page)
})

test('the list can be used with keys alone', async () => {
  await page.go(`${worlds.crowd.url}/`)
  await page.run(`document.querySelector('.tile .n').focus()`)
  const now = `document.activeElement.innerText`
  const all = await names(page, '.tile')
  const wide = await page.run(`getComputedStyle(document.querySelector('.tiles')).gridTemplateColumns.split(' ').length`)
  await page.key('ArrowRight')
  assert.equal(await page.run(now), all[1])
  await page.key('ArrowDown')
  assert.equal(await page.run(now), all[1 + wide])
  await page.key('ArrowUp')
  await page.key('ArrowLeft')
  assert.equal(await page.run(now), all[0])
  // One that is not picked yet.
  const before = await picked(page), row = all.findIndex((name, i) => i > 0 && i % wide === 0 && !(name in before)) / wide
  for (let i = 0; i < row; i++) await page.key('ArrowDown')
  const name = all[row * wide]
  await page.after(() => page.key('x'))
  assert.equal((await picked(page))[name], 'c6')
  assert.equal(await page.run(now), name, 'the focus is where it was')
  await page.after(() => page.key('x'))
  assert.equal(name in await picked(page), false)
  // In a field these are letters.
  await page.run(`document.querySelector('.every input[name=q]').focus()`)
  await page.key('c')
  await page.key('x')
  await wait(150)
  assert.equal(await page.run('location.pathname'), '/')
  await page.run('document.activeElement.blur()')
  await page.after(() => page.key('c'))
  assert.equal(await page.run('location.pathname'), '/compare')
  assert.equal(await page.run(`document.querySelectorAll('.main .names li').length`), 5)
  clean(page)
})

test('typing finds sites by name, domain and tag, also those that are not shown at first', async () => {
  await page.go(`${worlds.crowd.url}/?from=7d`)
  await page.click('.every input[name=q]')
  await page.type('lichen')
  await page.until(`document.querySelectorAll('.found .tile').length > 5`)
  assert.equal(await page.run(`document.querySelector('.controls + #sites').getBoundingClientRect().height`), 0)
  assert.ok((await names(page, '.found .tile')).every(n => n.startsWith('Lichen')))
  await page.after(() => page.click('.found .tile:last-child .box'))
  assert.match(await where(page), /^\/\?from=7d&s=.*lichen-.*&q=lichen$/)
  assert.ok((await names(page, '.tile')).every(n => n.startsWith('Lichen')))
  await page.go(`${worlds.crowd.url}/?q=zzz`)
  assert.match(await page.text('#sites'), /No site matches/)
  clean(page)
})

test('the list shows the sites of the last letters typed, also when an older answer comes later', async () => {
  await page.go(`${worlds.crowd.url}/?from=7d`)
  // The first answer is late, and arrives although nobody waits for it any more.
  await page.run(`{ const real = window.fetch; window.asked = []; window.fetch = async (url, o = {}) => {
    const q = new URL(url.url ?? url, location.href).searchParams.get('q'), late = asked.length === 0
    asked.push(q)
    const reply = await real(url.url ?? url, { ...o, signal: undefined })
    if (late) { await new Promise(r => setTimeout(r, 700)); window.lateCame = true }
    return reply
  } }`)
  await page.click('.every input[name=q]')
  await page.type('zzz')
  await page.until('asked.length === 1')
  await page.run('document.activeElement.select()')
  await page.type('lichen')
  await page.until(`document.querySelectorAll('.found .tile').length > 5`)
  await page.until('window.lateCame')
  await wait(200)
  assert.deepEqual(await page.run('asked'), ['zzz', 'lichen'])
  const found = await names(page, '.found .tile')
  assert.ok(found.length > 5 && found.every(n => n.startsWith('Lichen')), found.join())
  assert.equal(await page.run(`document.querySelector('.finder').classList.contains('busy')`), false)
  clean(page)
})

test('the table has what the charts leave out, and its headings order it', async () => {
  await page.go(`${worlds.crowd.url}/?view=table`)
  assert.equal(await page.run(`document.querySelectorAll('.sites tbody tr').length`), 30)
  const heads = await page.run(`[...document.querySelectorAll('.sites thead th')].map(e => e.innerText.trim())`)
  for (const want of ['Visits', 'Views', 'Conversions', 'Events', 'Errors', 'Last event']) assert.ok(heads.some(h => h.startsWith(want)), want)
  await page.after(() => page.click('.sites a[href*="sort=events"]'))
  const events = await page.run(`[...document.querySelectorAll('.sites tbody .c-events')].map(e => Number(e.innerText.replaceAll(',', '')))`)
  assert.deepEqual(events, events.toSorted((x, y) => y - x))
  await page.after(() => page.click('.sites tbody tr:nth-child(9) .box'))
  assert.equal(await page.run(`document.querySelector('.sites tbody tr:nth-child(9) .box').classList.contains('on')`), true)
  assert.match(await where(page), /view=table/)
  clean(page)
})

test('a site that stopped sending is named, with the days since then', async () => {
  await page.go(`${worlds.crowd.url}/`)
  assert.match(await page.text('.stopped'), /1 site stopped sending[\s\S]*last event [45] days ago/)
  const name = await page.text('.stopped a')
  await page.after(() => page.click('.stopped a'))
  assert.equal(await page.text('h1'), name)
  // Twelve visitors in a month leave gaps too, and those say nothing.
  await inside('quiet', async (p, url) => { await p.go(url); assert.equal(await p.text('.stopped'), null) })
  clean(page)
})

test('pointing at a site brings out its line, and a click on a grey line puts it on the chart', async () => {
  await page.go(`${worlds.crowd.url}/?s=amber-shop.1`)
  const mark = await page.run(`/q(\\d+)/.exec(document.querySelector('.sites-in li:nth-child(2)').className)[1]`)
  const width = `parseFloat(getComputedStyle(document.querySelector('.mist.g${mark}')).strokeWidth)`
  assert.equal(await page.run(width), 1)
  const row = await page.box('.sites-in li:nth-child(2)')
  await page.move(row.x + 60, row.y + 4)
  await page.until(`${width} > 2`)
  assert.equal(await page.run(`[...document.querySelectorAll('.mist')].filter(e => parseFloat(getComputedStyle(e).strokeWidth) > 1).length`), 1)
  const spot = await page.run(`(() => {
    const m = document.querySelector('.many:has(.mist)')
    m.scrollIntoView({ block: 'center', behavior: 'instant' })
    const line = m.querySelector('.mist.g${mark}'), r = line.ownerSVGElement.getBoundingClientRect(), step = 1000 / m.querySelectorAll('.hit').length
    const x = (Math.floor(m.querySelectorAll('.hit').length / 2) + .5) * step
    let near = { x: -9e9 }
    for (let k = 0; k < 2000; k++) { const p = line.getPointAtLength(line.getTotalLength() * k / 2000); if (Math.abs(p.x - x) < Math.abs(near.x - x)) near = p }
    return { x: r.x + r.width * x / 1000, y: r.y + r.height * near.y / line.ownerSVGElement.viewBox.baseVal.height }
  })()`)
  await page.move(spot.x, spot.y - 40)
  await page.move(spot.x, spot.y)
  await page.until(`!!document.querySelector('.hit.at > a')`)
  await page.move(spot.x, spot.y - 1)
  await page.until(`!!document.querySelector('.tip .hot')`)
  const name = await page.run(`document.querySelector('.tip .hot').lastChild.textContent.trim()`)
  const at = { x: spot.x, y: spot.y - 1, button: 'left', clickCount: 1 }
  await page.after(async () => {
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at })
  })
  assert.deepEqual(await picked(page), { 'Amber Shop': 'c1', [name]: 'c2' })
  clean(page)
})

test('without a script every control still works', async () => {
  const p = await b.page({ script: false })
  const { url } = worlds.crowd
  try {
    await p.go(`${url}/login`)
    await p.run(`{ const f = document.querySelector('main form'); f.email.value = '${OWNER}'; f.password.value = '${PASSWORD}' }`)
    await p.after(() => p.run(`document.querySelector('main form').requestSubmit()`))
    const click = async s => { await p.after(() => p.run(`document.querySelector(${JSON.stringify(s)}).click()`)) }
    await click('.seg a[href*="from=7d"]')
    await click('.tile:nth-child(15) .box')
    assert.equal(await p.run(`document.querySelectorAll('.tile:nth-child(15).put').length`), 1)
    await click('.names .off')
    assert.equal(await p.run(`document.querySelectorAll('.main .names li').length`), 5)
    await click('.sets .chip:nth-child(3)')
    assert.equal(await p.text('.sets [aria-current]'), 'Falling')
    await click('.order a[href*="sort=falling"]')
    assert.equal(await p.run('location.hash'), '#every')
    await click('.labels a[href*="tag=blog"]')
    await click('.every .seg a:nth-child(2)')
    assert.match(await where(p), /^\/\?from=7d&tag=blog.*&view=table$/)
    await p.after(() => p.run(`{ const f = document.querySelector('.every form'); f.q.value = 'kelp'; f.requestSubmit() }`))
    assert.deepEqual(await names(p, '.sites tbody tr'), ['Kelp Blog', 'Kelp Recipes'])
    assert.match(await where(p), /^\/\?from=7d&tag=blog.*&view=table&q=kelp$/)
    await click('.dock .clear')
    assert.equal(await p.text('.dock'), null)
    assert.match(await p.run(`document.querySelector('#together').innerText`), /One line for each site/)
    // The bar stays in view by itself, and the words about keys are for those who have the script.
    await p.go(`${url}/`)
    await p.run(`document.querySelector('.tile:nth-child(9)').scrollIntoView({ block: 'center', behavior: 'instant' })`)
    assert.ok(await p.run(`document.querySelector('.dock').getBoundingClientRect().bottom <= innerHeight`))
    assert.equal(await p.run(`getComputedStyle(document.querySelector('.keys')).display`), 'none')
    clean(p)
  } finally {
    p.close()
  }
})

test('few sites and almost no visitors are shown as what they are', async () => {
  await inside('few', async (p, url) => {
    await p.go(url)
    // Two lists of the same three sites would say everything twice.
    assert.equal(await p.text('.changes h2'), 'Biggest changes')
    assert.equal(await p.run(`!!document.querySelector('#rising, #falling, .others')`), false)
    assert.equal(await p.run(`document.querySelectorAll('.dock-in li b').length`), 3)
  })
  await inside('quiet', async (p, url) => {
    await p.go(url)
    assert.equal(await p.text('.metrics strong'), '12')
    // Everything is new, so nothing rises, and a share of twelve is no share.
    assert.equal(await p.run(`!!document.querySelector('#rising, #falling, .changes')`), false)
    assert.doesNotMatch(await p.text('main'), /\d%/)
    assert.match(await p.text('.metrics a:nth-child(4) strong'), /^\d of \d$/)
    assert.deepEqual(await p.run(`[...document.querySelectorAll('#where .bare b')].map(e => +e.innerText).reduce((a, b) => a + b, +(/not known: (\\d+)/.exec(document.querySelector('#where').innerText)?.[1] ?? 0))`), 12)
  })
  await inside('one', async (p, url) => {
    await p.go(url)
    assert.equal(await p.run(`!!document.querySelector('.dock, #largest, .find, .order')`), false)
    assert.equal(await p.run(`[...document.querySelectorAll('.box')].some(e => e.checkVisibility())`), false)
  })
  await inside('none', async (p, url) => {
    await p.go(url)
    assert.match(await p.text('main'), /No sites yet/)
    assert.equal(await p.run(`document.querySelector('main .button').getAttribute('href')`), '/new')
    // A site without events needs its tag, not empty charts.
    const made = await fetch(`${url}/api/v1/sites_write`, { method: 'POST', body: JSON.stringify({ action: 'create', site: 'app', name: 'App' }), headers: { 'content-type': 'application/json', authorization: `Bearer ${worlds.none.token}` } })
    assert.equal(made.status, 200)
    await p.go(url)
    assert.match(await p.text('main'), /No events yet/)
    assert.equal(await p.run(`document.querySelector('.choices a').getAttribute('href')`), '/sites/app/settings?open=tag#install')
    assert.equal(await p.run(`!!document.querySelector('main svg')`), false)
  })
})

test('nothing sticks out and nothing is broken, at any width and in light and dark', async () => {
  for (const world of ['crowd', 'few', 'quiet', 'one']) {
    await inside(world, async (p, url) => {
      for (const at of ['/', '/?metric=rate', '/?from=today&s=none', '/?from=365d&metric=conversions&view=table', '/?s=nobody.1&view=all&sort=name']) {
        for (const width of [1440, 1280, 1024, 768, 390, 320]) {
          await p.look({ width, dark: width === 390 })
          await p.go(url + at)
          assert.deepEqual(await p.run(STICKS_OUT), [], `${world} ${at} at ${width}`)
        }
        assert.doesNotMatch(await p.run('document.querySelector("main").innerHTML'), /NaN|inf\b|undefined/, `${world} ${at}`)
        assert.deepEqual(await p.run(UNCLEAR), [], `${world} ${at}`)
      }
    })
  }
})

test('a range or a tag that does not exist is said, and the usual is shown', async () => {
  for (const at of ['/?from=soon', '/?tag=nothing']) {
    await page.go(worlds.crowd.url + at)
    assert.ok((await page.text('.note.bad')).length > 10)
    assert.equal(await page.run(`document.querySelectorAll('.tile').length`), 30)
  }
  clean(page)
})

test('nothing moves for somebody who asked for that', async () => {
  await inside('crowd', async (p, url) => {
    await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await p.go(url)
    assert.equal(await p.run('document.getAnimations().length'), 0)
  })
})

test('130 sites are a small page', async () => {
  await page.go(`${worlds.crowd.url}/`)
  const text = await page.run(`fetch('/').then(r => r.text())`)
  const packed = gzipSync(text).length
  assert.ok(packed < 70_000, `${packed} bytes`)
  assert.ok(await page.run(`document.querySelectorAll('*').length`) < 3_500)
})
