// A temporary server talks only to an in-process mock on the loopback interface.
import test from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, PASSWORD, Server, wait } from './lib/server.mjs'
import { FROM, KEY, Nightmail } from './lib/nightmail.mjs'
import { exception, sendErrors } from './lib/issues.mjs'

test('production error mail is opt-in, count-only, persistent, and independently unsubscribable', async t => {
  const service = await Nightmail.start()
  t.after(() => service.stop())
  const base = 'https://stats.example'
  const server = await Server.start({ env: {
    BLOODHOG_NIGHTMAIL_URL: service.url, BLOODHOG_NIGHTMAIL_KEY: KEY, BLOODHOG_MAIL_FROM: FROM, BLOODHOG_URL: base,
  } })
  t.after(() => server.remove())
  await server.login()
  const mine = async (...args) => {
    const r = await server.cli(['--json', 'mail', 'mine', '--as', OWNER, ...args], { input: PASSWORD + '\n' })
    assert.equal(r.code, 0, r.err)
    return Object.fromEntries(JSON.parse(r.out).rows.map(([k, v]) => [k, v]))
  }
  const key = await server.site('unsafe-site', { name: 'Private Name', id_mode: 'persistent' })
  const events = Array.from({ length: 10 }, (_, i) => exception('sensitive-fingerprint', {
    ts: Date.now() - 30_000 - i, message: 'private failure content', user: 'private-identity-' + i, release: 'private-release',
  }))
  await sendErrors(server, key, ...events)
  assert.deepEqual(await mine('--alerts', 'on'), { weekly: 'no', alerts: 'yes', errors: 'no' })
  assert.equal(service.asked.length, 0)
  assert.deepEqual(await mine('--errors', 'on'), { weekly: 'no', alerts: 'yes', errors: 'yes' })
  await server.stop()
  await server.boot()
  const m = await service.mail(m => m.subject.includes('production issue'))
  assert.equal(m.to, OWNER)
  assert.equal(m.tracking, false)
  assert.equal(m.subject, '1 production issue across 1 site')
  assert.match(m.text, /10 occurrences in 15 minutes/)
  assert.match(m.unsubscribe.url, /^https:\/\/stats\.example\/unsubscribe\?u=errors-/)
  assert.doesNotMatch(m.text + m.html, /sensitive-fingerprint|private-|private failure|Private Name|unsafe-site|race\.example|physics\.js|redact-me|collide/)
  for (const event of events) assert.ok(!m.text.includes(event.uuid) && !m.html.includes(event.uuid))
  const link = new URL(m.text.match(/https:\/\/stats\.example\/errors\?\S+/)[0])
  assert.equal(Date.parse(link.searchParams.get('to')) - Date.parse(link.searchParams.get('from')), 15 * 60_000)
  const page = server.url + link.pathname + link.search
  assert.equal((await fetch(page, { redirect: 'manual' })).status, 303)
  const login = await server.post('/api/v1/login', { email: OWNER, password: PASSWORD })
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const report = await fetch(page, { headers: { cookie } })
  assert.equal(report.status, 200)
  assert.match(await report.text(), /10 occurrences/)
  await server.stop()
  await server.boot()
  // The mailer first wakes a second after startup. The durable cooldown must cover this pass too.
  await wait(1500)
  assert.equal(service.asked.length, 1)
  const stop = m.unsubscribe.url.replace(base, server.url)
  assert.match(await (await fetch(stop)).text(), /production error alerts/)
  assert.equal((await mine()).errors, 'yes')
  const click = () => fetch(stop, { method: 'POST', body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }) })
  assert.equal((await click()).status, 200)
  assert.equal((await click()).status, 200)
  assert.deepEqual(await mine(), { weekly: 'no', alerts: 'yes', errors: 'no' })
  assert.equal((await mine('--errors', 'on')).errors, 'yes')
  assert.equal((await mine('--errors', 'off')).errors, 'no')
})
