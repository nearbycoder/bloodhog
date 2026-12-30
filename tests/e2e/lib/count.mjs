// The numbers the test expects, counted from the list of sent events with nothing but plain
// JavaScript. It shares no code and no data with the server.

const PASSIVE = new Set(['$identify', '$pageleave', '$exception', '$set', '$create_alias', '$groupidentify'])

export const active = e => e.source !== 'server' && !PASSIVE.has(e.event)

const formats = new Map()
/** The calendar day in a time zone, from the zone data of Node and not of bloodhog. */
export function dayOf(at, zone) {
  if (!formats.has(zone)) formats.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }))
  return formats.get(zone).format(at)
}

/** `n` days up to today in `zone`, oldest first. */
export function lastDays(n, zone, now) {
  const [y, m, d] = dayOf(now, zone).split('-').map(Number)
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1, d - (n - 1 - i))).toISOString().slice(0, 10))
}

/** From id to person, for ids an `$identify` joined. */
export function people(events) {
  const parent = new Map()
  const find = x => { while (parent.has(x)) x = parent.get(x); return x }
  for (const e of events) {
    if (!e.anon) continue
    const a = find(e.anon), b = find(e.id)
    if (a !== b) parent.set(a, b)
  }
  return find
}

export const distinct = list => new Set(list).size
export const sum = list => list.reduce((a, b) => a + b, 0)

export function groupBy(list, key) {
  const out = new Map()
  for (const x of list) {
    const k = key(x)
    if (!out.has(k)) out.set(k, [])
    out.get(k).push(x)
  }
  return out
}

/** How many got to each step in order within `windowMs`. `all` may reach past the range for later steps. */
export function funnel(events, steps, who, inRange, windowMs) {
  const reached = steps.map(() => 0)
  for (const list of groupBy(events.filter(e => steps.includes(e.event)), who).values()) {
    list.sort((a, b) => a.at - b.at || steps.indexOf(a.event) - steps.indexOf(b.event))
    let best = 0
    list.forEach((first, i) => {
      if (first.event !== steps[0] || !inRange(first)) return
      let n = 1
      for (let j = i + 1; j < list.length && n < steps.length; j++) {
        if (list[j].at - first.at > windowMs) break
        if (inRange(list[j]) && list[j].event === steps[n]) n++
      }
      best = Math.max(best, n)
    })
    for (let i = 0; i < best; i++) reached[i]++
  }
  return reached
}

/** One payment for each event name and txn: the trusted one, else the earliest. */
export function payments(events) {
  const paid = events.filter(e => e.amount !== undefined)
  return [...groupBy(paid, e => `${e.event} ${e.txn}`).values()].map(list => list.sort((a, b) => (b.trusted ?? false) - (a.trusted ?? false) || a.at - b.at)[0])
}

/** Visits with their first moment, length, views and actions. */
export function visits(events) {
  return [...groupBy(events.filter(e => e.session && e.source !== 'server'), e => e.session).values()].map(list => {
    const times = list.map(e => e.at)
    const start = Math.min(...times), end = Math.max(...times)
    const views = list.filter(e => e.event === '$pageview').length
    const actions = list.filter(e => active(e) && e.event !== '$pageview').length
    return { start, seconds: (end - start) / 1000, views, id: list[0].id, bounced: views === 1 && actions === 0 && end - start < 10_000 }
  })
}

/** With a straight line between the two nearest values. */
export function percentile(values, share) {
  const v = values.toSorted((a, b) => a - b), at = share * (v.length - 1), low = Math.floor(at)
  return v[low] + (v[Math.min(low + 1, v.length - 1)] - v[low]) * (at - low)
}
