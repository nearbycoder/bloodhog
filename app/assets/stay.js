// A pick on the overview or the comparison is a link to the same page with another address. This keeps the place on the
// page and the focus over such a step, and adds keys for the lists. Without it the page starts at its top.
const KEY = 'bloodhog-stay'
const root = document.documentElement
root.classList.add('js')
let keyboard = false
addEventListener('keydown', () => { keyboard = true }, true)
addEventListener('pointerdown', () => { keyboard = false }, true)

/** What stays under the eye: the nearest part of the page with an id, and how far down the window it is. */
function placeOf(el) {
  const part = el.closest('[id]') ?? document.getElementById('main')
  return { id: part.id, top: part.getBoundingClientRect().top, y: scrollY }
}

/** How to find the same control on the next page. */
function nameOf(el) {
  const row = el.closest('li, tr')?.querySelector('a.n, a.site')
  return { text: (el.getAttribute('aria-label') ?? el.textContent).trim().replace(/^(Put|Take) | (on|off) the chart$/g, ''), row: row?.textContent, box: el.matches('.box') }
}

function keep(el, to) {
  if (to.origin !== location.origin || to.pathname !== location.pathname) return
  // A key can work a box while the focus is on the name beside it.
  const row = el.closest('li, tr'), at = document.activeElement
  if (row?.contains(at)) el = at
  try { sessionStorage.setItem(KEY, JSON.stringify({ ...placeOf(el), to: to.pathname + to.search, focus: keyboard ? nameOf(el) : null, at: Date.now() })) } catch {}
}

addEventListener('click', e => {
  const a = e.target.closest?.('main a[href]')
  if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.target) return
  const to = new URL(a.href)
  if (to.pathname === location.pathname && to.search === location.search) return
  keep(a, to)
  // The place that was kept is better than the start of the part. The address without it is also the one loaded ahead.
  if (to.hash && to.pathname === location.pathname) a.href = to.pathname + to.search
}, true)

addEventListener('submit', e => {
  const f = e.target
  if (f.method !== 'get') return
  const to = new URL(f.action)
  to.search = new URLSearchParams(new FormData(f))
  if (to.hash) f.action = to.pathname
  keep(f, to)
}, true)

function back() {
  let was
  try { was = JSON.parse(sessionStorage.getItem(KEY)); sessionStorage.removeItem(KEY) } catch {}
  if (!was || was.to !== location.pathname + location.search || Date.now() - was.at > 20_000) return
  // The browser knows better where a page was that somebody goes back to.
  if (performance.getEntriesByType('navigation')[0]?.type !== 'navigate') return
  const part = document.getElementById(was.id)
  scrollTo({ top: part ? scrollY + part.getBoundingClientRect().top - was.top : was.y, behavior: 'instant' })
  if (was.focus && part) [...part.querySelectorAll('a, summary, input')].find(el => same(nameOf(el), was.focus))?.focus({ preventScroll: true })
}
const same = (a, b) => a.text === b.text && a.row === b.row && a.box === b.box

/** The rows and small charts one can go through with the arrows, those of one list at a time. */
const ROW = '.qq:is(li, tr)'
const linkOf = row => row.querySelector('a.n, a.site')

function step(row, key) {
  const all = [...row.parentElement.children].filter(r => r.matches(ROW))
  const i = all.indexOf(row), top = row.offsetTop
  const wide = all.filter(r => r.offsetTop === all[0].offsetTop).length
  if (key === 'ArrowLeft') return wide > 1 ? all[i - 1] : null
  if (key === 'ArrowRight') return wide > 1 ? all[i + 1] : null
  // The nearest one in the line above or below.
  const near = all.filter(r => key === 'ArrowDown' ? r.offsetTop > top : r.offsetTop < top)
  const line = key === 'ArrowDown' ? near[0]?.offsetTop : near.at(-1)?.offsetTop
  return near.filter(r => r.offsetTop === line).sort((a, b) => Math.abs(a.offsetLeft - row.offsetLeft) - Math.abs(b.offsetLeft - row.offsetLeft))[0]
}

addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat && !e.key.startsWith('Arrow')) return
  if (e.target.closest?.('input, select, textarea, [contenteditable], [role=slider], [tabindex]')) return
  if (document.querySelector('.goes.shown')) return
  const held = document.activeElement?.closest?.(`main ${ROW}`)
  if (e.key.startsWith('Arrow')) {
    const next = held && step(held, e.key)
    if (!next) return
    e.preventDefault()
    linkOf(next)?.focus()
  } else if (e.key === 'x' || e.key === 'X') {
    (held ?? document.querySelector(`main ${ROW}:hover`))?.querySelector('a.box')?.click()
  } else if (e.key === 'c' || e.key === 'C') {
    document.querySelector('.dock-do .button, .sets .button')?.click()
  }
})

back()
