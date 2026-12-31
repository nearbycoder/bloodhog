// Local, disposable load check. No external services. Requires a built BLOODHOG_BIN and Node 22+.
// Usage: BLOODHOG_BIN=/absolute/path/to/bloodhog node scripts/bench-errors-flags.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { Server, run as cli, tempFolder, wait } from '../tests/e2e/lib/server.mjs'
import { exception } from '../tests/e2e/lib/issues.mjs'

const count = Number(process.env.SITES ?? 100)
const rounds = Number(process.env.ROUNDS ?? 5)
const subscribers = Number(process.env.STREAMS ?? 256)
const flags = Number(process.env.FLAGS ?? 1)
const changes = Number(process.env.CHANGES ?? 5)
const spread = process.env.SPREAD === '1'
const refresh = process.env.REFRESH !== '0'
const simultaneous = process.env.BURST === '1'
const normalLimits = process.env.RELAX_LIMITS !== '1'
// Simulate a trusted reverse proxy reporting player addresses from the documentation subnet.
const fromPlayer = i => ({ 'x-forwarded-for': '192.0.2.' + (1 + i % 250) })
for (const n of [count, rounds, subscribers, flags, changes]) assert.ok(Number.isInteger(n) && n > 0)
assert.ok(flags <= 250, 'the watched environment supports up to 250 flags')
const samples = new Map()
const time = () => performance.now()
const record = (name, value) => {
  if (!samples.has(name)) samples.set(name, [])
  samples.get(name).push(value)
}
async function run(name, fn) {
  const start = time()
  const result = await fn()
  record(name, time() - start)
  return result
}
async function jobs(n, workers, fn) {
  let at = 0
  await Promise.all(Array.from({ length: workers }, async () => {
    while (at < n) await fn(at++)
  }))
}
const s = await Server.start({ normalLimits, env: { BLOODHOG_BACKUP_KEEP: '0' } })
const keys = [], streams = []
const start = Date.now() - Math.max(3_600_000, rounds * 10_000 + 60_000)
const signal = new AbortController()
const deadline = setTimeout(() => signal.abort(), Math.max(180000, rounds * count * 20))
let peakKiB = 0
const memory = process.env.MEASURE_RSS ? setInterval(() => {
  execFile('ps', ['-o', 'rss=', '-p', String(s.child.pid)], (err, out) => {
    if (!err) peakKiB = Math.max(peakKiB, Number(out.trim()) || 0)
  })
}, 250) : undefined
const decision = async (i, site = i % count) => {
  const body = { token: keys[site], flag_keys: ['mode'], distinct_id: 'user-' + i }
  for (let n = 0; n < 10; n++) {
    const answer = await s.post('/flags/?v=2', body, fromPlayer(i))
    if (answer.status === 429 || answer.status === 503) {
      await answer.text()
      const backoff = 1000 * ((Number(answer.headers.get('retry-after')) || 5) + Math.random())
      record('flag-retry-' + answer.status, backoff)
      await wait(backoff)
      continue
    }
    const state = await answer.json()
    assert.equal(answer.status, 200, JSON.stringify(state))
    assert.equal(typeof state.featureFlags.mode, 'boolean')
    return state
  }
  throw Error('flag reads did not recover')
}
async function countEvents(name, instance = s) {
  const report = await instance.op('query', { kind: 'trend', measure: 'events', interval: 'total', events: [name], traffic: 'all' })
  return report.rows[0].at(-1)
}
async function verifyCopy() {
  const started = time()
  const made = await s.cli(['--json', 'backup'])
  assert.equal(made.code, 0, made.err)
  const backup = JSON.parse(made.out).rows[0][0]
  const written = time()
  const check = await cli(['backup', '--check', backup])
  assert.equal(check.code, 0, check.err)
  const folder = tempFolder()
  let restored
  try {
    const data = path.join(folder, 'data')
    mkdirSync(data)
    copyFileSync(backup, path.join(data, 'bloodhog.db'))
    const restart = time()
    restored = await Server.start({ folder, normalLimits })
    const ready = time()
    restored.token = s.token
    const events = await countEvents('score', restored)
    const errors = await countEvents('$exception', restored)
    const groups = (await restored.op('issues', { limit: 1 })).total
    const versions = await restored.op('flags', { sites: ['app-0'], flag: 'mode', history: true })
    assert.equal(events, count * rounds * 475)
    assert.equal(errors, count * rounds * 25)
    assert.equal(groups, count * 10)
    assert.equal(versions.total, Math.min(changes + 1, 21))
    assert.equal(versions.rows[0][versions.cols.indexOf('version')], changes + 1)
    const res = await restored.post('/flags/?v=2', { token: keys[0], flag_keys: ['mode'] })
    assert.equal((await res.json()).featureFlags.mode, changes % 2 === 1)
    console.log(JSON.stringify({
      restoredEvents: events + errors, restoredErrors: errors, restoredGroups: groups, restoredVersions: versions.total,
      backupBytes: statSync(backup).size, backupMs: Math.round(written - started), startupMs: Math.round(ready - restart),
    }))
  } finally {
    await restored?.remove()
    rmSync(folder, { recursive: true, force: true })
  }
}
const write = enabled => s.op('flags_write', { action: 'set', sites: ['app-0'], flag: 'mode', enabled })
const read = async () => {
  const result = await s.op('issues', { limit: 15 })
  assert.ok(result.rows.length)
  return result
}
const trace = async () => {
  const result = await s.op('trace', { site: 'app-0', fingerprint: 'issue-0', limit: 10 })
  assert.ok(result.rows.length && result.rows[0][result.cols.indexOf('stack')].includes('collide'))
}
async function seed(i) {
  const site = 'app-' + i
  keys[i] = await s.site(site, { id_mode: 'persistent' })
  await s.op('flags_write', { action: 'set', sites: [site], flag: 'mode', enabled: false })
}
async function traffic(i) {
  // Exactly 5% exceptions, ten groups per site. The rest are ordinary telemetry.
  const batch = Array.from({ length: 500 }, (_, j) => {
    const ts = start + Math.floor(i / count) * 10000 + j
    const user = 'user-' + (j % 173)
    if (j % 20 === 0) return exception('issue-' + (j / 20 % 10), { ts, user, message: 'Collision ' + (j % 7) })
    return { event: 'score', uuid: randomUUID(), timestamp: new Date(ts).toISOString(), distinct_id: user, properties: { level: j % 9 } }
  })
  for (let n = 0; n < 10; n++) {
    const res = await s.post('/i', { api_key: keys[i % count], batch }, fromPlayer(i))
    const said = await res.text()
    if (res.status === 200) { assert.doesNotMatch(said, /dropped|invalid/); return }
    assert.ok([429, 503].includes(res.status), said)
    const backoff = 1000 * (Number(res.headers.get('retry-after')) || .05)
    record('retry-after-' + res.status, backoff)
    await wait(backoff)
  }
  throw Error('ingest admission did not recover')
}
async function next(sub) {
  // A TCP chunk can split a data line anywhere or include the next heartbeat.
  for (;;) {
    const end = sub.pending.indexOf('\n')
    if (end !== -1) {
      const line = sub.pending.slice(0, end)
      sub.pending = sub.pending.slice(end + 1)
      if (line.startsWith('data:')) return JSON.parse(line.slice(5)).revision
      continue
    }
    const event = await sub.reader.read()
    assert.equal(event.done, false)
    sub.pending += sub.decoder.decode(event.value, { stream: true })
    assert.ok(sub.pending.length < 4096)
  }
}
async function stream(i) {
  const res = await fetch(s.url + '/flags/live/?token=' + keys[0], { signal: signal.signal, headers: fromPlayer(i) })
  assert.equal(res.status, 200)
  const sub = { reader: res.body.getReader(), decoder: new TextDecoder(), pending: '', player: i }
  sub.revision = await next(sub)
  streams.push(sub)
}
try {
  await s.login()
  await jobs(count, 4, seed)
  // Fill just the watched project. A request for 'mode' should not pay for other definitions.
  for (let i = 1; i < flags; i++) {
    await s.op('flags_write', {
      action: 'set', sites: ['app-0'], flag: 'other-' + i, enabled: true,
      where: ['person.plan=pro', 'person.level>=7'], variants: ['fast=30', 'normal=70'], payload: '{"rate":2}',
    })
  }
  await jobs(count, 4, traffic)
  await jobs(subscribers, 32, stream)
  const started = time()
  console.log('Ready with', count, 'sites and', streams.length, 'open streams')
  // In a long run, space operations by acknowledged writes so the last measurements
  // exercise nearly the entire database. In a burst run every reader can start at once.
  const batches = count * (rounds - 1)
  const milestones = new Map()
  let written = 0
  function at(i, total) {
    const n = Math.floor(i * batches / total)
    if (!spread || n <= written) return
    if (!milestones.has(n)) milestones.set(n, Promise.withResolvers())
    return milestones.get(n).promise
  }
  const progress = Math.max(1, Math.floor(batches / 10))
  // Interleave normal ingestion, stack inspection, the cross-site inbox and SDK reads.
  await Promise.all([
    jobs(batches, 4, async i => {
      await run('batch500', () => traffic(i + count))
      written++
      milestones.get(written)?.resolve()
      milestones.delete(written)
      if (spread && written % progress === 0) {
        console.log(JSON.stringify({ accepted: (written + count) * 500, seconds: Math.round((time() - started) / 1000), peakServerKiB: peakKiB || undefined }))
      }
    }),
    jobs(24, 1, async i => { await at(i, 24); await run('inbox-under-write', read) }),
    jobs(48, 1, async i => { await at(i, 48); await run('trace-under-write', trace) }),
    jobs(1500, 8, async i => { await at(i, 1500); await run('evaluation-under-write', () => decision(i)) }),
    (async () => {
      for (let change = 0; change < changes; change++) {
        await at(change, changes)
        const from = time()
        const enabled = change % 2 === 0
        const recheck = async sub => {
          const result = await decision(sub.player, 0)
          assert.equal(result.bloodhogRevision, sub.revision)
          assert.equal(result.featureFlags.mode, enabled)
          record('changed-decision', time() - from)
        }
        const pending = streams.map(async sub => {
          const stamp = await next(sub)
          record('push', time() - from)
          assert.notEqual(stamp, sub.revision)
          sub.revision = stamp
          if (refresh && simultaneous) await recheck(sub)
        })
        await run('publish', () => write(enabled))
        await Promise.all(pending)
        // A notification only says settings changed. Check that a fresh decision for each
        // subscribed player sees the committed version, including during heavy ingestion.
        if (refresh && !simultaneous) await jobs(subscribers, 32, j => recheck(streams[j]))
        assert.equal((await decision(0)).featureFlags.mode, enabled)
      }
    })(),
  ])
  const elapsed = time() - started
  assert.equal((await read()).total, count * 10)
  assert.equal(await countEvents('$exception'), count * rounds * 25)
  assert.equal(await countEvents('score'), count * rounds * 475)
  for (let i = 0; i < 30; i++) {
    await run('inbox', read)
    await run('trace', trace)
    await run('evaluation', () => decision(i))
  }
  const file = path.join(s.data, 'bloodhog.db')
  console.log(JSON.stringify({
    sites: count, flagsOnWatchedSite: flags, normalLimits, simultaneous, events: rounds * count * 500, errors: rounds * count * 25,
    spread, notifications: subscribers * changes, decisionsChecked: refresh ? subscribers * changes : 0,
    mixedWorkloadSeconds: +(elapsed / 1000).toFixed(3), databaseBytes: statSync(file).size,
    walBytes: statSync(file + '-wal', { throwIfNoEntry: false })?.size ?? 0, peakServerKiB: peakKiB || undefined,
  }))
  for (const [name, values] of samples) {
    values.sort((a, b) => a - b)
    const q = percentile => +values[Math.floor(percentile * (values.length - 1))].toFixed(2)
    console.log(JSON.stringify({ name, unit: 'ms', count: values.length, median: q(.5), p95: q(.95), p99: q(.99), max: q(1) }))
  }
  if (process.env.VERIFY_COPY === '1') await verifyCopy()
} finally {
  clearInterval(memory)
  clearTimeout(deadline)
  signal.abort()
  await s.remove()
}
