// Invitations, forgotten passwords and tests, through a mail service on this machine that can fail in every documented way.
import test, { after, before, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { OWNER, PASSWORD, Server, tempFolder, wait } from './lib/server.mjs'
import { FROM, KEY, Nightmail, fault, ownCertificate } from './lib/nightmail.mjs'

const BASE = 'https://stats.example'
const mailEnv = service => ({ BLOODHOG_NIGHTMAIL_KEY: KEY, BLOODHOG_MAIL_FROM: FROM, BLOODHOG_NIGHTMAIL_URL: service.url, BLOODHOG_URL: BASE, BLOODHOG_PROXY_HOPS: '1' })
const secretOf = m => /\/password\?t=(bh_link_[\w-]+)/.exec(m.text)[1]
const cookieOf = r => r.headers.get('set-cookie').split(';')[0]

/** Each form and sign-in comes from another visitor, so that the limit of one is not in the way. */
let visitors = 0
const visitor = () => ({ 'x-forwarded-for': `203.0.113.${++visitors}` })

async function boot(options) {
  const service = await Nightmail.start(options)
  const server = await Server.start({ env: mailEnv(service) })
  await server.login()
  return { service, server, async remove() { await server.remove(); await service.stop() } }
}

const form = (server, where, fields, headers = {}) =>
  fetch(server.url + where, { method: 'POST', redirect: 'manual', body: new URLSearchParams(fields), headers: { origin: server.url, ...visitor(), ...headers } })
const signIn = (server, email, password) => server.post('/api/v1/login', { email, password }, visitor())
const mailCli = (server, args) => server.cli(['mail', ...args, '--as', OWNER], { input: `${PASSWORD}\n` })
/** The same over the API, for somebody who is signed in. */
const mailTest = (server, session) => server.post('/api/v1/mail/test', { to: 'x@example.com' }, { cookie: session, origin: server.url, accept: 'text/plain' })
const invite = (server, email) => server.cli(['members', 'set', email, '--invite', '--as', OWNER], { input: `${PASSWORD}\n` })

/** Everything the server keeps on disk, as one text. */
const onDisk = server => fs.readdirSync(server.data, { recursive: true }).map(f => path.join(server.data, f)).filter(f => fs.statSync(f).isFile()).map(f => fs.readFileSync(f, 'latin1')).join('\n')

describe('mail', () => {
  let w
  before(async () => { w = await boot() })
  after(() => w?.remove())

  test('an invited user chooses a password with the link from the mail', async () => {
    const { server, service } = w
    const r = await invite(server, 'eve@example.com')
    assert.equal(r.code, 0, r.err)
    const m = await service.mail(m => m.to === 'eve@example.com')
    assert.equal(m.from, FROM)
    assert.equal(m.kind, 'transactional')
    assert.equal(m.tracking, false)
    assert.ok(m.html.includes(`${BASE}/password?t=`) && !m.html.includes('<img') && !m.html.includes(server.url))
    const secret = secretOf(m)
    assert.ok(!r.out.includes(secret))
    const page = await fetch(`${server.url}/password?t=${secret}`)
    assert.equal(page.status, 200)
    assert.equal((await form(server, '/password', { t: secret, password: 'hers is long enough' })).status, 303)
    assert.equal((await form(server, '/password', { t: secret, password: 'another long enough' })).status, 404)
    assert.equal((await signIn(server, 'eve@example.com', 'hers is long enough')).status, 200)
  })

  test('a forgotten password: the same answer for everybody, and every session ends', async () => {
    const { server, service } = w
    const session = cookieOf(await signIn(server, 'eve@example.com', 'hers is long enough'))
    const answers = []
    for (const email of ['nobody@example.com', 'eve@example.com']) {
      const r = await form(server, '/forgot', { email }, { host: 'evil.example', 'x-forwarded-host': 'evil.example' })
      answers.push([r.status, r.headers.get('location'), await r.text()])
    }
    assert.deepEqual(answers[0], answers[1])
    const m = await service.mail(m => m.to === 'eve@example.com' && m.subject.startsWith('Choose a new'))
    assert.ok(m.text.includes(`${BASE}/password?t=`) && !JSON.stringify(m).includes('evil.example'))
    assert.equal((await form(server, '/password', { t: secretOf(m), password: 'a new long password' })).status, 303)
    assert.equal((await fetch(`${server.url}/api/v1/ops`, { headers: { cookie: session } })).status, 401)
    assert.equal((await signIn(server, 'eve@example.com', 'hers is long enough')).status, 401)
    await service.mail(m => m.to === 'eve@example.com' && m.subject.includes('was changed'))
    assert.ok(!service.mails.some(m => m.to === 'nobody@example.com'))
  })

  test('somebody chooses the mails they get, and a made-up link ends nothing', async () => {
    const { server } = w
    const set = await mailCli(server, ['mine', '--weekly', 'on', '--tz', 'Europe/London'])
    assert.ok(set.code === 0 && /Europe\/London/.test(set.out), set.err + set.out)
    const bad = await fetch(`${server.url}/unsubscribe?u=weekly-1-aaaaaaaa`, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    assert.equal(bad.status, 404)
  })

  test('a test shows the real error with its fix, for every way it can fail', async () => {
    const { server, service } = w
    const cases = [
      [{ status: 401, body: fault('AUTH_INVALID', 'The API key is not valid.') }, /AUTH_INVALID[\s\S]*BLOODHOG_NIGHTMAIL_KEY/],
      [{ status: 403, body: fault('SENDER_NOT_OWNED', 'The domain is not verified.') }, /SENDER_NOT_OWNED[\s\S]*DNS/],
      [{ status: 409, body: fault('IDEMPOTENCY_CONFLICT', 'Other body.') }, /IDEMPOTENCY_CONFLICT/],
      [{ status: 422, body: fault('RECIPIENT_INELIGIBLE', 'The address bounced.') }, /RECIPIENT_INELIGIBLE/],
      [{ status: 429, body: fault('RATE_LIMITED', 'Too many.', true), headers: { 'retry-after': '7' } }, /RATE_LIMITED/],
      [{ status: 503, body: '<html>down</html>' }, /503/],
      [{ status: 302, headers: { location: `${service.url}/elsewhere` } }, /302/],
      [{ status: 401, body: fault('AUTH_INVALID', `The key ${KEY} is unknown.`) }, /AUTH_INVALID/],
      // The key stands where a long text is cut.
      [{ status: 401, body: fault('AUTH_INVALID', `${'x'.repeat(280)}${KEY}`) }, /AUTH_INVALID/],
      ['cut', /connection to .* failed|could not be read/],
      ['half', /could not be read|connection to .* failed/],
    ]
    const session = cookieOf(await signIn(server, OWNER, PASSWORD))
    for (const [plan, want] of cases) {
      service.next = [plan]
      const r = await mailTest(server, session)
      const said = await r.text()
      assert.equal(r.status, 409, `${JSON.stringify(plan)}: ${said}`)
      assert.match(said, want)
      assert.match(said, /\nfix: ./)
      assert.ok(!said.includes(KEY.slice(0, 6)), said)
    }
    service.next = [cases[1][0]]
    const bad = await mailCli(server, ['test', 'x@example.com'])
    assert.ok(bad.code === 1 && /SENDER_NOT_OWNED[\s\S]*fix: /.test(bad.err), bad.err)
    // A redirect was not followed, so the key went nowhere else.
    assert.ok(!service.asked.some(a => a.path === '/elsewhere'))
    const good = await mailCli(server, ['test', 'x@example.com'])
    assert.ok(good.code === 0 && /handed over/.test(good.out), good.err)
  })

  test('a link that the service repeats is not written down, and ends when its mail is given up', async () => {
    const { server, service } = w
    service.next = [body => ({ status: 422, body: fault('CONTENT_REJECTED_SPAM', `Bad link ${/https\S+t=\S+/.exec(body.text)[0]}`) })]
    const r = await invite(server, 'dan@example.com')
    assert.equal(r.code, 0, r.err)
    const session = cookieOf(await signIn(server, OWNER, PASSWORD))
    const lines = async () => (await fetch(`${server.url}/api/v1/mail`, { headers: { cookie: session, accept: 'text/plain' } })).text()
    for (let i = 0; !/dan@example\.com\|given up/.test(await lines()); i++) {
      assert.ok(i < 100, await lines())
      await wait(100)
    }
    const secret = secretOf(service.asked.at(-1).body)
    assert.ok(!(server.log + await lines()).includes(secret.slice(0, 16)))
    assert.equal((await fetch(`${server.url}/password?t=${secret}`)).status, 404)
  })

  test('a slow mail service holds up neither pages nor events', async () => {
    const { server, service } = w
    const key = await server.site('shop')
    service.next = [{ status: 202, body: { id: 'late' }, after: 60_000 }]
    const session = cookieOf(await signIn(server, OWNER, PASSWORD))
    const started = Date.now(), before = service.asked.length
    const slow = mailTest(server, session)
    await service.came(before + 1)
    const t = Date.now()
    assert.equal((await fetch(`${server.url}/login`)).status, 200)
    assert.equal((await server.post('/batch', { api_key: key, batch: [{ event: 'opened', distinct_id: 'u1' }] })).status, 200)
    assert.ok(Date.now() - t < 2_000, `${Date.now() - t} ms`)
    const r = await slow
    assert.ok(r.status === 409 && Date.now() - started < 25_000)
    assert.match(await r.text(), /did not answer in time/)
  })

  test('the owner sees what was sent, but no secret', async () => {
    const { server, service } = w
    const r = await mailCli(server, ['status'])
    assert.ok(r.code === 0 && r.out.includes('eve@example.com'), r.err)
    const kept = onDisk(server) + server.log + r.out
    assert.ok(!kept.includes(KEY))
    const secrets = service.mails.filter(m => m.text.includes('bh_link_')).map(secretOf)
    assert.equal(secrets.length, 2)
    secrets.push(...service.asked.filter(a => a.body?.text.includes('bh_link_')).map(a => secretOf(a.body)))
    for (const s of secrets) assert.ok(!kept.includes(s), 'the secret of a link is left after the mail was sent')
  })
})

test('a mail that could not go out waits, survives a restart and is sent once, with the same key', async () => {
  const w = await boot()
  try {
    const { server, service } = w
    service.next = [{ status: 503, body: fault('CONTENT_SCREEN_UNAVAILABLE', 'Later.', true), headers: { 'retry-after': '1' } }]
    assert.equal((await invite(server, 'eve@example.com')).code, 0)
    await service.came(1)
    // Killed before the wait is written down it would try again at once, which is right too, but not what this is about.
    for (let i = 0; !/is tried again/.test(server.log); i++) { assert.ok(i < 400, server.log); await wait(25) }
    await server.stop('SIGKILL')
    await server.boot()
    await service.mail(m => m.to === 'eve@example.com', 60_000)
    assert.equal(service.asked.length, 2)
    assert.equal(service.asked[0].key, service.asked[1].key)
    assert.deepEqual(service.asked[0].body, service.asked[1].body)
    assert.ok(service.asked[1].at - service.asked[0].at >= 25_000, 'it was tried again too early')
  } finally { await w.remove() }
})

test('a certificate that nobody signed gets no key and no mail', async () => {
  const folder = tempFolder()
  const w = await boot({ cert: ownCertificate(folder) })
  try {
    const r = await mailCli(w.server, ['test', 'x@example.com'])
    assert.equal(r.code, 1)
    assert.match(r.err, /certificate[\s\S]*signed by nobody/)
    assert.equal(w.service.asked.length, 0)
  } finally { await w.remove(); fs.rmSync(folder, { recursive: true, force: true }) }
})

test('without the settings email is off and says so, and nothing else changes', async () => {
  const server = await Server.start({ env: { BLOODHOG_NIGHTMAIL_KEY: KEY, BLOODHOG_MAIL_FROM: FROM } })
  try {
    await server.login()
    const status = await mailCli(server, ['status'])
    assert.ok(/Email is off/.test(status.out + status.err) && /BLOODHOG_URL/.test(status.out + status.err), status.out + status.err)
    const r = await invite(server, 'eve@example.com')
    assert.ok(r.code === 1 && /BLOODHOG_URL/.test(r.err), r.err)
    const old = await server.cli(['members', 'set', 'eve@example.com', '--password', '--as', OWNER], { input: `${PASSWORD}\nher first password\n` })
    assert.equal(old.code, 0, old.err)
    const changed = await server.cli(['password', '--as', 'eve@example.com'], { input: 'her first password\nher second password\n' })
    assert.equal(changed.code, 0, changed.err)
    assert.equal((await signIn(server, 'eve@example.com', 'her second password')).status, 200)
  } finally { await server.remove() }
})
