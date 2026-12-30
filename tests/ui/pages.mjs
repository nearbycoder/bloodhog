// Every page worth looking at, and the checks that hold for all of them.
export const PAGES = [
  ['sites', '/'],
  ['sites-table', '/?view=table'],
  ['sites-rate', '/?metric=rate&sort=rising&view=all'],
  ['compare', '/compare'],
  ['compare-none', '/compare?s=none'],
  ['compare-growth', '/compare?view=growth'],
  ['compare-side-by-side', '/compare?view=apart'],
  ['find-a-site', '/go?q=o'],
  ['site', '/sites/fieldnotes'],
  ['site-views', '/sites/ferry-times'],
  ['site-shop-24h', '/sites/harbor-shop?from=24h'],
  ['site-backend', '/sites/tidepool'],
  ['site-empty', '/sites/new-idea'],
  ['report-trend', '/reports?kind=trend&site=fieldnotes&e=$pageview&by=browser'],
  ['report-funnel', '/reports?kind=funnel&site=fieldnotes&e=@visit&e=@signup&e=note_created'],
  ['report-retention', '/reports?kind=retention&site=fieldnotes&e=$pageview&interval=week&from=90d'],
  ['add-site', '/new'],
  ['install', '/sites/new-idea/settings?open=tag&first=1'],
  ['settings', '/settings'],
  ['settings-find', '/settings/find?q=zone'],
  ['site-settings', '/sites/fieldnotes/settings'],
  ['site-settings-visitors', '/sites/fieldnotes/settings?open=mode'],
  ['site-settings-dates', '/sites/harbor-shop/settings?open=dates'],
  ['people', '/settings/people'],
  ['people-add', '/settings/people?open=add'],
  ['server', '/settings/server'],
  ['your-account', '/settings/account'],
  ['token', '/settings/account?open=token'],
  ['forgot', '/forgot'],
  ['not-found', '/sites/nothing-here'],
]

/** What sticks out of the window, including what its box cuts off, unless it scrolls by itself. */
export const STICKS_OUT = `(() => {
  const w = document.documentElement.clientWidth, bad = []
  if (document.documentElement.scrollWidth > w) bad.push('the page scrolls sideways')
  for (const e of document.querySelectorAll('main *, header *')) {
    if (e.closest('.scroll, .sr, svg, .cut, .pop-in, .tip, .skip') || e.type === 'radio') continue
    const r = e.getBoundingClientRect()
    if (r.width && r.right > w + 0.5) bad.push(e.tagName + '.' + e.className + ' ends at ' + Math.round(r.right))
  }
  return bad.slice(0, 5)
})()`

/** Fields without a name, ids used twice, links and buttons that say nothing, more than one h1. */
export const UNCLEAR = `(() => {
  const bad = []
  const ids = [...document.querySelectorAll('[id]')].map(e => e.id)
  for (const id of new Set(ids)) if (ids.filter(x => x === id).length > 1) bad.push('id used twice: ' + id)
  for (const e of document.querySelectorAll('input:not([type=hidden]), select')) if (!e.labels?.length && !e.getAttribute('aria-label')) bad.push('no label: ' + e.name)
  for (const e of document.querySelectorAll('a, button, summary')) if (!(e.innerText || e.textContent || e.getAttribute('aria-label') || '').trim()) bad.push('no text: ' + e.outerHTML.slice(0, 80))
  if (document.querySelectorAll('h1').length !== 1) bad.push('h1: ' + document.querySelectorAll('h1').length)
  return bad
})()`

export async function signIn(page, server, email, password) {
  await page.go(`${server}/login`)
  await page.fill('input[name=email]', email)
  await page.fill('input[name=password]', password)
  await page.after(() => page.click('main form button'))
}

/** Opens a row of the settings, and waits until it stands still. */
export async function openRow(page, id) {
  await page.click(`#${id} > summary`)
  await page.until(`document.getElementById('${id}').open && !document.getAnimations().length`)
}
