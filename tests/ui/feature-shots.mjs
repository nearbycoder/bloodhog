// Regenerate the two feature guides from disposable projects, including the replay and source map.
// BLOODHOG_BIN=/absolute/path/to/bloodhog node tests/ui/feature-shots.mjs [output-folder]
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { Server, OWNER, PASSWORD } from '../e2e/lib/server.mjs'
import { exception, sendErrors } from '../e2e/lib/issues.mjs'
import { Browser } from './browser.mjs'
import { signIn, STICKS_OUT } from './pages.mjs'

const folder = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '../../docs/images'))
const site = 'rally', flag = 'jump-physics', fingerprint = 'race-collision'
async function examples(s) {
  await s.login()
  const key = await s.site(site, { name: 'Night Rally', id_mode: 'persistent' })
  const save = changes => s.op('flags_write', { action: 'set', sites: [site], flag, ...changes })
  await save({ enabled: false, variants: ['classic=50', 'fast=50'] })
  await save({ enabled: true, rollout: 30 })
  await save({ rollout: 75, where: ['person.plan=pro|team', 'props.level>=5'], variants: ['classic=20', 'fast=80'], payload: '{"gravity":7.4,"airControl":0.6}' })
  const batch = Array.from({ length: 480 }, (_, i) => ({
    event: '$feature_flag_called', distinct_id: 'player-' + i,
    properties: { $feature_flag: flag, $feature_flag_response: i < 116 ? false : i < 187 ? 'classic' : 'fast' },
  }))
  const sent = await s.post('/v1/events', { batch }, { authorization: 'Bearer ' + key })
  assert.equal(sent.status, 200)
  await sent.text()
  const now = Date.now() - 120_000
  const events = []
  for (const [i, n] of [7, 2, 4, 3, 6, 3, 1, 3, 0, 5, 2, 1, 3, 0, 0, 2, 1, 1, 0, 1, 0, 1].entries()) {
    for (let j = 0; j < n; j++) {
      const e = exception(fingerprint, { ts: now - i * 6 * 3_600_000 - j * 768_000, user: 'player-' + events.length % 18, replay: j % 3 === 0 })
      e.properties['$feature/' + flag] = 'fast'
      events.push(e)
    }
  }
  await sendErrors(s, key, ...events)
  await s.op('sourcemaps_write', {
    action: 'upload', site, release: '1.4.0', file: '/assets/physics.js',
    map: JSON.stringify({ version: 3, sources: ['src/simulation/physics.ts'], names: ['resolveImpact'], mappings: ';'.repeat(91) + 'UAoEYA' }),
  })
  await s.op('issues_write', { site, fingerprint, priority: 'high', assignee: 'Physics team', note: 'Check the last contact before a jump.' })
}

fs.mkdirSync(folder, { recursive: true })
const s = await Server.start()
try {
  await examples(s)
  const b = await Browser.start()
  try {
    const p = await b.page()
    await signIn(p, s.url, OWNER, PASSWORD)
    for (const dark of [false, true]) {
      const width = 1250
      await p.look({ width, height: 960, dark, scale: 1 })
      for (const [key, page, last] of [
        ['errors', '/errors?site=' + site + '&issue=' + fingerprint, '.issue-flag-list'],
        ['flags', '/features?site=' + site + '&flag=' + flag, '.flag-grid'],
      ]) {
        await p.go(s.url + page)
        if (key === 'errors') {
          assert.match(await p.text('.stack-frames'), /physics\.ts/)
          await p.until('document.querySelector(".replay-steps button") !== null')
          await p.click('.replay-steps li:nth-child(3) button')
          await p.until('document.querySelector(".replay-window circle") !== null')
        }
        await p.run('document.fonts.ready.then(() => scrollTo(0,0))')
        assert.deepEqual(await p.run(STICKS_OUT), [])
        const height = await p.run('Math.ceil(document.querySelector(' + JSON.stringify(last) + ').getBoundingClientRect().bottom + scrollY + 12)')
        const clip = { x: 0, y: 0, width, height, scale: 1 }
        const { data } = await p.send('Page.captureScreenshot', { format: 'webp', quality: 100, captureBeyondViewport: true, clip })
        const file = path.join(folder, key + (dark ? '-dark' : '-light') + '.webp')
        fs.writeFileSync(file, Buffer.from(data, 'base64'))
        console.log(file, width, height)
        assert.deepEqual(p.problems, [])
      }
    }
  } finally { await b.stop() }
} finally { await s.remove() }
