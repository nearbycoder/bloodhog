// Optional interop check against a real posthog-js distribution, with every request kept local.
// BLOODHOG_BIN=... POSTHOG_JS=.../posthog-js/dist/array.js node --test tests/e2e/posthog-live.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { OWNER, PASSWORD, Server, wait } from './lib/server.mjs'
import { Web, ORIGIN } from './lib/browser.mjs'

test('the dashboard snippet refreshes posthog-js on creation, payload edits, disable and deletion', async t => {
  const server = await Server.start({ env: { BLOODHOG_SECURE_COOKIES: '0' } })
  t.after(() => server.remove())
  await server.login()
  const key = await server.site('track', { id_mode: 'persistent', domains: ['track.example'] })
  const target = { sites: ['track'], flag: 'ranked' }
  const change = opts => server.op('flags_write', { action: 'set', ...target, ...opts })
  const remove = async () => {
    const del = { action: 'delete', ...target }
    const preview = await server.op('flags_write', del)
    await server.op('flags_write', { ...del, confirm: /confirm=(\S+)/.exec(preview.notes.join(' '))[1] })
  }
  await change({ enabled: false })
  const web = await Web.open(server)
  t.after(() => web.close())
  const operator = await web.person()
  const dashboard = await operator.newPage()
  dashboard.setDefaultTimeout(6000)
  await dashboard.goto(ORIGIN + '/login')
  await dashboard.fill('input[name=email]', OWNER)
  await dashboard.fill('input[name=password]', PASSWORD)
  await dashboard.click('main form button')
  await dashboard.waitForURL(url => !url.pathname.startsWith('/login'))
  await dashboard.goto(ORIGIN + '/features?site=track&env=prod&flag=ranked')
  const code = await dashboard.textContent('pre[aria-label="Live PostHog updates"]')
  assert.ok(code.includes(ORIGIN) && code.includes(key))
  await operator.close()
  await remove()

  web.put('track.example/', '<!doctype html><title>Track</title><script src="/array.js"></script><button id="ranked" hidden>Ranked</button>')
  web.put('track.example/array.js', { headers: { 'content-type': 'text/javascript' }, body: readFileSync(process.env.POSTHOG_JS) })
  const ctx = await web.person()
  const page = await ctx.newPage()
  await page.goto('http://track.example/')
  await page.evaluate(({ host, key }) => {
    posthog.init(key, { api_host: host, defaults: '2026-05-30', opt_out_useragent_filter: true })
    window.changes = []
  }, { host: ORIGIN, key })
  // Observe the snippet's own rendering, without replacing the application or SDK.
  const probe = '\nconst draw = render\nrender = (v, p) => { draw(v, p); window.changes.push([v,p]) }\nwindow.done = stop'
  await page.addScriptTag({ type: 'module', content: code + probe })
  const expect = async (value, payload) => {
    try {
      await page.waitForFunction(want => JSON.stringify(window.changes.at(-1)) === JSON.stringify(want), [value, payload], { timeout: 6000 })
    } catch (e) {
      const history = await page.evaluate(() => changes)
      const calls = web.calls.map(c => [c.path, c.status])
      assert.fail(JSON.stringify({ expected: [value, payload], history, calls, errors: ctx.trouble, why: e.message }))
    }
    assert.equal(await page.isVisible('#ranked'), value !== false)
    assert.equal(await page.getAttribute('#ranked', 'data-variant'), typeof value === 'string' ? value : null)
  }
  await expect(false, null)
  await change({ enabled: true, variants: ['fast=100'], payload: '{"laps":4}' })
  await expect('fast', { laps: 4 })
  await change({ payload: '{"laps":8}' })
  await expect('fast', { laps: 8 })
  await change({ enabled: false })
  await expect(false, null)
  await change({ enabled: true })
  await expect('fast', { laps: 8 })
  await remove()
  await expect(false, null)
  await page.evaluate(() => done())
  const count = web.calls.filter(c => c.path === '/flags/').length
  await change({ enabled: true })
  await wait(600)
  assert.equal(web.calls.filter(c => c.path === '/flags/').length, count)
  assert.equal(web.calls.filter(c => c.path === '/flags/live/').length, 1)
  assert.deepEqual(ctx.trouble, [])
})
