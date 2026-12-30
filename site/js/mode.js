// Light or dark. The style sheet follows the system without this file, which adds the choice of the visitor. It runs
// before the first picture, so nothing flashes. Who holds colours, such as the liquid, hears `mode` on the window.
{
  const KEY = 'mode', root = document.documentElement, system = matchMedia('(prefers-color-scheme: dark)')
  const about = name => document.querySelectorAll(`meta[name=${name}]`), button = () => document.querySelector('.mode')
  // Without storage the choice is good for this page only.
  const kept = () => { try { const m = localStorage.getItem(KEY); return m === 'light' || m === 'dark' ? m : null } catch { return null } }
  let choice = kept()
  const now = () => choice ?? (system.matches ? 'dark' : 'light')

  function apply() {
    if (choice) root.dataset.mode = choice; else delete root.dataset.mode
    for (const m of about('color-scheme')) m.content = choice ?? 'light dark'
    for (const m of about('theme-color')) m.media = !choice ? `(prefers-color-scheme: ${m.dataset.of})` : m.dataset.of === choice ? 'all' : 'not all'
    label()
  }

  function label() {
    const b = button(), text = `Switch to ${now() === 'dark' ? 'light' : 'dark'}`
    if (b) { b.title = text; b.setAttribute('aria-label', text) }
  }

  /** Everything changes in the same picture: no part of the page fades behind the others. */
  function turn() {
    root.classList.add('turning')
    apply()
    dispatchEvent(new Event('mode'))
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('turning')))
  }

  root.classList.add('js')
  apply()
  addEventListener('DOMContentLoaded', label)
  system.addEventListener('change', turn)
  // Another tab of this page.
  addEventListener('storage', e => { if (e.key === KEY || e.key === null) { choice = kept(); turn() } })
  addEventListener('click', e => {
    if (!button()?.contains(e.target)) return
    choice = now() === 'dark' ? 'light' : 'dark'
    try { localStorage.setItem(KEY, choice) } catch {}
    turn()
  })
}
