// Passwords and who may sign in. No session may outlive the password it was opened with, also when both happen at once.
import test, { after, before, describe } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { OWNER, PASSWORD, Server } from './lib/server.mjs'
import { FROM, KEY, Nightmail } from './lib/nightmail.mjs'

const EVE = 'eve@example.com'
const cookieOf = r => r.headers.get('set-cookie').split(';')[0]

/** Each request comes from another visitor, so that the limit of one is not in the way. */
let visitors = 0
const visitor = () => ({ 'x-forwarded-for': `203.0.${113 + (++visitors >> 8)}.${visitors & 255}` })

describe('sessions and passwords', () => {
  let server, service, owner
  const signIn = (email, password) => server.post('/api/v1/login', { email, password }, visitor())
  const as = (cookie, where, body) => server.post(where, body, { cookie, origin: server.url, ...visitor() })
  const isIn = async cookie => (await fetch(`${server.url}/api/v1/ops`, { headers: { cookie } })).status === 200
  const setByOwner = password => as(owner, '/api/v1/members', { email: EVE, password })

  before(async () => {
    service = await Nightmail.start()
    server = await Server.start({ env: { BLOODHOG_NIGHTMAIL_KEY: KEY, BLOODHOG_MAIL_FROM: FROM, BLOODHOG_NIGHTMAIL_URL: service.url, BLOODHOG_URL: 'https://stats.example', BLOODHOG_PROXY_HOPS: '1' } })
    await server.login()
    owner = cookieOf(await signIn(OWNER, PASSWORD))
  })
  after(async () => { await server?.remove(); await service?.stop() })

  /** Signs in with `old` all the time while `change` runs, and gives the sessions that are still good afterwards. */
  async function survivors(old, change) {
    const got = []
    let on = true
    const clients = Array.from({ length: 5 }, async () => {
      while (on) {
        const r = await signIn(EVE, old)
        await r.text()
        if (r.status === 200) got.push(cookieOf(r))
      }
    })
    while (got.length < 10) await new Promise(r => setTimeout(r, 5))
    const r = await change()
    on = false
    await Promise.all(clients)
    assert.ok(r.status === 200 || r.status === 303, `${r.status}: ${await r.text()}`)
    const left = []
    for (const cookie of got) if (await isIn(cookie)) left.push(cookie)
    return { left: left.length, answer: r }
  }

  test('a sign-in with the old password ends with it, however it was changed', async () => {
    assert.equal((await setByOwner('password number 0')).status, 200)
    for (let round = 0; round < 3; round++) {
      const [a, b, c, d] = [0, 1, 2, 3].map(i => `password number ${round * 3 + i}`)
      assert.equal((await survivors(a, () => setByOwner(b))).left, 0, 'set by an owner')
      const mine = cookieOf(await signIn(EVE, b))
      const own = await survivors(b, () => as(mine, '/api/v1/password', { current: b, password: c }))
      assert.equal(own.left, 0, 'changed by herself')
      assert.ok(await isIn(cookieOf(own.answer)))
      const before = service.mails.length
      await fetch(`${server.url}/forgot`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: EVE }), headers: { origin: server.url, ...visitor() } })
      const mail = await service.mail(m => service.mails.indexOf(m) >= before && m.text.includes('/password?t='))
      const t = /\/password\?t=(bh_link_[\w-]+)/.exec(mail.text)[1]
      const reset = () => fetch(`${server.url}/password`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ t, password: d }), headers: { origin: server.url, ...visitor() } })
      assert.equal((await survivors(c, reset)).left, 0, 'reset with a link')
    }
  })

  test('an owner disables and enables somebody, and they are told of a password the owner sets', async () => {
    const eve = (...args) => server.cli(['members', 'set', EVE, '--as', OWNER, ...args], { input: `${PASSWORD}\nset by the owner\n` })
    const off = await eve('--disabled')
    assert.ok(off.code === 0 && /eve@example\.com.*\|yes\|/.test(off.out), off.err + off.out)
    assert.equal((await signIn(EVE, 'password number 9')).status, 401)
    // Nothing that is not asked for changes.
    assert.match((await eve('--name', 'Eve')).out, /eve@example\.com\|Eve.*\|yes\|/)
    const on = await eve('--enabled')
    assert.ok(on.code === 0 && !/eve@example\.com.*\|yes\|/.test(on.out), on.err + on.out)
    assert.equal((await signIn(EVE, 'password number 9')).status, 200)
    assert.equal((await eve('--disabled', '--enabled')).code, 2)
    const before = service.mails.length
    assert.equal((await eve('--password')).code, 0)
    await service.mail(m => service.mails.indexOf(m) >= before && m.to === EVE && m.subject.includes('was changed'))
  })

  test('changing a password on the command line leaves no session behind', async () => {
    const sessions = () => {
      const db = new DatabaseSync(path.join(server.data, 'bloodhog.db'), { readOnly: true })
      try { return db.prepare("SELECT count(*) AS n FROM login JOIN user ON user.id=login.user WHERE email=?").get(EVE).n } finally { db.close() }
    }
    assert.equal(sessions(), 0)
    const r = await server.cli(['password', '--as', EVE], { input: 'set by the owner\na password of her own\n' })
    assert.equal(r.code, 0, r.err)
    assert.equal(sessions(), 0)
    assert.equal((await signIn(EVE, 'a password of her own')).status, 200)
  })
})
