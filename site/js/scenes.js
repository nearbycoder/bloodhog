// The forms that move by themselves: the hero, the lines, the night and the last drops.
import { series, names, growth } from './sample.js'
import { INK, REC, clamp, ease, hash, mix, put, wave } from './forms.js'

const cubic = (t, a, b, c, d) => { const q = 1 - t; return q * q * q * a + 3 * q * q * t * b + 3 * q * t * t * c + t * t * t * d }
const LINES = ['s2', 's3', 's4', 's7', 's6', 's5']

/** Visits fall from the small sites, are smelled out, and leave the hog as one stream. */
export class Hero {
  constructor(root, count, hog, below, heard) {
    Object.assign(this, { root, count, hog, below, heard, rec: new Float32Array(count * REC), anchor: root })
    this.minis = [...root.querySelectorAll('.mini')]
    this.visits = Math.round(count * .13)
    this.air = Array.from({ length: this.visits }, (_, i) => ({ wait: hash(i, 9) * 3.6, extra: i >= this.visits - 26 }))
    this.queue = []
    this.fresh = true
  }

  measure() {
    const o = this.root.getBoundingClientRect()
    this.o = [o.left, o.top + scrollY]
    this.tips = this.minis.filter(m => m.offsetParent).map(m => { const b = m.firstChild.getBoundingClientRect(); return { m, w: b.width, x: b.left + b.width / 2 - o.left, y: b.bottom - o.top } })
    const b = this.below.getBoundingClientRect()
    this.far = b.top + scrollY - this.o[1]
    // On a phone the stream runs beside the words, not behind them.
    this.lane = o.width < 861 ? o.width - 17 : 0
    // Beside the hog the visits go over the headline and down behind the last word, never across the text.
    const said = [...this.root.querySelectorAll('.say h1, .say p')].map(e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect() }), low = Math.max(...this.tips.map(p => p.y))
    this.turn = this.lane ? null : [Math.max(...said.map(r => r.right)) - o.left + 30, (low + said[0].top - o.top + 16) / 2]
  }

  send(name) {
    const k = this.tips.findIndex(t => t.m.dataset.mini === name)
    for (let i = 0; i < 5; i++) this.queue.push([k, i * .09])
  }

  step(dt, t, near) {
    const { hog, rec } = this, big = clamp(hog.k / 8, .5, 1)
    if (!near) return
    for (let i = 0; i < this.visits; i++) {
      const a = this.air[i]
      if (this.fresh && !a.extra) a.wait = hash(i, 9) < .75 ? 0 : 2
      if (a.wait > 0) {
        a.wait -= dt
        put(rec, i, -99, -99, 0)
        continue
      }
      if (!a.on) {
        let k = Math.floor(Math.random() * this.tips.length), late = 0
        if (a.extra) {
          if (!this.queue.length) { put(rec, i, -99, -99, 0); continue }
          ;[k, late] = this.queue.shift()
        }
        const tip = this.tips[k]
        if (!tip) continue
        Object.assign(a, { on: true, u: -late, tip, x: tip.x + (Math.random() - .5) * tip.w * .55, y: tip.y, side: Math.random() < .5 ? 0 : 1, r: (6.5 + Math.random() * 6.5) * big, time: a.extra ? 1.7 : 2.6 + Math.random() * 1.5, bow: Math.random() })
        // The first ones are already on their way when the page opens.
        if (this.fresh && !a.extra) a.u = Math.random() * .95
        a.over = this.turn && a.x < this.turn[0] - 20
        if (a.over) a.time += (this.turn[0] - a.x) / 900
      }
      a.u += dt / a.time
      if (a.u < 0) { put(rec, i, -99, -99, 0); continue }
      const hang = .3, [hx, hy] = hog.hole(a.side), ex = hx - this.o[0], ey = hy - this.o[1]
      if (a.u < hang) {
        // It swells at the edge of the page it belongs to.
        const s = ease(a.u / hang)
        put(rec, i, a.x, a.y - a.r + s * a.r * 1.7, a.r * (.35 + .65 * s), INK.blood, a.r * .6, s * a.r * 1.5)
        continue
      }
      const v = clamp((a.u - hang) / (1 - hang)), e = v ** 1.75
      if (v >= 1) {
        a.on = false
        a.wait = a.extra ? 0 : .1 + Math.random() * 2.4
        hog.sniff(.55 + a.r / 14)
        this.heard(a.tip.m)
        put(rec, i, -99, -99, 0)
        continue
      }
      if (a.over) {
        const [tx, ty] = this.turn, y0 = a.y + a.r * .7, gy = ty + (a.bow - .5) * 14, jy = gy + 46, one = tx - a.x + 40, part = one / (one + Math.hypot(ex - tx, ey - jy) * 1.15), sx = (a.bow - .3) * 22
        const first = v ** 1.35 < part, s = first ? v ** 1.35 / part : (v ** 1.35 - part) / (1 - part)
        const x = first ? cubic(s, a.x, a.x + 4, tx + sx, tx + sx) : cubic(s, tx + sx, tx + sx, ex - 90 * big, ex)
        const y = first ? cubic(s, y0, gy, gy - 4, jy) : cubic(s, jy, mix(jy, ey, .75), ey + (40 + a.bow * 70) * big, ey)
        put(rec, i, x, y, a.r * (first ? .86 : .86 - .56 * clamp((s - .55) / .4)), INK.blood, a.r * .4)
        continue
      }
      // Down first, then along the smell: up to the nose from below.
      const y0 = a.y + a.r * .7, fall = mix(60, 150, a.bow) + Math.abs(ex - a.x) * .12
      const c1x = a.x, c1y = y0 + fall, c2x = ex + (a.x - ex) * .42, c2y = ey + (30 + a.bow * 110) * big, q = 1 - e
      const x = q * q * q * a.x + 3 * q * q * e * c1x + 3 * q * e * e * c2x + e * e * e * ex
      const y = q * q * q * y0 + 3 * q * q * e * c1y + 3 * q * e * e * c2y + e * e * e * ey
      put(rec, i, x, y, a.r * (1 - clamp((e - .62) / .34) * .72), INK.blood, a.r * .4)
    }
    this.fresh = false
    // What was smelled leaves as one stream and runs down to the chart.
    const [cx, cy] = hog.chin, x0 = cx - this.o[0], y0 = cy - this.o[1], long = this.far - y0, n = this.count - this.visits
    for (let j = 0; j < n; j++) {
      const i = this.visits + j, u = (j / n + t * 170 / long) % 1, w = 1 - u, spray = j % 23 === 0
      const sway = Math.sin(u * 5.5 - t * 1.3) * 22 * u * w * 4, neck = 15 * w ** 14
      const r = spray ? 2 + hash(i, 2) * 3.5 : 3.6 + wave(j / 17, 3) ** 2 * 8 + neck
      const at = this.lane ? mix(x0, this.lane, ease(clamp(u * long / 210))) : x0
      put(rec, i, at + sway * (this.lane ? .22 : 1) + (spray ? (hash(i, 4) - .5) * (this.lane ? 14 : 70) * u : (wave(j / 26, 5) - .5) * 9) * big, y0 + u * long, r * big, INK.blood, spray ? r * .5 : 1.6)
    }
  }
}

/** One line for each site, made of the drops that ran out of the hog. */
export class Lines {
  constructor(root, count) {
    Object.assign(this, { root, count, rec: new Float32Array(count * REC), anchor: root.querySelector('.area') })
    this.groups = [...root.querySelectorAll('.line')].map(g => [...g.children])
    this.ends = root.querySelector('.plot .ends')
    this.on = names.map(() => 1)
    this.glow = names.map(() => 1)
    this.day = null
    this.scale = 'same'
    this.now = series.map(s => s.slice())
    this.goal = this.now.map(s => s.slice())
    this.tops = this.top = 240
    this.lows = this.low = 0
    this.names = names.map((n, k) => { const li = document.createElement('li'); li.textContent = n; li.className = LINES[k]; this.ends.append(li); return li })
    this.moving = true
  }

  measure() { const b = this.anchor.getBoundingClientRect(); this.w = b.width; this.h = b.height; this.moving = true }

  /** `growth` lets all lines start at the same place, so that a small site shows beside a large one. */
  show(scale) {
    this.scale = scale
    this.moving = true
    if (scale === 'same') { this.goal = series.map(s => s.slice()); this.tops = 240; this.lows = 0; return }
    this.goal = growth.map(g => [...g, g[26]])
    this.tops = 30
    this.lows = -30
  }

  y(k, u) { const f = clamp(u, 0, 1) * 27, i = Math.min(26, Math.floor(f)); return this.h * (1 - this.part(mix(this.now[k][i], this.now[k][i + 1], f - i))) }
  part(v) { return (v - this.low) / (this.top - this.low) }

  step(dt, t, near) {
    if (!near) return
    const go = 1 - Math.exp(-dt * 6)
    let left = Math.abs(this.top - this.tops)
    this.top = mix(this.top, this.tops, go)
    this.low = mix(this.low, this.lows, go)
    for (let k = 0; k < 6; k++) {
      this.glow[k] = mix(this.glow[k], this.on[k], go)
      left += Math.abs(this.glow[k] - this.on[k])
      for (let i = 0; i < 28; i++) { left += Math.abs(this.now[k][i] - this.goal[k][i]); this.now[k][i] = mix(this.now[k][i], this.goal[k][i], go) }
    }
    if (this.moving) {
      this.paths()
      if (left < .05) this.moving = false
    }
    const { rec, w } = this, per = Math.floor(this.count / 6)
    this.every = per / 27
    for (let i = 0; i < this.count; i++) {
      const k = i % 6, j = Math.floor(i / 6), g = this.glow[k], day = Math.round(j / this.every), daily = day < 27 && j === Math.round(day * this.every)
      // The last piece is today, which is not over: drops with gaps.
      const u = daily ? day / 27 : Math.min(1, (j + .5) / per), open = u > 26.02 / 27
      let r = daily ? 3.1 : open ? (j % 2 || this.lows ? 0 : 1.9) : 2.6
      if (daily && this.day === day || this.day === 27 && !this.lows && open && j === per - 1) r = 7.5
      const c = INK[LINES[k]], f = INK.off
      put(rec, i, u * w, this.y(k, u), r * mix(.42, 1, g), [mix(f[0], c[0], g), mix(f[1], c[1], g), mix(f[2], c[2], g)], daily || open ? 1.6 : 3.4, 0, 0)
    }
  }

  paths() {
    const at = (k, i) => `${(i * 1000 / 27).toFixed(1)} ${(400 * (1 - this.part(this.now[k][i]))).toFixed(1)}`
    this.groups.forEach(([line, open], k) => {
      line.setAttribute('d', 'M' + Array.from({ length: 27 }, (_, i) => at(k, i)).join('L'))
      open.setAttribute('d', this.lows ? '' : `M${at(k, 26)}L${at(k, 27)}`)
      line.parentNode.classList.toggle('off', !this.on[k])
    })
    // The names stand at the last full day and make room for each other.
    const ys = names.map((_, k) => ({ k, y: this.y(k, 1) })).sort((a, b) => a.y - b.y)
    for (let i = 1; i < ys.length; i++) ys[i].y = Math.max(ys[i].y, ys[i - 1].y + 19)
    const over = ys.at(-1).y - this.h
    if (over > 0) for (let i = ys.length; i--;) ys[i].y = Math.min(ys[i].y - (i === ys.length - 1 ? over : 0), (ys[i + 1]?.y ?? 1e9) - 19)
    for (const { k, y } of ys) { this.names[k].style.top = `${y.toFixed(1)}px`; this.names[k].style.opacity = mix(.25, 1, this.glow[k]) }
  }
}

/** All drops become one, which then fills the page. */
export class Night {
  constructor(root, count) {
    Object.assign(this, { root, count, rec: new Float32Array(count * REC), anchor: root.querySelector('.inside') })
    this.join = this.fill = 0
  }

  measure() {
    const b = this.anchor.getBoundingClientRect(), box = this.root.querySelector('.stage').getBoundingClientRect()
    this.x = b.width / 2
    this.y = b.height / 2
    this.r = Math.max(Math.hypot(b.width * .47, b.height * .5) + 14, Math.min(box.width, box.height) * .3)
    this.max = Math.hypot(innerWidth, innerHeight) * .75
    // The point of the drop stays under the bar on top.
    const mid = (box.height + (this.anchor.offsetTop * 2 + b.height - box.height)) / 2
    this.tail = clamp((mid - 92) / this.r, 1.15, 1.95)
  }

  step(dt, t) {
    const grow = ease(this.join), fill = this.fill ** 2.2
    this.now = mix(this.r * grow, this.max, fill)
    for (let i = 0; i < this.count; i++) {
      const a = hash(i) * 6.283 + t * (.1 + hash(i, 1) * .2), d = this.now * (.55 + .5 * hash(i, 2) ** .5)
      if (!i) { put(this.rec, 0, this.x, this.y + Math.sin(t * 1.3) * 3, this.now, INK.blood, mix(16, 60, grow), this.now * mix(this.tail, 1.2, fill), 0); continue }
      put(this.rec, i, this.x + Math.cos(a) * d, this.y + Math.sin(a) * d, grow > .999 ? 0 : (2 + hash(i, 3) * 7) * (1 - fill), INK.blood, 6, 0, 0)
    }
  }
}

/** The red page drips, and what falls is the last coffee. */
export class Drip {
  constructor(red, cup, count, heard) {
    Object.assign(this, { red, cup, count, heard, rec: new Float32Array(count * REC), anchor: red })
    this.last = 0
  }

  measure() {
    const o = this.red.getBoundingClientRect(), c = this.cup.getBoundingClientRect()
    this.w = o.width
    this.y0 = o.height
    this.x = c.left + c.width * .42 - o.left
    this.y1 = c.top + c.height * .27 - o.top
    this.k = clamp(c.width / 200, .5, 1)
    this.lane = o.width < 861 ? o.width - 19 : this.x
  }

  step(dt, t, near) {
    if (!near) return
    const { rec, k } = this, edge = 34, long = this.y1 - this.y0
    for (let i = 0; i < this.count; i++) {
      if (i < edge) {
        // Drops that hang from the edge, and one large one where the stream begins.
        const main = i < 3, x = main ? this.lane + (i - 1) * 24 * k : hash(i, 5) * this.w, r = (main ? 19 : 7 + hash(i, 6) * 13) * k
        const low = (main ? 14 : 4 + 26 * hash(i, 7) * (.7 + .3 * Math.sin(t * (.4 + hash(i, 8)) + i))) * k
        put(rec, i, x, this.y0 + low, r, INK.blood, r * .8, low + r * 1.6, 1)
        continue
      }
      const speed = .8 + hash(i) * .5, u = (hash(i, 1) + t * 330 * speed / long) % 1, fall = u ** 1.25
      // Red above, coffee below.
      const c = clamp((fall - .5) / .3), b = INK.blood, m = INK.coffee, thin = (1 - u) ** 5 * 13 + 3.4
      const show = i < edge + 150 + 120 * k ? 1 : 0
      const at = mix(this.lane, this.x, ease(clamp(1 - (1 - fall) * long / 190)))
      put(rec, i, at + ((hash(i, 2) - .5) * 2 * thin + Math.sin(u * 9 - t * 2) * 3) * k, this.y0 + 12 + fall * (long - 12), (2 + hash(i, 3) * 4.4) * k * show, [mix(b[0], m[0], c), mix(b[1], m[1], c), mix(b[2], m[2], c)], 4 * k)
    }
  }
}
