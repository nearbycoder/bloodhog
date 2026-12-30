// Writes pkg/geo/table.blood: which country every public address belongs to.
//
//   node scripts/build-geo.mjs        download the newest table, check it and write it
//   node scripts/build-geo.mjs DIR    the same with files that are in DIR already
//
// The data is `user-country` of https://github.com/sapics/ip-location-db, made from the statistics of the five
// address registries, public routing tables and what network operators say about their own addresses. It is
// dedicated to the public domain (PDDL 1.0) and asks for no attribution. The result is part of the repository,
// so building the server needs neither this script nor the network.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const root = join(import.meta.dirname, '..')
const target = join(root, 'pkg/geo/table.blood')
const FILES = ['user-country-ipv4-num.csv', 'user-country-ipv6-num.csv']
const FROM = 'https://github.com/sapics/ip-location-db/releases/download'

const refuse = why => { throw new Error(`${why}. Nothing was written`) }

/** `[first, last, country]` of each line, in the order of the file. */
export function parse(text, name) {
  const rows = []
  for (const line of text.split('\n')) {
    if (line === '') continue
    const m = /^(\d{1,39}),(\d{1,39}),([A-Z]{2})\r?$/.exec(line)
    if (!m) refuse(`${name} has a line that is not a range and a country: ${line.slice(0, 100)}`)
    rows.push([BigInt(m[1]), BigInt(m[2]), m[3]])
  }
  return rows
}

/** Ranges have to be in order and apart, or a search in them would find anything. */
export function checkOrder(rows, bits, name) {
  let last = -1n
  for (const [from, to] of rows) {
    if (from <= last) refuse(`${name} has ranges that overlap or are not sorted, at ${from}`)
    if (to < from || to >= 1n << BigInt(bits)) refuse(`${name} has a range that ends wrongly, at ${from}`)
    last = to
  }
}

/** An IPv4 or IPv6 address as a number. */
export function number(ip) {
  if (!ip.includes(':')) return ip.split('.').reduce((n, part) => n * 256n + BigInt(part), 0n)
  const [head, tail] = ip.split('::').map(half => half.split(':').filter(Boolean))
  const parts = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head
  return parts.reduce((n, part) => n * 65536n + BigInt(`0x${part}`), 0n)
}

// Nobody on the internet has these addresses.
const RESERVED = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.2.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3', '::/8', '2001:db8::/32', 'fc00::/7', 'fe80::/10', 'ff00::/8',
]

export function checkReserved(rows, bits, name) {
  for (const range of RESERVED) {
    const [ip, size] = range.split('/')
    if (ip.includes(':') !== (bits === 128)) continue
    const from = number(ip), to = from + (1n << BigInt(bits - size)) - 1n
    if (rows.some(r => r[0] <= to && r[1] >= from)) refuse(`${name} puts ${range} in a country, but nobody has those addresses`)
  }
}

// Organisations that have had their addresses for decades and stay where they are.
const KNOWN = {
  '8.8.8.8': 'US', '193.0.6.139': 'NL', '133.11.0.1': 'JP', '129.132.1.1': 'CH', '200.160.0.8': 'BR', '192.36.148.17': 'SE', '130.216.1.1': 'NZ',
  '141.20.1.1': 'DE', '131.111.8.1': 'GB', '128.100.1.1': 'CA', '202.12.29.1': 'AU', '2001:4860:4860::8888': 'US', '2001:67c:2e8::1': 'NL',
  '2001:200::1': 'JP', '2001:620::1': 'CH', '2001:12ff::1': 'BR', '2001:630::1': 'GB', '2001:638::1': 'DE',
}

export function checkKnown(v4, v6) {
  for (const [ip, country] of Object.entries(KNOWN)) {
    const n = number(ip)
    const found = (ip.includes(':') ? v6 : v4).find(r => r[0] <= n && n <= r[1])?.[2]
    if (found !== country) refuse(`${ip} is in ${country}, but the table says ${found ?? 'nothing'}`)
  }
}

function checkSizes(v4, v6) {
  const between = (what, n, low, high) => { if (n < low || n > high) refuse(`${what}: ${n}, which is not between ${low} and ${high}`) }
  between('ranges of IPv4', v4.length, 200_000, 1_000_000)
  between('ranges of IPv6', v6.length, 100_000, 1_500_000)
  // 3.70 billion addresses of IPv4 can be given to somebody.
  between('addresses of IPv4', Number(v4.reduce((n, r) => n + r[1] - r[0] + 1n, 0n)), 3_300_000_000, 3_702_258_432)
  between('countries', new Set([...v4, ...v6].map(r => r[2])).size, 230, 260)
}

/** One network of IPv6 is a /64, so nothing smaller is kept. One that is split belongs to whoever has most of it. */
export function networks(rows) {
  const low = (1n << 64n) - 1n
  const out = []
  let at = -1n, parts = new Map()
  const end = () => {
    if (parts.size) out.push([at, at, [...parts].reduce((a, b) => b[1] > a[1] ? b : a)[0]])
    parts = new Map()
  }
  const part = (from, to, country) => {
    if (from >> 64n !== at) { end(); at = from >> 64n }
    parts.set(country, (parts.get(country) ?? 0n) + to - from + 1n)
  }
  for (let [from, to, country] of rows) {
    if (from & low) {
      const last = (from | low) < to ? from | low : to
      part(from, last, country)
      from = last + 1n
    }
    const whole = (to + 1n) >> 64n
    if (from >> 64n < whole) {
      end()
      out.push([from >> 64n, whole - 1n, country])
      from = whole << 64n
    }
    if (from <= to) part(from, to, country)
  }
  end()
  return out
}

/** Where the country changes: `[first address, country]`, with '' for what nobody has. */
export function changes(rows) {
  const out = []
  let next = 0n, last = ''
  for (const [from, to, country] of rows) {
    if (from > next && last !== '') { out.push([next, '']); last = '' }
    if (country !== last) { out.push([from, country]); last = country }
    next = to + 1n
  }
  out.push([next, ''])
  return out
}

// Codes that no list of countries has any more, or that stand for a part of one.
const OTHER_NAMES = { AC: 'SH', TA: 'SH', AN: 'CW' }

/** What `geo.table_of` takes: the codes, then for each kind of address how many changes, how far apart, and to what. */
export function pack(v4, v6) {
  const codes = [...new Set([...v4, ...v6].map(c => c[1]).filter(Boolean))].sort()
  const place = new Map([['', 0], ...codes.map((c, i) => [c, i + 1])])
  const out = [Buffer.from([codes.length]), Buffer.from(codes.join(''))]
  for (const list of [v4, v6]) {
    const count = Buffer.alloc(4)
    count.writeUInt32LE(list.length)
    const steps = []
    let last = 0n
    for (const [at] of list) {
      let step = at - last
      last = at
      for (; step >= 128n; step >>= 7n) steps.push(Number(step & 127n) | 128)
      steps.push(Number(step))
    }
    out.push(count, Buffer.from(steps), Buffer.from(list.map(c => place.get(c[1]))))
  }
  return Buffer.concat(out)
}

/** The source file. */
export function source(bytes, date, sizes) {
  const lines = gzipSync(bytes, { level: 9 }).toString('base64').match(/.{1,1200}/g)
  return `/// Generated by scripts/build-geo.mjs. Do not edit. ${sizes}
///
/// The data is \`user-country\` of https://github.com/sapics/ip-location-db, dedicated to the public domain (PDDL 1.0).
namespace geo

/// The day the data is from.
pub const DATE: str = "${date}"

/// Packed with gzip, in base64.
priv const LINES: [str; ${lines.length}] = [
${lines.map(l => `    "${l}",`).join('\n')}
]
`
}

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(300_000) })
  if (!r.ok) refuse(`${url} answered ${r.status}`)
  return { bytes: Buffer.from(await r.arrayBuffer()), date: new Date(r.headers.get('last-modified') ?? Date.now()) }
}

async function download(name) {
  const file = await get(`${FROM}/latest/${name}`)
  const said = (await get(`${FROM}/checksum/${name}.sha256`)).bytes.toString().split(/\s/)[0]
  if (createHash('sha256').update(file.bytes).digest('hex') !== said) refuse(`${name} does not have the hash its makers name. It may just be replaced: try again in some minutes`)
  return file
}

async function main(dir) {
  if (dir && !existsSync(join(dir, FILES[0]))) refuse(`there is no ${FILES[0]} in ${dir}`)
  const files = await Promise.all(FILES.map(f => dir ? { bytes: readFileSync(join(dir, f)), date: statSync(join(dir, f)).mtime } : download(f)))
  const [v4, v6] = files.map((f, i) => {
    const bits = [32, 128][i]
    const rows = parse(f.bytes.toString('latin1'), FILES[i])
    checkOrder(rows, bits, FILES[i])
    checkReserved(rows, bits, FILES[i])
    return rows
  })
  checkSizes(v4, v6)
  checkKnown(v4, v6)
  const names = readFileSync(join(root, 'app/ui/countries.blood'), 'utf8')
  for (const row of [...v4, ...v6]) row[2] = OTHER_NAMES[row[2]] ?? row[2]
  for (const code of new Set([...v4, ...v6].map(r => r[2]))) if (!names.includes(`"${code}`) && !names.includes(`|${code}`)) refuse(`${code} has no name in app/ui/countries.blood. Add it, or say in OTHER_NAMES what it belongs to`)

  const lists = [changes(v4), changes(networks(v6))]
  const bytes = pack(...lists)
  const date = new Date(Math.min(...files.map(f => +f.date))).toISOString().slice(0, 10)
  writeFileSync(target, source(bytes, date, `${lists[0].length} changes of IPv4 and ${lists[1].length} of IPv6.`))
  console.log(`pkg/geo/table.blood of ${date}: ${v4.length} ranges of IPv4 and ${v6.length} of IPv6, ${Math.round(statSync(target).size / 1000)} KB`)
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await main(process.argv[2])
