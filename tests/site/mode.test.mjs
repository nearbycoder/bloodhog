// Light and dark: the two palettes, and the switch in a real headless Chrome. Without one, or without WebGL for the
// liquid, those tests say so and are left out. The counter never reaches the server it is for.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Browser, wait } from '../ui/browser.mjs'
import { DIR, start } from './server.mjs'

const read = f => fs.readFileSync(path.join(DIR, f), 'utf8')
const css = read('css/site.css')
/** The names and values of the block that begins with `head`. */
const tokens = head => {
  const at = css.indexOf(head)
  assert.ok(at >= 0, `site.css has no ${head}`)
  return Object.fromEntries([...css.slice(at, css.indexOf('}', at)).matchAll(/(--[\w-]+|color-scheme): ([^;]+);/g)].map(m => [m[1], m[2]]))
}
const light = tokens('\n:root {'), dark = tokens(':root[data-mode=dark] {')
const rgb = hex => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`

test('the dark palette is the same for the system and for the choice, and names only what the light one has', () => {
  assert.deepEqual(tokens(':root:not([data-mode=light]) {'), dark)
  assert.ok(Object.keys(dark).length > 20)
  for (const name of Object.keys(dark)) assert.ok(name in light, name)
  assert.deepEqual([light['color-scheme'], dark['color-scheme']], ['light', 'dark'])
})

test('words and drawings stand out from their ground in both modes', () => {
  const part = x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4
  const lum = hex => [.2126, .7152, .0722].reduce((sum, k, i) => sum + k * part(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255), 0)
  for (const [mode, own] of [['light', light], ['dark', { ...light, ...dark }]]) {
    const hex = name => { const v = name[0] === '#' ? name : own[name], to = v.match(/^var\((--[\w-]+)\)$/); return to ? hex(to[1]) : v.length === 4 ? v.replace(/\w/g, '$&$&') : v }
    const least = (min, over, ...names) => { for (const n of names) { const [a, b] = [lum(hex(n)), lum(hex(over))].sort((x, y) => y - x), c = (a + .05) / (b + .05); assert.ok(c >= min, `${mode}: ${n} on ${over} is ${c.toFixed(2)}, and needs ${min}`) } }
    least(4.5, '--paper', '--ink', '--soft', '--shout')
    least(4.5, '--night', '#e9efec', '#9dada7')
    least(4.5, '#ffffff', '--blood', '--coffee', '--pitch')
    least(4.5, '--ink', '--on-ink', '--card')
    least(4.5, '--groove', '--ink')
    least(4.5, '--hover', '--soft')
    // Large letters and drawings.
    least(3, '--paper', '#7a8883', '--blood', '--coffee', '--s2', '--s3', '--s4', '--s5', '--s6', '--s7')
    least(3, '--night', '--blood')
  }
})

test('both pages decide before the style sheet, and tell the browser the colours of their ground', () => {
  for (const f of ['index.html', '404.html']) {
    const page = read(f), at = what => { const i = page.search(what); assert.ok(i > 0, `${f}: ${what}`); return i }
    assert.ok(at(/<meta name="theme-color"/) < at(/<script src="\/?js\/mode\.js"><\/script>/) && at(/js\/mode\.js/) < at(/<link rel="stylesheet"/), f)
    at(/<meta name="color-scheme" content="light dark">/)
    for (const [mode, own] of [['light', light], ['dark', dark]]) at(new RegExp(`<meta name="theme-color" content="${own['--paper']}" media="\\(prefers-color-scheme: ${mode}\\)" data-of="${mode}">`))
    // The policy refuses both, so neither would do anything.
    assert.doesNotMatch(page, /<style|\sstyle=|<script>|\son\w+="/, f)
  }
})

let browser, site, missing
before(async () => {
  if (!process.env.SITE_URL) site = await start()
  try { browser = await Browser.start({ hosts: ['app.bloodhog.com'] }) } catch (e) { if (!/no Chrome/.test(e.message)) throw e; missing = e.message }
})
after(async () => { await browser?.stop(); site?.child.kill('SIGKILL') })

const url = p => (process.env.SITE_URL?.replace(/\/$/, '') ?? site.url) + p
const pages = []
const open = async options => { const p = await browser.page(options); pages.push(p); return p }
/** Closes its pages whatever happens: Chrome hides a page behind the others in the end, and a hidden one draws nothing. */
const inChrome = (name, run) => test(name, async t => {
  if (missing) return t.skip(missing)
  try { await run(t) } finally { for (const p of pages.splice(0)) { await p.send('Page.close').catch(() => {}); p.close() } }
})
const system = (p, value) => p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] })
const ground = p => p.run('getComputedStyle(document.documentElement).backgroundColor')
const bar = p => p.run('getComputedStyle(document.querySelector(".top")).backgroundColor')
/** What the browser paints its own parts with. */
const theme = p => p.run('[...document.querySelectorAll("meta[name=theme-color]")].filter(m => matchMedia(m.media).matches).map(m => m.content).join()')
const looks = async (p, own, why) => {
  assert.deepEqual([await ground(p), await theme(p), await p.run('getComputedStyle(document.documentElement).colorScheme')], [rgb(own['--paper']), own['--paper'], own['color-scheme']], why)
}
const clean = p => assert.deepEqual(p.problems.filter(x => !x.includes('app.bloodhog.com')), [])

inChrome('without a choice the system decides, also while the page is open and without scripts', async () => {
  for (const script of [true, false]) {
    const p = await open({ dark: true, script })
    await p.go(url('/'))
    await looks(p, dark, `dark, scripts ${script}`)
    await system(p, 'light')
    await looks(p, light, `light, scripts ${script}`)
    assert.equal(await p.run('getComputedStyle(document.querySelector(".mode")).display !== "none"'), script)
    if (script) assert.equal(await p.run('localStorage.getItem("mode")'), null)
    clean(p)
  }
})

inChrome('the switch changes everything at once, and the choice stays and wins over the system', async () => {
  for (const width of [1440, 390, 320]) {
    const p = await open({ width, height: 800 })
    await p.go(url('/'))
    assert.equal(await p.run('document.querySelector(".mode").getAttribute("aria-label")'), 'Switch to dark')
    const b = await p.box('.mode')
    assert.ok(b.w >= 24 && b.h >= 24 && b.x >= 0 && b.x + b.w <= width, JSON.stringify(b))
    assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'), `${width} is too narrow`)
    // The bar has a transition of its own, and must not lag behind.
    assert.equal(await p.run('(document.querySelector(".mode").click(), getComputedStyle(document.querySelector(".hub")).backgroundColor)'), rgb(dark['--ink']))
    await looks(p, dark, 'chosen')
    if (await p.run('document.documentElement.classList.contains("live")')) assert.equal(await bar(p), rgb(dark['--paper']))
    assert.equal(await p.run('document.querySelector(".mode").getAttribute("aria-label")'), 'Switch to light')
    await p.until('!document.documentElement.classList.contains("turning")')
    await system(p, 'light')
    await p.go(url('/'))
    await looks(p, dark, 'after a new start')
    await p.go(url('/nope'))
    await looks(p, dark, 'on the page for lost addresses')
    await p.go(url('/'))
    await p.run('document.querySelector(".mode").focus()')
    await p.key('Enter')
    await system(p, 'dark')
    await looks(p, light, 'light chosen, dark system')
    assert.equal(await p.run('localStorage.getItem("mode")'), 'light')
    p.problems = p.problems.filter(x => !x.includes('/nope'))
    clean(p)
  }
})

inChrome('no picture shows the other mode before the chosen one', async () => {
  const p = await open()
  await p.go(url('/'))
  await p.click('.mode')
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.grounds = []; (function look() { if (document.body) grounds.push(getComputedStyle(document.documentElement).backgroundColor); requestAnimationFrame(look) })()` })
  for (const to of ['/', '/nope']) {
    await p.go(url(to))
    await p.until('grounds.length > 5')
    assert.deepEqual(await p.run('[...new Set(grounds)]'), [rgb(dark['--paper'])], to)
  }
})

inChrome('a print is light, whatever the screen shows', async () => {
  for (const chosen of [false, true]) {
    const p = await open({ dark: !chosen })
    await p.go(url('/'))
    if (chosen) await p.click('.mode')
    await looks(p, dark, 'on the screen')
    await p.send('Emulation.setEmulatedMedia', { media: 'print', features: [{ name: 'prefers-color-scheme', value: chosen ? 'light' : 'dark' }] })
    assert.equal(await p.run('getComputedStyle(document.querySelector(".lede")).color'), rgb(light['--ink']), `chosen: ${chosen}`)
  }
})

inChrome('the switch works without storage, and a value that is none is no choice', async () => {
  const p = await open()
  await p.go(url('/'))
  await p.run('localStorage.setItem("mode", "sepia")')
  await p.go(url('/'))
  await looks(p, light, 'sepia')
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'Object.defineProperty(window, "localStorage", { get() { throw new Error("refused") } })' })
  await p.go(url('/'))
  await p.click('.mode')
  await looks(p, dark, 'no storage')
  clean(p)
})

inChrome('the liquid takes the colours of the mode, moving and standing still', async t => {
  const p = await open({ dark: true })
  await p.go(url('/'))
  if (!await p.run('document.documentElement.classList.contains("live")')) return t.skip('this Chrome has no WebGL')
  // The middle of the round mark behind the errors, asked in the picture in which it was drawn.
  const blot = before => p.run(`(async () => {
    ${before}
    await new Promise(r => requestAnimationFrame(r))
    const c = document.querySelector('#stream'), gl = c.getContext('webgl2'), b = document.querySelector('.cause-fig svg').getBoundingClientRect(), k = c.width / innerWidth, px = new Uint8Array(4)
    gl.readPixels(Math.round((b.x + b.width / 2) * k), Math.round(c.height - (b.y + b.height / 2) * k), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    return 'rgb(' + [...px.slice(0, 3)].join(', ') + ')'
  })()`)
  await p.run('scrollTo({ top: document.querySelector(".ask").getBoundingClientRect().top + scrollY + 4.7 * innerHeight, behavior: "instant" })')
  await p.until('document.querySelector("[data-fig=errors]").classList.contains("on")')
  // After a while without a hand on it nothing is drawn any more.
  await wait(2600)
  assert.equal(await blot(''), 'rgb(0, 0, 0)', 'the picture stands still')
  const near = (got, want, why) => { const n = s => s.match(/\d+/g).map(Number); assert.ok(n(got).every((v, i) => Math.abs(v - n(rgb(want))[i]) <= 1), `${why}: ${got}, not ${rgb(want)}`) }
  near(await blot('document.querySelector(".mode").click()'), light['--blood'], 'the switch')
  await p.run('document.querySelector(".mode").click()')
  await wait(100)
  near(await blot(''), dark['--blood'], 'and back')
  clean(p)
})
