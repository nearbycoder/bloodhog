// An answer of 200 means the event is on disk, whatever happens to the server afterwards.
import test, { after, describe } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Server, run, tempFolder, wait } from './lib/server.mjs'
import { sendRaw } from './lib/traffic.mjs'

const servers = []
after(() => Promise.all(servers.map(s => s.remove())))
async function start(options) {
  const s = await Server.start(options)
  servers.push(s)
  return s
}

/** The ids of everybody who did `event`, one for each stored event. */
async function stored(server, site, event) {
  const out = []
  for (let cursor; ;) {
    const page = await server.op('events', { site, event, from: '7d', limit: 500, ...(cursor && { cursor }) })
    out.push(...page.rows.map(r => r[2]))
    cursor = page.next
    if (!cursor) return out
  }
}

/** Clients that send batches until `stop`, and note what was promised. */
function writers(server, key, event, count) {
  const w = { batches: [], promised: new Set(), refused: [], stop: false }
  let n = 0
  w.done = Promise.all(Array.from({ length: count }, async () => {
    while (!w.stop) {
      const list = Array.from({ length: 5 }, () => ({ uuid: crypto.randomUUID(), event, id: `${event}-${n++}`, at: Date.now() - 1_000, source: 'ios', props: {} }))
      w.batches.push(list)
      try {
        const r = await sendRaw(server, key, list, 'native')
        const said = await r.text()
        if (r.status === 200) { assert.equal(said, '{"status":1,"results":{}}'); for (const e of list) w.promised.add(e.id) } else w.refused.push(r.status)
      } catch { await wait(5) }
    }
  }))
  return w
}

/** Until the server is well under load, however slow the machine is. */
async function promised(w, count) {
  for (const end = Date.now() + 30_000; w.promised.size <= count && Date.now() < end;) await wait(10)
}

const assertAll = (got, w, what) => {
  assert.equal(new Set(got).size, got.length, `${what}: something is there twice`)
  const have = new Set(got)
  assert.deepEqual([...w.promised].filter(id => !have.has(id)), [], `${what}: promised and gone`)
}

describe('what was accepted stays', () => {
  test('after the server was killed, again and again, and after clients sent everything once more', async () => {
    const server = await start()
    await server.login()
    const key = await server.site('app', { id_mode: 'persistent' })
    for (const round of [1, 2, 3]) {
      const w = writers(server, key, `kill${round}`, 12)
      await promised(w, 100)
      await wait(200)
      await server.stop('SIGKILL')
      w.stop = true
      await w.done
      assert.ok(w.promised.size > 100, `only ${w.promised.size} events before the kill`)
      await server.boot()
      assertAll(await stored(server, 'app', `kill${round}`), w, `round ${round}`)
      for (const list of w.batches) assert.equal((await sendRaw(server, key, list, 'v0')).status, 200)
      const all = await stored(server, 'app', `kill${round}`)
      assert.equal(all.length, w.batches.flat().length)
      assert.equal(new Set(all).size, all.length)
    }
  })

  test('after a normal stop under load', async () => {
    const server = await start()
    await server.login()
    const key = await server.site('app', { id_mode: 'persistent' })
    const w = writers(server, key, 'stopped', 12)
    await promised(w, 50)
    await wait(200)
    const began = Date.now()
    const { code } = await server.stop()
    w.stop = true
    await w.done
    assert.equal(code, 0, server.log)
    assert.ok(Date.now() - began < 10_000)
    for (const status of w.refused) assert.equal(status, 503)
    await server.boot()
    assertAll(await stored(server, 'app', 'stopped'), w, 'stop')
  })
})

describe('one data folder', () => {
  test('a second server waits for the first to end, then takes over', async () => {
    const first = await start()
    await first.login()
    await first.site('app')
    const second = new Server(first.folder, { BLOODHOG_LOCK_WAIT_S: '20' })
    servers.push(second)
    const ready = second.boot()
    await wait(300)
    assert.equal((await fetch(`${first.url}/healthz`)).status, 200)
    assert.equal(await fetch(`${second.url}/healthz`).catch(() => null), null)
    await first.stop()
    await ready
    second.token = first.token
    assert.equal((await second.op('sites')).rows.length, 1)
  })

  test('a second server gives up after its wait and says why', async () => {
    const first = await start()
    const r = await run(['serve', '--local', '--port', '1', '--data', first.data], { env: { BLOODHOG_LOCK_WAIT_S: '1' } })
    assert.equal(r.code, 1)
    assert.match(r.err, /another|lock|in use/i)
  })

  test('nobody else on the machine can read it', async () => {
    const server = await start()
    assert.equal(fs.statSync(server.data).mode & 0o777, 0o700)
  })
})

describe('what cannot be stored', () => {
  test('is told to the client, to the log and in the numbers of the site', async () => {
    const server = await start()
    await server.login()
    const key = await server.site('app', { id_mode: 'persistent' })
    await server.stop()
    const db = new DatabaseSync(path.join(server.data, 'bloodhog.db'))
    db.exec("CREATE TRIGGER no BEFORE INSERT ON name WHEN new.text='poison' BEGIN SELECT RAISE(ABORT, 'no'); END")
    db.close()
    await server.boot()

    const one = (event, uuid) => ({ uuid, event, id: 'ann', at: Date.now() - 1_000, source: 'ios', props: {} })
    const bad = crypto.randomUUID()
    const r = await sendRaw(server, key, [one('fine', crypto.randomUUID()), one('poison', bad)], 'native')
    assert.equal(r.status, 200)
    assert.deepEqual((await r.json()).results, { [bad]: { result: 'drop', details: 'not_stored' } })
    assert.match(server.log, /ERROR an event of app cannot be stored: /)
    // Upkeep writes the count down, also when no other event comes.
    await wait(2_500)
    await server.stop('SIGKILL')
    await server.boot()
    const rows = (await server.op('sites', { site: 'app' })).rows
    assert.ok(rows.some(x => /^prod \d{4}-/.test(x[0]) && x[1] === '1 dropped: cannot be stored'), JSON.stringify(rows))
    assert.equal((await stored(server, 'app', 'fine')).length, 1)
  })
})

describe('the log of the database', () => {
  test('stays short while small requests come in', async () => {
    const server = await start()
    await server.login()
    const key = await server.site('app', { id_mode: 'persistent' })
    const w = writers(server, key, 'small', 8)
    let longest = 0
    for (let i = 0; i < 600; i++) {
      longest = Math.max(longest, fs.statSync(path.join(server.data, 'bloodhog.db-wal')).size)
      await wait(10)
    }
    w.stop = true
    await w.done
    assert.deepEqual(w.refused, [])
    assert.ok(w.promised.size > 1_000, `${w.promised.size} events`)
    assert.ok(longest < 80 * 1024 * 1024, `the log had ${longest} bytes`)
  })
})

describe('files', () => {
  test('are for the user of the server alone, also those that were open to others', async () => {
    const server = await start()
    await server.login()
    const key = await server.site('app', { id_mode: 'cookieless' })
    const send = async () => assert.equal((await sendRaw(server, key, [{ uuid: crypto.randomUUID(), event: 'click', id: 'ann', at: Date.now() - 1_000, source: 'ios', props: {} }], 'native')).status, 200)
    const backups = path.join(server.data, 'backups')
    const files = () => [server.data, backups].flatMap(dir => fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).map(e => path.join(dir, e.name)))
    const open = () => files().filter(f => (fs.statSync(f).mode & 0o777) !== 0o600)
    await send()
    assert.equal((await server.cli(['backup'])).code, 0)
    assert.ok(files().length >= 5, files().join())
    assert.deepEqual(open(), [])
    assert.equal(fs.statSync(backups).mode & 0o777, 0o700)

    // An earlier version left them like this. A killed server also leaves its log.
    await server.stop('SIGKILL')
    for (const f of files()) fs.chmodSync(f, 0o644)
    await server.boot()
    await send()
    assert.deepEqual(open(), [])
  })
})

describe('copies', () => {
  test('a copy made while events come in is whole, and a new server runs from it', async () => {
    const server = await start()
    await server.login()
    const key = await server.site('app', { id_mode: 'persistent' })
    const before = Array.from({ length: 200 }, (_, i) => ({ uuid: crypto.randomUUID(), event: 'before', id: `u${i}`, at: Date.now() - 60_000, source: 'ios', props: {} }))
    assert.equal((await sendRaw(server, key, before, 'gzip')).status, 200)
    const w = writers(server, key, 'during', 4)
    const made = await server.cli(['--json', 'backup'])
    w.stop = true
    await w.done
    assert.equal(made.code, 0, made.err)
    const file = JSON.parse(made.out).rows[0][0]
    assert.equal((await run(['backup', '--check', file])).code, 0)

    const folder = tempFolder()
    fs.mkdirSync(path.join(folder, 'data'))
    fs.copyFileSync(file, path.join(folder, 'data', 'bloodhog.db'))
    const copy = await start({ folder })
    copy.token = server.token
    assert.equal((await stored(copy, 'app', 'before')).length, 200)
    const during = await stored(copy, 'app', 'during')
    assert.equal(new Set(during).size, during.length)

    const bytes = fs.readFileSync(file)
    bytes.fill(0x55, bytes.length >> 1, (bytes.length >> 1) + 4_096)
    const bad = path.join(folder, 'bad.db')
    fs.writeFileSync(bad, bytes)
    assert.notEqual((await run(['backup', '--check', bad])).code, 0)
  })
})
