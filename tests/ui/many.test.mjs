// What the pages about many sites share: finding one, putting it on the chart in a colour that stays, and pointing at its
// line. With 130 made-up sites, with three, and with twelve visitors in all.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { OWNER, PASSWORD, Server, wait } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { seedWorld } from './crowd.mjs'
import { signIn, STICKS_OUT, UNCLEAR } from './pages.mjs'

let b, crowd, few, quiet, page

before(async () => {
  b = await Browser.start()
  ;[crowd, few, quiet] = await Promise.all(['crowd', 'few', 'quiet'].map(async world => {
    const s = await Server.start()
    await s.login()
    await seedWorld(s.url, s.token, world, { days: 60, scale: 0.3 })
    return s
  }))
  page = await b.page()
  await signIn(page, crowd.url, OWNER, PASSWORD)
})

after(async () => {
  await b?.stop()
  await Promise.all([crowd, few, quiet].map(s => s?.remove()))
})

const clean = p => { const all = p.problems.splice(0); assert.deepEqual(all, []) }
const where = p => p.run('decodeURIComponent(location.pathname + location.search)')
const rows = p => p.run(`[...document.querySelectorAll('.jump-in li')].map(e => e.querySelector('.n').innerText)`)
const chosen = p => p.run(`document.querySelector('.jump-in li.at .n')?.innerText`)
const on = p => p.run(`Object.fromEntries([...document.querySelectorAll('.picks li')].map(e => [e.querySelector('.n').innerText, [...e.classList].find(c => /^c\\d$/.test(c))]))`)
const ready = p => p.until(`document.querySelectorAll('.jump-in li .v:not(:empty)').length > 0`)

test('a key opens the list of sites from any page, and Enter goes to one with the range kept', async () => {
  await page.go(`${crowd.url}/compare?from=7d`)
  await page.key('/')
  await page.until(`document.activeElement?.name === 'q'`)
  await ready(page)
  assert.equal((await rows(page)).length, 8)
  // The largest come first, and letters can be left out.
  assert.equal((await rows(page))[0], 'Amber Shop')
  await page.type('fjnt')
  await page.until(`document.querySelectorAll('.jump-in li').length === 1`)
  assert.deepEqual(await rows(page), ['Fjord Notes'])
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.jump-in u')].map(e => e.innerText)`), ['Fj', 'N', 't'])
  await page.after(() => page.key('Enter'))
  assert.equal(await where(page), '/sites/fjord-notes?from=7d')

  // Keys that open menus elsewhere work too, arrows move, and Escape ends it.
  await page.key('k', { modifiers: 4 })
  await page.until(`!!document.querySelector('.jump-in li')`)
  await ready(page)
  const first = await chosen(page)
  await page.key('ArrowDown')
  await page.until(`document.querySelectorAll('.jump-in li')[1].className === 'at'`)
  await page.key('ArrowUp')
  await page.key('ArrowUp')
  await page.until(`document.querySelectorAll('.jump-in li')[7].className === 'at'`)
  await page.key('ArrowDown')
  await page.until(`document.querySelectorAll('.jump-in li')[0].className === 'at'`)
  assert.equal(await chosen(page), first)
  assert.equal(await page.run(`document.querySelector('.goes input').getAttribute('aria-activedescendant') === document.querySelector('.jump-in li.at').id`), true)
  await page.key('Escape')
  await page.until(`!document.querySelector('.jump-in')`)
  clean(page)
})

test('a site is put on the chart from the list, and the others keep their colours', async () => {
  await page.go(`${crowd.url}/compare?s=kelp-docs.3~amber-shop.1`)
  assert.deepEqual(await on(page), { 'Kelp Docs': 'c3', 'Amber Shop': 'c1' })
  await page.key('/')
  await ready(page)
  await page.type('fjord notes')
  await page.until(`document.querySelectorAll('.jump-in li').length === 1`)
  await page.key('Tab')
  await page.until(`document.activeElement.getAttribute('aria-label') === 'Put Fjord Notes on the chart'`)
  await page.after(() => page.key('Enter'))
  assert.deepEqual(await on(page), { 'Kelp Docs': 'c3', 'Amber Shop': 'c1', 'Fjord Notes': 'c2' })

  // Away with one: the colours of the others stay, and the next site gets the one that is free.
  await page.after(() => page.click('.picks li:nth-child(2) .off'))
  assert.deepEqual(await on(page), { 'Kelp Docs': 'c3', 'Fjord Notes': 'c2' })
  await page.click('.adds input')
  await ready(page)
  await page.type('hazel chess')
  await page.until(`document.querySelectorAll('.jump-in li').length === 1`)
  await page.after(() => page.key('Enter'))
  assert.equal(await where(page), '/compare?s=kelp-docs.3~fjord-notes.2~hazel-chess.1')
  // The same colours are on the plot, in its names and in the boxes of the list.
  assert.equal(await page.run(`document.querySelectorAll('.main .tr').length`), 3)
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.main .names li')].map(e => e.querySelector('.n').innerText + [...e.classList].find(c => /^c\\d$/.test(c))).sort()`), ['Fjord Notesc2', 'Hazel Chessc1', 'Kelp Docsc3'])
  await page.key('/')
  await ready(page)
  assert.equal(await page.run(`document.querySelectorAll('.jump-in .box.on').length`), 3)
  clean(page)
})

test('without a script the field is a form, and every box and cross a link', async () => {
  const p = await b.page({ script: false })
  try {
    // Signing in needs no script either.
    await p.go(`${crowd.url}/login`)
    await p.run(`{ const f = document.querySelector('main form'); f.email.value = '${OWNER}'; f.password.value = '${PASSWORD}' }`)
    await p.after(() => p.run(`document.querySelector('main form').requestSubmit()`))
    await p.go(`${crowd.url}/compare?from=7d&s=amber-shop.4`)
    assert.equal(await p.run('location.pathname'), '/compare')
    const go = async (form, q) => { await p.run(`{ const f = document.querySelector('${form}'); f.querySelector('[name=q]').value = ${JSON.stringify(q)}; f.requestSubmit() }`) }
    await p.after(() => go('.goes', 'Kelp Docs'))
    assert.equal(await where(p), '/sites/kelp-docs?from=7d')
    await p.go(`${crowd.url}/compare?from=7d&s=amber-shop.4`)
    await p.after(() => go('.adds', 'kelp'))
    assert.match(await p.text('h1'), /Find a site/)
    assert.ok(await p.run(`document.querySelectorAll('.choices li').length`) > 3)
    await p.after(() => p.click('.choices a[href*="kelp-docs"]'))
    assert.equal(await where(p), '/compare?from=7d&s=amber-shop.4~kelp-docs.1')
    await p.after(() => p.click('.sets li a'))
    assert.equal(await p.run(`document.querySelectorAll('.picks li').length`), 5)
    assert.match(await p.run(`document.querySelector('.main .names').textContent`), /Kelp Docs/)
    clean(p)
  } finally {
    p.close()
  }
})

test('pointing at a site brings out its line everywhere, and a click on a grey line puts it on the chart', async () => {
  await page.go(`${crowd.url}/compare?s=none`)
  const mark = await page.run(`/q(\\d+)/.exec(document.querySelector('.offers li:nth-child(2)').className)[1]`)
  const line = `document.querySelector('.mist.g${mark}')`
  const width = `parseFloat(getComputedStyle(${line}).strokeWidth)`
  assert.equal(await page.run(width), 1)
  const row = await page.box('.offers li:nth-child(2)')
  await page.move(row.x + 30, row.y + 10)
  await page.until(`${width} > 2`)
  assert.equal(await page.run(`[...document.querySelectorAll('.mist')].filter(e => parseFloat(getComputedStyle(e).strokeWidth) > 1).length`), 1)

  // That line is where the pointer finds it.
  const plot = `[...document.querySelectorAll('.many')].find(e => e.querySelector('.mist'))`
  const spot = await page.run(`(() => {
    const m = ${plot}
    m.scrollIntoView({ block: 'center' })
    const line = ${line}, at = line.getPointAtLength(line.getTotalLength() * 0.5), r = line.ownerSVGElement.getBoundingClientRect()
    const step = 1000 / m.querySelectorAll('.hit').length, i = Math.floor(at.x / step)
    const x = (i + .5) * step
    let near = at
    for (let k = 0; k < 2000; k++) { const p = line.getPointAtLength(line.getTotalLength() * k / 2000); if (Math.abs(p.x - x) < Math.abs(near.x - x)) near = p }
    return { x: r.x + r.width * x / 1000, y: r.y + r.height * near.y / 240 }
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
  assert.deepEqual(await on(page), { [name]: 'c1' })
  clean(page)
})

test('names never cover each other, with eight sites on the chart too', async () => {
  const slugs = ['amber-shop', 'fjord-notes', 'kelp-docs', 'cedar-radio', 'hazel-chess', 'maple-blog', 'ember-lamps', 'juniper-maps']
  await page.go(`${crowd.url}/compare?s=${slugs.map((x, i) => `${x}.${i + 1}`).join('~')}`)
  assert.equal(await page.run(`document.querySelectorAll('.main .names li').length`), 8)
  const over = await page.run(`(() => { const r = [...document.querySelectorAll('.main .names li')].map(e => e.getBoundingClientRect()).sort((a, b) => a.y - b.y); return r.filter((x, i) => i && x.y < r[i - 1].y + 17).length })()`)
  assert.equal(over, 0)
  assert.equal(await page.run(`getComputedStyle(document.querySelector('.main .v3')).viewTransitionName`), 'line-3')
  // Eight lines of single days are a tangle, so the page says that it averages them, and the button turns it off.
  assert.match(await page.text('h2'), /average of 7 days/)
  await page.after(() => page.click('.controls a[href*="avg=day"]'))
  assert.doesNotMatch(await page.text('h2'), /average/)
  await page.key('/')
  await ready(page)
  assert.equal(await page.run(`document.querySelectorAll('.jump-in a.box:not(.on)').length`), 0, 'a full chart takes no more')
  assert.ok(await page.run(`document.querySelectorAll('.jump-in .box.on').length`) > 0)
  await page.type('grove quiz')
  await page.until(`document.querySelectorAll('.jump-in li').length === 1`)
  assert.doesNotMatch(await page.text('.jump-keys'), /chart/)
  await page.key('Escape')

  // The field that only adds says so while somebody types, leads nowhere, and Enter says it again.
  const full = await where(page)
  await page.click('.adds input')
  await ready(page)
  await page.type('grove quiz')
  await page.until(`document.querySelectorAll('.jump-in li').length === 1`)
  assert.equal(await page.text('.jump-say'), '8 sites are on the chart. Take one off first.')
  assert.doesNotMatch(await page.text('.jump-keys'), /adds it/)
  assert.equal(await page.run(`document.querySelectorAll('.jump-in li a').length`), 0)
  await page.after(() => page.key('Enter'))
  assert.match(await page.text('main'), /8 sites are on the chart\. Take one off first\./)
  await page.after(() => page.click('main a.button'))
  assert.equal(await where(page), full)
  clean(page)
})

test('few sites and almost no visitors are shown as what they are', async () => {
  for (const s of [few, quiet]) {
    const p = await b.page()
    try {
      await signIn(p, s.url, OWNER, PASSWORD)
      for (const at of ['/compare', '/compare?s=none', '/compare?from=today', '/compare?from=365d&metric=rate', '/compare?metric=conversions', '/compare?s=nobody.1']) {
        for (const width of [1440, 390]) {
          await p.look({ width })
          await p.go(s.url + at)
          assert.equal(await p.run('location.pathname'), '/compare')
          assert.doesNotMatch(await p.run('document.querySelector("main").innerHTML'), /NaN|inf\b|undefined/, at)
          assert.deepEqual(await p.run(STICKS_OUT), [], `${at} at ${width}`)
        }
        assert.deepEqual(await p.run(UNCLEAR), [], at)
      }
      clean(p)
    } finally {
      p.close()
    }
  }
  const p = await b.page()
  await signIn(p, quiet.url, OWNER, PASSWORD)
  await p.go(`${quiet.url}/compare`)
  // One visitor a day is not a peak: the axis goes to ten at least.
  assert.ok(parseInt(await p.text('.main .my span'), 10) >= 10)
  p.close()
})

test('every page about many sites works with more of them than it can hold', async () => {
  const s = await Server.start()
  const p = await b.page()
  try {
    await s.login()
    const add = i => s.site(`s${i}`, { name: `Site ${i}`, tags: ['many'] })
    for (let i = 0; i < 503; i += 20) await Promise.all(Array.from({ length: Math.min(20, 503 - i) }, (_, k) => add(i + k)))
    const key = await s.site('shop', { name: 'Shop', id_mode: 'persistent' })
    const batch = [{ event: '$pageview', distinct_id: 'ada', source: 'web', timestamp: new Date(Date.now() - 60_000).toISOString(), properties: { $current_url: 'https://shop.example/' } }]
    assert.equal((await s.post('/v1/events', { batch }, { authorization: `Bearer ${key}` })).status, 200)
    await signIn(p, s.url, OWNER, PASSWORD)
    for (const [at, n] of [['/', 504], ['/?tag=many', 503], ['/compare', 504], ['/compare?s=shop.1~s7.3', 504]]) {
      await p.go(s.url + at)
      assert.match(await p.text('main'), new RegExp(`This page shows 500 of ${n} sites`), at)
    }
    // What is asked for by name is always there.
    assert.deepEqual(await on(p), { Shop: 'c1', 'Site 7': 'c3' })
    assert.match(await p.run(`fetch('/ui/find?numbers=1').then(r => r.text())`), /^shop\t1\t/)
    clean(p)
  } finally {
    p.close()
    await s.remove()
  }
})

test('the page of a link is loaded while the pointer rests on it', async () => {
  await page.go(`${crowd.url}/compare`)
  await wait(500)
  const link = await page.box('.menu a[href^="/reports"]')
  await page.move(link.x + 5, link.y + 5)
  await wait(900)
  await page.after(() => page.click('.menu a[href^="/reports"]'))
  assert.equal(await page.run(`performance.getEntriesByType('navigation')[0].deliveryType`), 'navigational-prefetch')
  clean(page)
})

test('nothing moves for somebody who asked for that', async () => {
  const p = await b.page()
  await signIn(p, crowd.url, OWNER, PASSWORD)
  await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await p.key('/')
  await p.until(`!!document.querySelector('.jump-in')`)
  assert.equal(await p.run(`document.getAnimations().length`), 0)
  p.close()
})
