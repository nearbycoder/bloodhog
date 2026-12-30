// Comfort for the pages of the settings. Everything on them works without it: a row is a <details>, its form is a form.
(() => {
  const all = (q, in_ = document) => [...in_.querySelectorAll(q)]
  const dirty = (row) => all('input, select, textarea', row).some((f) =>
    f.type === 'hidden' ? false : f.matches('.try') ? false : f.type === 'checkbox' || f.type === 'radio' ? f.checked !== f.defaultChecked
      // A form that came back holds what was typed. What is saved stands beside it.
      : f.dataset.was !== undefined ? f.value !== f.dataset.was : f.options ? [...f.options].some((o) => o.defaultSelected && !o.selected) : f.value !== f.defaultValue)
  const undo = (row) => { all('form', row).forEach((f) => f.reset()); all('[data-was]', row).forEach((f) => { f.value = f.dataset.was }) }
  const LOSE = 'What you typed here is not saved. Close it anyway?'

  // Opened by hand, the cursor goes into the first field. An opened row that was changed is not closed without a question:
  // opening another one or Escape would lose what was typed. The browser keeps one row open at a time.
  document.addEventListener('click', (e) => {
    const top = e.target.closest?.('.opt > summary')
    if (!top) return
    const row = top.parentElement
    const open = document.querySelector('.opt[open]')
    if (open && dirty(open)) {
      if (!confirm(LOSE)) return e.preventDefault()
      undo(open)
    }
    if (!row.open) setTimeout(() => enter(row))
  })
  // What has just opened takes no cursor before it is drawn, so this tries again for a few frames.
  const enter = (row, tries = 8) => {
    const f = row.querySelector('.body input:not([type=hidden], [type=checkbox], [type=radio]), .body select, .body input:checked')
    if (!f || !matchMedia('(hover: hover)').matches) return
    f.focus({ preventScroll: true })
    if (document.activeElement !== f && row.open && tries) return requestAnimationFrame(() => enter(row, tries - 1))
    if (f.select && f.type !== 'radio' && f.type !== 'checkbox') f.select()
  }
  document.addEventListener('keydown', (e) => {
    const row = e.key === 'Escape' && !e.defaultPrevented && e.target.closest?.('.opt[open]')
    if (!row || dirty(row) && !confirm(LOSE)) return
    undo(row)
    row.open = false
    row.querySelector('summary').focus()
  })

  // A link to a row on the same page opens it.
  const arrive = () => {
    const at = location.hash.length > 1 && document.getElementById(decodeURIComponent(location.hash.slice(1)))
    if (at && at.matches('details.opt') && !at.open && !at.matches('.lit')) at.open = true
  }
  addEventListener('hashchange', arrive)

  // The bar on top of a phone closes after a choice, which can be a part of the same page.
  document.addEventListener('click', (e) => { if (e.target.closest?.('.where a')) e.target.closest('.where').open = false })

  // The one search of the page is in the bar above.
  document.addEventListener('click', (e) => {
    const box = e.target.closest?.('a.seek') && !e.metaKey && !e.ctrlKey && document.querySelector('.jump input[type=search]')
    if (!box) return
    e.preventDefault()
    box.focus()
    box.click()
  })

  // The list of sites follows its filters. Without this there is a button.
  const sift = document.querySelector('.sift')
  let turn = 0, wait
  const look = async () => {
    const mine = ++turn, q = new URLSearchParams([...new FormData(sift)].filter(([, v]) => v))
    const to = `${sift.getAttribute('action')}${q.size ? `?${q}` : ''}`
    try {
      const r = await fetch(to, { headers: { Accept: 'text/html' } })
      const next = r.ok && !r.redirected && new DOMParser().parseFromString(await r.text(), 'text/html').getElementById('list')
      if (mine !== turn) return
      if (!next) return location.assign(to)
      for (const part of ['.found', '.count']) {
        const [a, b] = [document.querySelector(`#list ${part}`), next.querySelector(part)]
        if (a && b) a.replaceWith(b)
      }
      history.replaceState(null, '', to)
      tick()
    } catch { if (mine === turn) location.assign(to) }
  }
  if (sift) {
    sift.classList.add('live')
    sift.addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(wait); look() })
    sift.addEventListener('input', (e) => { clearTimeout(wait); wait = setTimeout(look, e.target.type === 'search' ? 160 : 0) })
  }

  // Ticks stay when the filters change and when somebody comes back from the next page. Those that the list does not
  // show go along as hidden fields. Without this a tick counts on the page it is on.
  const picks = new Set(history.state?.picks ?? all('.picking [name=pick]').filter((x) => x.type === 'hidden' || x.checked).map((x) => x.value))
  let from
  const tick = () => {
    const form = document.querySelector('.picking')
    if (!form) return
    const boxes = all('input[name=pick][type=checkbox]', form), every = form.elements.every, list = every.dataset.all.split(',')
    for (const x of boxes) x.checked = picks.has(x.value)
    every.checked = list.every((x) => picks.has(x))
    const shown = new Set(boxes.map((x) => x.value)), here = new Set(list), away = [...picks].filter((x) => !here.has(x)).length
    form.querySelector('.far').replaceChildren(...[...picks].filter((x) => !shown.has(x)).map((x) => Object.assign(document.createElement('input'), { type: 'hidden', name: 'pick', value: x })))
    form.querySelector('.cnt').textContent = picks.size ? `${picks.size} picked${away ? `, ${away} not in this list` : ''}` : ''
    history.replaceState({ ...history.state, picks: [...picks] }, '')
  }
  document.addEventListener('click', (e) => {
    const x = e.target
    if (!x.matches?.('.picking [type=checkbox]')) return
    const put = (slug) => x.checked ? picks.add(slug) : picks.delete(slug)
    if (x.name === 'every') x.dataset.all.split(',').forEach(put)
    else {
      // With shift, everything since the last one gets the same.
      const boxes = all('.picking tbody [type=checkbox]'), i = boxes.indexOf(x), j = e.shiftKey ? boxes.findIndex((b) => b.value === from) : -1
      for (const b of j < 0 ? [x] : boxes.slice(Math.min(i, j), Math.max(i, j) + 1)) put(b.value)
      from = x.value
    }
    tick()
  })
  tick()

  // Enter in the field that tries a link tries it. Without this it saves, as in every other field.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches?.('.try')) return
    e.preventDefault()
    e.target.closest('.fl').querySelector('button').click()
  })
  // What the preview says is about the values it was made with.
  document.querySelector('.asks')?.addEventListener('input', () => all('.go-on').forEach((b) => { b.disabled = true }))

  // After a change the keyboard goes on where it was.
  const ready = () => {
    arrive()
    const wrong = document.querySelector('.opt [aria-invalid=true]')
    if (wrong) return wrong.focus()
    const open = document.querySelector('.opt[open]')
    if (open) return enter(open)
    document.querySelector('.opt.lit > summary')?.focus({ preventScroll: true })
  }
  // Going to the part named in the address takes the cursor away, so this comes after it.
  if (document.readyState === 'complete') ready()
  else addEventListener('load', () => setTimeout(ready))
})()
