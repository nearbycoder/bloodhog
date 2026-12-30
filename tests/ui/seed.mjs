// Fills a running server with made-up sites and three months of made-up traffic, so that pages have
// something to show. Used by the browser tests and by `shots.mjs` and `start.mjs`.
import crypto from 'node:crypto'
import { dice } from '../e2e/lib/dice.mjs'

const DAY = 86_400_000
const uuid = () => crypto.randomUUID()

const AGENTS = [
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 6],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 4],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 5],
  ['Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 4],
  ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 2],
]
const FROM = [
  ['', 9], ['https://www.google.com/', 8], ['https://duckduckgo.com/', 2], ['https://news.ycombinator.com/', 3], ['https://www.reddit.com/', 3],
  ['https://chatgpt.com/', 2], ['https://github.com/', 2], ['https://t.co/x', 1], ['https://partner.example.org/tools', 1],
]
/** A few large ones, many with a handful, some too small to see on a map, and visitors whose country is not known. */
const LANDS = [
  ['US', 300], ['DE', 110], ['GB', 90], ['NL', 40], ['IN', 60], ['FR', 45], ['CA', 40], ['BR', 32], ['JP', 24], ['AU', 20], ['SE', 16], ['ES', 16], ['PL', 14], ['IT', 14], ['', 40],
  ...'CH AT BE DK NO FI IE PT CZ UA TR MX AR CL CO ZA NG KE EG IL AE ID PH VN TH MY KR TW NZ RO HU GR'.split(' ').map(c => [c, 4]),
  ...'SG HK MT LU BH MU IS EE LV RS XK CY JM BB TT FJ MV PE EC MA SN GH ET KZ PK BD LK NP GL PG'.split(' ').map(c => [c, 1.5]),
]

/** What a server needs in its environment to learn the country of made-up visitors: a proxy would name it. */
export const COUNTRY = { BLOODHOG_COUNTRY_HEADER: 'x-country' }

/** `kind` says what traffic a site gets. `per` is about how many visits a day it has at the end. */
export const SITES = [
  { slug: 'fieldnotes', name: 'Fieldnotes', domains: ['fieldnotes.example', 'app.fieldnotes.example'], tags: ['product'], preset: 'saas', id_mode: 'persistent', kind: 'saas', per: 90, grow: 2.2 },
  { slug: 'lantern', name: 'Paper Lantern', domains: ['lantern.example'], tags: ['writing'], preset: 'content', id_mode: 'persistent', kind: 'blog', per: 70, grow: 1.1 },
  { slug: 'ferry-times', name: 'Ferry Times', domains: ['ferrytimes.example'], tags: ['travel'], id_mode: 'views', goals: ['book=book_click', 'convert=book_click'], kind: 'views', per: 120, grow: 1.6 },
  { slug: 'harbor-shop', name: 'Harbor Shop', domains: ['harbor.example'], tags: ['shop'], preset: 'commerce', id_mode: 'persistent', kind: 'shop', per: 40, grow: 0.8 },
  { slug: 'tidepool', name: 'Tidepool API', tags: ['product', 'backend'], preset: 'backend', kind: 'backend', per: 25, grow: 1.3 },
  { slug: 'kite', name: 'Kite', domains: ['kite.example'], tags: ['travel'], id_mode: 'views', kind: 'views', per: 18, grow: 0.6 },
  { slug: 'quiz-evening', name: 'Quiz Evening', domains: ['quizevening.example'], tags: ['games'], preset: 'game', id_mode: 'persistent', kind: 'blog', per: 9, grow: 3 },
  { slug: 'new-idea', name: 'New idea', domains: ['idea.example'], kind: 'empty', per: 0, grow: 1 },
]

const PAGES = {
  saas: [['/', 10], ['/pricing', 5], ['/docs/getting-started', 4], ['/docs/import', 2], ['/blog/why-plain-text', 3], ['/changelog', 1]],
  blog: [['/', 4], ['/on-slow-software', 7], ['/a-year-of-notes', 5], ['/lamps', 3], ['/about', 2], ['/reading-list-for-people-who-never-finish-books-and-would-like-to', 2]],
  shop: [['/', 6], ['/lamps', 5], ['/lamps/brass-harbor', 4], ['/cart', 2], ['/checkout', 1]],
  views: [['/', 12], ['/routes', 3], ['/updates', 2]],
}

function weighted(d, list) {
  let at = d.roll() * list.reduce((n, x) => n + x[1], 0)
  for (const [value, w] of list) { at -= w; if (at < 0) return value }
  return list[0][0]
}

/** Events of one site over `days`, oldest first. */
export function trafficOf(site, { seed = 7, days = 90, now = Date.now() } = {}) {
  const d = dice(seed + site.slug.length * 131 + site.slug.charCodeAt(0))
  const out = []
  const crowd = Array.from({ length: Math.max(20, site.per * 9) }, () => ({ id: uuid(), agent: weighted(d, AGENTS), land: weighted(d, LANDS), user: null }))
  for (let back = days - 1; back >= 0; back--) {
    const start = now - (now % DAY) - back * DAY
    const week = new Date(start).getUTCDay() % 6 === 0 ? 0.62 : 1
    const part = (days - back) / days
    const visits = Math.round(site.per * (1 / site.grow + (1 - 1 / site.grow) * part) * week * (0.8 + d.roll() * 0.4))
    for (let v = 0; v < visits; v++) {
      const who = crowd[Math.floor(d.roll() ** 1.7 * crowd.length)]
      const at = start + Math.floor((0.25 + 0.7 * Math.sqrt(d.roll())) * DAY)
      if (at > now - 60_000) continue
      visit(site, d, who, at, out, now)
    }
  }
  // Somebody is always here right now.
  for (let i = 0; site.per > 0 && i < 6; i++) visit(site, d, crowd[i * 3], now - 1_500_000 + i * 230_000, out, now)
  return out.filter(e => Date.parse(e.timestamp) < now - 1_000).sort((a, b) => a.timestamp < b.timestamp ? -1 : 1)
}

function visit(site, d, who, start, out, now) {
  const session = uuid(), from = weighted(d, FROM)
  let at = start
  const put = (event, properties = {}, step = 4_000) => {
    at += step + d.upto(50_000)
    out.push({ event, uuid: uuid(), distinct_id: who.user ?? who.id, session_id: session, timestamp: new Date(at).toISOString(), source: 'web', land: who.land, properties: { $raw_user_agent: who.agent, ...properties } })
  }
  if (site.kind === 'backend') {
    for (let n = 1 + d.upto(5); n > 0; n--) put(d.chance(0.8) ? 'api_used' : 'job_finished', { endpoint: d.pick(['/v1/tides', '/v1/pools', '/v1/export']), ms: 12 + d.upto(300) })
    for (const e of out.slice(-6)) e.source = 'server'
    return
  }
  const host = site.domains[0], tag = from === '' && d.chance(0.25) ? '?utm_source=newsletter&utm_medium=email&utm_campaign=winter-letter' : ''
  const pages = PAGES[site.kind]
  const views = 1 + (d.chance(0.55) ? d.upto(4) : 0)
  let page = weighted(d, pages)
  for (let n = 0; n < views; n++) {
    put('$pageview', { $current_url: `https://${host}${page}${n === 0 ? tag : ''}`, $referrer: n === 0 ? from : `https://${host}/`, engaged_ms: 3_000 + d.upto(60_000) })
    if (site.kind === 'views' && d.chance(from.includes('reddit') ? 0.55 : 0.3)) {
      put('book_click', { $current_url: `https://${host}${page}${n === 0 ? tag : ''}`, $referrer: n === 0 ? from : `https://${host}/` })
      break
    }
    page = weighted(d, pages)
  }
  if (site.kind === 'saas' && !who.user && d.chance(0.09)) {
    who.user = `user-${who.id.slice(0, 8)}`
    out.push({ event: '$identify', uuid: uuid(), distinct_id: who.user, session_id: session, timestamp: new Date(at + 500).toISOString(), source: 'web', land: who.land, properties: { $anon_distinct_id: who.id } })
    put('sign_up', { plan: d.pick(['free', 'free', 'pro', 'team']), $current_url: `https://${host}/pricing` }, 900)
  }
  if (site.kind === 'saas' && who.user) for (let n = d.upto(4); n > 0; n--) put('note_created', { words: d.upto(900) })
  if (site.kind === 'blog' && d.chance(0.35)) put('article_read')
  if (site.kind === 'blog' && d.chance(0.04)) put(site.slug === 'lantern' ? 'newsletter_signup' : 'game_start')
  if (site.kind === 'shop' && d.chance(0.3)) {
    put('add_to_cart', { item: d.pick(['Brass harbor lamp', 'Wick', 'Oil, 1 l']) })
    if (d.chance(0.4)) put('purchase', { value: 19 + d.upto(140), currency: 'EUR', transaction_id: `H-${uuid().slice(0, 8)}` })
  }
  if (d.chance(0.012)) put('$exception', { $exception_list: [{ type: 'TypeError', value: "Cannot read properties of undefined (reading 'id')" }] })
}

/** Creates `SITES` with an owner's token and sends their traffic. Countries are only known when the server was started with `COUNTRY`. */
export async function seed(base, token, options = {}) {
  const ask = async (where, body, bearer, more = {}) => {
    const r = await fetch(base + where, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...more } })
    const text = await r.text()
    if (r.status !== 200) throw new Error(`${where} answered ${r.status}: ${text}`)
    return JSON.parse(text)
  }
  const keys = {}
  for (const { slug, kind, per, grow, ...settings } of SITES) {
    const made = await ask('/api/v1/sites_write', { action: 'create', site: slug, tz: 'Europe/Amsterdam', ...settings }, token)
    keys[slug] = made.rows.find(r => r[0] === 'prod public key')[1]
  }
  let sent = 0
  await Promise.all(SITES.map(async site => {
    const events = trafficOf(site, options)
    // One request comes from one country.
    for (const [land, own] of Map.groupBy(events, e => e.land)) {
      for (let i = 0; i < own.length; i += 500) {
        const batch = own.slice(i, i + 500).map(({ land: _, ...e }) => e)
        const said = await ask('/v1/events', { batch }, keys[site.slug], land ? { 'x-country': land } : {})
        if (Object.keys(said.results).length) throw new Error(`${site.slug}: ${JSON.stringify(said.results).slice(0, 300)}`)
      }
    }
    sent += events.length
  }))
  return { keys, sent }
}
