// The page that compares sites, as somebody uses it. With 130 made-up sites, with three, with one, and with twelve
// visitors in all.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { seedWorld } from './crowd.mjs'
import { signIn, STICKS_OUT, UNCLEAR } from './pages.mjs'
import { COUNTRY } from './seed.mjs'

const NAMES = ['crowd', 'few', 'quiet', 'one'], worlds = {}
let b, page

before(async () => {
  b = await Browser.start()
  await Promise.all(NAMES.map(async world => {
    const s = worlds[world] = await Server.start({ env: COUNTRY })
    await s.login()
    await seedWorld(s.url, s.token, world, { days: 60, scale: 0.3 })
  }))
  page = await b.page()
  await signIn(page, worlds.crowd.url, OWNER, PASSWORD)
})

after(async () => {
  await b?.stop()
  await Promise.all(Object.values(worlds).map(s => s.remove()))
})

const open = (p, at, world = 'crowd') => p.go(worlds[world].url + at)
const clean = p => { const all = p.problems.splice(0); assert.deepEqual(all, []) }
const where = p => p.run('decodeURIComponent(location.pathname + location.search)')
const texts = (p, css) => p.run(`[...document.querySelectorAll(${JSON.stringify(css)})].map(e => e.innerText.trim())`)
const picked = p => p.run(`[...document.querySelectorAll('.cards li')].map(e => e.querySelector('.n').innerText + [...e.classList].find(c => /^c\\d$/.test(c)))`)

// What each kind of site is on this page: with a goal, without one, counting views, without visitors, and nine days old.
const MIXED = 's=amber-shop.1~kelp-docs.2~maple-recipes.3~lichen-shop.4~indigo-notes.5'

test('sets of sites are a click away, and the page says which one it shows', async () => {
  await open(page, '/compare')
  assert.equal((await picked(page)).length, 5)
  assert.deepEqual(await texts(page, '.sets .on'), ['Top 5'])
  assert.equal(await page.run(`document.querySelector('.sets .on').getAttribute('aria-current')`), 'true')
  const sets = await texts(page, '.sets li')
  for (const name of ['Rising', 'Falling', 'Highest conversion rate', 'Tag: shop']) assert.ok(sets.includes(name), `${name} in ${sets}`)
  await page.after(() => page.click('.sets li:nth-child(3) a'))
  assert.deepEqual(await texts(page, '.sets .on'), ['Falling'])
  const moved = await texts(page, '.cards .chg')
  assert.ok(moved.length > 1 && moved.every(x => x.startsWith('down')), String(moved))
  // The range stays with the sites, and Clear leads to the page that offers them.
  await page.after(() => page.click('.seg a[href*="from=7d"]'))
  assert.match(await where(page), /from=7d.*s=.*\.1~/)
  await page.after(() => page.click('.count a'))
  assert.match(await where(page), /from=7d.*s=none/)
  clean(page)
})

test('nothing picked is a page of things to click', async () => {
  await open(page, '/compare?s=none')
  assert.equal(await page.run(`document.querySelectorAll('.offers li').length`), 12)
  assert.equal(await page.run(`document.querySelectorAll('.bunches li .mini').length`), 8)
  assert.ok(await page.run(`document.querySelectorAll('.every .mist').length`) > 100)
  const names = (await texts(page, '.bunches > li:nth-child(2) li')).sort()
  await page.after(() => page.click('.bunches > li:nth-child(2) a'))
  assert.deepEqual((await texts(page, '.cards .n')).sort(), names)
  assert.deepEqual(await texts(page, '.sets .on'), ['Rising'])
  await open(page, '/compare?s=none')
  const first = await page.run(`document.querySelector('.offers a').textContent`)
  await page.after(() => page.click('.offers a'))
  assert.deepEqual(await picked(page), [`${first}c1`])
  // One alone is offered others with a tag of its own.
  assert.deepEqual((await texts(page, '.company .offers li')).slice(0, 1), ['Ember Lamps'])
  await page.after(() => page.click('.company .offers a'))
  assert.deepEqual(await picked(page), [`${first}c1`, 'Ember Lampsc2'])
  clean(page)
})

test('growth starts every site at 0% and names those that are left out', async () => {
  await open(page, `/compare?view=growth&${MIXED}`)
  assert.match(await page.text('.board h2'), /^Growth of visitors, average of 7 days$/)
  const starts = await page.run(`[...document.querySelectorAll('.main .tr .l:not(.open)')].map(e => Math.round(e.getPointAtLength(0).y))`)
  assert.ok(starts.length >= 2 && new Set(starts).size === 1, String(starts))
  const said = (await texts(page, '.board .hint')).join(' ')
  assert.match(said, /Indigo Notes/)
  assert.match(said, /Maple Recipes counts views only/)
  await page.after(() => page.click('.board .controls a[href*="avg=day"]'))
  assert.doesNotMatch(await page.text('.board h2'), /average/)
  await open(page, `/compare?view=growth&from=today&${MIXED}`)
  assert.match(await page.text('.board .none'), /too short/)
  await page.after(() => page.click('.board .none + .controls a'))
  assert.doesNotMatch(await where(page), /from=today/)
  assert.ok(await page.run(`document.querySelectorAll('.main .tr').length`) >= 2)
  clean(page)
})

test('side by side every site has a plot of its own, over the time before', async () => {
  await open(page, `/compare?view=apart&${MIXED}`)
  assert.deepEqual(await texts(page, '.plots h3'), ['Amber Shop', 'Kelp Docs', 'Lichen Shop', 'Indigo Notes'])
  const tops = await page.run(`[...document.querySelectorAll('.plots .my span:first-child')].map(e => e.innerText)`)
  assert.notEqual(tops[0], tops[1], 'each has its own scale')
  assert.equal(await page.run(`document.querySelectorAll('.plots .c9 .l').length >= 2`), true)
  // Eight small plots have no room for every date.
  await open(page, '/compare?view=apart&s=amber-shop.1~fjord-notes.2~kelp-docs.3~cedar-radio.4~hazel-chess.5~maple-blog.6~grove-quiz.7~juniper-maps.8')
  for (const width of [1440, 1024, 768, 390]) {
    await page.look({ width })
    const tight = await page.run(`[...document.querySelectorAll('.plots .xa')].filter(e => { const r = [...e.querySelectorAll('text')].map(t => t.getBoundingClientRect()).filter(r => r.width); return r.some((x, i) => i && x.left < r[i - 1].right + 4) }).length`)
    assert.equal(tight, 0, `dates touch at ${width}`)
  }
  await page.look({ width: 1440 })
  clean(page)
})

test('totals say what a site does not have, and the last row is all sites', async () => {
  await open(page, `/compare?${MIXED}`)
  const row = name => page.run(`[...document.querySelectorAll('.totals tr')].find(e => e.cells[0].innerText.trim() === '${name}').innerText.replace(/\\s+/g, ' ')`)
  assert.match(await row('Kelp Docs'), /no goal no goal/)
  assert.match(await row('Maple Recipes'), /counts views only/)
  assert.match(await row('Lichen Shop'), /^Lichen Shop 0 /)
  assert.match(await row('All 130 sites'), /^All 130 sites [\d,]{4,}/)
  // A site that nobody visited has no row of days, and neither has one without visitors to count.
  assert.deepEqual(await texts(page, '.strips .n'), ['Amber Shop', 'Kelp Docs', 'Indigo Notes'])
  await page.click('.board .twin summary')
  assert.deepEqual(await texts(page, '.board .twin thead th'), ['Day', 'Amber Shop', 'Kelp Docs', 'Lichen Shop', 'Indigo Notes'])
  await page.after(() => page.click('.totals tbody tr:nth-child(2) .off'))
  assert.equal((await picked(page)).length, 4)
  clean(page)
})

test('a share is the same as on the page of the site, beside those of all sites', async () => {
  await open(page, `/compare?s=amber-shop.1~kelp-docs.2`)
  const table = css => page.run(`[...document.querySelectorAll('${css} tbody tr')].map(r => [...r.cells].map(c => c.innerText))`)
  const from = await table('.mix.from'), lands = await table('.mix.in')
  assert.deepEqual((await texts(page, '.mix.from thead th')), ['Amber Shop', 'Kelp Docs', 'All sites'])
  // Who came from two places is in both rows, so a column can add up to more than 100%, but no share is larger.
  for (const rows of [from, lands]) {
    assert.ok(rows.flatMap(r => r.slice(1)).every(x => /^(0|<1%|\d+%)$/.test(x) && parseFloat(x.replace('<', '')) <= 100), JSON.stringify(rows))
  }
  for (const [k, slug] of [[1, 'amber-shop'], [2, 'kelp-docs']]) {
    await open(page, `/sites/${slug}`)
    const map = await page.run(`Object.fromEntries([...document.querySelectorAll('.land > svg > title')].map(e => [e.textContent.split(', ')[0], parseFloat(e.textContent.split(', ').at(-1))]))`)
    let seen = 0
    for (const row of lands) {
      if (!(row[0] in map)) continue
      const shown = row[k] === '<1%' ? 0.5 : parseFloat(row[k])
      assert.ok(Math.abs(shown - map[row[0]]) <= 0.56, `${row[0]} is ${row[k]} on Compare and ${map[row[0]]}% on the page of ${slug}`)
      seen++
    }
    assert.ok(seen > 2, `${slug}: ${JSON.stringify(map)}`)
  }
  clean(page)
})

test('pointing at a card brings out its line and its place among all sites', async () => {
  await open(page, '/compare')
  const mark = await page.run(`/q(\\d+)/.exec(document.querySelector('.cards li:nth-child(3)').className)[1]`)
  const card = await page.box('.cards li:nth-child(3)')
  await page.move(card.x + 40, card.y + 40)
  await page.until(`getComputedStyle(document.querySelector('.among .who.g${mark}')).opacity > .9`)
  await page.until(`getComputedStyle(document.querySelector('.main .l.g${mark}')).opacity > .9`)
  // The others step back.
  await page.until(`[...document.querySelectorAll('.main .l[class*=" g"]')].filter(e => !e.classList.contains('g${mark}')).every(e => getComputedStyle(e).opacity < .5)`)
  assert.equal(await page.run(`[...document.querySelectorAll('.among .who')].filter(e => getComputedStyle(e).opacity > .1).every(e => e.classList.contains('g${mark}'))`), true)
  clean(page)
})

test('without a script every way to pick is a link or a form', async () => {
  const p = await b.page({ script: false })
  try {
    await open(p, '/login')
    await p.run(`{ const f = document.querySelector('main form'); f.email.value = '${OWNER}'; f.password.value = '${PASSWORD}' }`)
    await p.after(() => p.run(`document.querySelector('main form').requestSubmit()`))
    await open(p, '/compare?s=none&from=7d')
    await p.run(`document.querySelector('.adds [name=q]').value = 'Kelp Docs'`)
    await p.after(() => p.run(`document.querySelector('.adds').requestSubmit()`))
    assert.deepEqual(await picked(p), ['Kelp Docsc1'])
    assert.match(await where(p), /from=7d/)
    await p.after(() => p.click('.sets li a'))
    assert.equal((await picked(p)).length, 5)
    await p.after(() => p.click('.cards .off'))
    assert.equal((await picked(p)).length, 4)
    // The plot, its names and its table are in the page itself.
    assert.equal(await p.run(`document.querySelectorAll('.main .names li').length`), 4)
    assert.ok(await p.run(`document.querySelectorAll('.board .twin tbody tr').length`) >= 7)
    clean(p)
  } finally {
    p.close()
  }
})

test('the page of a site leads here, and an address with sites that are gone says so', async () => {
  await open(page, '/sites/kelp-docs?from=7d')
  await page.after(() => page.click('.title a[href^="/compare"]'))
  assert.equal(await where(page), '/compare?from=7d&s=kelp-docs.1')
  await open(page, '/compare?s=nobody.1~kelp-docs.4')
  assert.match(await page.text('.note'), /Left out: nobody\./)
  assert.deepEqual(await picked(page), ['Kelp Docsc4'])
  clean(page)

  // Archived is as good as gone, and its page offers no comparison.
  const { url, token } = worlds.few
  const r = await fetch(`${url}/api/v1/sites_write`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ action: 'create', site: 'old', name: 'Old', id_mode: 'views' }) })
  assert.equal(r.status, 200)
  const gone = await fetch(`${url}/api/v1/sites_write`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ action: 'archive', site: 'old' }) })
  assert.equal(gone.status, 200, await gone.text())
  const p = await b.page()
  try {
    await signIn(p, url, OWNER, PASSWORD)
    await open(p, '/compare?s=shop.1~old.2', 'few')
    assert.match(await p.text('.note'), /Left out: old\./)
    await open(p, '/sites/old', 'few')
    assert.equal(await p.run(`!!document.querySelector('.title a[href^="/compare"]')`), false)
    clean(p)
  } finally {
    p.close()
  }
})

test('it fits every window in every world, light and dark', async () => {
  const some = ['', '?s=none', '?view=growth', '?view=apart', '?from=today', '?from=365d', '?metric=rate', '?metric=conversions&view=growth']
  for (const [world, more] of [['crowd', [`?${MIXED}`, '?s=maple-recipes.1', `?view=apart&${MIXED}`, '?s=kelp-docs.1&metric=rate', '?s=lichen-shop.1']], ['few', ['?s=docs.1']], ['quiet', []], ['one', []]]) {
    const p = await b.page()
    try {
      await signIn(p, worlds[world].url, OWNER, PASSWORD)
      for (const at of [...some, ...more]) {
        for (const width of [1440, 1024, 768, 390, 320]) {
          await p.look({ width, dark: width === 768 })
          await open(p, `/compare${at}`, world)
          assert.deepEqual(await p.run(STICKS_OUT), [], `${world} ${at} at ${width}`)
        }
        assert.deepEqual(await p.run(UNCLEAR), [], `${world} ${at}`)
        assert.doesNotMatch(await p.run('document.querySelector("main").innerHTML'), /NaN|inf\b|undefined/, `${world} ${at}`)
      }
      clean(p)
    } finally {
      p.close()
    }
  }
})
