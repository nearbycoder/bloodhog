// The hog. Its head is a drop, so it wobbles like one: the outline is bent anew in every frame.
class Spring {
  constructor(stiff, damp) { this.k = stiff; this.c = damp; this.x = 0; this.v = 0; this.to = 0 }
  step(dt) { this.v += ((this.to - this.x) * this.k - this.v * this.c) * dt; this.x += this.v * dt; return this.x }
}

export class Hog {
  constructor(svg) {
    this.svg = svg
    this.skin = svg.querySelector('.skin')
    this.eyes = svg.querySelector('.eyes')
    this.snout = svg.querySelector('.snout')
    this.holes = [...svg.querySelectorAll('.hole')]
    const d = this.skin.getAttribute('d')
    this.verbs = d.match(/[A-Z]/g)
    this.at = d.match(/-?[\d.]+/g).map(Number)
    this.squash = new Spring(190, 9)
    this.ears = new Spring(150, 7)
    this.nose = new Spring(260, 15)
    this.lookX = new Spring(60, 13)
    this.lookY = new Spring(60, 13)
    this.blink = 2
    this.shut = 0
    this.box()
  }

  /** Where it is on the page. Its own coordinates are the 76 by 70 box of the drawing. */
  box() {
    const r = this.svg.getBoundingClientRect()
    this.k = r.width / 76
    this.x = r.left + 6 * this.k
    this.y = r.top + scrollY + 2 * this.k
  }

  point(x, y) { return [this.x + x * this.k, this.y + y * this.k] }

  /** A drop went in. */
  sniff(force = 1) {
    this.squash.v = Math.max(-1.1, this.squash.v - .55 * force)
    this.ears.v += (Math.random() < .5 ? -1 : 1) * 60 * force
    this.nose.v = Math.min(9, this.nose.v + 5 * force)
  }

  step(dt, t, mx, my) {
    const [cx, cy] = this.point(32, 34), dx = mx - cx, dy = my - cy, far = Math.hypot(dx, dy) || 1, pull = Math.min(1, far / 320)
    this.lookX.to = dx / far * pull
    this.lookY.to = dy / far * pull
    const lx = this.lookX.step(dt), ly = this.lookY.step(dt), s = Math.max(-.075, this.squash.step(dt)) + Math.sin(t * 2.1) * .009, ear = this.ears.step(dt), nose = this.nose.step(dt)
    const out = [], bent = (x, y) => {
      const up = (61.5 - y) / 59
      let nx = 32 + (x - 32) * (1 - s * .8), ny = 61.5 + (y - 61.5) * (1 + s)
      nx += lx * 3.4 * up * up + Math.sin(t * 2.6 - up * 2.2) * .5 * up * up
      const side = Math.abs(x - 32)
      if (side > 15 && y < 33) ny += ear * .05 * (side - 15) * Math.sign(x - 32) * .3 - Math.abs(ear) * .02 * (side - 15) * .3
      return `${nx.toFixed(2)} ${ny.toFixed(2)}`
    }
    let i = 0
    for (const v of this.verbs) {
      const n = v === 'C' ? 3 : v === 'Z' ? 0 : 1
      const pts = []
      for (let k = 0; k < n; k++, i += 2) pts.push(bent(this.at[i], this.at[i + 1]))
      out.push(v + pts.join(' '))
    }
    this.skin.setAttribute('d', out.join(''))
    if ((this.blink -= dt) < 0) { this.shut = 1; this.blink = 1.6 + Math.random() * 4 }
    this.shut = Math.max(0, this.shut - dt * 6)
    const lid = 1 - Math.sin(this.shut * Math.PI) * .92
    this.eyes.setAttribute('transform', `translate(${(lx * 2.6).toFixed(2)} ${(ly * 1.7 - s * 24 + 29 * (1 - lid)).toFixed(2)}) scale(1 ${lid.toFixed(3)})`)
    const g = 1 + nose * .16
    this.snout.setAttribute('transform', `translate(${(32 + lx * 4.4 - 32 * g).toFixed(2)} ${(45 + ly * (ly < 0 ? 1.2 : 2.8) - s * 9 - 45 * g).toFixed(2)}) scale(${g.toFixed(3)})`)
    for (const h of this.holes) h.setAttribute('ry', (2.6 + Math.max(0, nose) * .5).toFixed(2))
    this.off = [lx * 4.4, ly * (ly < 0 ? 1.2 : 2.8) - s * 9]
  }

  /** The left or the right nostril, on the page. */
  hole(side) { return this.point((side ? 38.4 : 25.6) + this.off[0], 45 + this.off[1]) }
  get chin() { return this.point(32, 59.5) }
}
