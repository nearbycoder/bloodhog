// The map of the world on the page of a site, used with a pointer, a finger and a keyboard.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { after, before, test } from 'node:test'
import { OWNER, PASSWORD, Server, wait } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { signIn, STICKS_OUT, UNCLEAR } from './pages.mjs'
import { COUNTRY } from './seed.mjs'

/** Every code that has a name, and so may come in. */
const ALL = [...fs.readFileSync(new URL('../../app/ui/countries.blood', import.meta.url), 'utf8').matchAll(/["|]([A-Z]{2})(?=[^"|])/g)].map(m => m[1])

let b, s, page, key

/** `n` visitors of a page from one country, or from none. */
async function visit(land, n, key, at = 'https://shop.example/') {
  const batch = Array.from({ length: n }, (_, i) => ({
    event: '$pageview', distinct_id: `visitor-${land}-${i}`, session_id: `s-${land}-${i}`, source: 'web', timestamp: new Date(Date.now() - 3_600_000).toISOString(), properties: { $current_url: at },
  }))
  const r = await s.post('/v1/events', { batch }, { authorization: `Bearer ${key}`, ...(land ? { 'x-country': land } : {}) })
  assert.deepEqual((await r.json()).results, {})
}

before(async () => {
  ;[b, s] = await Promise.all([Browser.start(), Server.start({ env: COUNTRY })])
  await s.login()
  key = await s.site('shop', { name: 'Shop', domains: ['shop.example'], id_mode: 'persistent' })
  for (const [land, n] of [['US', 180], ['DE', 12], ['BR', 3], ['SG', 2], ['NZ', 1], ['', 2]]) await visit(land, n, key)
  const world = await s.site('everywhere', { name: 'Everywhere', domains: ['shop.example'], id_mode: 'persistent' })
  await Promise.all(ALL.map(land => visit(land, 1, world)))
  await visit('', 3, await s.site('nowhere', { name: 'Nowhere', domains: ['shop.example'], id_mode: 'persistent' }))
  page = await b.page()
  await signIn(page, s.url, OWNER, PASSWORD)
})

after(async () => {
  await b?.stop()
  await s?.remove()
})

const clean = () => assert.deepEqual(page.problems.splice(0), [])
const land = name => `[...document.querySelectorAll('.land')].find(e => e.querySelector('title').textContent.startsWith(${JSON.stringify(name)}))`
/** The boxes with numbers that are in view. */
const tips = () => page.run(`[...document.querySelectorAll('.land .tip')].filter(e => getComputedStyle(e).visibility === 'visible').map(e => e.innerText.replace(/\\s+/g, ' '))`)

/** A point that belongs to the country, in the window. */
async function pointOf(name) {
  const at = await page.run(`(() => {
    const e = ${land(name)}, shape = e.querySelector('.spot') ?? e.querySelector('path')
    shape.scrollIntoView({ block: 'center' })
    const r = shape.getBoundingClientRect()
    for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
      const x = r.x + r.width * ((i + 9) % 20) / 20, y = r.y + r.height * ((j + 9) % 20) / 20
      if (document.elementFromPoint(x, y)?.closest('.land') === e) return { x, y }
    }
  })()`)
  assert.ok(at, `${name} can be pointed at`)
  return at
}

async function press(name) {
  const at = { ...await pointOf(name), button: 'left', clickCount: 1 }
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at })
}

test('a country tells its number to a pointer and to the keyboard, one at a time', async () => {
  await page.go(`${s.url}/sites/shop`)
  assert.deepEqual(await tips(), [])
  for (const [name, says] of [['United States', 'United States 180 visitors, 90.0%'], ['Singapore', 'Singapore 2 visitors, 1.0%'], ['New Zealand', 'New Zealand 1 visitor, 0.5%']]) {
    const { x, y } = await pointOf(name)
    await page.move(x, y)
    await page.until(`getComputedStyle(${land(name)}.querySelector('.tip')).visibility === 'visible'`)
    assert.deepEqual(await tips(), [says])
  }
  await page.move(2, 2)
  await page.run(`${land('United States')}.focus()`)
  await page.key('Tab')
  assert.deepEqual(await tips(), ['Germany 12 visitors, 6.0%'], 'the next largest comes next')
  await page.after(() => page.key('Enter'))
  assert.equal(await page.run(`new URL(location).searchParams.get('where')`), 'country=DE')
  clean()
})

test('one key press goes past the map to the list, however many countries there are', async () => {
  await page.go(`${s.url}/sites/everywhere`)
  // The last thing before the map.
  await page.run(`{ const all = [...document.querySelectorAll('a[href], button, input, select, [tabindex="0"]')].filter(e => e.getClientRects().length); all[all.indexOf(document.querySelector('.places .skip-map')) - 1].focus() }`)
  await page.key('Tab')
  assert.equal(await page.run('document.activeElement.innerText'), 'Skip the map')
  assert.ok(await page.run(`(r => r.width > 40 && r.top >= document.querySelector('.places').getBoundingClientRect().top)(document.activeElement.getBoundingClientRect())`), 'it is in view while it has the focus')
  await page.key('Enter')
  await page.key('Tab')
  assert.equal(await page.run(`!!document.activeElement.closest('.places .list')`), true)
  clean()
})

test('colours go from one visitor to nine tenths of all, and the numbers of each are below the map', async () => {
  await page.go(`${s.url}/sites/shop`)
  await wait(900)
  const fill = name => page.run(`(() => { const e = ${land(name)}, s = getComputedStyle(e.querySelector('.spot') ?? e.querySelector('path')); return e.querySelector('.spot') ? s.stroke : s.fill })()`)
  const seen = [await fill('United States'), await fill('Germany'), await fill('Brazil'), await fill('New Zealand')]
  assert.equal(new Set(seen).size, 4, seen.join())
  const [none, first, ...rest] = (await page.text('.scale')).split('\n').map(x => x.trim()).filter(Boolean)
  assert.equal(none, 'None')
  assert.match(first, /^1/)
  assert.match(rest.at(-1), /180 visitors$/)
  assert.equal(await page.text('.unknown'), 'Country not known: 2 visitors, 1.0%')
  clean()
})

test('a click on the map does what a click in the list does, is marked, and can be taken back', async () => {
  await page.go(`${s.url}/sites/shop?from=7d`)
  const list = await page.run(`[...document.querySelectorAll('.places .list a')].find(a => a.innerText === 'Brazil').href`)
  await page.after(() => press('Brazil'))
  assert.equal(await page.run('location.href'), list)
  assert.match(await page.text('.chip'), /country=BR/)
  assert.equal(await page.text('.stat strong'), '3')
  assert.equal(await page.text('.places .list tr.on th'), 'Brazil')
  assert.deepEqual(await tips(), ['Brazil 3 visitors, 100% Click to show all countries again'], 'its number stays in view')
  await page.after(() => press('Brazil'))
  assert.equal(await page.run('location.search'), '?from=7d')
  assert.equal(await page.run(`document.querySelectorAll('.land.on, .places tr.on').length`), 0)
  await page.after(() => page.click('.unknown a'))
  assert.equal(await page.text('.stat strong'), '2')
  clean()
})

test('every country fits on the map, and its box stays in the window', async () => {
  for (const width of [1440, 768, 390, 320]) {
    await page.look({ width })
    await page.go(`${s.url}/sites/everywhere`)
    assert.deepEqual(await page.run(STICKS_OUT), [], `at ${width}`)
    if (width === 1440) assert.deepEqual(await page.run(UNCLEAR), [])
    const bad = await page.run(`(() => {
      const all = [...document.querySelectorAll('.land')], bad = all.length === ${ALL.length - 1} ? [] : [all.length + ' countries']
      const map = document.querySelector('.globe').getBoundingClientRect()
      for (const e of all) {
        e.focus({ preventScroll: true })
        const t = e.querySelector('.tip').getBoundingClientRect(), p = (e.querySelector('.spot') ?? e.querySelector('path')).getBoundingClientRect()
        if (t.left < 0 || t.right > innerWidth || t.top < map.top - 60 || t.bottom > map.bottom + 60) bad.push(e.querySelector('title').textContent + ' ' + [t.left, t.right, t.top - map.top].map(Math.round))
        if (p.left < map.left - 6 || p.right > map.right + 6) bad.push(e.querySelector('title').textContent + ' is outside')
      }
      return bad
    })()`)
    assert.deepEqual(bad, [], `at ${width}`)
    assert.match(await page.text('.places'), /Not on the map: Antarctica, 1 visitor/)
  }
  await page.look()
  clean()
})

test('where no country is known the page says why, and shows no empty map', async () => {
  await page.go(`${s.url}/sites/nowhere`)
  assert.match(await page.text('.places'), /No country is known for these 3 visitors\.\s+The addresses that events come from do not reach this server\. The proxy in front of it has to send X-Forwarded-For/)
  assert.equal(await page.run(`document.querySelectorAll('.world').length`), 0)
})

test('nothing moves for those who asked for that', async () => {
  const moving = `[...document.querySelectorAll('.land path')].flatMap(e => e.getAnimations()).length`
  const names = `[...new Set([...document.querySelectorAll('.land path')].map(e => getComputedStyle(e).animationName))].sort().join()`
  await page.go(`${s.url}/sites/shop`)
  assert.equal(await page.run(names), 'land,none,spot')
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await page.go(`${s.url}/sites/shop`)
  assert.equal(await page.run(names), 'none')
  assert.equal(await page.run(moving), 0)
  await page.look()
})
