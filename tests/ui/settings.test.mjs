// The pages of the settings in a real Chrome: rows that open in place, the cursor, the filters, and all of it without a script.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { openRow, signIn, STICKS_OUT } from './pages.mjs'
import { seed } from './seed.mjs'

let b, s, page, cookie

before(async () => {
  ;[b, s] = await Promise.all([Browser.start(), Server.start()])
  await s.login()
  await seed(s.url, s.token, { days: 7 })
  page = await b.page()
  await signIn(page, s.url, OWNER, PASSWORD)
  cookie = (await page.send('Network.getCookies', { urls: [s.url] })).cookies.map(c => `${c.name}=${c.value}`).join('; ')
})

after(async () => {
  await b?.stop()
  await s?.remove()
})

const clean = p => assert.deepEqual(p.problems.splice(0), [])
const KITE = '/sites/kite/settings'
const at = (p = page) => p.run('document.activeElement.id || document.activeElement.closest("[id]")?.id')
const isOpen = (row, p = page) => p.run(`document.getElementById(${JSON.stringify(row)}).open`)
const retype = async (selector, text, p = page) => { await p.run(`document.querySelector(${JSON.stringify(selector)}).select()`); await p.type(text) }
/** Answers the question of the browser with yes or no, and counts how often it came. */
const answer = (yes, p = page) => p.run(`window.asked = 0; window.confirm = () => (window.asked++, ${yes}); 0`)

test('a row opens in place with the cursor in its field, and says that it is saved', async () => {
  await page.go(s.url + KITE)
  await openRow(page, 'name')
  await page.until(`document.activeElement.id === 'f-name-name'`)
  // Its text is selected, so typing replaces it.
  await page.type('Red kite')
  await page.after(() => page.key('Enter'))
  assert.equal(await page.run('location.pathname'), KITE)
  assert.match(await page.text('#name'), /Red kite[\s\S]*Saved/)
  assert.equal(await isOpen('name'), false)
  await page.until(`document.activeElement === document.querySelector('#name > summary')`)
  assert.equal(await page.text('h1'), 'Red kite')
  // Enter opens the same row again, and Escape closes it.
  await page.key('Enter')
  await page.until(`document.activeElement.id === 'f-name-name'`)
  await retype('#f-name-name', 'Kite')
  await page.after(() => page.key('Enter'))
  assert.equal(await page.text('h1'), 'Kite')
  clean(page)
})

test('a refused value stays in its field, with the reason below it and the cursor in it', async () => {
  await page.go(`${s.url}${KITE}?open=dates`)
  await retype('#f-dates-tz', 'Europe/Nowhere')
  await page.after(() => page.click('#dates .button'))
  assert.match(await page.text('#dates .err'), /Europe\/Nowhere/)
  assert.deepEqual(await page.run(`(() => { const f = document.querySelector('#f-dates-tz'); return [f.value, f.getAttribute('aria-invalid'), document.getElementById(f.getAttribute('aria-describedby').split(' ')[0]) === document.querySelector('#dates .err')] })()`), ['Europe/Nowhere', 'true', true])
  await page.until(`document.activeElement.id === 'f-dates-tz'`)
  // The answer of 400 is an error of the page to Chrome.
  page.problems.length = 0
  await retype('#f-dates-tz', 'Europe/Lisbon')
  await page.after(() => page.click('#dates .button'))
  assert.match(await page.text('#dates'), /Europe\/Lisbon[\s\S]*Saved/)
  clean(page)
})

test('one row is open at a time, and a changed one is not closed without a question', async () => {
  await page.go(s.url + KITE)
  await openRow(page, 'name')
  await openRow(page, 'tags')
  assert.deepEqual([await isOpen('name'), await isOpen('tags')], [false, true], 'nothing was typed, so nothing is asked')
  await page.until(`document.activeElement.id === 'f-tags-tags'`)
  await page.type('changed')
  await answer(false)
  await page.click('#name > summary')
  assert.deepEqual([await isOpen('name'), await isOpen('tags'), await page.run('window.asked')], [false, true, 1])
  await page.run(`document.querySelector('#f-tags-tags').focus()`)
  await answer(true)
  await page.key('Escape')
  assert.deepEqual([await isOpen('tags'), await page.run('window.asked')], [false, 1])
  assert.equal(await page.run(`document.activeElement === document.querySelector('#tags > summary')`), true)
  assert.equal(await page.run(`document.querySelector('#f-tags-tags').value`), 'travel', 'what was typed is gone, as the question said')
  clean(page)
})

test('a goal is added, gets another name, is removed and put back', async () => {
  await page.go(`${s.url}${KITE}?open=add-goal#add-goal`)
  await page.fill('#f-add-goal-goal', 'booked')
  await page.fill('#f-add-goal-event', 'booking_done')
  await page.after(() => page.click('#add-goal .button'))
  assert.match(await page.text('#goal-booked'), /@booked[\s\S]*booking_done[\s\S]*Saved/)
  await openRow(page, 'goal-booked')
  await page.until(`document.activeElement.id === 'f-goal-booked-goal'`)
  await page.type('trip')
  await page.after(() => page.key('Enter'))
  assert.match(await page.text('#goal-trip'), /@trip[\s\S]*booking_done/)
  assert.equal(await page.run(`document.getElementById('goal-booked')`), null, 'it is the same goal')
  await openRow(page, 'goal-trip')
  await page.after(() => page.click('#goal-trip .textual.bad'))
  assert.match(await page.text('#goals'), /The goal trip is removed/)
  assert.equal(await page.run(`document.getElementById('goal-trip')`), null)
  await page.after(() => page.click('#goals .back .button'))
  assert.match(await page.text('#goal-trip'), /booking_done/)
  clean(page)
})

test('a key is replaced only after a question that can be read', async () => {
  for (const width of [1440, 320]) {
    await page.look({ width })
    await page.go(s.url + KITE)
    const old = await page.text('#key-dev-public code')
    await page.after(() => page.run(`document.querySelector('[aria-label="Replace the public key of Development"]').click()`))
    assert.ok(await page.run(`document.querySelector('#key-dev-public .quest').clientWidth > Math.min(400, innerWidth * .7)`), `room for the question at ${width}`)
    assert.equal(await page.text('#key-dev-public code'), old, 'nothing has changed yet')
    await page.after(() => page.click('#key-dev-public .quest .button'))
    assert.match(await page.text('#key-dev-public'), /The new key works/)
    assert.notEqual(await page.text('#key-dev-public code'), old)
  }
  await page.look()
  clean(page)
})

test('a wrong password is said at the field it was typed into', async () => {
  await page.go(`${s.url}/settings/account?open=password`)
  await page.fill('#f-password-current', 'not my password')
  await page.fill('#f-password-password', 'a new long password')
  await page.after(() => page.click('#password .button'))
  assert.match(await page.text('#password .err'), /This is not your password/)
  await page.until(`document.activeElement.id === 'f-password-current'`)
  assert.deepEqual(await page.run(`[...document.querySelectorAll('#password input[type=password]')].map(e => e.value)`), ['', ''])
  page.problems.length = 0
})

test('a name that another goal has is refused', async () => {
  await page.go(`${s.url}/sites/fieldnotes/settings?open=add-goal`)
  await page.fill('#f-add-goal-goal', 'signup')
  await page.fill('#f-add-goal-event', 'something_else')
  await page.after(() => page.click('#add-goal .button'))
  assert.match(await page.text('#add-goal .err'), /there is a goal signup already/i)
  page.problems.length = 0
})

test('the filters of the list work while typing and can be kept as an address', async () => {
  await page.go(`${s.url}/settings`)
  const shown = `[...document.querySelectorAll('#list .found a')].map(a => a.textContent)`
  const all = (await page.run(shown)).length
  const loads = page.loads
  await page.fill('.sift input[type=search]', 'kite')
  await page.until(`location.search.includes('q=kite')`)
  const found = await page.run(shown)
  assert.ok(found.length < all && found.some(x => /Kite/.test(x)), found.join())
  assert.equal(page.loads, loads, 'no page was loaded for it')
  assert.equal(await page.run('document.activeElement.type'), 'search', 'the cursor stays')
  await page.go(await page.run('location.href'))
  assert.deepEqual(await page.run(shown), found)
  assert.equal(await page.run(`document.querySelector('.sift input[type=search]').value`), 'kite')
  clean(page)
})

test('the list stays in its box at every width, also with long names, many tags and a wide font', async () => {
  const long = { tz: 'America/Argentina/ComodRivadavia', keep_days: 3650 }
  await s.site('long-one', { name: 'What Did I Come In Here For?', domains: ['somebody.example.io/what-did-i-come-in-here-for'], tags: ['first-tag', 'second-tag', 'third-tag', 'fourth-tag'], ...long })
  await s.site('long-two', { name: 'Donaudampfschifffahrtsgesellschaftskapitaen', domains: ['donaudampfschifffahrtsgesellschaftskapitaen.example'], tags: ['a-single-tag-that-is-rather-long'], ...long })
  try {
    for (const at of ['/settings', '/settings?to=delete']) {
      await page.go(s.url + at)
      for (const font of ['', 'Verdana, "DejaVu Sans", sans-serif']) {
        for (const width of [1920, 1440, 1321, 1320, 1280, 1200, 1138, 1101, 1100, 1024, 961, 960, 861, 761, 760, 620, 390, 320]) {
          await page.look({ width })
          const out = await page.run(`(() => {
            document.documentElement.style.fontFamily = document.body.style.fontFamily = ${JSON.stringify(font)}
            return [...document.querySelectorAll('.glance a, #list')].flatMap(box => {
              const edge = box.getBoundingClientRect().right + 1
              return [...box.querySelectorAll('*')].filter(e => !e.closest('.sr') && e.getClientRects().length && e.getBoundingClientRect().right > edge && !e.closest('.nm .d')).map(e => e.tagName + '.' + e.className)
            })
          })()`)
          assert.deepEqual(out, [], `${at} at ${width} in ${font || 'the font of the system'}`)
          assert.deepEqual(await page.run(STICKS_OUT), [], `${at} at ${width}`)
          // The last column is what the list is looked at for.
          assert.ok(await page.run(`[...document.querySelectorAll('.listed tbody .end')].every(e => e.getBoundingClientRect().width > 40)`))
        }
      }
    }
  } finally {
    await page.look()
    for (const site of ['long-one', 'long-two']) await s.op('sites_write', { action: 'archive', site })
  }
  clean(page)
})

test('from any page the search leads into the field of a setting', async () => {
  await page.go(`${s.url}/sites/kite`)
  await page.key('/', { text: '/' })
  await page.until(`document.activeElement.type === 'search'`)
  await page.type('kite zone')
  await page.until(`document.querySelector('.jump-box').innerText.includes('Time zone')`)
  await page.after(() => page.key('Enter'))
  assert.equal(await page.run('location.pathname + location.search'), `${KITE}?open=dates`)
  assert.equal(await isOpen('dates'), true)
  await page.until(`document.activeElement.id === 'f-dates-tz'`)
  clean(page)
})

test('a token gets the rights of its purpose, or the ones that are ticked', async () => {
  for (const [purpose, has, not] of [['ask', 'query:read', 'config:write'], ['setup', 'config:write', 'export']]) {
    await page.go(`${s.url}/settings/account?open=token`)
    await page.fill('#f-token-name', `For ${purpose}`)
    await page.click(`#for-${purpose}`)
    await page.after(() => page.click('#token .button'))
    const token = /bh_[\w-]+/.exec(await page.text('.once'))[0]
    const me = await (await fetch(`${s.url}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } })).text()
    assert.ok(me.includes(has) && !me.includes(not), me)
  }
  page.problems.length = 0
})

test('on a phone the parts are behind one bar, which opens and closes', async () => {
  const p = await b.page({ width: 320, height: 700 })
  await signIn(p, s.url, OWNER, PASSWORD)
  await p.go(s.url + KITE)
  assert.match(await p.text('.whereto > summary'), /Settings \/ Kite/)
  const shown = `document.querySelector('.whereto nav').checkVisibility()`
  assert.equal(await p.run(shown), false)
  await p.click('.whereto > summary')
  assert.equal(await p.run(shown), true)
  assert.deepEqual(await p.run(STICKS_OUT), [])
  await p.run(`document.querySelector('.whereto a[href$="#keys"]').click()`)
  await p.until(`location.hash === '#keys'`)
  assert.equal(await p.run(shown), false, 'a choice closes it')
  assert.ok(await p.run(`(() => { const t = document.querySelector('#keys h2').getBoundingClientRect(), bar = document.querySelector('.whereto').getBoundingClientRect(); return t.top >= bar.bottom - 1 && t.top < innerHeight })()`), 'the heading is below the bar')
  clean(p)
  p.close()
})

test('without a script every row, form, filter and question works', async () => {
  const get = async where => { const r = await fetch(s.url + where, { headers: { cookie, accept: 'text/html' } }); return r.text() }
  const post = (where, fields) => fetch(s.url + where, { method: 'POST', redirect: 'manual', body: new URLSearchParams(fields), headers: { cookie, origin: s.url, accept: 'text/html' } })
  // A row is a <details>, which a browser opens by itself.
  assert.match(await get(KITE), /<details id="name" class="opt/)
  const saved = await post(KITE, { do: 'tags', row: 'tags', tags: 'travel, birds' })
  assert.equal(saved.status, 303)
  assert.equal(saved.headers.get('location'), `${KITE}?ok=saved&row=tags#tags`)
  assert.match(await get(`${KITE}?ok=saved&row=tags`), /travel<[\s\S]*birds<[\s\S]*Saved/)
  assert.match(await get('/settings'), /<form class="sift[\s\S]*?<button[^>]*>Show/)
  assert.doesNotMatch(/id="list"[\s\S]*/.exec(await get('/settings?q=kite'))[0], />Fieldnotes</)
  assert.match(await get('/settings/find?q=kite+zone'), /href="\/sites\/kite\/settings\?open=dates#dates"/)
  await s.site('gone-soon')
  const ask = await (await post('/sites/gone-soon/settings', { do: 'delete', row: 'delete' })).text()
  const confirm = /name="confirm" value="([^"]+)"/.exec(ask)[1]
  assert.equal((await post('/sites/gone-soon/settings', { do: 'delete', row: 'delete', confirm, id: 'gone-soon' })).headers.get('location'), '/settings?ok=deleted')
  assert.equal((await fetch(`${s.url}/sites/gone-soon`, { headers: { cookie } })).status, 404)
})

test('old addresses lead to the new places', async () => {
  for (const [from, to] of [['/settings/email', '/settings/server#email'], [`/sites/kite/install`, `${KITE}?open=tag#install`]]) {
    const r = await fetch(s.url + from, { redirect: 'manual', headers: { cookie, accept: 'text/html' } })
    assert.deepEqual([r.status, r.headers.get('location')], [303, to])
  }
})
