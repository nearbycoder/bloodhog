import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { signIn, STICKS_OUT, UNCLEAR } from './pages.mjs'

test('source maps are filterable build metadata with a scoped CLI example and a reviewed deletion', async t => {
  const [s, browser] = await Promise.all([Server.start(), Browser.start()])
  t.after(async () => { await browser.stop(); await s.remove() })
  await s.login()
  await s.site('arcade', { name: 'Arcade' })
  await s.site('shop', { name: 'Shop' })
  const p = await browser.page({ script: false })
  await signIn(p, s.url, OWNER, PASSWORD)
  const go = path => p.go(s.url + path)
  const follow = selector => p.after(() => p.click(selector))
  const fit = async () => {
    for (const width of [1440, 821, 820, 390, 320]) {
      await p.look({ width, dark: width < 400, script: false })
      assert.deepEqual(await p.run(STICKS_OUT), [], 'screen width ' + width)
      assert.deepEqual(await p.run(UNCLEAR), [], 'screen width ' + width)
    }
  }
  await go('/errors/maps')
  assert.match(await p.text('main'), /Choose a site/)
  assert.equal(await p.run('document.querySelectorAll("main .copy").length'), 0)
  await go('/errors?site=arcade&env=staging')
  await follow('main a[href^="/errors/maps"]')
  assert.equal(await p.text('h1'), 'Source maps')
  assert.match(await p.text('main'), /No source maps yet/)
  assert.match(await p.text('.map-help pre'), /bloodhog sourcemaps-write upload arcade --env staging --release 1\.2\.0/)
  assert.equal(await p.run('document.querySelectorAll("input[type=file]").length'), 0)
  await fit()

  const map = JSON.stringify({ version: 3, sources: ['src/original.ts'], names: ['privateSymbol'], mappings: 'AAAAA' })
  const file = 'https://static.example.com/assets/' + 'level-'.repeat(23) + 'game.js'
  const upload = (release, file) => s.op('sourcemaps_write', { action: 'upload', site: 'arcade', env: 'staging', release, file, map })
  await upload('build-9', file)
  await upload('build-8', '/assets/previous.js')
  const here = '/errors/maps?site=arcade&env=staging'
  await go(here)
  assert.equal(await p.run('document.querySelectorAll("li.map-line").length'), 2)
  assert.doesNotMatch(await p.text('main'), /privateSymbol|original\.ts/)
  await p.run('document.querySelectorAll("main details").forEach(d => { d.open = true })')
  await p.wide()
  await fit()
  await follow('li.map-line a[href*="release=build-9"]')
  assert.equal(await p.run('document.querySelectorAll("li.map-line").length'), 1)
  assert.match(await p.run('document.querySelector(".map-help pre").textContent'), /--release build-9/)
  assert.equal(await p.text('.map-file > code'), file)
  await follow('.map-delete button')
  assert.equal(await p.text('h1'), 'Delete source map?')
  assert.match(await p.text('.map-review'), /build-9/)
  assert.equal(await p.run('location.search'), '')
  await fit()
  await follow('.map-review a')
  assert.equal(await p.text('.map-file > code'), file)
  await follow('.map-delete button')
  await follow('.map-review button')
  assert.match(await p.text('main'), /Source map deleted/)
  assert.match(await p.text('main'), /No matching maps/)
  await follow('.map-empty a')
  assert.equal(await p.text('.map-file > code'), '/assets/previous.js')

  await go(here + '&release=' + encodeURIComponent('$(echo unexpected)<script>bad()</script>'))
  assert.doesNotMatch(await p.text('.map-help pre'), /unexpected|script/)
  assert.deepEqual(p.problems, [])
  p.close()
})
