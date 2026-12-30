// Writes index.html, 404.html, sitemap.xml and robots.txt from page.html and the sample data.
//   node make/build.mjs
// Only needed after a change here. The folder above is served as it is.
import fs from 'node:fs'
const here = new URL('.', import.meta.url), read = f => fs.readFileSync(new URL(f, here), 'utf8')
const data = JSON.parse(read('data.json')), land = JSON.parse(read('land.json'))
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const n1 = x => +x.toFixed(1), num = n => n.toLocaleString('en-US')
/** A path of round points: `M x y h0` with a round line cap is the shortest way to write a circle. */
const dots = (pts, attrs) => `<path class="dots" ${attrs} d="${pts.map(p => `M${n1(p[0])} ${n1(p[1])}h0`).join('')}"/>`

// ---- One line for each site ----
export const SITES = [
  ['fieldnotes', 'Fieldnotes', 's2'], ['ferry-times', 'Ferry Times', 's3'], ['lantern', 'Paper Lantern', 's4'],
  ['harbor-shop', 'Harbor Shop', 's7'], ['kite', 'Kite', 's6'], ['quiz-evening', 'Quiz Evening', 's5'],
]
const series = SITES.map(([slug]) => data.views[slug].map(r => r[1]))
// Averages of 7 days against the week that ends on the first day. Today is left out. The Compare page takes the first
// 7 days of the range instead, so its lines begin a week later.
const growth = SITES.map(([slug], k) => {
  const all = [...data.before[slug], ...series[k]], week = i => all.slice(i, i + 7).reduce((a, b) => a + b)
  return Array.from({ length: 27 }, (_, i) => +((week(i) / week(0) - 1) * 100).toFixed(1))
})
const days = data.views.fieldnotes.map(r => r[0].replace('*', ''))
const TOP = 240, px = (i, v) => `${n1(i * 1000 / 27)} ${n1(400 - v * 400 / TOP)}`
const lines = SITES.map(([slug, , c], k) => {
  const s = series[k]
  return `<g class="line ${c}" data-line="${k}"><path d="M${s.slice(0, 27).map((v, i) => px(i, v)).join('L')}"/><path class="open" d="M${px(26, s[26])}L${px(27, s[27])}"/></g>`
}).join('')
const chips = SITES.map(([slug, name, c], k) => `<li><button type="button" class="chip ${c}" aria-pressed="true" data-pick="${k}"><i></i><span>${name}</span><b data-value>${num(series[k].reduce((a, b) => a + b))}</b></button></li>`).join('\n')

// ---- The map ----
const NAMES = { US: 'United States', DE: 'Germany', GB: 'United Kingdom', IN: 'India', NL: 'Netherlands', JP: 'Japan', CA: 'Canada', BR: 'Brazil', FR: 'France', AU: 'Australia', PL: 'Poland', KE: 'Kenya', ES: 'Spain', ZA: 'South Africa' }
const most = 472, radius = v => 2 + 4.6 * Math.sqrt(v / most)
const lit = Object.entries(land.hit).sort((a, b) => b[1].v - a[1].v)
const map = `<svg viewBox="0 0 ${land.w} ${land.h}" role="img" aria-label="World map of dots. The United States, Germany and the United Kingdom have the most visitors."><path class="land" d="${land.land.map(p => `M${n1(p[0])} ${n1(p[1])}h0`).join('')}"/>` +
  lit.map(([cc, h]) => `<path class="land under" d="${h.p.map(p => `M${n1(p[0])} ${n1(p[1])}h0`).join('')}"/>`).join('') +
  lit.map(([cc, h]) => { const r = n1(radius(h.v)); return dots(h.p, `data-cc="${cc}" data-r="${r}" stroke-width="${r * 2}"`) }).join('') + '</svg>'
const lands = lit.slice(0, 8).map(([cc, h]) => `<li data-land="${cc}"><span>${NAMES[cc]}</span><b>${num(h.v)}</b></li>`).join('') +
  `<li class="rest"><span>6 others</span><b>${lit.slice(8).reduce((a, x) => a + x[1].v, 0)}</b></li><li class="rest"><span>Not known</span><b>31</b></li>`

// ---- Five questions about the same visits ----
const src = data.sources.rows.map(r => [r[0] === '(none)' ? 'Direct' : r[0], r[1]])
const sources = `<ol class="bars">${src.map(([name, v]) => `<li><span>${name}</span><svg class="bar" aria-hidden="true"><rect data-bar width="${n1(v / src[0][1] * 100)}%" height="100%" rx="9"/></svg><b>${v}</b></li>`).join('')}</ol>`

const f = data.funnel.rows.map(r => r[2]), COLS = 39, G = 14
const cell = i => [G / 2 + (i % COLS) * G, G / 2 + Math.floor(i / COLS) * G]
const crowd = (n, all) => {
  const rows = Math.ceil(all / COLS), at = [...Array(all).keys()].map(cell)
  return `<svg viewBox="0 0 ${COLS * G} ${rows * G}" aria-hidden="true">${all > n ? `<path class="gone" d="${at.slice(n).map(p => `M${p[0]} ${p[1]}h0`).join('')}"/>` : ''}${dots(at.slice(0, n), 'data-r="4.9" stroke-width="9.8"')}</svg>`
}
const steps = [['Saw a page', '', f[0], f[0]], ['Put something in the cart', `${Math.round(f[1] / f[0] * 100)}%`, f[1], f[0]], ['Paid', `${(f[2] / f[0] * 100).toFixed(1)}%`, f[2], f[1]]]
const funnel = `<ol class="crowds">${steps.map(([t, p, n, all]) => `<li><p><b>${n}</b> ${t}${p ? `<em>${p} of all</em>` : ''}</p>${crowd(n, all)}</li>`).join('')}</ol>`

const co = data.retention.rows.slice(1, 7).map(r => [r[0].replace('*', '').slice(5).replace('-', '/'), r[1], r.slice(2, 8)])
const CW = 92, CH = 74
const kept = `<table class="kept"><thead><tr><th scope="col">Week of</th><th scope="col">People</th>${[1, 2, 3, 4, 5, 6].map(i => `<th scope="col">+${i}</th>`).join('')}</tr></thead><tbody>${co.map(([w, size, ks]) =>
  `<tr><th scope="row">${w}</th><td>${size}</td>${ks.map(k => k === null ? '<td></td>' : `<td><svg viewBox="-30 -30 60 60" aria-hidden="true">${dots([[0, 0]], `data-r="${n1(37 * Math.sqrt(k))}" stroke-width="${n1(74 * Math.sqrt(k))}"`)}</svg><span>${Math.round(k * 100)}%</span></td>`).join('')}</tr>`).join('')}</tbody></table>`

const eur = data.revenue.rows.map(r => Math.round(parseFloat(r[3]))), sum = eur.reduce((a, b) => a + b), pays = []
const RW = 640, RH = 372, pitch = RW / 28, up = 8.3
eur.forEach((v, i) => { for (let k = 0; k < Math.round(v / 20); k++) pays.push([pitch / 2 + i * pitch, RH - 5 - k * up]) })
const money = `<svg viewBox="0 0 ${RW} ${RH}" role="img" aria-label="Revenue for each of 28 days, ${num(sum)} EUR in all">${dots(pays, 'data-r="4.3" stroke-width="8.6"')}</svg><div class="ends"><span>Dec 3</span><span>Dec 30</span></div>`

const blob = [[300, 190, 150]], ring = []
for (let i = 0; i < 22; i++) { const a = i * 2.39996, d = 196 + (i * 37 % 46); ring.push([300 + Math.cos(a) * d * 1.18, 190 + Math.sin(a) * d * .82, 3 + i * 7 % 6]) }
const errors = `<svg viewBox="0 0 600 380" aria-hidden="true">${dots([[300, 190]], 'data-r="150" stroke-width="300"')}${ring.filter(p => p[1] > 8 && p[1] < 372).map(p => dots([p], `data-r="${p[2]}" stroke-width="${p[2] * 2}"`)).join('')}</svg>
<div class="cause"><b>106</b><p>TypeError</p><code>Cannot read properties of undefined (reading 'id')</code><p>60 users, 6 sites</p></div>`

// ---- What an agent gets. The text is what the server answered, letter for letter ----
const answer = t => t.split('\n').map((l, i) => `<span class="row${i === 0 ? ' head' : l.startsWith('>') ? ' note' : l.startsWith('+') ? ' more' : ''}" data-row>${esc(l)}</span>`).join('\n')

const facts = { chips, lines, map, lands, sources, funnel, kept, money, errors, overview: answer(data.t_overview5), referrers: answer(data.t_ref), total: num(1649) }
// ---- Drops for the page without motion ----
export const drop = (x, y, r, a = 0, k = 1.9) => `<path transform="translate(${x} ${y})${a ? ` rotate(${a})` : ''} scale(${r})" d="M0 ${n1(-1.2 - k)}C.12 ${-k} .3 ${n1(-k * .75)} .62 -.8A1 1 0 1 1 -.62 -.8C-.3 ${n1(-k * .75)} -.12 ${-k} 0 ${n1(-1.2 - k)}Z"/>`
const DRIPS = [[[30, 20, 9], [46, 52, 7]], [[74, 14, 8], [60, 44, 10]], [[40, 22, 10], [66, 60, 7]], [[56, 16, 9], [82, 46, 7]], [[34, 18, 8], [62, 40, 9]], [[70, 20, 10], [48, 54, 7]]]
let card = 0
const drips = page => page.replace(/(<button type="button" class="mini"[\s\S]*?<\/svg>)/g, m => `${m}<svg class="drip still" viewBox="0 0 112 76" aria-hidden="true">${DRIPS[card++ % 6].map(d => drop(...d)).join('')}</svg>`)
facts.flight = `<svg class="flight still" viewBox="-6 -2 76 70" aria-hidden="true"><path d="M29.6 58C30.4 64 29.6 67 28.8 70C27.4 77 36.8 77 35.4 70C34.6 67 34 64 34.8 58Z"/>${[[-3, -2, 1.5, -40], [-9, 12, 1.6, -56], [-15, 26, 1.3, -72], [-6, 36, 1.2, -84], [3, 43, 1, -92], [62, 0, 1.5, 28], [70, 10, 1.3, 40], [16, -5, 1.4, -18], [46, -4, 1.2, 14]].map(d => drop(...d, 2.4)).join('')}</svg>`
let edge = 'M0 0H1440V14'
for (let x = 1440, i = 0; x > 0; i++) { const w = 26 + i * 37 % 30, h = 12 + i * 53 % 44, gap = 34 + i * 29 % 50; edge += `C${x - 4} ${h} ${x - 2} ${h + 12} ${x - w / 2} ${h + 12}C${x - w + 2} ${h + 12} ${x - w + 4} ${h} ${x - w} 14C${x - w - gap * .3} 5 ${x - w - gap * .7} 5 ${x - w - gap} 14`; x -= w + gap }
facts.edge = `<svg class="edge still" viewBox="0 0 1440 70" preserveAspectRatio="none" aria-hidden="true"><path d="${edge.replace(/\d+\.\d+/g, m => n1(+m))}V0Z"/></svg>`
facts.last = `<svg class="last still" viewBox="0 0 150 130" aria-hidden="true">${drop(63, 14, 7)}${drop(63, -40, 8)}${drop(63, -104, 9)}</svg>`

const mark = fs.readFileSync(new URL('../assets/icon.svg', here), 'utf8').replace(/<svg[^>]*>|<\/svg>/g, '').trim()
const fill = t => t.replace(/\{\{(\w+)\}\}/g, (_, k) => { if (k === 'mark') return mark; if (!(k in facts)) throw new Error('unknown ' + k); return facts[k] })
fs.writeFileSync(new URL('../index.html', here), fill(drips(read('page.html'))))
fs.writeFileSync(new URL('../404.html', here), fill(read('404.html')))
fs.writeFileSync(new URL('../js/sample.js', here), `// Views a day for each invented site, as a bloodhog server counted them. Written by make/build.mjs.\nexport const days = ${JSON.stringify(days)}\nexport const names = ${JSON.stringify(SITES.map(s => s[1]))}\nexport const series = ${JSON.stringify(series)}\nexport const growth = ${JSON.stringify(growth)}\nexport const lands = ${JSON.stringify(Object.fromEntries(lit.map(([c, h]) => [c, [NAMES[c], h.v]])))}\n`)
fs.writeFileSync(new URL('../robots.txt', here), 'User-agent: *\nAllow: /\n\nSitemap: https://bloodhog.com/sitemap.xml\n')
fs.writeFileSync(new URL('../sitemap.xml', here), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://bloodhog.com/</loc></url>\n</urlset>\n')
console.log('index.html', fs.statSync(new URL('../index.html', here)).size, 'bytes, dots', { map: lit.reduce((a, x) => a + x[1].p.length, 0), funnel: f.reduce((a, b) => a + b), money: pays.length })
