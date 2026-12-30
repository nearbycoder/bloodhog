// Settings that take more than one step, in a real Chrome: ticks in the list of sites, goals that are tried first, and
// questions before something goes for good.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { openRow, signIn, STICKS_OUT } from './pages.mjs'
import { seed } from './seed.mjs'

let b, s, page

before(async () => {
  ;[b, s] = await Promise.all([Browser.start(), Server.start()])
  await s.login()
  await seed(s.url, s.token, { days: 7 })
  page = await b.page()
  await signIn(page, s.url, OWNER, PASSWORD)
})

after(async () => {
  await b?.stop()
  await s?.remove()
})

const clean = p => assert.deepEqual(p.problems.splice(0), [])
const LIST = '/settings'
const BOXES = `[...document.querySelectorAll('.picking tbody [name=pick]')]`
const ticked = (p = page) => p.run(`${BOXES}.filter(x => x.checked).map(x => x.value)`)
const sent = (p = page) => p.run(`[...new Set(new FormData(document.querySelector('.picking')).getAll('pick'))].sort()`)
const count = (p = page) => p.run(`document.querySelector('.cnt').textContent`)
/** A click on the box of the site with this number, as the mouse does it. */
const tick = (n, more = {}, p = page) => p.run(`${BOXES}[${n}].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...${JSON.stringify(more)} }))`)
const retype = async (selector, text) => { await page.run(`document.querySelector(${JSON.stringify(selector)}).select()`); await page.type(text) }
const choose = (what, p = page) => p.run(`document.querySelector('.many select').value = ${JSON.stringify(what)}`)
const next = (p = page) => p.after(() => p.click('.many .button'))
const press = (value, p = page) => p.after(() => p.run(`document.querySelector('button[value=${value}]').click()`))

test('ticks take a stretch with shift, survive the filters, and go along', async () => {
  await page.go(s.url + LIST)
  const all = await page.run(`${BOXES}.map(x => x.value)`)
  await tick(1)
  await tick(3, { shiftKey: true })
  assert.deepEqual(await ticked(), all.slice(1, 4))
  assert.equal(await count(), '3 picked')
  await tick(2)
  assert.deepEqual(await ticked(), [all[1], all[3]])
  // The filter hides at least one of them. It stays picked, and the bar says so.
  await page.fill('.sift input[type=search]', all[1])
  await page.until(`location.search.includes('q=')`)
  assert.deepEqual(await ticked(), [all[1]])
  assert.equal(await count(), '2 picked, 1 not in this list')
  assert.deepEqual(await sent(), [all[1], all[3]].sort())
  // They are still there for who opens a site and comes back.
  await page.after(() => page.click('.picking .n'))
  await page.after(() => page.run('history.back()'))
  assert.equal(await count(), '2 picked, 1 not in this list')
  clean(page)
})

test('all sites of the list are ticked with one box, also those that are not shown', async () => {
  await page.go(s.url + LIST)
  await page.run(`document.querySelector('#every').click()`)
  assert.deepEqual(await ticked(), await page.run(`${BOXES}.map(x => x.value)`))
  await tick(0)
  assert.equal(await page.run(`document.querySelector('#every').checked`), false)
  await page.run(`document.querySelector('#every').click()`)
  await page.run(`document.querySelector('#every').click()`)
  assert.deepEqual([await ticked(), await count()], [[], ''])
  clean(page)
})

test('many sites get a tag after a preview, and the way back keeps the ticks', async () => {
  await page.go(s.url + LIST)
  await tick(0)
  await tick(1)
  const picked = await ticked()
  await choose('tags')
  await next()
  assert.match(await page.text('h1'), /Tags, 2 sites/)
  await press('back')
  assert.deepEqual(await ticked(), picked)
  assert.ok(await page.run(`document.querySelector('#list').getBoundingClientRect().top < innerHeight / 2`), 'the list is in view')
  await next()
  await page.fill('[name=add]', 'autumn')
  await page.after(() => page.key('Enter'))
  assert.match(await page.text('.quest'), /2 sites change\./)
  assert.equal(await page.run(`document.querySelectorAll('.will .tg.new').length`), 2)
  assert.equal(await page.run(`document.querySelector('.go-on').disabled`), false)
  // The button is about the value of the preview, not about another one.
  await retype('[name=add]', 'winter')
  assert.equal(await page.run(`document.querySelector('.go-on').disabled`), true)
  await retype('[name=add]', 'autumn')
  await press('look')
  await press('apply')
  assert.equal(await page.run('location.pathname'), LIST)
  assert.match(await page.text('main'), /2 sites/)
  assert.deepEqual(await ticked(), [], 'what is done is not ticked any more')
  await page.go(`${s.url}${LIST}?tag=autumn`)
  assert.deepEqual((await page.run(`${BOXES}.map(x => x.value)`)).sort(), picked.sort())
  clean(page)
})

test('on a phone the bar for many sites covers nothing until something is ticked, and nothing sticks out', async () => {
  for (const width of [320, 390]) {
    const p = await b.page({ width, height: 700 })
    await signIn(p, s.url, OWNER, PASSWORD)
    await p.go(s.url + LIST)
    const place = `getComputedStyle(document.querySelector('.many')).position`
    assert.equal(await p.run(place), 'static')
    await tick(0, {}, p)
    assert.equal(await p.run(place), 'sticky')
    for (const what of ['tags', 'mode', 'keep', 'tz', 'preset', 'archive']) {
      await choose(what, p)
      await next(p)
      assert.deepEqual(await p.run(STICKS_OUT), [], `${what} at ${width}`)
      if (what === 'preset') { await press('look', p); assert.deepEqual(await p.run(STICKS_OUT), [], `the preview at ${width}`) }
      await press('back', p)
    }
    clean(p)
    p.close()
  }
})

test('a goal is tried before it is saved', async () => {
  const site = `${s.url}/sites/fieldnotes/settings?open=add-goal`
  const rule = async text => { await page.go(site); await page.fill('#f-add-goal-event', text); await page.after(() => page.run(`document.querySelector('#add-goal [name=test]').click()`)) }
  await rule('sign_up')
  assert.match(await page.text('#add-goal .tried'), /Counts [\d,]+ events? of the last 28 days/)
  assert.equal(await page.run(`document.querySelector('#f-add-goal-event').value`), 'sign_up')
  await rule('signup')
  assert.match(await page.text('#add-goal .tried'), /No event is called “signup” so far\.[\s\S]*Did you mean this one/)
  // The button takes the name that is sent, and tests again.
  await page.after(() => page.click('#add-goal [name=use]'))
  assert.match(await page.text('#add-goal .tried'), /Counts [\d,]+ events?/)
  assert.equal(await page.run(`document.querySelector('#f-add-goal-event').value`), 'sign_up')
  await rule('/docs/*')
  // Enter in the field of the link tries it and does not save.
  await page.fill('#add-goal .try', 'https://fieldnotes.example/docs/start')
  await page.after(() => page.key('Enter'))
  assert.match(await page.text('#add-goal .tried'), /Yes, a click on it counts/)
  assert.equal(await page.run(`document.querySelector('#goals').innerText.includes('Saved')`), false)
  // What was tried is not saved yet, so closing the row asks.
  await page.run(`window.asked = 0; window.confirm = () => (window.asked++, true); 0`)
  await page.click('#add-goal > summary')
  assert.equal(await page.run('window.asked'), 1)
  clean(page)
})

test('an old key is blocked after a question, and then it is listed as blocked', async () => {
  const to = `${s.url}/sites/kite/settings`
  await page.go(to)
  await page.after(() => page.run(`document.querySelector('[aria-label="Replace the public key of Staging"]').click()`))
  await page.after(() => page.click('#key-staging-public .quest .button'))
  await page.after(() => page.run(`document.querySelector('#keys .past button').click()`))
  assert.match(await page.text('#keys .quest'), /cannot be/i)
  await page.after(() => page.run(`document.querySelector('#keys .quest .button').click()`))
  assert.match(await page.text('#keys'), /Blocked/)
  clean(page)
})

test('sites are linked by typing a name, and taken out again', async () => {
  await page.go(`${s.url}/sites/kite/settings?open=linked`)
  await page.fill('#f-linked-with', 'fieldnotes')
  await page.after(() => page.click('#linked .fl .button'))
  assert.match(await page.text('#linked'), /Fieldnotes[\s\S]*linked/i)
  // What is said about it has room on a phone, too.
  await page.look({ width: 320 })
  assert.deepEqual(await page.run(STICKS_OUT), [])
  assert.ok(await page.run(`document.querySelector('#linked > summary .l').clientWidth > 80`))
  await page.look()
  await openRow(page, 'linked')
  await page.after(() => page.run(`document.querySelector('#linked .linked button').click()`))
  assert.match(await page.text('#linked > summary'), /None/)
  clean(page)
})

test('another browser is signed out from the account', async () => {
  await page.go(`${s.url}/settings/account`)
  const others = `document.querySelectorAll('#sign-ins form').length`
  const before = await page.run(others)
  await fetch(`${s.url}/login`, { method: 'POST', redirect: 'manual', headers: { origin: s.url }, body: new URLSearchParams({ email: OWNER, password: PASSWORD }) })
  await page.go(`${s.url}/settings/account`)
  assert.equal(await page.run(others), before + 1)
  await page.after(() => page.run(`[...document.querySelectorAll('#sign-ins button')].find(x => /everywhere else/.test(x.textContent)).click()`))
  assert.match(await page.text('#sign-ins'), /This browser/)
  assert.doesNotMatch(await page.text('#sign-ins'), /Another browser/)
  assert.equal(await page.run('location.pathname'), '/settings/account', 'this one stays signed in')
  clean(page)
})
