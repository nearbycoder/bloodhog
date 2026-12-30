// Many made-up sites with made-up traffic, for the pages that show all sites at once:
//   'crowd'  130 sites, from hundreds of visits a day down to none
//   'few'    3 sites with ordinary traffic
//   'quiet'  3 sites and 12 visitors in all
//   'one'    1 site with ordinary traffic
//   'none'   no site
import crypto from 'node:crypto'
import { dice } from '../e2e/lib/dice.mjs'

const DAY = 86_400_000
const uuid = () => crypto.randomUUID()

const FIRST = ['Amber', 'Birch', 'Cedar', 'Dune', 'Ember', 'Fjord', 'Grove', 'Hazel', 'Indigo', 'Juniper', 'Kelp', 'Lichen', 'Maple']
const SECOND = [['Shop', 'shop'], ['Blog', 'blog'], ['Docs', 'docs'], ['Quiz', 'games'], ['Maps', 'app'], ['Chess', 'games'], ['Notes', 'app'], ['Recipes', 'blog'], ['Lamps', 'shop'], ['Radio', 'app']]
const FROM = ['', 'https://www.google.com/', 'https://chatgpt.com/', 'https://www.reddit.com/', 'https://news.ycombinator.com/', 'https://duckduckgo.com/', 'https://github.com/', 'https://t.co/x', 'https://www.bing.com/', 'https://partner.example.org/']
// '' is a visitor whose country is not known. A server learns countries when it is started with COUNTRY of seed.mjs.
const LANDS = ['US', 'DE', 'GB', 'IN', 'BR', 'NL', 'JP', 'CA', 'FR', 'SE', 'AU', 'PL', '']
const GOALS = { shop: 'order', games: 'play_click', app: 'sign_up' }
const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** What a site is and what it gets: `per` visits a day at the end, `grow` times as many as at the start. */
function crowdSites() {
  const d = dice(11)
  const out = []
  for (let i = 0; i < 130; i++) {
    const first = FIRST[i % 13], [second, tag] = SECOND[Math.floor(i / 13)]
    const rank = (i * 47) % 130
    out.push({
      slug: `${first}-${second}`.toLowerCase(), name: `${first} ${second}`, tags: [tag],
      // Three get nothing at all, four count views only, one began a few days ago, and one stopped five days ago.
      per: rank > 126 ? 0 : 420 / (rank + 1) ** 0.85, grow: 0.5 + d.roll() * 2, id_mode: [9, 31, 58, 90].includes(rank) ? 'views' : 'persistent', age: rank === 12 ? 9 : 400, stop: rank === 30 ? 5 : 0,
    })
  }
  return out
}

const few = [
  { slug: 'shop', name: 'Shop', tags: ['work'], per: 60, grow: 1.6, id_mode: 'persistent', age: 400 },
  { slug: 'blog', name: 'Blog', tags: ['writing'], per: 25, grow: 0.8, id_mode: 'persistent', age: 400 },
  { slug: 'docs', name: 'Docs', tags: ['work'], per: 8, grow: 1, id_mode: 'persistent', age: 400 },
]

const goalOf = site => GOALS[site.tags[0]] ?? (site.slug === 'shop' ? 'order' : null)

/** Every site has a public of its own: where it comes from, where it lives, and how much of it does what the site is for. */
function publicOf(d) {
  const some = list => {
    const parts = list.map(x => [x, 0.02 + d.roll() ** 5])
    const all = parts.reduce((n, x) => n + x[1], 0)
    return () => { let at = d.roll() * all; for (const [x, w] of parts) { at -= w; if (at < 0) return x } return list[0] }
  }
  return { from: some(FROM), land: some(LANDS), goal: 0.05 + d.roll() * 0.4 }
}

function visit(site, d, at, out, who, crowd) {
  const views = 1 + (d.chance(0.5) ? d.upto(3) : 0)
  const from = crowd.from(), land = crowd.land()
  const host = `${site.slug}.example`, base = site.id_mode === 'views' ? {} : { distinct_id: who, session_id: uuid() }
  const facts = { $raw_user_agent: AGENT }
  const put = (event, page, referrer) => out.push({ land, event, uuid: uuid(), ...base, timestamp: new Date(at).toISOString(), source: 'web', properties: { ...facts, $current_url: `https://${host}${page}`, $referrer: referrer } })
  for (let n = 0; n < views; n++) {
    put('$pageview', n === 0 ? '/' : `/page-${d.upto(20)}`, n === 0 ? from : `https://${host}/`)
    at += 5_000 + d.upto(40_000)
  }
  if (goalOf(site) && d.chance(crowd.goal)) put(goalOf(site), '/', from)
}

function trafficOf(site, number, { days, now, scale }) {
  const d = dice(100 + number)
  const out = []
  const people = Array.from({ length: Math.max(3, Math.ceil(site.per * scale * 40)) }, uuid), crowd = publicOf(d)
  for (let back = Math.min(days, site.age) - 1; back >= 0; back--) {
    const start = now - (now % DAY) - back * DAY
    const weekend = new Date(start).getUTCDay() % 6 === 0 ? 0.6 : 1
    const wanted = site.per * scale * (1 / site.grow + (1 - 1 / site.grow) * (days - back) / days) * weekend * (0.7 + d.roll() * 0.6)
    const visits = Math.floor(wanted) + (d.chance(wanted % 1) ? 1 : 0)
    for (let v = 0; v < visits; v++) {
      const at = start + Math.floor(d.roll() * 0.95 * DAY)
      const kept = back < (site.stop ?? 0) ? [] : out
      if (at < now - 200_000) visit(site, d, at, kept, people[Math.floor(d.roll() ** 1.6 * people.length)], crowd)
    }
  }
  return out
}

function quietTraffic(site, number, now) {
  const d = dice(5), out = [], crowd = publicOf(d)
  for (let i = 0; i < [7, 4, 1][number]; i++) visit(site, d, now - (1 + i * 3) * DAY + i * 3_600_000, out, uuid(), crowd)
  return out
}

export const WORLDS = { crowd: crowdSites(), few, quiet: few, one: few.slice(0, 1), none: [] }

/** Creates the sites of a world with an owner's token and sends their traffic. `scale` makes more or less of it. */
export async function seedWorld(base, token, world, { days = 60, scale = 1, now = Date.now() } = {}) {
  const ask = async (where, body, bearer, more = {}) => {
    for (;;) {
      const r = await fetch(base + where, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...more } })
      const text = await r.text()
      if (r.status === 200) return JSON.parse(text)
      // It takes only so many events at once.
      if (r.status !== 429 && r.status !== 503) throw new Error(`${where} answered ${r.status}: ${text}`)
      await new Promise(done => setTimeout(done, 50))
    }
  }
  let sent = 0
  const todo = WORLDS[world].map((site, number) => ({ site, number }))
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let one = todo.shift(); one; one = todo.shift()) {
      const { site, number } = one, goal = goalOf(site)
      const made = await ask('/api/v1/sites_write', { action: 'create', site: site.slug, name: site.name, tz: 'Europe/Amsterdam', tags: site.tags, domains: [`${site.slug}.example`], id_mode: site.id_mode, ...(goal ? { goals: [`convert=${goal}`] } : {}) }, token)
      const key = made.rows.find(r => r[0] === 'prod public key')[1]
      const events = world === 'quiet' ? quietTraffic(site, number, now) : trafficOf(site, number, { days, now, scale })
      // One request comes from one country.
      for (const [land, own] of Map.groupBy(events, e => e.land)) {
        for (let i = 0; i < own.length; i += 500) {
          const batch = own.slice(i, i + 500).map(({ land: _, ...e }) => e)
          const said = await ask('/v1/events', { batch }, key, land ? { 'x-country': land } : {})
          if (Object.keys(said.results).length) throw new Error(`${site.slug}: ${JSON.stringify(said.results).slice(0, 300)}`)
        }
      }
      sent += events.length
    }
  }))
  return { sent }
}
