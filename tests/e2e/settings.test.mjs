// What the settings pages do, over every door: many sites at once, goals before they are saved, old keys, and what
// only somebody who is signed in may do.
import test, { after, before, describe } from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, PASSWORD, Server, wait } from './lib/server.mjs'
import { openAdapters, parseText } from './lib/adapters.mjs'

const DAY = 86_400_000
let server, ask, here
const keys = {}
before(async () => {
  server = await Server.start()
  await server.login()
  for (const [site, tags] of [['shop', ['web', 'eu']], ['blog', ['web']], ['docs', ['help']]]) keys[site] = await server.site(site, { tags })
  ask = await openAdapters(server)
  here = await signIn()
})
after(async () => {
  await ask?.close()
  await server?.remove()
})

// One address may sign in ten times a minute, so the tests share `here`.
const signIn = async () => (await server.post('/api/v1/login', { email: OWNER, password: PASSWORD })).headers.get('set-cookie').split(';')[0]
const mine = (where, body) => server.post(where, body, { cookie: here, origin: server.url })
const write = args => server.op('sites_write', args)
const confirmOf = said => /confirm=(\S+)/.exec(said)?.[1]
const rowOf = (answer, site) => Object.fromEntries(answer.rows.find(r => r[0] === site).map((c, i) => [answer.cols[i], c]))
const tagsOf = async site => rowOf(await server.op('sites', { limit: 200 }), site).tags
const send = (key, events) => server.post('/batch/', { api_key: key, historical_migration: true, batch: events })
const event = (name, days, who = 'u1', properties = {}) => ({ event: name, distinct_id: who, timestamp: new Date(Date.now() - days * DAY).toISOString(), properties })

/** Asks until `check` is happy, because events are stored a moment after they were taken. */
async function until(check) {
  for (let i = 0; ; i++) {
    try { return await check() } catch (e) { if (i > 100) throw e }
    await wait(50)
  }
}

/** A person's own command, with their password on stdin. */
async function person(...args) {
  const r = await server.cli([...args, '--as', OWNER], { input: `${PASSWORD}\n` })
  return { ok: r.code === 0, said: r.code === 0 ? r.out : r.err }
}

describe('many sites in one step', () => {
  test('every door shows the same preview, and one token changes them all', async () => {
    const args = { action: 'update', site: 'tag:web', add_tags: ['small'], drop_tags: ['eu'] }
    const said = {}
    for (const [name, call] of Object.entries(ask.text)) {
      const r = await call('sites_write', args)
      assert.ok(r.ok, `${name}: ${r.said}`)
      said[name] = r.said.replace(/confirm=\S+/, 'confirm=T')
    }
    assert.equal(new Set(Object.values(said)).size, 1, JSON.stringify(said, null, 1))
    assert.match(said.cli, /update 2 sites/)
    assert.equal(await tagsOf('blog'), 'web')

    const preview = await ask.text.cli('sites_write', args)
    const done = await ask.text['mcp http v1']('sites_write', { ...args, confirm: confirmOf(preview.said) })
    assert.ok(done.ok, done.said)
    assert.deepEqual([await tagsOf('shop'), await tagsOf('blog'), await tagsOf('docs')], ['web small', 'web small', 'help'])
  })

  test('a token is void once one of the sites changed, and never fits other sites', async () => {
    const args = { action: 'update', site: 'shop,blog', tz: 'Europe/London' }
    const confirm = confirmOf((await write(args)).notes.join(' '))
    await assert.rejects(write({ ...args, site: 'shop,docs', confirm }))
    await write({ action: 'update', site: 'blog', tz: 'Asia/Tokyo' })
    await assert.rejects(write({ ...args, confirm }))
    const again = confirmOf((await write(args)).notes.join(' '))
    assert.ok(again !== confirm)
    await write({ ...args, confirm: again })
  })

  test('changes made at the same time all count', async () => {
    for (const site of ['busy', 'busy-1', 'busy-2', 'busy-3']) await server.site(site)
    const form = (row, fields) => fetch(`${server.url}/sites/busy/settings`, { method: 'POST', redirect: 'manual', headers: { cookie: here, origin: server.url }, body: new URLSearchParams({ row, ...fields }) })
    for (let round = 0; round < 10; round++) {
      const tags = [0, 1, 2, 3].map(n => `t${round}-${n}`)
      await Promise.all(tags.map(t => write({ action: 'update', site: 'busy', add_tags: [t] })))
      assert.deepEqual((await tagsOf('busy')).split(' ').sort(), tags)
      const links = await Promise.all([1, 2, 3].map(n => form('linked', { do: 'link', with: `busy-${n}` })))
      assert.deepEqual(links.map(r => r.status), [303, 303, 303])
      const page = await (await fetch(`${server.url}/sites/busy/settings`, { headers: { cookie: here } })).text()
      assert.deepEqual([...page.matchAll(/name="which" value="([^"]+)"/g)].map(m => m[1]), ['busy-1', 'busy-2', 'busy-3'])
      for (const n of [1, 2, 3]) await write({ action: 'unlink', site: `busy-${n}` }).catch(e => assert.equal(e.status, 404))
      await write({ action: 'update', site: 'busy', clear: ['tags'] })
    }
    // A tag that comes in while many sites are changed is either in the preview's way, or stays.
    for (let round = 0; round < 10; round++) {
      const args = { action: 'update', site: 'busy,busy-1', add_tags: ['many'] }
      const confirm = confirmOf((await write(args)).notes.join(' '))
      const [all] = await Promise.all([write({ ...args, confirm }).then(() => true, e => { assert.equal(e.status, 409); return false }), write({ action: 'update', site: 'busy', add_tags: ['one'] })])
      assert.deepEqual((await tagsOf('busy')).split(' ').sort(), all ? ['many', 'one'] : ['one'])
      for (const site of ['busy', 'busy-1']) await write({ action: 'update', site, clear: ['tags'] })
    }
  })

  test('a token for one site changes no other, and does not tell that there are others', async () => {
    const made = await mine('/api/v1/tokens', { name: 'shop only', scopes: ['config:read', 'sites:write'], sites: ['shop'] })
    const token = (await made.json()).rows[0][0]
    const all = await server.op('sites_write', { action: 'archive', site: '*' }, token)
    const text = JSON.stringify(all)
    assert.ok(text.includes('shop') && !text.includes('blog') && !text.includes('docs'), text)
    await assert.rejects(server.op('sites_write', { action: 'archive', site: 'shop,blog' }, token), e => e.status === 404 || e.status === 403)
  })
})

describe('one site', () => {
  test('a shorter keep time says how many events go before anything is saved', async () => {
    assert.equal((await send(keys.docs, [event('opened', 200), event('opened', 190), event('opened', 1)])).status, 200)
    const args = { action: 'update', site: 'docs', keep_days: 90 }
    const preview = await until(async () => {
      const p = await write(args)
      assert.match(p.notes.join(' '), /2 events in prod/)
      return p
    })
    const keeps = async () => JSON.stringify(await server.op('sites', { site: 'docs' }))
    const before = await keeps()
    assert.ok((await write({ ...args, keep_days: 400 })).head)
    assert.notEqual(await keeps(), before)
    // The token stood for the values of before.
    await assert.rejects(write({ ...args, confirm: confirmOf(preview.notes.join(' ')) }))
    const again = await write(args)
    await write({ ...args, confirm: confirmOf(again.notes.join(' ')) })
    assert.match(await keeps(), /90/)
  })

  test('goals are counted before they are saved, the same over every door', async () => {
    await send(keys.shop, [event('sign_up', 1, 'u1', { plan: 'pro' }), event('sign_up', 2, 'u2', { plan: 'free' }), event('opened', 3)])
    const args = { action: 'test_goals', site: 'shop', goals: ['signup=sign_up', 'typo=signup'] }
    await until(async () => assert.match((await ask.text.cli('sites_write', args)).said, /\n@signup\|sign_up\|2\|2/))
    const said = []
    for (const [name, call] of Object.entries(ask.text)) {
      const r = await call('sites_write', args)
      assert.ok(r.ok, `${name}: ${r.said}`)
      said.push(r.said)
    }
    assert.equal(new Set(said).size, 1)
    assert.match(said[0], /never called signup|no event was ever called signup\. Did you mean sign_up\?/)
    assert.ok(!JSON.stringify(await server.op('sites', { site: 'shop' })).includes('typo'), 'nothing is saved')
  })

  test('an old key is refused once it is blocked, and the new one goes on', async () => {
    const turn = { action: 'rotate_key', site: 'blog', key: 'public' }
    const old = keys.blog
    const made = await write({ ...turn, confirm: confirmOf((await write(turn)).notes.join(' ')) })
    const fresh = made.rows[0][0]
    assert.notEqual(fresh, old)
    assert.equal((await send(old, [event('opened', 0.1)])).status, 200)

    // The key that pages use now cannot be blocked.
    await assert.rejects(write({ action: 'block_key', site: 'blog', old_key: fresh }))
    const block = { action: 'block_key', site: 'blog', old_key: old }
    const preview = await write(block)
    await write({ ...block, confirm: confirmOf(preview.notes.join(' ')) })
    await until(async () => assert.equal((await send(old, [event('opened', 0.1)])).status, 401))
    assert.equal((await send(fresh, [event('opened', 0.1)])).status, 200)
  })
})

describe('only for somebody who is signed in', () => {
  const get = (where, headers) => fetch(server.url + where, { headers })

  test('an owner\'s token cannot reach any of it', async () => {
    const auth = { authorization: `Bearer ${server.token}` }
    for (const where of ['/api/v1/sign-ins', '/api/v1/server']) {
      assert.equal((await get(where, auth)).status, 403, where)
      assert.equal((await get(where, {})).status, 401, where)
    }
    for (const [where, body] of [['/api/v1/sign-ins/end', { others: true }], ['/api/v1/me', { name: 'Eve' }], ['/api/v1/members/withdraw', { email: OWNER }]]) {
      assert.equal((await server.post(where, body, auth)).status, 403, where)
    }
    const tools = (await ask.clients['mcp http v1'].listTools()).tools.map(t => t.name)
    assert.deepEqual(tools.sort(), ['events', 'flags', 'flags_write', 'issues', 'issues_write', 'overview', 'query', 'schema', 'sites', 'sites_write', 'sourcemaps', 'sourcemaps_write', 'trace'])
  })

  test('ending the other sign-ins keeps this one', async () => {
    const other = await signIn()
    const list = await (await get('/api/v1/sign-ins', { cookie: here })).json()
    assert.equal(list.rows.filter(r => r[3] === 'yes').length, 1)
    assert.ok(!JSON.stringify(list).includes(here.split('=')[1]))
    assert.equal((await server.post('/api/v1/sign-ins/end', { others: true }, { cookie: here })).status, 403, 'not without an origin')
    assert.equal((await mine('/api/v1/sign-ins/end', { others: true })).status, 200)
    assert.deepEqual([(await get('/api/v1/me', { cookie: here })).status, (await get('/api/v1/me', { cookie: other })).status], [200, 401])

    const one = await signIn()
    const id = (await (await get('/api/v1/sign-ins', { cookie: one })).json()).rows.find(r => r[3] === 'yes')[0]
    const ended = await person('account', 'end', id)
    assert.ok(ended.ok, ended.said)
    assert.equal((await get('/api/v1/me', { cookie: one })).status, 401)
    assert.ok(!(await person('account', 'end')).ok)
    // Tokens belong to machines and go on.
    await server.op('sites')
  })

  test('a name, a copy, and the state of the server', async () => {
    assert.match((await person('account', 'name', 'Ann Example')).said, /called Ann Example/)
    assert.match(await (await get('/api/v1/members', { cookie: here })).text(), /Ann Example/)
    assert.equal((await mine('/api/v1/members/withdraw', { email: OWNER })).status, 409)
    const copy = await server.cli(['backup'])
    assert.equal(copy.code, 0, copy.err)
    const file = /bloodhog-\d{8}-\d{6}\.db/.exec(copy.out)[0]
    const state = await person('status')
    assert.ok(state.ok && state.said.includes(file) && /takes events\|yes/.test(state.said), state.said)
  })
})

test('the list of 130 sites is quick', async () => {
  const before = parseText((await ask.text['rest text']('sites', { limit: 200 })).said).length
  for (let i = before; i < 130; i++) await server.site(`app-${i}`, { tags: ['many'] })
  const times = []
  for (let i = 0; i < 5; i++) {
    const t = performance.now()
    const r = await ask.text['rest text']('sites', { limit: 200 })
    times.push(performance.now() - t)
    assert.equal(parseText(r.said).length, 130)
  }
  // Far above what it takes, for a machine that does other things.
  assert.ok(Math.min(...times) < 500, `${times.map(Math.round)}`)
  const args = { action: 'update', site: 'tag:many', add_tags: ['new'] }
  const t = performance.now()
  await write({ ...args, confirm: confirmOf((await write(args)).notes.join(' ')) })
  assert.ok(performance.now() - t < 2_000)
  assert.equal(await tagsOf('app-129'), 'many new')
})
