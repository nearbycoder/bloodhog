// Drive the public client with precisely ordered stream frames and HTTP responses.
// The stream and the decision request use separate connections and can race in production.
import assert from 'node:assert/strict'
import { setImmediate as tick, setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import { createFlagClient } from '../../js/flags.mjs'

function harness(t) {
  const reads = [], changes = [], revisions = []
  let stream
  const body = new ReadableStream({ start(controller) { stream = controller } })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).pathname === '/flags/live/') {
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    }
    const reply = Promise.withResolvers()
    reads.push({ ...reply, at: performance.now(), keys: JSON.parse(options.body).flag_keys })
    return reply.promise
  })
  const client = createFlagClient('https://stats.example', 'bhp_' + 'x'.repeat(43))
  t.after(() => { client.close(); stream.close() })
  client.onRevision(stamp => revisions.push(stamp))
  return {
    reads, changes,
    async announce(revision) {
      stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ revision }) + '\n\n'))
      await tick()
      assert.equal(revisions.at(-1), revision)
    },
    async watch() {
      client.watch('save', { distinct_id: 'player' }, (value, payload) => changes.push([value, payload]))
      await tick()
    },
    async answer(i, revision, value) {
      reads[i].resolve(Response.json({ bloodhogRevision: revision, featureFlags: { save: value } }))
      await tick()
    },
  }
}

test('edits arriving before a delayed 429 do not race past Retry-After', async t => {
  const { reads, changes, announce, watch, answer } = harness(t)
  await announce('initial')
  await watch()
  assert.equal(reads.length, 1)
  await announce('edit-one')
  await announce('edit-two')
  const limited = performance.now()
  reads[0].resolve(new Response('', { status: 429, headers: { 'Retry-After': '1' } }))
  await tick()
  await announce('last-edit')
  assert.equal(reads.length, 1, 'a pending evaluation must absorb edits until its status is known')
  assert.deepEqual(changes, [[false, null]])
  for (const deadline = limited + 5000; reads.length < 2 && performance.now() < deadline; ) await wait(15)
  assert.equal(reads.length, 2)
  assert.deepEqual(reads[1].keys, ['save'])
  assert.ok(reads[1].at - limited >= 990)
  await answer(1, 'last-edit', true)
  assert.deepEqual(changes, [[false, null], [true, null]])
})

test('a delayed decision is checked against the newest revision before it can reach the game', async t => {
  const { reads, changes, announce, watch, answer } = harness(t)
  await watch()
  await announce('one')
  await announce('two')
  await announce('two')
  assert.equal(reads.length, 1)
  await answer(0, 'one', true)
  assert.deepEqual(changes, [])
  assert.equal(reads.length, 2)
  await announce('three')
  await answer(1, 'three', false)
  assert.deepEqual(changes, [[false, null]])
  assert.equal(reads.length, 2, 'the response already contains the newest decision')
  await announce('four')
  await announce('five')
  await answer(2, 'four', true)
  assert.equal(reads.length, 4)
  await answer(3, 'five', 'stable')
  assert.deepEqual(changes, [[false, null], ['stable', null]])
})

test('loss of access invalidates an in-flight decision immediately', async t => {
  const { reads, changes, announce, watch, answer } = harness(t)
  await announce('start')
  await watch()
  await answer(0, 'start', true)
  await announce('change')
  await announce('')
  assert.deepEqual(changes, [[true, null], [false, null]])
  await answer(1, 'change', true)
  assert.equal(reads.length, 2)
  assert.deepEqual(changes, [[true, null], [false, null]])
  await announce('restored')
  await answer(2, 'restored', true)
  assert.deepEqual(changes.at(-1), [true, null])
})
