// The made-up sites of the pictures in the README: six small projects of one person, each with a public of its
// own, and one good day on Hacker News. The dice are fixed, so the same traffic comes out every time. Only the
// calendar moves with the day it runs on, because a server does not take events from the future.
import { dice } from '../e2e/lib/dice.mjs'

const HOUR = 3_600_000, DAY = 24 * HOUR
export const DAYS = 57

const HN = 'https://news.ycombinator.com/', GOOGLE = 'https://www.google.com/', REDDIT = 'https://www.reddit.com/', GITHUB = 'https://github.com/'
const DUCK = 'https://duckduckgo.com/', BING = 'https://www.bing.com/', CHATGPT = 'https://chatgpt.com/', LETTER = 'letter'

const DESKTOP = [
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 6],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 4],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 3],
  ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 2],
]
const PHONE = [
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 5],
  ['Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 4],
]

/** Every site has some visitors from all of these, beside the countries it is known in. '' is not known. */
const ELSEWHERE = [
  ...'US GB DE FR NL CA IN BR AU JP ES IT PL SE'.split(' ').map(c => [c, 2]), ['', 3],
  ...'CH AT BE DK NO FI IE PT CZ UA TR MX AR ZA NG KE IL ID PH VN TH KR TW NZ RO SG HK'.split(' ').map(c => [c, 0.5]),
  ...'CL CO EG AE MY HU GR EE LV RS CY PE EC MA GH KZ PK BD LK NP UY CR IS BG HR SK SI TZ DZ TN'.split(' ').map(c => [c, 0.12]),
]

/** Monday first: how busy each day of the week is. */
const WORK = [1.05, 1.1, 1.08, 1.02, 0.9, 0.55, 0.6], FREE = [0.6, 0.65, 0.7, 0.85, 1.3, 1.6, 1.25]

/**
 * `per` is the visits of a usual day at the end, `grow` how many times as many that is as at the start, `loyal`
 * the share of visits by somebody who was there before. A goal is reached by `rate` of the visits, and by more
 * or fewer of those from the sources in `good`.
 */
export const SITES = [
  {
    slug: 'fieldnotes', name: 'Fieldnotes', domains: ['fieldnotes.example'], tags: ['product'], goals: ['visit=$pageview', 'signup=sign_up', 'activate=note_created', 'purchase=purchase', 'convert=sign_up'],
    per: 430, grow: 1.35, loyal: 0.34, phone: 0.3, week: WORK, peak: 780, goal: 'sign_up', rate: 0.052, good: { [HN]: 0.45, [LETTER]: 2.2, [CHATGPT]: 1.7 },
    from: [['', 5], [GOOGLE, 9], [GITHUB, 4], [CHATGPT, 3], [REDDIT, 2.4], [LETTER, 1.8], [DUCK, 1.6], [HN, 1.2], ['https://bsky.app/', 0.7]],
    lands: [['US', 48], ['DE', 13], ['GB', 11], ['IN', 9], ['CA', 7], ['NL', 5], ['FR', 5], ['SE', 3]],
    pages: [['/', 10], ['/pricing', 4], ['/docs/start', 4], ['/docs/import', 2.2], ['/blog/plain-text', 5], ['/changelog', 1.4], ['/docs/shortcuts', 1]],
  },
  {
    slug: 'ferry-times', name: 'Ferry Times', domains: ['ferrytimes.example'], tags: ['travel'], goals: ['visit=$pageview', 'convert=book_click'],
    per: 560, grow: 1.12, loyal: 0.62, phone: 0.72, week: [1.0, 0.95, 0.95, 1.0, 1.2, 1.12, 0.95], goal: 'book_click', rate: 0.16, good: { [GOOGLE]: 1.3 },
    from: [['', 6], [GOOGLE, 14], [BING, 2.4], [DUCK, 1.2], ['https://www.facebook.com/', 1.6], ['https://visit-the-islands.example/', 2]],
    lands: [['NO', 30], ['DK', 18], ['SE', 16], ['DE', 16], ['NL', 8], ['GB', 7], ['FI', 4]],
    pages: [['/', 12], ['/routes/north-harbor', 6], ['/routes/west-islands', 4], ['/today', 5], ['/prices', 2]],
  },
  {
    slug: 'lantern', name: 'Paper Lantern', domains: ['paperlantern.example'], tags: ['writing'], goals: ['visit=$pageview', 'read=article_read', 'convert=newsletter_signup'],
    per: 310, grow: 0.86, loyal: 0.2, phone: 0.5, week: [1.1, 1.05, 1, 1, 0.9, 0.8, 1], goal: 'newsletter_signup', rate: 0.03, good: { [HN]: 0.7, [LETTER]: 0.2 },
    from: [['', 6], [GOOGLE, 6], [HN, 4], [REDDIT, 3], [LETTER, 5], ['https://lobste.rs/', 1.5], [DUCK, 1.4], ['https://bsky.app/', 1.3], [CHATGPT, 0.8]],
    lands: [['US', 30], ['GB', 20], ['IN', 10], ['AU', 7], ['CA', 7], ['DE', 6], ['IE', 4], ['BR', 4]],
    pages: [['/', 4], ['/on-slow-software', 8], ['/a-year-of-notes', 5], ['/letters-to-a-lamp', 3], ['/about', 1.5], ['/archive', 1.5]],
  },
  {
    slug: 'harbor-shop', name: 'Harbor Shop', domains: ['harborshop.example'], tags: ['shop'], currency: 'EUR', goals: ['visit=$pageview', 'cart=add_to_cart', 'purchase=purchase', 'convert=purchase'],
    per: 230, grow: 1.7, loyal: 0.27, phone: 0.58, week: [0.95, 0.9, 0.9, 0.95, 1, 1.2, 1.35], goal: 'purchase', rate: 0.034, good: { [LETTER]: 2.4, ['https://www.pinterest.com/']: 0.5 },
    from: [['', 5], [GOOGLE, 8], ['https://www.instagram.com/', 5], ['https://www.pinterest.com/', 4], [LETTER, 2.4], [CHATGPT, 1], [BING, 1]],
    lands: [['DE', 36], ['NL', 18], ['AT', 9], ['BE', 9], ['FR', 9], ['CH', 6], ['GB', 4]],
    pages: [['/', 6], ['/lamps', 6], ['/lamps/brass-harbor', 5], ['/lamps/night-ferry', 3], ['/cart', 1.6]],
  },
  {
    slug: 'quiz-evening', name: 'Quiz Evening', domains: ['quizevening.example'], tags: ['games'], goals: ['visit=$pageview', 'convert=game_start'],
    per: 170, grow: 2.3, loyal: 0.42, phone: 0.66, week: FREE, goal: 'game_start', rate: 0.38, good: {},
    from: [['', 8], [REDDIT, 5], [GOOGLE, 4], ['https://www.tiktok.com/', 3], ['https://discord.com/', 3], ['https://itch.io/', 1.5]],
    lands: [['GB', 34], ['US', 20], ['IE', 12], ['AU', 11], ['CA', 6], ['NZ', 4]],
    pages: [['/', 10], ['/play', 6], ['/packs/film', 2], ['/packs/maps', 2]],
  },
  {
    slug: 'kite', name: 'Kite', domains: ['kite.example'], tags: ['travel'], goals: ['visit=$pageview', 'convert=alert_set'],
    per: 95, grow: 0.8, loyal: 0.5, phone: 0.7, week: [0.75, 0.75, 0.85, 1, 1.25, 1.35, 1], goal: 'alert_set', rate: 0.09, good: {},
    from: [['', 7], [GOOGLE, 8], ['https://www.instagram.com/', 2], ['https://www.youtube.com/', 2], [DUCK, 0.8]],
    lands: [['ES', 24], ['PT', 18], ['NL', 14], ['BR', 13], ['FR', 9], ['MA', 6], ['ZA', 6]],
    pages: [['/', 10], ['/spots/tarifa', 4], ['/spots/cabarete', 2], ['/forecast', 5]],
  },
]

/** A town where it is the middle of the afternoon, so that today is always about as full. */
const TOWNS = ['Pacific/Auckland', 'Australia/Sydney', 'Asia/Tokyo', 'Asia/Bangkok', 'Asia/Kolkata', 'Asia/Dubai', 'Europe/Helsinki', 'Europe/Amsterdam', 'Europe/London', 'Atlantic/Azores', 'America/Sao_Paulo', 'America/New_York', 'America/Denver', 'America/Los_Angeles', 'Pacific/Honolulu']
const ahead = (zone, at) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at).map(x => [x.type, Number(x.value)]))
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(at / 60_000) * 60_000
}
export const townAt = now => TOWNS.map(zone => [zone, Math.abs((now + ahead(zone, now)) % DAY - 16 * HOUR)]).sort((a, b) => a[1] - b[1])[0][0]

function weighted(d, list) {
  let at = d.roll() * list.reduce((n, x) => n + x[1], 0)
  for (const [value, w] of list) { at -= w; if (at < 0) return value }
  return list[0][0]
}

/** Events of one site, oldest first. `land` is the country of whoever sent it. */
export function trafficOf(site, number, now, zone) {
  const d = dice(4100 + number * 977), out = [], people = [], users = []
  const uuid = () => { const h = Array.from({ length: 4 }, () => Math.floor(d.roll() * 2 ** 32).toString(16).padStart(8, '0')).join(''); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}` }
  const meet = from => {
    const land = d.chance(0.8) ? weighted(d, site.lands) : weighted(d, ELSEWHERE)
    const who = { id: uuid(), from: from ?? weighted(d, site.from), land: from === HN && d.chance(0.4) ? 'US' : land, agent: weighted(d, d.chance(site.phone) ? PHONE : DESKTOP), user: false }
    people.push(who)
    return who
  }
  const visit = (who, from, start) => {
    const session = uuid(), host = `https://${site.domains[0]}`
    let at = start
    const facts = (page, first) => ({ $current_url: `${host}${page}${first && from === LETTER ? '?utm_source=newsletter&utm_medium=email&utm_campaign=december-letter' : ''}`, $referrer: first ? (from === LETTER ? '' : from) : `${host}/` })
    const put = (event, properties) => out.push({ event, uuid: uuid(), distinct_id: who.id, session_id: session, timestamp: new Date(at).toISOString(), source: 'web', land: who.land, properties: { $raw_user_agent: who.agent, ...properties } })
    // Links from elsewhere mostly lead to an article, and from a search to any page.
    let page = from === HN && site.peak ? '/blog/plain-text' : weighted(d, site.pages)
    const views = 1 + (d.chance(0.56) ? 1 + d.upto(3) : 0)
    for (let n = 0; n < views; n++) {
      put('$pageview', { ...facts(page, n === 0), engaged_ms: 6_000 + Math.floor(d.roll() ** 2 * 150_000) })
      at += 8_000 + d.upto(70_000)
      page = weighted(d, site.pages)
    }
    const here = facts(page, false)
    if (site.slug === 'lantern' && d.chance(0.42)) put('article_read', here)
    if (site.slug === 'harbor-shop' && d.chance(0.11)) put('add_to_cart', { ...here, item: d.pick(['Brass harbor lamp', 'Night ferry lamp', 'Wick, 3 m']) })
    if (site.slug === 'fieldnotes' && who.user) for (let n = 1 + d.upto(4); n > 0; n--) { put('note_created', here); at += 20_000 + d.upto(90_000) }
    if (!(site.goal === 'sign_up' && who.user) && d.chance(site.rate * (site.good[from] ?? 1))) {
      put(site.goal, { ...here, ...(site.goal === 'purchase' ? { value: d.pick([24, 39, 59, 59, 89, 129]), currency: 'EUR', transaction_id: `H-${uuid().slice(0, 8)}` } : {}) })
      if (site.goal === 'sign_up') users.push(Object.assign(who, { user: true }))
    } else if (site.slug === 'fieldnotes' && who.user && d.chance(0.035)) put('purchase', { ...here, value: 36, currency: 'EUR', transaction_id: `F-${uuid().slice(0, 8)}` })
    if (site.slug === 'fieldnotes' && d.chance(0.006)) put('$exception', { ...here, $exception_list: [{ type: 'TypeError', value: "Cannot read properties of undefined (reading 'title')" }] })
  }

  const local = now + ahead(zone, now), today = local - local % DAY
  // The good day is a Tuesday, two weeks ago or a little less.
  let peak = 8
  while (new Date(today - peak * DAY).getUTCDay() !== 2) peak++
  // Whoever came before the first day comes again, some of them with an account.
  for (let n = 0; n < site.per / site.grow * 10; n++) if (site.goal === 'sign_up' && n % 7 === 0) users.push(Object.assign(meet(), { user: true })); else meet()
  for (let back = DAYS - 1; back >= 0; back--) {
    const day = today - back * DAY, midnight = day - ahead(zone, day)
    const part = 1 - back / DAYS
    const usual = site.per * (1 / site.grow + (1 - 1 / site.grow) * part) * site.week[(new Date(day).getUTCDay() + 6) % 7] * (0.9 + d.roll() * 0.2)
    const extra = back <= peak ? (site.peak ?? 0) * [1, 0.42, 0.17, 0.09, 0.06, 0.04][peak - back] || 0 : 0
    for (let v = 0; v < Math.round(usual + extra); v++) {
      const at = midnight + ((d.roll() + d.roll() + d.roll()) / 3 * 20 + 4) * HOUR
      const fromPeak = v >= usual, back = !fromPeak && people.length > 20 && d.chance(site.loyal)
      // Who has an account comes back more often.
      const who = back && users.length > 9 && d.chance(0.4) ? d.pick(users) : back ? people[people.length - 1 - Math.floor(d.roll() ** 1.6 * Math.min(people.length, site.per * 14))] : meet(fromPeak ? HN : undefined)
      if (at < now - 20_000) visit(who, back && d.chance(0.7) ? '' : who.from, at)
    }
  }
  return out.filter(e => Date.parse(e.timestamp) < now - 5_000).sort((a, b) => a.timestamp < b.timestamp ? -1 : 1)
}

/** Creates the sites with an owner's token and sends their traffic to a server that was started with COUNTRY of `seed.mjs`. */
export async function seedSample(base, token, now = Date.now()) {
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
  const zone = townAt(now)
  let sent = 0
  for (const [number, site] of SITES.entries()) {
    const { slug, name, domains, tags, goals, currency } = site
    const made = await ask('/api/v1/sites_write', { action: 'create', site: slug, name, domains, tags, goals, ...(currency ? { currency } : {}), tz: zone, id_mode: 'persistent' }, token)
    const key = made.rows.find(r => r[0] === 'prod public key')[1]
    const events = trafficOf(site, number, now, zone)
    // One request comes from one country.
    const batches = [...Map.groupBy(events, e => e.land)].flatMap(([land, own]) => Array.from({ length: Math.ceil(own.length / 500) }, (_, i) => [land, own.slice(i * 500, i * 500 + 500)]))
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let one = batches.shift(); one; one = batches.shift()) {
        const said = await ask('/v1/events', { batch: one[1].map(({ land: _, ...e }) => e) }, key, one[0] ? { 'x-country': one[0] } : {})
        if (Object.keys(said.results).length) throw new Error(`${slug}: ${JSON.stringify(said.results).slice(0, 300)}`)
      }
    }))
    sent += events.length
  }
  return { sent, zone }
}
