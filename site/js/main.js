// One stream of drops for the whole page. Where you are in the page decides which form the drops have,
// or between which two they are; the same place always gives the same picture.
import { Liquid, STRIDE } from './liquid.js'
import { Hog } from './hog.js'
import { Still, World, Letters, REC, clamp, dye, ease, hash, mix, wave } from './forms.js'
import { Hero, Lines, Night, Drip } from './scenes.js'
import { series, days, growth, lands } from './sample.js'

const $ = (s, e = document) => e.querySelector(s), $$ = (s, e = document) => [...e.querySelectorAll(s)]
const root = document.documentElement

for (const box of $$('[data-copy]')) {
  const button = $('.copy', box)
  if (!navigator.clipboard) continue
  button.hidden = false
  button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('code', box).textContent); button.textContent = 'Copied' } catch { button.textContent = 'Select it instead' }
    setTimeout(() => { button.textContent = 'Copy' }, 1600)
  })
}

const num = n => Math.round(n).toLocaleString('en-US')
const signed = n => `${Math.round(n) > 0 ? '+' : Math.round(n) < 0 ? '\u2212' : ''}${Math.abs(Math.round(n))}%`
const lines = readChart()
if (root.classList.contains('live')) {
  try { live() } catch (e) {
    console.warn('bloodhog: still page,', e)
    // No liquid on this machine: the page as it is without motion.
    root.classList.remove('live', 'pin')
    lines.still()
  }
}

/** The chart works without the liquid, too. */
function readChart() {
  const box = $('.chart'), form = new Lines(box, 1), chips = $$('.chip', box), values = chips.map(c => $('[data-value]', c)), what = $('.what'), hair = $('.hair'), reader = $('.reader')
  const api = { form: null, still }
  const sums = series.map(s => s.reduce((a, b) => a + b, 0)), say = i => { const [, m, d] = days[i].split('-'); return `${m === '12' ? 'Dec' : m} ${+d}` }
  const use = f => (api.form ?? form)
  function still() {
    const f = use()
    f.measure()
    f.top = f.tops
    f.low = f.lows
    f.now = f.goal.map(s => s.slice())
    f.glow = f.on.slice()
    f.paths()
  }
  function read(day) {
    const f = use()
    f.day = day
    hair.hidden = day === null
    if (day !== null) hair.style.left = `${day / 27 * 100}%`
    values.forEach((v, k) => { v.textContent = day === null ? f.scale === 'same' ? num(sums[k]) : signed(growth[k][26]) : f.scale === 'same' ? num(series[k][day]) : signed(growth[k][Math.min(day, 26)]) })
    what.textContent = f.scale === 'same' ? day === null ? 'Views in 28 days.' : `Views on ${say(day)}${day === 27 ? ', so far' : ''}.` : `Growth of the 7-day average${day === null ? '' : `, to ${say(Math.min(day, 26))}`}. 0% is the week to Dec 3.`
    reader.setAttribute('aria-valuetext', day === null ? '' : `${say(day)}: ${chips.map((c, k) => `${c.children[1].textContent} ${values[k].textContent}`).join(', ')}`)
  }
  chips.forEach((c, k) => {
    c.addEventListener('click', () => { const f = use(); f.on[k] = 1 - f.on[k]; c.setAttribute('aria-pressed', !!f.on[k]); f.moving = true; if (!root.classList.contains('live')) still() })
    c.addEventListener('pointerenter', () => { const f = use(); if (f.on[k]) { f.names[k].classList.add('hot') } })
  })
  $$('[data-scale]').forEach(b => b.addEventListener('click', () => {
    $$('[data-scale]').forEach(x => x.setAttribute('aria-pressed', x === b))
    use().show(b.dataset.scale)
    $('.chart .rest').textContent = b.dataset.scale === 'same' ? 'Today is not over, so its line is dashed.' : 'Today is not over, so it is left out.'
    $$('.ys li').forEach((li, i) => { li.textContent = b.dataset.scale === 'same' ? 240 - i * 60 : signed(30 - i * 15) })
    read(null)
    if (!root.classList.contains('live')) still()
  }))
  const area = $('.area', box)
  area.addEventListener('pointermove', e => { const r = area.getBoundingClientRect(), d = Math.round(clamp((e.clientX - r.left) / r.width) * 27); if (use().day !== d) { reader.value = d; read(d) } })
  area.addEventListener('pointerleave', () => read(null))
  reader.addEventListener('input', () => read(+reader.value))
  reader.addEventListener('blur', () => read(null))
  if (!root.classList.contains('live')) { still(); addEventListener('resize', still) }
  // The liquid brings a form with more drops.
  api.adopt = count => { form.names.forEach(n => n.remove()); api.form = new Lines(box, count); return api.form }
  return api
}

function live() {
  const pinned = root.classList.contains('pin'), small = Math.min(innerWidth, 1200) < 861
  const N = small ? 640 : 1000
  const canvas = $('#stream'), liquid = new Liquid(canvas, N)
  const hogs = $$('.hog').map(s => new Hog(s)), scent = $('.scent'), top = $('.top')
  const speed = new Float32Array(N * 2), was = new Float32Array(N * 2)
  let buttons = [], vw = 0, vh = 0, line = [], scrolled = scrollY, last = 0, first = true, mx = innerWidth * .4, my = innerHeight * .5, held = 0, stirred = 0

  // ---- The forms, from top to bottom ----
  const hero = new Hero($('.hero'), N, hogs[0], $('.area'), smelled)
  const chart = lines.adopt(N)
  const world = new World($('[data-fig=map]'), N, { reach: .75 })
  const reports = $$('.report'), asks = reports.map(r => new Still(r, N, { reach: { sources: .3, funnel: .3, kept: .25, money: .55, errors: .22 }[r.dataset.fig], push: { sources: .5, kept: .4, errors: .5 }[r.dataset.fig] ?? 1 }))
  const talk = new Letters($('.talk'), N), night = new Night($('.night'), N), drip = new Drip($('.install'), $('.cup'), N)
  const forms = [hero, chart, world, ...asks, talk, night, drip]
  talk.rows = $$('.talk .row')
  talk.late = $$('.talk .bot')
  talk.late.forEach(e => e.classList.add('wait'))

  if (pinned) questions()

  // ---- Where each one begins and is complete ----
  const topOf = e => e.getBoundingClientRect().top + scrollY
  const stays = e => getComputedStyle(e.closest('section').querySelector('.stage')).position === 'sticky'
  function measure() {
    vw = root.clientWidth
    vh = innerHeight
    // A scene that is taller than the window scrolls like any other part of the page.
    if (pinned) for (const s of $$('.compare, .world, .agents, .night')) {
      s.classList.toggle('loose', false)
      s.classList.toggle('loose', $('.stage', s).scrollHeight > vh + 4)
    }
    liquid.size(vw, vh, small ? 1.8e6 : 3.6e6)
    hogs.forEach(h => h.box())
    forms.forEach(f => f.measure())
    const sec = f => f.anchor.closest('section'), at = (f, a, b) => ({ f, a, b })
    const flow = f => { const y = topOf(f.anchor), h = Math.min(f.anchor.offsetHeight, vh * .7); return at(f, y - vh * .92, y - vh * .92 + h * .5 + vh * .3) }
    const pin = (f, a, b) => stays(f.anchor) ? at(f, topOf(sec(f)) + a * vh, topOf(sec(f)) + b * vh) : flow(f)
    const S = topOf($('.ask')), step = 1
    line = [at(hero, -2, -1), pin(chart, -.55, .3), pin(world, -.6, .2)]
    asks.forEach((f, i) => line.push(pinned ? i ? at(f, S + (i * step - .1) * vh, S + (i * step + .4) * vh) : at(f, S - .55 * vh, S + .22 * vh) : flow(f)))
    line.push(pin(talk, -.45, .75))
    const n = topOf($('.night')), still = !stays(night.anchor)
    line.push(still ? flow(night) : at(night, n - .72 * vh, n + .5 * vh))
    night.from = still ? n + vh * .4 : n + 1.2 * vh
    night.to = still ? n + vh : n + 2 * vh
    // The red page is under the liquid when the great drop fills everything.
    line.push(at(drip, night.to, night.to + 1))
    for (let i = 1; i < line.length; i++) { line[i].a = Math.max(line[i].a, line[i - 1].b); line[i].b = Math.max(line[i].b, line[i].a + 60) }
  }

  // ---- The questions beside their pictures ----

  function questions() {
    const list = $('.asks')
    list.hidden = false
    buttons = reports.map((r, i) => {
      const li = document.createElement('li'), b = document.createElement('button'), p = $(':scope > p', r), s = document.createElement('span')
      b.type = 'button'
      b.textContent = $('h3', r).textContent
      s.append(...p.childNodes)
      p.append(s)
      li.append(b, p)
      list.append(li)
      b.addEventListener('click', () => scrollTo({ top: line[3 + i].b + vh * .1 }))
      return li
    })
  }

  // ---- What a drop was ----
  const pages = { 'fieldnotes.example': ['/pricing', '/docs/import', '/'], 'ferrytimes.example': ['/routes', '/', '/updates'], 'lantern.example': ['/on-slow-software', '/lamps', '/'], 'harbor.example': ['/lamps/brass-harbor', '/cart', '/'], 'kite.example': ['/', '/routes'], 'quizevening.example': ['/', '/about'] }
  const froms = ['google.com', 'news.ycombinator.com', 'reddit.com', 'github.com', 'chatgpt.com', 'duckduckgo.com', 'no referrer']
  const pick = a => a[Math.floor(Math.random() * a.length)]
  let told = 0
  function smelled(mini) {
    if (performance.now() - told < 420) return
    told = performance.now()
    const p = document.createElement('span'), b = document.createElement('b'), i = document.createElement('i')
    b.textContent = mini.dataset.mini + pick(pages[mini.dataset.mini])
    i.textContent = `from ${pick(froms)}`
    p.append(b, i)
    scent.prepend(p)
    while (scent.children.length > 3) scent.lastChild.remove()
  }

  // ---- Links lead to the place where the drops have settled ----
  const goal = id => { const f = { compare: chart, map: world, ask: asks[0], agents: talk, private: night }[id], l = f && line.find(x => x.f === f); return l && stays(f.anchor) ? l.b + vh * .08 : null }
  addEventListener('click', e => {
    const id = e.target.closest('a[href^="#"]')?.getAttribute('href').slice(1), y = id && goal(id)
    if (!y) return
    e.preventDefault()
    history.pushState(null, '', `#${id}`)
    scrollTo({ top: y })
  })

  // ---- Hands ----
  addEventListener('pointermove', e => { mx = e.clientX; my = e.clientY; held = 1; stirred = performance.now() }, { passive: true })
  document.addEventListener('pointerleave', () => { held = 0; stirred = performance.now() })
  addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') held = 0; stirred = performance.now() })
  for (const m of $$('.mini')) { m.addEventListener('click', () => hero.send(m.dataset.mini)); m.addEventListener('pointerenter', () => hero.send(m.dataset.mini)) }
  const spot = $('.spot'), all = spot.innerHTML, rows = $$('[data-land]')
  function country(cc) {
    if (world.lit === cc) return
    world.lit = cc
    rows.forEach(r => r.classList.toggle('on', r.dataset.land === cc))
    if (!cc) { spot.innerHTML = all; return }
    $('b', spot).textContent = num(lands[cc][1])
    $('span', spot).textContent = `from ${lands[cc][0]}`
  }
  rows.forEach(r => { r.addEventListener('pointerenter', () => country(r.dataset.land)); r.addEventListener('pointerleave', () => country(null)) })
  $('.world .stage').addEventListener('pointermove', e => {
    if (e.target.closest('.lands')) return
    const b = world.anchor.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top
    let best = 26, cc = null
    for (const p of world.pts) { const d = Math.hypot(p[0] - x, p[1] - y); if (d < best) { best = d; cc = p[3] } }
    country(cc)
  })
  $('.world .stage').addEventListener('pointerleave', () => country(null))

  // ---- Light and dark ----
  addEventListener('mode', () => {
    dye()
    forms.forEach(f => f.dye?.())
    // A picture that stands still is drawn once more.
    stirred = performance.now()
  })

  // ---- One picture ----
  const tones = $$('[data-tone]').filter(e => e !== top), shed = $$('.shed li'), inside = $('.inside')
  let active = -2, bg = '', inked = -1, seenY = -1
  const plot = $('.area svg'), atlas = $('.atlas')
  function frame(ms) {
    requestAnimationFrame(frame)
    const dt = clamp((ms - last) / 1000, .001, .05), t = ms / 1000
    last = ms
    const y = scrollY
    scrolled = first ? y : mix(scrolled, y, 1 - Math.exp(-dt * 11))
    if (Math.abs(scrolled - y) < .3) scrolled = y
    let k = 0
    while (k + 1 < line.length && scrolled >= line[k + 1].a) k++
    const { f: B, a, b } = line[k], A = k ? line[k - 1].f : B, go = clamp((scrolled - a) / (b - a)), both = go < 1 && k > 0

    // Words follow the drops.
    const report = pinned ? asks.indexOf(go > .3 || !both ? B : A) : -1
    if (report !== active) { active = report; reports.forEach((r, i) => r.classList.toggle('on', i === report)); buttons.forEach((r, i) => { r.classList.toggle('on', i === report); r.firstChild.setAttribute('aria-current', i === report) }) }
    const said = B === talk ? go : forms.indexOf(B) > forms.indexOf(talk) ? 1 : 0
    talk.rows.forEach((r, i) => r.classList.toggle('seen', said > .42 + .5 * i / talk.rows.length))
    talk.late.forEach(r => r.classList.toggle('seen', said > .97))
    night.join = B === night ? go : B === drip ? 1 : 0
    night.fill = clamp((scrolled - night.from) / (night.to - night.from))
    inside.classList.toggle('seen', night.join > .8 && night.fill < .12)
    shed.forEach((s, i) => { const j = clamp(night.join * 1.25 - .15), side = i % 2 ? 1 : -1; s.style.translate = `${(side * mix(-vw * .12, 0, ease(j))).toFixed(1)}px 0`; s.style.opacity = j * (1 - clamp(night.fill * 5)) })
    const tone = tones.findLast(e => e.getBoundingClientRect().top <= 34)?.dataset.tone ?? 'paper'
    const shown = night.fill > .75 && tone === 'ink' ? 'blood' : tone
    if (shown !== bg) { bg = shown; top.dataset.tone = shown }

    const drawn = B === chart ? clamp(go * 5 - 4) : A === chart && both ? clamp(1 - go * 9) : 0
    if (drawn !== inked) { inked = drawn; plot.style.opacity = drawn; chart.ends.style.opacity = drawn }
    if (B === hero || A === hero && both) hogs[0].step(dt, t, mx, my + y)
    if (B === drip) { hogs[1].step(dt, t, mx, my + y); if (Math.random() < dt * .5) hogs[1].sniff(.4) }
    // Nothing moves: the last picture stays.
    if (y !== seenY || first) { seenY = y; stirred = ms }
    if (!both && B instanceof Still && scrolled === y && ms - stirred > 1500) return
    B.step(dt, t, true)
    if (both) A.step(dt, t, true)

    atlas.classList.toggle('bare', forms.indexOf(B) < 2 || B === world && go < .55 || A === world && both && go > .35)

    // Between two forms each drop has its own time and its own way.
    const ra = A.rec, rb = B.rec, oa = A.anchor.getBoundingClientRect(), ob = both ? B.anchor.getBoundingClientRect() : B === A ? oa : B.anchor.getBoundingClientRect()
    const out = liquid.data, follow = 1 - Math.exp(-dt * 16), hand = held && !(B === chart && !both) ? 1 : 0
    let n = 0
    for (let i = 0; i < N; i++) {
      const o = i * REC, late = i / N * .8 + hash(i, 11) * .12, raw = both ? clamp(go * 1.92 - late) : 1, pour = both && A === hero, u = pour ? ease(clamp(raw * 1.7 - .7)) : ease(raw), d = pour ? ease(clamp(raw * 1.6)) : both ? raw * raw * (2.2 - 1.2 * raw) : 1, v = 1 - u, arc = both ? Math.sin(u * Math.PI) : 0
      const from = pour && hero.lane ? mix(ra[o], hero.lane, clamp(raw * 7)) : ra[o]
      let x = from * v + rb[o] * u, yy = mix(ra[o + 1], rb[o + 1], d), r = ra[o + 2] * v + rb[o + 2] * u
      if (!both) { x = rb[o]; yy = rb[o + 1]; r = rb[o + 2] }
      if (arc) {
        x += arc * (wave(i / 9, 12) - .5) * 70 + arc * (hash(i, 12) - .5) * 16
        yy += arc * (wave(i / 9, 13) - .5) * 90
        r = Math.min(r, mix(r, 8, arc)) + arc * (B === talk ? 2.2 + hash(i, 14) * 4 : 1.2 + hash(i, 14) ** 2 * 3.4)
      }
      // What still falls from the small sites stays there; its place in the chart fills by itself.
      if (pour && i < hero.visits) { if (raw < .5) { x = ra[o]; yy = ra[o + 1]; r = ra[o + 2] * (1 - raw * 2) } else { x = rb[o]; yy = rb[o + 1]; r = rb[o + 2] * (raw * 2 - 1) } }
      const home = pour && i < hero.visits ? +(raw >= .5) : -1
      // The way the drop goes, without the way the page goes.
      const w = i * 2
      if (first) { was[w] = x; was[w + 1] = yy }
      let dx = x - was[w], dy = yy - was[w + 1]
      was[w] = x; was[w + 1] = yy
      if (Math.abs(dx) + Math.abs(dy) > 260) dx = dy = 0
      speed[w] = mix(speed[w], dx / dt, follow)
      speed[w + 1] = mix(speed[w + 1], dy / dt, follow)
      if (r < .25) continue
      let sx = x + (both ? mix(oa.left, ob.left, home < 0 ? u : home) : ob.left), sy = yy + (both ? mix(oa.top, ob.top, home < 0 ? d : home) : ob.top)
      const push = both ? 1 : rb[o + 8]
      if (hand && push) {
        const hx = sx - mx, hy = sy - my, far = Math.hypot(hx, hy)
        if (far < 90 && far > .1) { const p = (1 - far / 90) ** 2 * 34 * push; sx += hx / far * p; sy += hy / far * p }
      }
      const fast = Math.hypot(speed[w], speed[w + 1]), own = both ? 0 : rb[o + 3], tail = Math.max(own, Math.min(fast * .02, r * 3.4))
      const hue = !both ? 1 : A === chart ? clamp(raw * 5) : B === chart ? clamp(raw * 2.4 - 1.1) : u
      const reach = Math.max(1, (both ? mix(ra[o + 4], rb[o + 4], u) : rb[o + 4]) + arc * 2)
      if (sy - r - reach > vh || sy + r + reach < -tail - 40 && sy < 0 && sy + r < -tail || sx + r + tail < -20 || sx - r - tail > vw + 20) continue
      const p = n * STRIDE, free = own >= tail || fast < 1
      out[p] = sx; out[p + 1] = sy; out[p + 2] = r / (1 + (own ? 0 : tail / r * .07)); out[p + 3] = tail
      out[p + 4] = free ? 0 : -speed[w] / fast; out[p + 5] = free ? -1 : -speed[w + 1] / fast; out[p + 6] = reach
      for (let c = 0; c < 3; c++) out[p + 8 + c] = both ? mix(ra[o + 5 + c], rb[o + 5 + c], hue) : rb[o + 5 + c]
      n++
    }
    // Under the red page nothing has to be drawn but its lower edge.
    liquid.draw(n)
    first = false
  }

  measure()
  if (goal(location.hash.slice(1))) setTimeout(() => scrollTo({ top: goal(location.hash.slice(1)), behavior: 'instant' }), 60)
  let wait
  const again = () => { clearTimeout(wait); wait = setTimeout(() => { measure(); first = true }, 120) }
  addEventListener('resize', () => { if (root.clientWidth !== vw || Math.abs(innerHeight - vh) > 140) again() })
  document.fonts.ready.then(() => { measure(); first = true })
  canvas.addEventListener('webglcontextlost', () => { if (performance.now() > 2e4) location.reload(); else root.classList.remove('live', 'pin') })
  requestAnimationFrame(ms => { last = ms; frame(ms) })
}
