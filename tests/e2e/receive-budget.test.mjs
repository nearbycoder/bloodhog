// 100 Continue lets us hold actual incomplete requests without guessing when the server saw them.
import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { Server } from './lib/server.mjs'

const MiB = 1024 ** 2, small = 65536
const limit = 40 * MiB + small * 2
const mapCap = 8 * MiB + 4096
const chunkedMap = mapCap * 2 + small
const maps = '/api/v1/sourcemaps_write'

async function setup(t) {
  const s = await Server.start({ env: { BLOODHOG_BYTES_IN_FLIGHT: String(limit) } })
  t.after(() => s.remove())
  return s
}

// A single space is valid before any JSON object. The worker sees nothing until finish().
async function offer(t, s, { path = maps, length, token = 'invalid', ip, agent = false } = {}) {
  const headers = { expect: '100-continue', 'content-type': 'application/json' }
  if (token) headers.authorization = 'Bearer ' + token
  if (ip) headers['x-forwarded-for'] = ip
  if (length) headers['content-length'] = length
  else headers['transfer-encoding'] = 'chunked'
  const req = http.request(s.url + path, { method: 'POST', headers, agent, timeout: 4000 })
  t.after(() => req.destroy())
  const first = Promise.withResolvers(), final = Promise.withResolvers()
  const complete = result => { first.resolve(result); final.resolve(result) }
  req.on('timeout', () => req.destroy(new Error('upload timed out')))
  req.on('error', error => complete({ status: error.message }))
  req.on('continue', () => { req.write(' '); first.resolve({ status: 100 }) })
  req.on('response', res => {
    res.resume()
    res.on('end', () => complete({ status: res.statusCode, retry: res.headers['retry-after'] }))
    res.on('error', error => complete({ status: error.message }))
  })
  req.flushHeaders()
  return {
    ...await first.promise, req,
    finish: async (rest = '{}') => { req.end(rest); return (await final.promise).status },
    broken: async line => {
      // Receipt of the response body may precede the peer closing the parser's slot.
      // Register before writing so the close cannot race the listener.
      const socket = req.socket
      const closed = new Promise(resolve => socket.once('close', resolve))
      socket.write(line + '\r\n')
      await closed
      return (await final.promise).status
    },
    abort: async () => {
      // A local destroy can finish before the reactor notices the disconnect. Send EOF
      // mid-body and wait for the peer to close its side. A timeout must fail this test.
      const socket = req.socket
      const closed = new Promise(resolve => socket.once('close', resolve))
      socket.end()
      await closed
      assert.notEqual((await final.promise).status, 'upload timed out')
    },
  }
}

function busy(response) {
  assert.equal(response.status, 503)
  assert.equal(response.retry, '5')
}

test('partial source map uploads and events share the receive budget before authentication', async t => {
  const s = await setup(t)
  await s.login()
  await s.site('shop')
  const token = s.token
  assert.equal((await offer(t, s, { token: '' })).status, 401)
  assert.equal((await offer(t, s, { length: mapCap + 1 })).status, 413)
  assert.equal((await offer(t, s, { path: '/api/v1/missing', length: mapCap })).status, 404)
  const bad = await offer(t, s, { ip: '203.0.113.1' })
  assert.equal(bad.status, 100)
  // A bearer string cannot bypass the per-address share, even for an authenticated operator.
  busy(await offer(t, s, { token, ip: '203.0.113.1' }))
  const valid = await offer(t, s, { token, ip: '203.0.113.2' })
  assert.equal(valid.status, 100)
  busy(await offer(t, s, { length: mapCap, token }))
  const length = limit - small - chunkedMap * 2
  const fixed = await offer(t, s, { length, token })
  assert.equal(fixed.status, 100)
  for (const path of ['/batch/', '/api/v1/query', '/mcp', maps]) {
    busy(await offer(t, s, { path, length: small + 1, token: path.startsWith('/batch') ? '' : token }))
  }
  for (const path of ['/readyz', '/healthz', '/api/v1/me']) {
    const r = await fetch(s.url + path, { headers: { authorization: 'Bearer ' + token } })
    assert.equal(r.status, 200)
    await r.text()
  }
  assert.ok((await s.op('sites')).rows.length)
  assert.equal(await bad.finish(), 401)
  const next = await offer(t, s, { token })
  assert.equal(next.status, 100)
  assert.equal(await next.finish('malformed JSON'), 400)
  const map = JSON.stringify({ version: 3, sources: ['physics.ts'], names: [], mappings: 'AAAA' })
  const upload = { site: 'shop', action: 'upload', release: '7', file: '/game.js', map }
  assert.equal(await valid.finish(' '.repeat(MiB) + JSON.stringify(upload)), 200)
  await fixed.abort()
  assert.equal((await s.op('sourcemaps', { site: 'shop' })).rows.length, 1)
})

async function checkSlotReuse(t, s) {
  // The reactor frees closed slots at the end of a turn, then reuses them before growing.
  // Hold distinct slots through 100 Continue, covering the startup check, busy response and
  // aborted or rejected upload in any order. Six bytes cannot make a leaked booking fit.
  const held = []
  for (let i = 0; i < 3; i++) {
    const probe = await offer(t, s, { length: 2 })
    assert.equal(probe.status, 100)
    held.push(probe)
  }
  const replacement = await offer(t, s)
  assert.equal(replacement.status, 100)
  busy(await offer(t, s))
  assert.equal(await replacement.finish(), 401)
  for (const probe of held) assert.equal(await probe.finish('}'), 401)
}

test('a disconnected source map releases space on slot reuse while other requests stay open', async t => {
  const s = await setup(t)
  const stuck = await offer(t, s)
  const dropped = await offer(t, s)
  assert.deepEqual([stuck.status, dropped.status], [100, 100])
  busy(await offer(t, s))
  await dropped.abort()
  await checkSlotReuse(t, s)
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
  t.after(() => agent.destroy())
  for (let i = 0; i < 4; i++) {
    const a = await offer(t, s, { agent })
    assert.equal(a.status, 100)
    if (i) assert.equal(a.req.reusedSocket, true)
    assert.equal(await a.finish(), 401)
  }
  assert.equal(await stuck.finish(), 401)
})

test('a parser refusal after 100 Continue never permanently consumes a source map reservation', async t => {
  for (const [line, expected] of [['invalid-size', 400], [mapCap.toString(16), 413]]) {
    // Start each case with a known set of slots, independent of the preceding probes.
    const s = await setup(t)
    const other = await offer(t, s)
    assert.equal(other.status, 100)
    // The first byte was already sent, so a declared chunk of mapCap bytes is too large.
    const a = await offer(t, s)
    assert.equal(a.status, 100)
    assert.equal(await a.broken(line), expected)
    // Verify the full reservation is recovered after each refusal, while the original
    // upload still occupies its share. A third full-size request must still be refused.
    await checkSlotReuse(t, s)
    assert.equal(await other.finish(), 401)
  }
})
