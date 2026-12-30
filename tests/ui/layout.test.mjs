// Sites with long words and large numbers: every page has to keep them inside their boxes and readable, on
// a wide window and on a phone. The made-up traffic of `seed.mjs` has none of them.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { signIn, STICKS_OUT } from './pages.mjs'

const WIDTHS = [1920, 1440, 1280, 1024, 768, 390]
const LONG = '/guides/how-to-move-a-large-collection-of-old-notes-from-another-program-without-losing-any-of-the-dates'
const GOALS = Array.from({ length: 12 }, (_, i) => `goal_${String(i + 1).padStart(2, '0')}`)

let b, s, page

/** Events a second apart, the newest `ago` milliseconds old. */
async function send(key, events, ago = 3_600_000) {
  const batch = events.map(([event, properties = {}, who = 'visitor-1'], i) => ({
    event, properties, distinct_id: who, session_id: `session-of-${who}`, source: 'web', timestamp: new Date(Date.now() - ago - i * 1_000).toISOString(),
  }))
  const r = await s.post('/v1/events', { batch }, { authorization: `Bearer ${key}` })
  const said = await r.json()
  assert.equal(r.status, 200, JSON.stringify(said))
  assert.deepEqual(said.results, {})
}

before(async () => {
  ;[b, s] = await Promise.all([Browser.start(), Server.start()])
  await s.login()
  const at = path => ({ $current_url: `https://shop.example${path}` })
  const shop = await s.site('big-shop', { name: 'Big Shop', domains: ['shop.example'], preset: 'commerce', id_mode: 'persistent' })
  const pages = [LONG, '/', ...Array.from({ length: 16 }, (_, i) => `/page-${i + 1}`)]
  await send(shop, [
    ...Array.from({ length: 40 }, (_, i) => ['$pageview', at(LONG), `visitor-${i}`]),
    ...pages.map(p => ['$pageview', at(p)]),
    ...Array.from({ length: 20 }, (_, i) => [`something_happened_${i + 1}`]),
    ['purchase', { value: 9_876_543.21, currency: 'USD', transaction_id: 'T-1' }],
    ['purchase', { value: 8_765_432.1, currency: 'EUR', transaction_id: 'T-2' }],
    ['$exception', { $exception_list: [{ type: 'TypeError', value: 'x' }] }],
  ])
  const game = await s.site('small-game', { name: 'Small Game', domains: ['game.example'], id_mode: 'views', goals: GOALS.map((g, i) => `${g}=step_${i + 1}`) })
  await send(game, [
    ...[30_000, 50_000].map(ms => ['$pageview', { $current_url: 'https://game.example/', engaged_ms: ms }]),
    // The first goal once, the last one twelve times.
    ...GOALS.flatMap((_, i) => Array.from({ length: i + 1 }, () => [`step_${i + 1}`, { $current_url: 'https://game.example/' }])),
  ])
  page = await b.page()
  await signIn(page, s.url, OWNER, PASSWORD)
})

after(async () => {
  await b?.stop()
  await s?.remove()
})

/** At each width, with the font of this machine and with the widest one readers have. */
async function atEach(widths, where, check) {
  for (const wide of [false, true]) {
    await page.wide(wide)
    for (const width of widths) {
      await page.look({ width })
      await page.go(s.url + where)
      const at = `${width}${wide ? ' in a wide font' : ''}`
      assert.deepEqual(await page.run(STICKS_OUT), [], `${where} at ${at}`)
      await check(width, at)
    }
  }
  await page.wide(false)
  await page.look()
  assert.deepEqual(page.problems.splice(0), [])
}

/** What `selector` finds, as boxes in the window. */
const boxes = selector => page.run(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => e.getClientRects().length).map(e => {
  const r = e.getBoundingClientRect()
  return { text: e.innerText ?? '', left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, cut: e.scrollWidth - e.clientWidth }
})`)

test('the list of all sites keeps its charts beside large sums in two currencies', async () => {
  // Also where the list is about to give up a column.
  await atEach([...WIDTHS, 1380, 1379, 1279, 1100, 1099, 820, 819, 761, 760, 621, 620, 320], '/?view=table', async (width, at) => {
    const charts = await boxes('.sites .line .spark')
    assert.equal(charts.length, 2)
    for (const c of charts) assert.ok(c.width >= (width < 621 ? 50 : width < 761 ? 86 : 98), `a chart of ${c.width} px at ${at}`)
    const heads = await boxes('.sites thead th')
    if (width > 620) assert.ok(heads[0].width >= 140, `names have ${heads[0].width} px at ${at}`)
    for (let i = 1; i < heads.length; i++) assert.ok(heads[i].left >= heads[i - 1].right - 1, `columns overlap at ${at}`)
    const money = await boxes('.sites .c-revenue div')
    if (width > 620) assert.deepEqual(money.map(m => m.text).sort(), ['8,765,432.10 EUR', '9,876,543.21 USD'], `at ${at}`)
    for (const m of money) assert.ok(m.cut <= 0, `${m.text} is cut at ${at}`)
  })
})

test('the list of all sites is never wider than the page, with large numbers', async () => {
  // The numbers are made larger as in the lists below.
  const grow = `(() => {
    const large = { 'c-change': '▲ 12,458.0%', 'c-sessions': '11,812,345', 'c-views': '14,106,748', 'c-conversions': '1,135,038', 'c-rate': '32.7%', 'c-events': '16,206,108', 'c-errors': '112,345' }
    const table = document.querySelector('table.sites'), box = table.parentElement.getBoundingClientRect()
    for (const row of table.tBodies[0].rows) {
      row.querySelector('.big').firstChild.data = '12,106,748'
      for (const [name, text] of Object.entries(large)) { const cell = row.querySelector('.' + name); if (cell) cell.textContent = text }
    }
    return { page: document.documentElement.scrollWidth - innerWidth, table: Math.round(table.getBoundingClientRect().right - box.right) }
  })()`
  await atEach([...WIDTHS, 1400, 1380, 1379, 1366, 1279, 1100, 1099, 820, 819, 761, 760, 621, 620, 360, 320], '/?view=table', async (width, at) => {
    const over = await page.run(grow)
    assert.ok(over.page <= 0 && over.table <= 0, `${JSON.stringify(over)} px too wide at ${at}`)
  })
})

test('boxes in one row of a page begin at the same height', async () => {
  // Rules for the panels of one page once moved those of another.
  for (const where of ['/', '/sites/big-shop']) {
    await atEach([1440, 1024], where, async (_, at) => {
      const rows = await page.run(`[...document.querySelectorAll('.grid, .home-cards')].map(g => [...g.children].filter(e => e.getClientRects().length).map(e => parseFloat(getComputedStyle(e).marginTop)))`)
      assert.ok(rows.flat().length > 1, where)
      for (const row of rows) for (const margin of row) assert.equal(margin, 0, `a panel is lower than its row on ${where} at ${at}`)
    })
  }
})

test('a sum of millions stays within its box, and no box is cut', async () => {
  await atEach(WIDTHS, '/sites/big-shop', async (width, at) => {
    const stats = await boxes('.stat'), numbers = await boxes('.stat strong')
    assert.equal(numbers.filter(n => /[\d,]{9}\.\d\d/.test(n.text)).length, 2, 'both currencies are there')
    const [row] = await boxes('.stats')
    // The text itself is measured: an element that is too narrow for it says nothing.
    const texts = await page.run(`[...document.querySelectorAll('.stat strong')].map(e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().right })`)
    stats.forEach((box, i) => {
      assert.ok(texts[i] <= box.right - 8, `${numbers[i].text} ends at ${texts[i]}, its box at ${box.right}, at ${at}`)
      assert.ok(box.right <= row.right + 1, `the box of ${numbers[i].text} is cut at ${at}`)
    })
  })
})

test('a report by page shows a long address and its number together', async () => {
  await atEach(WIDTHS, '/reports?kind=trend&site=big-shop&e=$pageview&by=page', async (width, at) => {
    const place = await page.run(`(() => {
      const row = [...document.querySelectorAll('.nums tbody tr')].find(r => r.cells[0].textContent.includes(${JSON.stringify(LONG)}))
      const inner = row.closest('.scroll')?.getBoundingClientRect() ?? { right: innerWidth }
      const cell = row.cells[1], r = document.createRange()
      r.selectNodeContents(cell)
      return { text: cell.textContent, right: r.getBoundingClientRect().right, end: inner.right }
    })()`)
    assert.equal(place.text, '40', 'forty people saw it')
    assert.ok(place.right <= place.end + 0.5, `the number ends at ${place.right}, the view at ${place.end}, at ${at}`)
  })
})

test('a filter on a long address can still be taken away', async () => {
  await atEach(WIDTHS, `/sites/big-shop?where=${encodeURIComponent(`page=${LONG}`)}`, async (width, at) => {
    const [chip] = await boxes('.chip'), [x] = await boxes('.chip .x')
    assert.ok(x.width > 0 && x.right <= chip.right && x.right <= width, `the cross ends at ${x.right}, the filter at ${chip.right}, at ${at}`)
    const hit = await page.run(`document.elementFromPoint(${(x.left + x.right) / 2}, ${(x.top + x.bottom) / 2})?.closest('.chip') !== null`)
    assert.ok(hit, `nothing to press at ${at}`)
  })
  await page.look({ width: 390 })
  await page.after(() => page.click('.chip .x'))
  assert.equal(await page.run('location.search.includes("where")'), false)
  await page.look()
})

test('how many more there are and the link to a report stand on lines of their own', async () => {
  await atEach(WIDTHS, '/sites/big-shop', async (width, at) => {
    const more = await boxes('.more')
    const link = more.find(e => e.text === 'Build a report from these')
    const events = more[more.indexOf(link) - 1]
    assert.ok(link)
    assert.match(events.text, /^and \d+ more$/)
    assert.ok(link.top >= events.bottom, `the link starts at ${link.top}, the count ends at ${events.bottom}, at ${at}`)
  })
})

test('a list shows its ten largest rows and says how many more there are, the live panel its five', async () => {
  await page.go(`${s.url}/sites/big-shop`)
  const lists = await page.run(`[...document.querySelectorAll('.tab, .live-panel .pair > *')].map(e => ({
    head: e.querySelector('thead th')?.textContent, rows: e.querySelectorAll('tbody tr').length, more: e.querySelector('.more')?.textContent ?? '', live: !!e.closest('.live-panel') }))`)
  const pages = lists.find(x => x.head === 'Page' && !x.live)
  assert.deepEqual([pages.rows, pages.more], [10, 'and 8 more'], '18 pages were seen')
  for (const x of lists) assert.ok(x.rows <= (x.live ? 5 : 10), JSON.stringify(x))
  // The same for what came in just now.
  const key = await s.site('busy-now', { id_mode: 'views' })
  await send(key, Array.from({ length: 24 }, (_, i) => [i % 2 ? `now_${i}` : '$pageview', { $current_url: `https://now.example/page-${i}` }]), 60_000)
  await page.go(`${s.url}/sites/busy-now`)
  assert.deepEqual(await page.run(`[...document.querySelectorAll('.live-panel .list')].map(e => e.querySelectorAll('tbody tr').length)`), [5, 5])
  assert.deepEqual(page.problems.splice(0), [])
})

test('a number in a list is never cut, however large it is', async () => {
  // Sending millions of events takes too long here, so the numbers of a real page are made larger.
  const grow = `(() => {
    for (const e of document.querySelectorAll('.list tbody td')) {
      const at = e.cellIndex, goals = e.closest('.goals')
      if (goals && at === 2) e.textContent = '▲ 12,345.6%'
      else if (e.matches('.of')) e.textContent = 'of 12,106,601'
      else if (e.matches('.soft')) e.textContent = '100.0%'
      else e.textContent = at === 1 ? '12,106,601' : '1,087,306'
    }
    return [...document.querySelectorAll('.list')].filter(e => e.getClientRects().length).flatMap(t => {
      const box = t.parentElement.getBoundingClientRect(), bad = []
      for (const row of t.tBodies[0].rows) for (const cell of row.cells) {
        const r = document.createRange(), c = cell.getBoundingClientRect()
        if (cell.tagName === 'TH') { if (c.width < 40) bad.push('a name has ' + Math.round(c.width) + ' px'); continue }
        r.selectNodeContents(cell)
        const text = r.getBoundingClientRect()
        if (text.left < c.left - 0.5 || text.right > c.right + 0.5 || text.right > box.right + 0.5 || cell.scrollWidth > cell.clientWidth) bad.push(cell.textContent + ' is cut')
      }
      return bad.slice(0, 2)
    })
  })()`
  await atEach([...WIDTHS, 1101, 360, 320], '/sites/big-shop', async (width, at) => {
    assert.deepEqual(await page.run(grow), [], `at ${at}`)
    assert.deepEqual(await page.run(STICKS_OUT), [], `at ${at}`)
  })
})

test('a site that counts views shows the time per view and each of its twelve goals', async () => {
  await page.go(`${s.url}/sites/small-game?compare=no`)
  const stats = await page.run(`[...document.querySelectorAll('.stat')].map(e => [e.querySelector('.name').innerText, e.querySelector('strong').innerText])`)
  assert.deepEqual(stats.find(x => x[0] === 'Time per view'), ['Time per view', '40s'], JSON.stringify(stats))
  const goals = await page.run(`[...document.querySelectorAll('.goals tbody tr')].map(r => [r.cells[0].innerText, r.cells[1].innerText])`)
  assert.deepEqual(goals.map(g => [g[0].trim().replace('@', ''), g[1].trim()]), GOALS.map((g, i) => [g, String(i + 1)]))
  await page.after(() => page.run(`[...document.querySelectorAll('.stat')].find(e => e.innerText.includes('Time per view')).click()`))
  assert.match(await page.text('main'), /Time per view per day/)
  assert.deepEqual(page.problems.splice(0), [])
})
