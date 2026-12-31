// Run the same local kit someone can try from a source checkout. Requires Playwright and both builds.
// BLOODHOG_BIN=/path/bloodhog BLOODHOG_DEMO_BIN=/path/live-example node --test tests/e2e/live-example.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, webkit } from 'playwright-core'
import { wait } from './lib/server.mjs'

test('try the live example from a clean terminal, including the real review, crash and rollback', { timeout: 60000 }, async t => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'live-kit-'))
  const entry = process.env.BLOODHOG_DEMO_START || fileURLToPath(new URL('../../examples/live/run.sh', import.meta.url))
  const sample = spawn(entry, [], {
    cwd: tmp,
    env: { ...process.env, TMPDIR: tmp, BLOODHOG_URL: 'https://ignored.invalid', BLOODHOG_CONFIG_DIR: path.join(tmp, 'untouched') },
  })
  let terminal = '', err = ''
  sample.stdout.on('data', text => { terminal += text })
  sample.stderr.on('data', text => { err += text })
  const exit = once(sample, 'exit')
  const stop = async () => { sample.kill(); await exit }
  t.after(async () => { await stop(); rmSync(tmp, { recursive: true, force: true }) })
  for (const end = Date.now() + 15000; Date.now() < end && sample.exitCode === null && !terminal.includes('Ctrl-C');) await wait(40)
  const page = /Open the demo at (\S+)/.exec(terminal)?.[1]
  const dashboard = /dashboard at (\S+)/.exec(terminal)?.[1]
  const password = /demo@example.com\s+(\w+)/.exec(terminal)?.[1]
  assert.ok(page && dashboard && password, 'example did not start: ' + err)
  const browserName = process.env.BROWSER || 'chrome'
  const browser = await (browserName === 'firefox' ? firefox.launch() : browserName === 'webkit' ? webkit.launch() : chromium.launch({ channel: browserName }))
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 375, height: 760 } })
  context.setDefaultTimeout(7000)
  const errors = []
  const local = await context.newPage()
  local.on('pageerror', e => errors.push(e.message))
  const states = value => local.waitForFunction(value => ['browser', 'server'].every(id => document.getElementById(id).textContent === value), value)
  await local.goto(page)
  await states('off')
  assert.equal(await local.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  assert.equal(await local.evaluate(() => localStorage.length), 0)
  await local.click('#test')
  assert.match(await local.textContent('#result'), /Saved/)
  const operator = await context.newPage()
  await operator.setViewportSize({ width: 1280, height: 820 })
  const manage = await local.getAttribute('#manage', 'href')
  assert.ok(manage.startsWith(dashboard + '/features?'))
  await operator.goto(manage)
  await operator.fill('input[name=email]', 'demo@example.com')
  await operator.fill('input[name=password]', password)
  await operator.click('main form button')
  await operator.waitForURL(url => url.pathname === '/features')
  const flip = async value => {
    await operator.click('.flag-switch button')
    await operator.click('.flag-review button')
    await local.bringToFront()
    await states(value)
    assert.equal((await (await fetch(page + 'decision')).text()).trim(), value)
  }
  await flip('on')
  const checked = local.waitForResponse(r => r.url().includes('/flags/?v=2') && r.status() === 200)
  await local.check('#replay')
  await checked
  const sent = local.waitForResponse(r => r.url() === dashboard + '/i' && r.request().postData()?.includes('save-checkpoint'))
  await local.click('#test')
  assert.equal((await sent).status(), 200)
  assert.match(await local.textContent('#result'), /failed/)
  await operator.goto(await local.getAttribute('#inbox', 'href'))
  await operator.click('a.issue-row')
  await operator.waitForSelector('.replay-controls button')
  const trace = await operator.textContent('main')
  assert.match(trace, /readCheckpoint/)
  assert.match(trace, /loadSave/)
  assert.match(trace, /fast-save/)
  assert.match(trace, /demo-1\.0/)
  await operator.goto(manage)
  await flip('off')
  await local.click('#test')
  assert.match(await local.textContent('#result'), /Saved/)
  await local.uncheck('#replay')
  assert.equal(await local.evaluate(() => localStorage.length), 0)
  // The anonymous browser keeps its decision. The server changes independently of its client.
  await operator.goto(manage)
  await operator.click('main a[href*="edit=1"]')
  await operator.fill('textarea[name=rules]', 'user=save-service')
  await operator.click('.flag-save button')
  await operator.click('.flag-switch button')
  await operator.click('.flag-review button')
  await local.bringToFront()
  await local.waitForFunction(() => document.querySelector('#server').textContent === 'on')
  assert.equal(await local.textContent('#browser'), 'off')
  assert.equal(await (await fetch(page + 'decision')).text(), 'on')
  assert.deepEqual(errors, [])
  await context.close()
  await stop()
  assert.deepEqual(readdirSync(tmp), [])
  await assert.rejects(fetch(page + 'decision'))
  await assert.rejects(fetch(dashboard + '/readyz'))
})
