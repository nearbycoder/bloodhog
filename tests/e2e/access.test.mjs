// Who may see and change what, over every door.
import test, { after, before, describe } from 'node:test'
import assert from 'node:assert/strict'
import { OWNER, PASSWORD, Server, run } from './lib/server.mjs'
import { openAdapters } from './lib/adapters.mjs'

let server
before(async () => {
  server = await Server.start()
  await server.login()
  for (const site of ['mine', 'other']) await server.site(site, { tags: [site] })
})
after(() => server?.remove())

const cookieOf = r => r.headers.get('set-cookie').split(';')[0]
async function newToken(args) {
  const signed = await server.post('/api/v1/login', { email: OWNER, password: PASSWORD })
  const r = await server.post('/api/v1/tokens', args, { cookie: cookieOf(signed), origin: server.url })
  assert.equal(r.status, 200, await r.clone().text())
  return (await r.json()).rows[0][0]
}

describe('access', () => {
  test('without a token there is nothing to see', async () => {
    for (const op of ['overview', 'query', 'events', 'schema', 'sites', 'sites_write', 'issues', 'issues_write', 'trace', 'flags', 'flags_write', 'sourcemaps', 'sourcemaps_write', 'backup', 'tokens', 'members']) {
      assert.equal((await server.post(`/api/v1/${op}`, {})).status, 401, op)
      assert.equal((await server.post(`/api/v1/${op}`, {}, { authorization: 'Bearer bht_wrong' })).status, 401, op)
    }
    assert.equal((await server.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { accept: 'application/json, text/event-stream' })).status, 401)
    const cli = await run(['overview'], { env: { BLOODHOG_URL: server.url, BLOODHOG_TOKEN: 'bht_wrong' } })
    assert.equal(cli.code, 3)
  })

  test('an agent token reads its sites, does not see people and changes nothing', async () => {
    const token = await newToken({ name: 'agent', sites: ['mine'] })
    const ask = await openAdapters(server, token)
    try {
      for (const [name, client] of Object.entries(ask.clients)) {
        const names = (await client.listTools()).tools.map(t => t.name).sort()
        assert.deepEqual(names, ['flags', 'issues', 'overview', 'query', 'schema', 'sites', 'sourcemaps', 'trace'], name)
      }
      for (const [name, call] of Object.entries(ask.text)) {
        const seen = await call('sites', {})
        assert.ok(seen.ok && seen.said.includes('mine') && !seen.said.includes('other'), name)
        const hidden = await call('query', { kind: 'trend', sites: ['other'] })
        const missing = await call('query', { kind: 'trend', sites: ['nosuch'] })
        assert.equal(hidden.said.replaceAll('other', 'X'), missing.said.replaceAll('nosuch', 'X'), `${name} must not tell that the site exists`)
      }
      for (const [op, args] of [['events', { site: 'mine' }], ['sites_write', { action: 'archive', site: 'mine' }]]) {
        for (const name of ['rest text', 'cli']) {
          const r = await ask.text[name](op, args)
          assert.ok(!r.ok && /forbidden/.test(r.said), `${name} ${op}: ${r.said}`)
        }
      }
      assert.equal((await server.op('sites', {})).rows.length, 2)
    } finally { await ask.close() }
  })

  test('a delete needs the token of its preview, and the CLI and MCP share it', async () => {
    await server.site('doomed')
    const ask = await openAdapters(server)
    try {
      const args = { action: 'delete', site: 'doomed' }
      const preview = await ask.text.cli('sites_write', args)
      assert.ok(preview.ok, preview.said)
      const confirm = /confirm=(\S+)/.exec(preview.said)[1]
      assert.equal((await ask.text['mcp http v1']('sites_write', { ...args, confirm: `${confirm}x` })).ok, false)
      assert.equal((await ask.text['mcp http v1']('sites_write', { action: 'delete', site: 'mine', confirm })).ok, false)
      assert.equal((await server.op('sites')).rows.length, 3)
      const done = await ask.text['mcp http v1']('sites_write', { ...args, confirm })
      assert.ok(done.ok, done.said)
      assert.equal((await ask.text.cli('sites_write', { ...args, confirm })).ok, false)
      assert.equal((await server.op('sites')).rows.length, 2)
    } finally { await ask.close() }
  })

  test('a cookie counts only for pages of this server', async () => {
    const signed = await server.post('/api/v1/login', { email: OWNER, password: PASSWORD })
    const line = signed.headers.get('set-cookie')
    for (const part of ['HttpOnly', 'SameSite=Lax', 'Secure', 'Path=/']) assert.ok(line.includes(part), part)
    const write = origin => server.post('/api/v1/sites_write', { action: 'update', site: 'mine', name: 'Mine' }, { cookie: cookieOf(signed), ...(origin && { origin }) })
    assert.equal((await write('https://evil.example')).status, 403)
    assert.equal((await write(undefined)).status, 403)
    assert.equal((await write(server.url)).status, 200)
    assert.equal((await server.post('/api/v1/login', { email: OWNER, password: 'wrong' })).status, 401)
  })

  test('a revoked token stops working at once', async () => {
    const token = await newToken({ name: 'short', scopes: ['query:read'] })
    await server.op('overview', {}, token)
    const list = await server.cli(['--json', 'tokens', 'list', '--as', OWNER], { input: `${PASSWORD}\n` })
    const { cols, rows } = JSON.parse(list.out)
    const id = rows.find(r => r.includes('short'))[cols.indexOf('id')]
    const gone = await server.cli(['tokens', 'revoke', String(id), '--as', OWNER], { input: `${PASSWORD}\n` })
    assert.equal(gone.code, 0, gone.err)
    await assert.rejects(server.op('overview', {}, token), e => e.status === 401)
  })

  test('the setup token works once', async () => {
    const r = await server.post('/api/v1/setup', { setup_token: 'setup-token-of-the-e2e-tests', email: 'eve@example.com', password: 'another long password' })
    assert.ok(r.status === 403 || r.status === 409 || r.status === 401, `${r.status}`)
  })

  test('the health check of a container says yes only when the server answers', async () => {
    const env = { BLOODHOG_PORT: String(server.port) }
    assert.equal((await run(['healthcheck'], { env })).code, 0)
    assert.equal((await run(['healthcheck', '--ready'], { env })).code, 0)
    assert.notEqual((await run(['healthcheck', '--port', '1'])).code, 0)
  })
})
