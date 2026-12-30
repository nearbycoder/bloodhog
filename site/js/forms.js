// The shapes that the drops take. A form fills one record for each drop, in pixels from its anchor.
export const REC = 9 // x, y, radius, tail, reach, r, g, b, push
/** The colours of the style sheet, as the liquid takes them. `dye` reads them again after a change of the mode. */
export const INK = Object.fromEntries(['blood', 'coffee', 's2', 's3', 's4', 's5', 's6', 's7', 'off'].map(k => [k, [0, 0, 0]]))
export function dye() {
  const css = getComputedStyle(document.documentElement)
  for (const [k, ink] of Object.entries(INK)) { const hex = css.getPropertyValue(`--${k}`).trim(); for (let i = 0; i < 3; i++) ink[i] = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255 }
}
dye()

/** Like `hash`, without jumps from one drop to the next. */
export const wave = (x, k = 0) => { const i = Math.floor(x), f = x - i; return mix(hash(i, k), hash(i + 1, k), f * f * (3 - 2 * f)) }

/** The same numbers every time, so that a drop keeps its character. */
export const hash = (i, k = 0) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x) }
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
export const mix = (a, b, t) => a + (b - a) * t
export const ease = t => t < .5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2

export const put = (rec, i, x, y, r, ink = INK.blood, reach = r * .5, tail = 0, push = 1) => {
  const o = i * REC
  rec[o] = x; rec[o + 1] = y; rec[o + 2] = r; rec[o + 3] = tail; rec[o + 4] = reach
  rec[o + 5] = ink[0]; rec[o + 6] = ink[1]; rec[o + 7] = ink[2]; rec[o + 8] = push
}

/** A form that stands still: it is read from the drawing that the page shows without motion. */
export class Still {
  constructor(anchor, count, { reach = .5, push = 1 } = {}) {
    Object.assign(this, { anchor, count, reach, push, rec: new Float32Array(count * REC) })
  }

  points() {
    const from = this.anchor.getBoundingClientRect(), out = []
    for (const path of this.anchor.querySelectorAll('.dots')) {
      const m = path.getScreenCTM(), r = +path.dataset.r * m.a
      for (const [, x, y] of path.getAttribute('d').matchAll(/M(-?[\d.]+) (-?[\d.]+)/g)) out.push([+x * m.a + m.e - from.left, +y * m.d + m.f - from.top, r, path.dataset.cc])
    }
    for (const bar of this.anchor.querySelectorAll('[data-bar]')) {
      const b = bar.getBoundingClientRect(), r = b.height / 2, n = Math.max(2, Math.round((b.width - 2 * r) / (r * .62)))
      for (let i = 0; i <= n; i++) out.push([b.left + r + (b.width - 2 * r) * i / n - from.left, b.top + r - from.top, r])
    }
    return out
  }

  measure() {
    // From left to right in every form, so that neighbours stay neighbours and move as one curtain.
    const pts = this.points().sort((a, b) => a[0] - b[0] || a[1] - b[1]), n = pts.length
    this.pts = pts
    this.at = []
    for (let i = 0, had = -1; i < this.count; i++) {
      const k = Math.floor(i * n / this.count), p = pts[k], first = k !== had
      had = k
      if (first) this.at[k] = i
      // Drops that find no place of their own hide inside another one.
      put(this.rec, i, p[0], p[1], first ? p[2] : 0, INK.blood, first ? Math.max(1.2, p[2] * this.reach) : 1, 0, this.push)
    }
  }

  step() {}

  /** Its drops keep their colour from `measure`, and the forms that move ask for it in every picture. */
  dye() { for (let i = 0; i < this.count; i++) this.rec.set(INK.blood, i * REC + 5) }
}

/** The map: a country under the pointer swells. */
export class World extends Still {
  constructor(...a) { super(...a); this.lit = null; this.grow = {} }
  measure() { super.measure(); this.base = this.rec.slice() }
  step(dt) {
    for (const p of this.pts) if (!(p[3] in this.grow)) this.grow[p[3]] = 1
    for (const c in this.grow) this.grow[c] = mix(this.grow[c], this.lit === null ? 1 : c === this.lit ? 1.45 : .62, 1 - Math.exp(-dt * 9))
    for (let i = 0; i < this.pts.length; i++) { const o = this.at[i] * REC + 2; this.rec[o] = this.base[o] * this.grow[this.pts[i][3]] }
  }
}

/** Letters: each drop falls on a place where a letter will be, and is gone when the letter is there. */
export class Letters extends Still {
  points() {
    const from = this.anchor.getBoundingClientRect(), out = [], rows = [...this.anchor.querySelectorAll('.row')], range = document.createRange(), each = Math.max(4, Math.floor(this.count / rows.length))
    for (const row of rows) {
      const node = row.firstChild, len = node.length
      for (let i = 0; i < each; i++) {
        const c = Math.floor((i + .5) / each * len)
        range.setStart(node, c)
        range.setEnd(node, Math.min(len, c + 1))
        const b = range.getBoundingClientRect()
        out.push([b.left + b.width / 2 - from.left, b.top + b.height / 2 - from.top, 0])
      }
    }
    return out
  }
}
