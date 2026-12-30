// What people do with mails and passwords in a browser: be invited, forget a password, choose their mails, send a test.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { FROM, KEY, Nightmail, fault } from '../e2e/lib/nightmail.mjs'
import { Browser } from './browser.mjs'
import { openRow, signIn, STICKS_OUT, UNCLEAR } from './pages.mjs'

let s, b, service
before(async () => {
  service = await Nightmail.start()
  s = await Server.start({ env: { BLOODHOG_NIGHTMAIL_KEY: KEY, BLOODHOG_MAIL_FROM: FROM, BLOODHOG_NIGHTMAIL_URL: service.url, BLOODHOG_URL: 'https://stats.example' } })
  await s.login()
  b = await Browser.start()
})
after(async () => { await b?.stop(); await s?.remove(); await service?.stop() })

const words = page => page.text('main')
/** The link of a mail, at the address the server has in this test. */
const linkOf = m => s.url + /https:\/\/stats\.example(\/password\?t=\S+)/.exec(m.text)[1]

async function fits(page, name) {
  for (const width of [1440, 390]) {
    await page.look({ width })
    assert.deepEqual(await page.run(STICKS_OUT), [], `${name} at ${width}`)
  }
  assert.deepEqual(await page.run(UNCLEAR), [], name)
  assert.deepEqual(page.problems.splice(0), [], name)
}

test('an owner invites somebody, who comes in with the link and chooses their mails', async () => {
  const owner = await b.page()
  await signIn(owner, s.url, OWNER, PASSWORD)
  await owner.go(`${s.url}/settings/people`)
  await openRow(owner, 'add')
  await owner.fill('#add input[type=email]', 'eve@example.com')
  await owner.after(() => owner.click('#add .btns .button'))
  assert.match(await owner.text('#person-eve_40example_com'), /The invitation is on its way[\s\S]*Open/)
  await owner.go(`${s.url}/settings/people`)
  assert.match(await owner.text('#person-eve_40example_com'), /Invited, no password yet/)
  await fits(owner, 'people')

  const m = await service.mail(m => m.to === 'eve@example.com')
  const eve = await b.page()
  await eve.go(linkOf(m))
  assert.match(await words(eve), /Choose a password[\s\S]*eve@example\.com/)
  await fits(eve, 'choose')
  await eve.fill('input[name=password]', 'her own long password')
  await eve.after(() => eve.click('main form .button'))
  assert.match(await words(eve), /Your password is saved/)
  await signIn(eve, s.url, 'eve@example.com', 'her own long password')
  await eve.go(`${s.url}/settings/account`)
  assert.equal(await eve.run('document.querySelectorAll("#mails input[type=checkbox]:checked").length'), 0, 'nobody gets these mails without asking')
  await openRow(eve, 'weekly')
  await eve.click('#f-weekly')
  await eve.after(() => eve.click('#weekly .button'))
  assert.match(await eve.text('#weekly'), /Every Monday morning[\s\S]*You get them from now on/)
  await openRow(eve, 'tz')
  await eve.run('document.querySelector("#f-tz-tz").select()')
  await eve.fill('#f-tz-tz', 'Europe/London')
  await eve.after(() => eve.click('#tz .button'))
  assert.match(await eve.text('#tz'), /Europe\/London[\s\S]*Saved/)
  assert.deepEqual(await eve.run('[document.querySelector("#f-weekly").checked, document.querySelector("#f-alerts").checked, document.querySelector("#f-tz-tz").value]'), [true, false, 'Europe/London'], 'one choice leaves the others as they are')
  await fits(eve, 'account')
  eve.close()
  owner.close()
})

test('the sign-in page leads to a link for a new password', async () => {
  const p = await b.page()
  await p.go(`${s.url}/login`)
  await p.after(() => p.click('main a[href="/forgot"]'))
  await p.fill('input[name=email]', OWNER)
  await p.after(() => p.click('main form .button'))
  assert.match(await words(p), /If somebody with this address has an account/)
  await fits(p, 'forgot')
  const m = await service.mail(m => m.to === OWNER)
  await p.go(linkOf(m))
  assert.match(await words(p), /Choose a new password/)
  p.close()
})

test('a test shows what the mail service said, and then that it works', async () => {
  const p = await b.page()
  await signIn(p, s.url, OWNER, PASSWORD)
  await p.go(`${s.url}/settings/server?open=test`)
  service.next = [{ status: 403, body: fault('SENDER_NOT_OWNED', 'example.com is not verified in this workspace.') }]
  await p.fill('#f-test-to', OWNER)
  await p.after(() => p.click('#test .button'))
  assert.match(await p.text('#test'), /SENDER_NOT_OWNED[\s\S]*DNS records/)
  // Chrome notes an answer of 409 as an error of the page.
  p.problems.length = 0
  await fits(p, 'email')
  await p.after(() => p.click('#test .button'))
  assert.match(await p.text('#test'), /handed over|has taken/i)
  p.close()
})
