// Writes pkg/charts/world_large.blood and world_small.blood: the outlines of the countries, for the world map.
//
//   node scripts/build-world.mjs path/to/countries-50m.json
//
// The file is `countries-50m.json` of the npm package world-atlas 2.0.2, for instance from
// https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json. It holds the 1:50m map of Natural Earth
// (public domain) as TopoJSON. Countries and borders are as that map has them, which is who runs a place and
// not who claims it. Nothing is added but the few places it has no outline for, each as a dot.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const source = process.argv[2]
if (!source) throw new Error('name the TopoJSON file with the countries, see the top of this script')
const root = join(import.meta.dirname, '..')
const world = JSON.parse(readFileSync(source, 'utf8'))

/** ISO 3166-1: the number of a country and its two letters. */
const CODES = Object.fromEntries(`004AF 008AL 010AQ 012DZ 016AS 020AD 024AO 028AG 031AZ 032AR 036AU 040AT 044BS 048BH 050BD 051AM 052BB 056BE
060BM 064BT 068BO 070BA 072BW 074BV 076BR 084BZ 086IO 090SB 092VG 096BN 100BG 104MM 108BI 112BY 116KH 120CM 124CA 132CV 136KY 140CF 144LK 148TD
152CL 156CN 158TW 162CX 166CC 170CO 174KM 175YT 178CG 180CD 184CK 188CR 191HR 192CU 196CY 203CZ 204BJ 208DK 212DM 214DO 218EC 222SV 226GQ 231ET
232ER 233EE 234FO 238FK 239GS 242FJ 246FI 248AX 250FR 254GF 258PF 260TF 262DJ 266GA 268GE 270GM 275PS 276DE 288GH 292GI 296KI 300GR 304GL 308GD
312GP 316GU 320GT 324GN 328GY 332HT 334HM 336VA 340HN 344HK 348HU 352IS 356IN 360ID 364IR 368IQ 372IE 376IL 380IT 384CI 388JM 392JP 398KZ 400JO
404KE 408KP 410KR 414KW 417KG 418LA 422LB 426LS 428LV 430LR 434LY 438LI 440LT 442LU 446MO 450MG 454MW 458MY 462MV 466ML 470MT 474MQ 478MR 480MU
484MX 492MC 496MN 498MD 499ME 500MS 504MA 508MZ 512OM 516NA 520NR 524NP 528NL 531CW 533AW 534SX 535BQ 540NC 548VU 554NZ 558NI 562NE 566NG 570NU
574NF 578NO 580MP 581UM 583FM 584MH 585PW 586PK 591PA 598PG 600PY 604PE 608PH 612PN 616PL 620PT 624GW 626TL 630PR 634QA 638RE 642RO 643RU 646RW
652BL 654SH 659KN 660AI 662LC 663MF 666PM 670VC 674SM 678ST 682SA 686SN 688RS 690SC 694SL 702SG 703SK 704VN 705SI 706SO 710ZA 716ZW 724ES 728SS
729SD 732EH 740SR 744SJ 748SZ 752SE 756CH 760SY 762TJ 764TH 768TG 772TK 776TO 780TT 784AE 788TN 792TR 795TM 796TC 798TV 800UG 804UA 807MK 818EG
826GB 831GG 832JE 833IM 834TZ 840US 850VI 854BF 858UY 860UZ 862VE 876WF 882WS 887YE 894ZM`.split(/\s+/).map(x => [x.slice(0, 3), x.slice(3)]))

/** What the map draws on its own and ISO has no number for. An address there is given the code on the right.
    The Siachen Glacier belongs to nobody's code: it is land that never has a colour. */
const NAMED = { Kosovo: 'XK', Somaliland: 'SO', 'N. Cyprus': 'CY', 'Siachen Glacier': '-', 'Indian Ocean Ter.': '' }

/** Parts of a country far away that have a code of their own: the country, the code, and a box of longitudes and latitudes. */
const PARTS = [
  ['FR', 'GF', -55, 2, -51, 6], ['FR', 'GP', -62, 15.8, -61, 16.6], ['FR', 'MQ', -61.3, 14.3, -60.7, 15], ['FR', 'RE', 55, -21.5, 56, -20.8], ['FR', 'YT', 45, -13.1, 45.4, -12.6],
  ['NL', 'BQ', -69, 11.9, -62.9, 17.7], ['NO', 'SJ', -10, 70.5, 35, 81], ['NO', 'BV', 3, -55, 4, -54],
]

/** Places the map has no outline of, or none large enough to keep: longitude and latitude. */
const SPOTS = {
  GI: [-5.35, 36.14], TV: [179.2, -8.52], CX: [105.63, -10.49], CC: [96.83, -12.17], TK: [-171.8, -9.2], BV: [3.36, -54.42], UM: [166.63, 19.3],
  GP: [-61.4, 16.2], MQ: [-61.0, 14.65], RE: [55.53, -21.13], YT: [45.15, -12.82], BQ: [-68.27, 12.18], SJ: [16, 78.6], GF: [-53, 4],
}

// ── From a globe to a plane ──────────────────────────────────────────────────────────────────────────

/** Equal Earth (Šavrič, Patterson and Jenny, 2018), so that a country is as large as it is. The middle is at 11° east,
    which puts the edge of the map into the Bering Strait. */
const MIDDLE = 11, TOP = 83.7, BOTTOM = -56.5
function project([lon, lat]) {
  const [a, b, c, d] = [1.340264, -0.081106, 0.000893, 0.003796]
  const t = Math.asin(Math.sqrt(3) / 2 * Math.sin(lat * Math.PI / 180)), u = t * t, v = u * u * u
  const x = 2 * Math.sqrt(3) * (lon - MIDDLE) * Math.PI / 180 * Math.cos(t) / (3 * (9 * d * u * v + 7 * c * v + 3 * b * u + a))
  return [x, t * (d * u * v + c * v + b * u + a)]
}
const HALF = project([MIDDLE + 180, 0])[0]

const { scale, translate } = world.transform
const ARCS = world.arcs.map(arc => {
  let x = 0, y = 0
  return arc.map(([dx, dy]) => [(x += dx) * scale[0] + translate[0], (y += dy) * scale[1] + translate[1]])
})
const arcAt = i => i < 0 ? [...ARCS[~i]].reverse() : ARCS[i]

/** The arcs of a ring, moved by whole turns so that it does not jump at 180° and lies on the right side of the map. */
function unroll(ring, code) {
  let last
  const arcs = ring.map(i => arcAt(i).map(([lon, lat]) => {
    if (last !== undefined) lon += Math.round((last - lon) / 360) * 360
    last = lon
    return [lon, lat]
  }))
  const all = arcs.flat(), mean = all.reduce((n, p) => n + p[0], 0) / all.length
  // The last islands of Alaska stay with it. Everything else that is past the strait lies in the east.
  const edge = code === 'US' ? -200 : -169
  const turn = Math.ceil((edge - mean) / 360) * 360
  return arcs.map(a => a.map(([lon, lat]) => [lon + turn, lat]))
}

/** Rings of several shapes that touch, without the border between them. */
function dissolve(rings) {
  const all = rings.flat(), own = new Set(all)
  const outer = all.filter(i => !own.has(~i))
  if (outer.length === all.length) return rings
  const key = p => p.join(), starts = new Map(outer.map(i => [key(arcAt(i)[0]), i]))
  const out = []
  while (starts.size) {
    const [from, first] = starts.entries().next().value
    starts.delete(from)
    const ring = [first]
    for (let at = key(arcAt(first).at(-1)); at !== from;) {
      const next = starts.get(at)
      if (next === undefined) throw new Error('a border does not close')
      starts.delete(at)
      ring.push(next)
      at = key(arcAt(next).at(-1))
    }
    out.push(ring)
  }
  return out
}

/** Douglas and Peucker. Both sides of a border come from the same arc, so they stay together. */
function simplify(points, least) {
  if (points.length < 3) return points
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const todo = [[0, points.length - 1]]
  while (todo.length) {
    const [a, b] = todo.pop(), [ax, ay] = points[a], [bx, by] = points[b]
    const dx = bx - ax, dy = by - ay, long = dx * dx + dy * dy
    let far = 0, at = 0
    for (let i = a + 1; i < b; i++) {
      const [x, y] = points[i]
      const t = long ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / long)) : 0
      const off = Math.hypot(x - ax - t * dx, y - ay - t * dy)
      if (off > far) { far = off; at = i }
    }
    if (far > least) { keep[at] = 1; todo.push([a, at], [at, b]) }
  }
  return points.filter((_, i) => keep[i])
}

const areaOf = ring => Math.abs(ring.reduce((n, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; return n + x * v - u * y }, 0)) / 2

function centreOf(ring) {
  let x = 0, y = 0, whole = 0
  ring.forEach(([a, b], i) => { const [c, d] = ring[(i + 1) % ring.length], w = a * d - c * b; x += (a + c) * w; y += (b + d) * w; whole += w })
  return whole ? [x / whole / 3, y / whole / 3] : ring[0]
}

// ── The map in one size ──────────────────────────────────────────────────────────────────────────────

const lands = new Map()
for (const g of world.objects.countries.geometries) {
  const code = g.id ? CODES[g.id] : NAMED[g.properties.name]
  if (code === undefined) throw new Error(`no code for ${g.id} ${g.properties.name}`)
  if (code === 'AQ' || code === '') continue
  for (const polygon of g.type === 'Polygon' ? [g.arcs] : g.arcs) {
    const [[lon, lat]] = arcAt(polygon[0][0])
    const part = PARTS.find(([of, , w, s, e, n]) => of === code && lon > w && lon < e && lat > s && lat < n)
    const own = part?.[1] ?? code
    lands.set(own, [...lands.get(own) ?? [], ...polygon])
  }
}
for (const [code, rings] of lands) lands.set(code, dissolve(rings))

/** `width` units wide. `least` is how far a line may be off, `island` the smallest area of a further ring that is kept,
    and a country with less than `small` gets a dot, all in units. */
function draw({ width, least, island, small }) {
  const k = width / 2 / HALF, top = project([0, TOP])[1], height = Math.ceil((top - project([0, BOTTOM])[1]) * k)
  const place = p => { const [x, y] = project(p); return [(x + HALF) * k, (top - y) * k] }
  const out = []
  for (const [code, rings] of lands) {
    const full = rings.map(r => unroll(r, code).map(a => a.map(place))).map(arcs => ({ arcs, area: areaOf(arcs.flat()) })).sort((a, b) => b.area - a.area)
    const dot = code !== '-' && full[0].area < small
    let path = '', from = [0, 0]
    for (const [i, { arcs, area }] of full.entries()) {
      if (area < island && (i || dot)) continue
      const ring = arcs.flatMap(a => simplify(a, least).map(p => p.map(Math.round))).filter((p, n, all) => !n || p.join() !== all[n - 1].join())
      if (ring.length > 1 && ring[0].join() === ring.at(-1).join()) ring.pop()
      if (ring.length < 3) continue
      path += write(ring, path ? from : null)
      from = ring[0]
    }
    const [x, y] = centreOf(full[0].arcs.flat()).map(Math.round)
    if (path || dot) out.push({ code, x, y, dot, path })
  }
  for (const [code, at] of Object.entries(SPOTS)) {
    if (out.some(l => l.code === code)) continue
    const [x, y] = place([at[0] < -169 ? at[0] + 360 : at[0], at[1]]).map(Math.round)
    out.push({ code, x, y, dot: true, path: '' })
  }
  return { width, height, lands: out.sort((a, b) => a.code < b.code ? -1 : 1) }
}

/** A ring in the fewest letters: whole steps from point to point. */
function write(ring, from) {
  const pair = (x, y) => `${x}${y < 0 ? '' : ' '}${y}`
  let [x, y] = ring[0], out = from ? `m${pair(x - from[0], y - from[1])}` : `M${pair(x, y)}`
  let step = ''
  for (const [a, b] of ring.slice(1)) {
    const dx = a - x, dy = b - y
    const next = dy === 0 ? `h${dx}` : dx === 0 ? `v${dy}` : `l${pair(dx, dy)}`
    out += next[0] === 'l' && step === 'l' ? (dx < 0 ? next.slice(1) : ` ${next.slice(1)}`) : next
    step = next[0]
    ;[x, y] = [a, b]
  }
  return `${out}z`
}

function save(name, what, map) {
  const lines = map.lands.map(l => `${l.code}|${l.x}|${l.y}|${l.dot ? 'o' : ''}|${l.path}`)
  const text = lines.reduce((n, l) => n + l.length, 0)
  writeFileSync(join(root, `pkg/charts/world_${name}.blood`), `/// Generated by scripts/build-world.mjs. Do not edit. From Natural Earth, which is in the public domain.
namespace charts

priv const ${name.toUpperCase()}_W: u64 = ${map.width}
priv const ${name.toUpperCase()}_H: u64 = ${map.height}

/// ${what} \`CODE|X|Y|DOT|PATH\`: the centre, \`o\` where a dot is needed to see it, and the outline. The code \`-\` is land without one.
priv const ${name.toUpperCase()}: [str; ${lines.length}] = [
${lines.map(l => `    "${l}",`).join('\n')}
]
`)
  console.log(`${name}: ${map.width} x ${map.height}, ${lines.length} places, ${map.lands.filter(l => l.dot).length} dots, ${text} bytes`)
}

const large = draw({ width: 2000, least: 0.9, island: 12, small: 60 })
const small = draw({ width: 1000, least: 1.2, island: 14, small: 24 })
const names = readFileSync(join(root, 'app/ui/countries.blood'), 'utf8')
const missing = [...names.matchAll(/["|]([A-Z]{2})(?=[^"|])/g)].map(m => m[1]).filter(c => c !== 'AQ' && !large.lands.some(l => l.code === c))
if (missing.length) throw new Error(`no place on the map for ${missing}`)
save('large', 'For a map as wide as a page.', large)
save('small', 'For a map beside others.', small)
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify({ large, small }))
