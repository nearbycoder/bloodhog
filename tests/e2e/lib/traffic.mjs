// Made-up traffic of three sites, and the ways real clients send it. Every event sent is also kept in
// `sent`, in plain words, for count.mjs.
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { PostHog } from 'posthog-node'
import { PostHog as PostHog4 } from 'posthog-node-4'

const DAY = 86_400_000

/** Numbers that look random and are the same for the same seed. */
export function dice(seed) {
  let a = seed >>> 0
  const roll = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { roll, upto: n => Math.floor(roll() * n), pick: list => list[Math.floor(roll() * list.length)], chance: p => roll() < p }
}

/** Events of the last nine days: `{site, via, uuid, event, id, at, source, session, url, props, amount, currency, txn, anon, device, set}`. */
export function makeTraffic(seed, now) {
  const d = dice(seed)
  const out = []
  const push = e => { out.push({ uuid: crypto.randomUUID(), source: 'web', props: {}, ...e }) }
  const pages = ['/', '/pricing', '/docs/start', '/checkout']

  for (let i = 0; i < 45; i++) {
    const anon = crypto.randomUUID(), user = d.chance(0.6) ? `user-${i}` : null
    let known = false
    const visits = Array.from({ length: 1 + d.upto(5) }, () => now - 9 * DAY + d.upto(9 * DAY - 7_200_000)).sort((a, b) => a - b)
    for (const start of visits) {
      const session = crypto.randomUUID()
      const via = d.pick(['native', 'v0', 'gzip', 'form', 'base64'])
      let at = start
      const base = () => ({ site: 'shop', via, device: anon, id: known ? user : anon, at, session, url: `https://shop.example.com${d.pick(pages)}?ref=x` })
      for (let n = 1 + d.upto(4); n > 0; n--) {
        push({ ...base(), event: '$pageview' })
        at += 2_000 + d.upto(240_000)
      }
      if (user && !known && d.chance(0.8)) {
        push({ ...base(), event: '$identify', id: user, anon })
        known = true
        push({ ...base(), event: 'sign_up', props: { plan: d.pick(['free', 'pro', 'team']) } })
        at += 60_000
      }
      if (known && d.chance(0.6)) {
        const txn = `T-${i}-${start}`, amount = 500 + d.upto(20_000)
        push({ ...base(), event: 'purchase', amount, currency: 'EUR', txn })
        // The backend reports the same payment, and its amount is the true one.
        if (d.chance(0.7)) push({ site: 'shop', via: d.pick(['node6', 'node4']), source: 'server', id: user, at: at + 5_000, event: 'purchase', amount: amount + 1, currency: 'EUR', txn, trusted: true })
        if (d.chance(0.2)) push({ site: 'shop', via: 'node6', source: 'server', id: user, at: at + 9_000, event: 'refund', amount: 300, currency: 'EUR', txn: `R-${txn}`, trusted: true })
      }
    }
  }
  for (let i = 0; i < 30; i++) {
    const id = `writer-${i}`, plan = d.pick(['free', 'pro', 'team'])
    for (let n = 1 + d.upto(12); n > 0; n--) {
      const at = now - 9 * DAY + d.upto(9 * DAY - 120_000)
      push({ site: 'notes', via: d.pick(['native', 'v0', 'gzip']), source: d.pick(['ios', 'android']), id, at, event: 'note_created', props: { plan, load_ms: 20 + d.upto(900) } })
      if (d.chance(0.3)) push({ site: 'notes', via: d.pick(['node6', 'node4']), source: 'server', id, at: at + 1_000, event: 'job_finished', props: { ok: d.chance(0.9) } })
    }
  }
  for (let i = 0; i < 60; i++) {
    push({ site: 'blog', via: d.pick(['native', 'v0']), id: `reader-${i % 7}`, at: now - 120_000 - d.upto(6 * DAY), session: crypto.randomUUID(), event: '$pageview', url: `https://blog.example.com/${d.pick(['a', 'b'])}` })
  }
  return out
}

const LIB = { web: 'web', ios: 'posthog-ios', android: 'posthog-android', server: 'posthog-node' }

/** The body posthog-js and the mobile SDKs make of an event. */
export function v0Event(e) {
  const p = { ...e.props, $lib: LIB[e.source] }
  if (e.session) p.$session_id = e.session
  if (e.url) p.$current_url = e.url
  if (e.anon) p.$anon_distinct_id = e.anon
  if (e.device) Object.assign(p, { $device_id: e.device, $is_identified: e.id !== e.device })
  if (e.set) p.$set = e.set
  if (e.amount !== undefined) Object.assign(p, { value: e.amount / 100, currency: e.currency, transaction_id: e.txn })
  return { event: e.event, uuid: e.uuid, distinct_id: e.id, timestamp: new Date(e.at).toISOString(), properties: p }
}

export function nativeEvent(e) {
  const { $lib, $session_id, ...properties } = v0Event(e).properties
  return { event: e.event, uuid: e.uuid, distinct_id: e.id, timestamp: new Date(e.at).toISOString(), session_id: e.session, source: e.source, properties }
}

const ways = {
  native: (key, list) => ['/v1/events', JSON.stringify({ batch: list.map(nativeEvent) }), { authorization: `Bearer ${key}` }],
  v0: (key, list) => ['/batch/', JSON.stringify({ api_key: key, batch: list.map(v0Event) })],
  gzip: (key, list) => ['/i/v0/e/?compression=gzip-js', zlib.gzipSync(JSON.stringify({ api_key: key, batch: list.map(v0Event) })), { 'content-type': 'text/plain' }],
  form: (key, list) => ['/e/?compression=base64', 'data=' + encodeURIComponent(Buffer.from(JSON.stringify(list.map(e => ({ ...v0Event(e), api_key: key })))).toString('base64')), { 'content-type': 'application/x-www-form-urlencoded' }],
  base64: (key, list) => [`/capture?api_key=${key}`, Buffer.from(JSON.stringify(list.map(v0Event))).toString('base64'), { 'content-type': 'text/plain' }],
}

/** One request with raw HTTP. */
export const sendRaw = (server, key, list, via = 'v0') => {
  const [where, body, headers] = ways[via](key, list)
  return server.post(where, body, headers)
}

async function sendWithSdk(server, key, list, via) {
  const client = new (via === 'node4' ? PostHog4 : PostHog)(key, { host: server.url, flushAt: 40, flushInterval: 0 })
  const errors = []
  client.on('error', e => errors.push(e))
  for (const e of list) {
    const { properties } = v0Event(e)
    delete properties.$lib
    client.capture({ distinctId: e.id, event: e.event, properties, timestamp: new Date(e.at), uuid: e.uuid })
  }
  await client.shutdown()
  if (errors.length) throw errors[0]
}

/** Sends everything, several requests at once and in no order. `keys` holds `{public, secret}` for each site. */
export async function send(server, keys, events) {
  const groups = new Map()
  for (const e of events) {
    const name = `${e.site} ${e.via} ${e.trusted ? 'secret' : 'public'}`
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(e)
  }
  await Promise.all([...groups].map(async ([name, list]) => {
    const [site, via, kind] = name.split(' ')
    const key = keys[site][kind]
    if (via.startsWith('node')) return sendWithSdk(server, key, list, via)
    for (let i = 0; i < list.length; i += 25) {
      const r = await sendRaw(server, key, list.slice(i, i + 25), via)
      const said = await r.text()
      if (r.status !== 200 || said !== '{"status":1,"results":{}}') throw new Error(`${name}: ${r.status} ${said}`)
    }
  }))
}
