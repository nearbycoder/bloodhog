// Every way to ask gives the same answer, and that answer is what the test counts on its own.
import test, { after, before, describe } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { Server } from './lib/server.mjs'
import { makeTraffic, send } from './lib/traffic.mjs'
import { openAdapters, parseText } from './lib/adapters.mjs'
import { active, dayOf, distinct, funnel, groupBy, lastDays, payments, people, percentile, sum, visits } from './lib/count.mjs'

const ZONES = { shop: 'Europe/Paris', notes: 'America/New_York', blog: 'UTC' }
const DAY = 86_400_000
const seed = Number(process.env.SEED ?? Date.now() % 1_000_000)

let server, ask, sent, now, days
const asked = []
const onSite = site => sent.filter(e => e.site === site)
const localDay = e => dayOf(e.at, ZONES[e.site])
const inRange = e => localDay(e) >= days[0] && localDay(e) <= days[6]
const person = {}

before(async () => {
  console.log(`SEED=${seed}`)
  now = Date.now()
  // Seven whole days, so that a test that runs over midnight still counts the same.
  days = lastDays(8, 'UTC', now).slice(0, 7)
  server = await Server.start()
  await server.login()
  const keys = {
    shop: { public: await server.site('shop', { tz: ZONES.shop, currency: 'EUR', id_mode: 'persistent', goals: ['convert=purchase'] }) },
    notes: { public: await server.site('notes', { tz: ZONES.notes, id_mode: 'persistent' }) },
    blog: { public: await server.site('blog', { id_mode: 'views' }) },
  }
  keys.shop.secret = await server.secretKey('shop')
  sent = makeTraffic(seed, now)
  await send(server, keys, sent)
  for (const site of Object.keys(ZONES)) person[site] = people(onSite(site))
  ask = await openAdapters(server)
})

after(async () => {
  await ask?.close()
  await server?.remove()
})

const near = (a, b, what) => {
  if (typeof b === 'number') assert.ok(typeof a === 'number' && Math.abs(a - b) <= 0.00011 + Math.abs(b) * 1e-6, `${what}: got ${a}, counted ${b}`)
  else assert.equal(a, b, what)
}

/** Asks through every adapter, compares them with each other and gives the JSON answer. */
async function everyWay(op, args) {
  const answer = await ask.json.rest(op, args)
  asked.push({ op, args, rows: answer.rows })
  assert.deepEqual(await ask.json['cli --json'](op, args), answer, 'cli --json and rest')
  const first = await ask.text['rest text'](op, args)
  assert.ok(first.ok, first.said)
  for (const [name, call] of Object.entries(ask.text)) assert.deepEqual(await call(op, args), first, `${name} and rest text`)
  const rows = parseText(first.said)
  assert.equal(rows.length, answer.rows.length)
  rows.forEach((row, i) => row.forEach((cell, j) => {
    const exact = answer.rows[i][j], what = `row ${i} column ${answer.cols[j]}`
    // The text rounds: percentages to one digit, other numbers to two.
    if (typeof exact !== 'number') assert.equal(cell, exact ?? '', what)
    else if (cell.endsWith('%')) assert.ok(Math.abs(parseFloat(cell) - exact * 100) <= 0.0501, `${what}: ${cell} and ${exact}`)
    else assert.ok(Math.abs(Number(cell) - exact) <= (Number.isInteger(exact) ? 0 : 0.00501), `${what}: ${cell} and ${exact}`)
  }))
  return answer
}

const range = () => ({ from: days[0], to: days[6] })
const query = args => everyWay('query', { ...range(), ...args })
const byKey = answer => Object.fromEntries(answer.rows.map(([k, ...rest]) => [k.replace(/\*$/, ''), rest]))
/** Compares `{key: [numbers]}` with the rows of an answer. */
function same(answer, wanted) {
  const got = byKey(answer)
  assert.deepEqual(Object.keys(got).sort(), Object.keys(wanted).sort())
  for (const [key, cells] of Object.entries(wanted)) cells.forEach((w, i) => near(got[key][i], w, `${key} ${answer.cols[i + 1]}`))
}

describe('numbers', () => {
  test('events for each day of the site', async () => {
    const list = onSite('shop').filter(inRange)
    same(await query({ kind: 'trend', sites: ['shop'], measure: 'events' }), Object.fromEntries(days.map(d => [d, [list.filter(e => localDay(e) === d).length]])))
  })

  test('people who did one of several events, each day', async () => {
    const names = ['$pageview', 'sign_up', 'purchase']
    const list = onSite('shop').filter(inRange)
    const count = (d, name) => distinct(list.filter(e => localDay(e) === d && e.event === name).map(e => person.shop(e.id)))
    same(await query({ kind: 'trend', sites: ['shop'], events: names }), Object.fromEntries(days.map(d => [d, names.map(n => count(d, n))])))
  })

  test('active people of all sites, where server events make nobody active', async () => {
    const count = site => distinct(onSite(site).filter(e => inRange(e) && active(e)).map(e => person[site](e.id)))
    const answer = await query({ kind: 'trend', by: 'site' })
    same(answer, { shop: [count('shop')], notes: [count('notes')] })
    assert.match(answer.notes.join('\n'), /blog counts views only/)
  })

  test('a breakdown with a filter', async () => {
    const list = onSite('notes').filter(e => inRange(e) && e.event === 'note_created' && e.props.plan !== 'free')
    const wanted = Object.fromEntries([...groupBy(list, e => e.props.plan)].map(([plan, l]) => [plan, [distinct(l.map(e => e.id))]]))
    same(await query({ kind: 'trend', sites: ['notes'], events: ['note_created'], by: 'props.plan', where: ['props.plan=pro|team'] }), wanted)
    const slow = list.filter(e => e.props.load_ms >= 500)
    near((await query({ kind: 'trend', sites: ['notes'], events: ['note_created'], measure: 'events', interval: 'total', where: ['props.plan!=free', 'props.load_ms>=500'] })).rows[0]?.[1] ?? 0, slow.length, 'slow notes')
  })

  test('averages and percentiles of a property', async () => {
    const values = onSite('notes').filter(e => inRange(e) && e.event === 'note_created').map(e => e.props.load_ms)
    const one = async measure => (await query({ kind: 'trend', sites: ['notes'], events: ['note_created'], measure: `${measure}:props.load_ms`, interval: 'total' })).rows[0][1]
    assert.ok(Math.abs(await one('avg') - sum(values) / values.length) < 0.01)
    near(await one('max'), Math.max(...values), 'max')
    assert.ok(Math.abs(await one('p75') - percentile(values, 0.75)) < 0.01)
  })

  test('a funnel in order, within its window', async () => {
    const steps = ['$pageview', 'sign_up', 'purchase']
    for (const [window, ms] of [['14d', 14 * DAY], ['10m', 600_000]]) {
      const wanted = funnel(onSite('shop'), steps, e => person.shop(e.id), inRange, ms)
      const answer = await query({ kind: 'funnel', sites: ['shop'], events: steps, window })
      assert.deepEqual(answer.rows.map(r => r[2]), wanted, `window ${window}`)
    }
  })

  test('retention by first day, with empty cells for days that are not over', async () => {
    const views = groupBy(onSite('shop').filter(e => e.event === '$pageview'), e => person.shop(e.id))
    const today = dayOf(now, ZONES.shop)
    const later = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10)
    const cohorts = days.map(d => {
      const members = [...views.values()].map(l => l.map(localDay)).filter(l => l.toSorted()[0] === d)
      return [d, members.length, ...[1, 2, 3].map(n => (later(d, n) >= today || members.length === 0 ? null : members.filter(l => l.includes(later(d, n))).length / members.length))]
    })
    const { all, ...got } = byKey(await query({ kind: 'retention', sites: ['shop'], events: ['$pageview'], periods: [1, 2, 3] }))
    assert.equal(all[0], sum(cohorts.map(c => c[1])))
    for (const [d, ...cells] of cohorts) cells.forEach((w, i) => near(got[d][i], w, `${d} column ${i}`))
  })

  test('visits: people, views, bounces and length', async () => {
    const all = visits(onSite('shop')).map(v => ({ ...v, day: dayOf(v.start, ZONES.shop) }))
    const wanted = Object.fromEntries(days.map(d => {
      const list = all.filter(v => v.day === d)
      const share = (a, b) => (b ? a / b : null)
      return [d, [distinct(list.map(v => person.shop(v.id))), sum(list.map(v => v.views)), list.length, share(list.filter(v => v.bounced).length, list.length), share(sum(list.map(v => v.seconds)), list.length)]]
    }))
    same(await query({ kind: 'sessions', sites: ['shop'] }), wanted)
  })

  test('money counts a payment once and believes the backend', async () => {
    const paid = payments(onSite('shop')).filter(inRange)
    const cash = n => `${(n / 100).toFixed(2)} EUR`
    const answer = await query({ kind: 'revenue', sites: ['shop'] })
    same(answer, Object.fromEntries(days.map(d => {
      const list = paid.filter(e => localDay(e) === d)
      const gross = sum(list.filter(e => e.event === 'purchase').map(e => e.amount)), back = sum(list.filter(e => e.event === 'refund').map(e => e.amount))
      return [d, [cash(gross), cash(back), cash(gross - back), list.filter(e => e.event === 'purchase').length]]
    })))
  })

  test('new, returning, resurrected and dormant people', async () => {
    const seen = groupBy(onSite('notes').filter(active), localDay)
    const on = d => new Set((seen.get(d) ?? []).map(e => e.id))
    const first = new Map()
    for (const e of onSite('notes').filter(active)) if (!first.has(e.id) || localDay(e) < first.get(e.id)) first.set(e.id, localDay(e))
    const before = d => new Date(Date.parse(d) - DAY).toISOString().slice(0, 10)
    const today = dayOf(now, ZONES.notes)
    same(await query({ kind: 'lifecycle', sites: ['notes'] }), Object.fromEntries(days.map(d => {
      const here = [...on(d)], last = on(before(d))
      const fresh = here.filter(id => first.get(id) === d)
      const back = here.filter(id => last.has(id))
      return [d, [fresh.length, back.length, here.length - fresh.length - back.length, d >= today ? null : [...last].filter(id => !on(d).has(id)).length]]
    })))
  })

  test('the overview agrees with the reports it sums up', async () => {
    const answer = await everyWay('overview', range())
    const row = site => Object.fromEntries(answer.cols.map((c, i) => [c, answer.rows.find(r => r[0] === site)[i]]))
    for (const site of ['shop', 'notes']) {
      const list = onSite(site).filter(inRange)
      assert.equal(row(site).visitors, distinct(list.filter(active).map(e => person[site](e.id))), site)
      assert.equal(row(site).events, list.length, site)
    }
    const buyers = distinct(onSite('shop').filter(e => inRange(e) && e.event === 'purchase').map(e => person.shop(e.id)))
    assert.equal(row('shop').conversions, buyers)
    const paid = payments(onSite('shop')).filter(inRange)
    assert.equal(row('shop').revenue, `${(sum(paid.map(e => (e.event === 'refund' ? -e.amount : e.amount))) / 100).toFixed(2)} EUR`)
    assert.equal(row('notes').revenue, null)
    assert.equal(row('blog').visitors, null)
    assert.equal(row('blog').views, onSite('blog').filter(inRange).length)
  })

  test('the schema counts every event ever sent', async () => {
    const wanted = Object.fromEntries([...groupBy(onSite('shop'), e => e.event)].map(([name, l]) => [name, [l.length]]))
    same(await everyWay('schema', { sites: ['shop'] }), wanted)
    const props = await everyWay('schema', { sites: ['notes'], event: 'note_created' })
    assert.ok(props.rows.some(r => r[0].endsWith('plan')) && props.rows.some(r => r[0].endsWith('load_ms')), JSON.stringify(props.rows))
  })

  test('raw events come page by page, newest first, each once', async () => {
    const got = []
    for (let cursor; ;) {
      const page = await everyWay('events', { site: 'notes', from: '30d', limit: 100, ...(cursor && { cursor }) })
      got.push(...page.rows)
      cursor = page.next
      if (!cursor) break
    }
    assert.equal(got.length, onSite('notes').length)
    assert.deepEqual(got.map(r => r[0]), got.map(r => r[0]).toSorted().reverse())
    const one = await everyWay('events', { site: 'notes', from: '30d', user: 'writer-3', limit: 500 })
    assert.equal(one.rows.length, onSite('notes').filter(e => e.id === 'writer-3').length)
  })

  test('people are shared between linked sites only', async () => {
    const both = {}
    for (const [site, first, last] of [['app-a', 0, 30], ['app-b', 15, 40]]) {
      const key = await server.site(site, { id_mode: 'persistent', controller: 'Acme' })
      const events = []
      for (let n = first; n < last; n++) {
        const base = { site, via: 'native', source: 'ios', id: `${site}-${n}`, at: now - 3 * DAY, uuid: undefined }
        events.push({ ...base, uuid: crypto.randomUUID(), event: '$identify', props: {}, set: { link_id: `acct-${n}` } }, { ...base, uuid: crypto.randomUUID(), event: 'opened', props: {} })
      }
      both[site] = last - first
      await send(server, { [site]: { public: key } }, events)
    }
    const args = { kind: 'overlap', sites: ['app-a', 'app-b'], from: '7d' }
    await assert.rejects(ask.json.rest('query', args), e => e.status === 400 || e.status === 409 || e.status === 403)
    const linked = await ask.text['mcp http v1']('sites_write', { action: 'link', site: 'app-a', link_with: ['app-b'] })
    assert.ok(linked.ok, linked.said)
    const answer = await everyWay('query', args)
    assert.deepEqual(answer.rows, [['app-a', both['app-a'], 'app-b', both['app-b'], 15, 15 / 30, 15 / 25]])
    // Out of the way of `*` for the last test.
    for (const site of ['app-a', 'app-b']) await server.op('sites_write', { action: 'archive', site })
  })

  test('a refusal says the same everywhere, and how to ask instead', async () => {
    for (const args of [{ kind: 'trend', sites: ['shpo'] }, { kind: 'funnel', sites: ['shop'], events: ['$pageview'] }, { kind: 'trend', sites: ['shop'], by: 'plan' }, { kind: 'retention', sites: ['blog'], events: ['$pageview'] }]) {
      const first = await ask.text['rest text']('query', args)
      assert.equal(first.ok, false)
      assert.match(first.said, /^error \w+: .+\nfix: .+/)
      for (const [name, call] of Object.entries(ask.text)) assert.deepEqual(await call('query', args), first, name)
    }
  })

  test('all of it is the same from segments on disk, after a restart', async () => {
    // A delete moves every event of the hot log into segments first.
    await server.site('short-lived')
    const args = { action: 'delete', site: 'short-lived' }
    const preview = await server.op('sites_write', args)
    await server.op('sites_write', { ...args, confirm: /confirm=(\S+)/.exec(preview.notes.join(' '))[1] })
    assert.equal((await server.stop()).code, 0)
    await server.boot()
    const health = await (await fetch(`${server.url}/readyz`)).json()
    assert.equal(health.hot_events, 0)
    assert.ok(health.segments > 0)
    assert.ok(asked.length > 20)
    for (const { op, args, rows } of asked) assert.deepEqual((await server.op(op, args)).rows, rows, `${op} ${JSON.stringify(args)}`)
  })
})
