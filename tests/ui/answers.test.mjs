// What the server answers to a form stands where the reader looks, on a wide screen and on a phone, with and without
// scripts. Long pages hid a question about deleting behind the end of the window before this was tested.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { openRow, signIn, STICKS_OUT } from './pages.mjs'
import { seed } from './seed.mjs'

let b, s, cookies

before(async () => {
  ;[b, s] = await Promise.all([Browser.start(), Server.start()])
  await s.login()
  // Events go by whole months, so a shorter time to keep needs a month that is over.
  await seed(s.url, s.token, { days: 45 })
  const p = await b.page()
  await signIn(p, s.url, OWNER, PASSWORD)
  cookies = (await p.send('Network.getCookies', { urls: [s.url] })).cookies
  p.close()
})

after(async () => {
  await b?.stop()
  await s?.remove()
})

/** A signed-in page. Few sign-ins in a minute are allowed, so all of them share one. */
const enter = async options => {
  const p = await b.page(options)
  for (const { name, value, path, secure, httpOnly, sameSite } of cookies) await p.send('Network.setCookie', { name, value, path, secure, httpOnly, sameSite, url: s.url })
  return p
}

/** What is wrong with the place of `selector`: not on the screen, or something lies over its corners. */
const hidden = selector => `(() => {
  const e = document.querySelector(${JSON.stringify(selector)})
  if (!e) return 'it is not there'
  const r = e.getBoundingClientRect()
  if (r.top < 0 || r.bottom > innerHeight + 0.5) return 'it is at ' + Math.round(r.top) + ' to ' + Math.round(r.bottom) + ' of ' + innerHeight
  for (const y of [r.top + 6, r.bottom - 6]) {
    const over = document.elementFromPoint(r.left + r.width / 2, y)
    if (!over || !e.contains(over) && !over.contains(e)) return 'at ' + Math.round(y) + ' lies ' + over?.outerHTML.slice(0, 80)
  }
  return ''
})()`
const ARRIVED = 'document.activeElement?.matches("[data-answer], [aria-invalid=true]")'

const SITE = '/sites/fieldnotes/settings', KITE = '/sites/kite/settings', ACCOUNT = '/settings/account'

for (const [width, height] of [[1440, 900], [390, 844]]) for (const script of [true, false]) {
  test(`every answer is on the screen at ${width} by ${height} ${script ? 'with' : 'without'} scripts`, async () => {
    const p = await enter({ width, height, script })
    const seen = async (what, selector) => {
      if (script) await p.until(ARRIVED)
      assert.equal(await p.run(hidden(selector)), '', what)
      assert.deepEqual(await p.run(STICKS_OUT), [], what)
      if (script) assert.equal(await p.run(`!!document.activeElement.closest(${JSON.stringify(selector)}) || document.activeElement.matches('[aria-invalid=true]')`), true, `the keyboard is there: ${what}`)
    }
    const open = (path, row) => p.go(`${s.url}${path}?open=${row}#${row}`)
    const send = selector => p.after(() => p.click(selector))

    await open(KITE, 'delete')
    await send('#delete .button')
    await seen('the question before a site is deleted', '#delete .quest')
    await p.fill('#delete .quest input:not([type=hidden])', 'another name')
    await send('#delete .quest .button')
    await seen('the wrong name', '#delete .err')
    await send('#delete .quest a')
    assert.equal(await p.run(hidden('#delete > summary')), '', 'the row after Cancel')
    assert.equal(await p.text('#delete .quest'), null)

    await p.go(s.url + KITE)
    await send('#key-dev-public button')
    await seen('the question before a key is replaced', '#key-dev-public .quest')
    await send('#key-dev-public .quest .button')
    await seen('the new key', '#key-dev-public [data-answer]')
    await send('#keys .past button')
    await seen('the question before a key is blocked', '#keys .quest')
    await send('#keys .quest a')
    assert.equal(await p.text('#keys .quest'), null)

    // A site has room for one secret key per environment, so the last size takes another site.
    await open(script ? KITE : '/sites/lantern/settings', 'key-new')
    await send('#key-new .button')
    await seen('a new secret key', '.once')

    await open(SITE, 'keep')
    await p.run(`document.querySelector('#f-keep-keep').select()`)
    await p.type('3')
    await send('#keep .button')
    await seen('the question before events are deleted', '#keep .quest')
    await send('#keep .quest a')
    assert.equal(await p.text('#keep .quest'), null)

    await open(SITE, 'add-goal')
    await p.fill('#f-add-goal-event', 'signup')
    await send('#add-goal [name=test]')
    await seen('a goal that never came', '#add-goal .tried')
    await send('#add-goal [name=use]')
    await seen('a goal that came', '#add-goal .tried')

    await open(ACCOUNT, 'token')
    await p.fill('#f-token-name', `Helper ${width} ${script}`)
    await send('#token > .body .button')
    await seen('a new token', '.once')
    p.close()
  })
}

test('saving leaves the page where it was', async () => {
  const p = await enter()
  await p.go(s.url + SITE)
  await openRow(p, 'dates')
  await p.run(`scrollTo({ top: scrollY + 40, behavior: 'instant' })`)
  const top = `Math.round(document.querySelector('#dates').getBoundingClientRect().top)`
  await p.click('#f-dates-tz')
  const was = await p.run(top)
  await p.after(() => p.key('Enter'))
  await p.until(`document.activeElement === document.querySelector('#dates > summary')`)
  assert.ok(Math.abs(await p.run(top) - was) <= 1, `the row moved from ${was} to ${await p.run(top)}`)
  p.close()
})

test('the sites of a token are ticked, and only then asked for', async () => {
  const p = await enter()
  await p.go(`${s.url}${ACCOUNT}?open=token#token`)
  const boxes = `[...document.querySelectorAll('#token [name=site]')].some(x => x.checkVisibility())`
  assert.equal(await p.run(boxes), false)
  await p.click('#token-some')
  assert.equal(await p.run(boxes), true)
  await p.fill('#f-token-name', 'Two sites')
  await p.after(() => p.click('#token > .body .button'))
  await p.until(`document.activeElement.matches('[aria-invalid=true]')`)
  assert.equal(await p.run(hidden('#token .err')), '', 'nothing was ticked')
  assert.equal(await p.run(`document.querySelector('#token-some').checked`), true)
  for (const slug of ['kite', 'lantern']) await p.click(`#token [name=site][value=${slug}]`)
  await p.after(() => p.click('#token > .body .button'))
  const made = await p.run(`[...document.querySelectorAll('.opt')].find(x => /^Two sites/.test(x.innerText)).textContent`)
  assert.match(made, /kite/i)
  assert.match(made, /lantern/i)
  assert.doesNotMatch(made, /All sites/)
  p.close()
})

test('the bar for many sites never lies over what the keyboard is on', async () => {
  for (const width of [1440, 390]) {
    const p = await enter({ width, height: 420 })
    await p.go(`${s.url}/settings`)
    await p.run(`document.querySelector('.picking tbody [name=pick]').click()`)
    await p.run(`document.querySelector('.picking tbody [name=pick]').focus()`)
    const at = 'document.activeElement.closest("tbody") && document.activeElement'
    let steps = 0
    while (await p.run(`!!(${at})`)) {
      steps++
      assert.equal(await p.run(`(() => { const r = (${at}).getBoundingClientRect(), m = document.querySelector('.many').getBoundingClientRect(); return r.bottom > m.top + 1 && r.top < m.bottom - 1 ? (${at}).outerHTML.slice(0, 80) : '' })()`), '', `${width}, step ${steps}`)
      await p.key('Tab')
    }
    assert.ok(steps > 12, `${steps} steps`)
    p.close()
  }
})

test('of many sign-ins the newest are shown, and the others are one click away', async () => {
  for (let i = 0; i < 6; i++) await fetch(`${s.url}/login`, { method: 'POST', redirect: 'manual', headers: { origin: s.url }, body: new URLSearchParams({ email: OWNER, password: PASSWORD }) })
  const p = await enter()
  await p.go(s.url + ACCOUNT)
  const shown = `[...document.querySelectorAll('#sign-ins form button')].filter(x => x.checkVisibility() && x.textContent.trim() === 'Sign out').length`
  const few = await p.run(shown)
  assert.ok(few <= 4, `${few} are shown`)
  await p.click('#sign-ins .older > summary')
  assert.ok(await p.run(shown) >= 6)
  p.close()
})
