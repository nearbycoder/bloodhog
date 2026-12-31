// Manage flags through the same signed-in, server-rendered forms that people use.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { execute } from '../e2e/lib/examples.mjs'
import { OWNER, PASSWORD, Server } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { signIn, STICKS_OUT, UNCLEAR } from './pages.mjs'

let browser, server, key
const here = '/features'
const base = '/features?site=arcade&env=prod&flag='
const config = { action: 'set', sites: ['arcade'], enabled: true }
const longKey = 'change-'.repeat(14)
const open = async options => {
  const p = await browser.page(options)
  await signIn(p, server.url, OWNER, PASSWORD)
  return p
}
const go = (p, path) => p.go(server.url + path)
const follow = (p, selector) => p.after(() => p.click(selector))
const value = (p, selector) => p.run('document.querySelector(' + JSON.stringify(selector) + ').value')
async function shot(p, name) {
  const dir = process.env.FLAG_SHOTS
  if (!dir) return
  await mkdir(dir, { recursive: true })
  await p.run('document.fonts.ready.then(() => scrollTo(0, 0))')
  await p.shot(dir + '/' + name + '.png')
}
async function set(p, name, text) {
  const field = 'main [name="' + name + '"]'
  await p.run('document.querySelector(' + JSON.stringify(field) + ').value = ' + JSON.stringify(text))
  assert.equal(await value(p, field), text)
}
async function fit(p) {
  const where = await p.run('location.pathname + location.search') + ' at ' + p.width
  assert.deepEqual(await p.run(UNCLEAR), [], where)
  assert.deepEqual(await p.run(STICKS_OUT), [], where)
  assert.ok(await p.run('[...document.querySelectorAll("textarea")].every(e => e.labels.length > 0)'), where)
  assert.ok(await p.run('[...document.querySelectorAll(".flag-rate > span:last-child")].every(e => e.getBoundingClientRect().height < 24)'), 'percentages stay on one line ' + where)
  assert.ok(await p.run('[...document.querySelectorAll(".flag-rate progress")].every(e => e.getBoundingClientRect().width > 10)'), 'the bars of off flags stay visible ' + where)
}

before(async () => {
  ;[browser, server] = await Promise.all([Browser.start(), Server.start()])
  await server.login()
  key = await server.site('arcade', { name: 'Arcade', id_mode: 'persistent' })
  await server.site('shop', { name: 'Shop' })
})
after(async () => {
  await browser?.stop()
  await server?.remove()
})

test('draft, test without exposure, turn on, evaluate, copy to staging, turn off and remove', async () => {
  const p = await open()
  await follow(p, '.menu a[href="/features"]')
  assert.match(await p.text('main'), /No flags here yet/)
  await follow(p, 'main a[href*="new=1"]')
  await set(p, 'site', 'arcade')
  await set(p, 'flag', 'checkout')
  await set(p, 'rules', 'person.plan=pro|team\nprops.level>=5')
  await set(p, 'variants', 'control=25\nblue=25')
  await set(p, 'payload', '{"theme":"ocean"}')
  await follow(p, '.flag-save button')
  assert.match(await p.text('main [role=alert]'), /add up to 50/)
  assert.equal(await value(p, 'textarea[name=rules]'), 'person.plan=pro|team\nprops.level>=5')
  assert.equal(await value(p, 'textarea[name=payload]'), '{"theme":"ocean"}')
  p.problems.length = 0 // The deliberately refused form was a 400.
  await set(p, 'variants', 'control=25\nblue=75')
  await follow(p, '.flag-save button')
  assert.equal(await p.text('h1'), 'checkout')
  assert.equal(await p.text('.flag-state'), 'Off')
  assert.ok(await p.run('document.querySelector("[name=as_enabled]").checked'))
  const sample = { distinct_id: 'synthetic-1', person_properties: { plan: 'pro', level: 5 } }
  const draft = await server.post('/flags/?v=2', { token: key, ...sample })
  const before = await draft.json()
  assert.equal(before.featureFlags.checkout, false)
  assert.deepEqual(before.featureFlagPayloads, {})
  await set(p, 'test', JSON.stringify(sample))
  await follow(p, '.flag-probe button')
  assert.match(await p.text('.flag-answer'), /If turned on, returns "(control|blue)"/)
  const expected = JSON.parse(await p.text('.flag-answer code'))
  assert.equal(await p.run('location.search'), '', 'test IDs stay out of links')
  assert.equal(await p.text('.flag-state'), 'Off')
  assert.equal(await p.text('[aria-label^=Exposures] strong'), '0')
  await set(p, 'test', JSON.stringify({ distinct_id: 'synthetic-1' }))
  await follow(p, '.flag-probe button')
  assert.match(await p.text('.flag-answer'), /Rule 1 did not match/)
  await follow(p, '.flag-switch button')
  assert.match(await p.text('.flag-review'), /Turn on checkout for arcade · Production/)
  assert.match(await p.text('.flag-live-hint'), /Connected games and servers/)
  assert.equal(await p.text('.flag-state'), 'Off')
  await follow(p, '.flag-review button')
  assert.equal(await p.text('.flag-state'), 'On')
  const result = await server.post('/flags/?v=2', { token: key, ...sample })
  assert.equal((await result.json()).featureFlags.checkout, expected)
  await follow(p, 'main a[href*="copy=1"]')
  assert.equal(await value(p, 'textarea[name=variants]'), 'control=25\nblue=75')
  await set(p, 'env', 'staging')
  await follow(p, '.flag-save button')
  assert.equal(await p.text('.flag-state'), 'Off', 'copying a live flag does not enable it')
  assert.match(await p.text('.head'), /Staging/)
  await go(p, base + 'checkout')
  assert.equal(await p.text('.flag-state'), 'On')
  await follow(p, '.flag-switch button')
  await follow(p, '.flag-review button')
  assert.equal(await p.text('.flag-state'), 'Off')
  await follow(p, '.flag-delete button')
  assert.match(await p.text('.flag-review'), /Delete checkout for arcade/)
  await follow(p, '.flag-review button')
  assert.match(await p.text('main'), /Flag deleted/)
  await set(p, 'env', 'staging')
  await set(p, 'q', 'CHECK')
  await follow(p, '.flag-search button')
  assert.equal(await p.text('.flag-key code'), 'checkout')
  assert.equal(await p.text('.flag-state'), 'Off')
  assert.deepEqual(p.problems, [])
  p.close()
})

test('a requested flag has an exact exposure report, even for false and historical variants', async () => {
  const flag = 'side-panel'
  await server.op('flags_write', { ...config, flag })
  const batch = [true, false, 'old-variant', 'old-variant'].map((v, i) => ({
    event: '$feature_flag_called', distinct_id: 'tester-' + i, properties: { $feature_flag: flag, $feature_flag_response: v },
  }))
  batch.push({ event: '$feature_flag_called', distinct_id: 'tester', properties: { $feature_flag: 'other', $feature_flag_response: 'unrelated' } })
  const sent = await server.post('/v1/events', { batch }, { authorization: 'Bearer ' + key })
  assert.equal(sent.status, 200)
  const p = await open()
  await go(p, base + flag)
  const box = '[aria-label^=Exposures]'
  assert.equal(await p.text(box + ' strong'), '4')
  assert.match(await p.text(box), /old-variant\s+2/)
  assert.doesNotMatch(await p.text(box), /unrelated/)
  await follow(p, box + ' a')
  assert.equal(await p.run('location.pathname'), '/reports')
  assert.equal(await p.run('new URL(location.href).searchParams.get("where")'), 'props.$feature_flag=side-panel')
  assert.match(await p.text('main'), /old-variant/)
  assert.deepEqual(p.problems, [])
  p.close()
})

test('targeting by group and clearing values work with scripts disabled', async () => {
  const p = await open({ script: false })
  await go(p, '/features?site=arcade&new=1&env=dev')
  await set(p, 'flag', 'shared-menu')
  await set(p, 'actor', 'group')
  assert.ok(await p.run('document.querySelector("input[name=group]").checkVisibility()'))
  await set(p, 'group', 'company')
  await set(p, 'rules', 'group.company.size>=5')
  await set(p, 'variants', 'first=60\nsecond=40')
  await follow(p, '.flag-save button')
  assert.match(await p.text('.head'), /Development/)
  assert.match(await value(p, 'textarea[name=test]'), /group_properties/)
  await follow(p, '.flag-probe button')
  assert.match(await p.text('.flag-answer'), /All rules matched/)
  await follow(p, 'main a[href*="edit=1"]')
  assert.equal(await value(p, 'input[name=group]'), 'company')
  await set(p, 'actor', 'person')
  await set(p, 'variants', '')
  await set(p, 'rules', '')
  await set(p, 'rollout', '30')
  await follow(p, '.flag-save button')
  assert.match(await p.text('main'), /30%/)
  assert.match(await p.text('main'), /No targeting rules/)
  assert.doesNotMatch(await p.text('main'), /Share of the rollout/)
  assert.deepEqual(p.problems, [])
  p.close()
})

test('live snippets pass the same group and player facts, then apply updates until unsubscribed', async () => {
  const flag = 'live-panel'
  await server.op('flags_write', {
    ...config, flag, actor: 'group:company', variants: ['classic=50', 'compact=50'],
    where: ['group.company.size>=5', 'person.plan=pro'],
  })
  const p = await open()
  await go(p, base + flag)
  const snippet = label => p.run('document.querySelector(\'pre[aria-label="' + label + '"]\').textContent')
  const live = await snippet('Watch this flag')
  const once = await snippet('Check this flag')
  assert.equal(await p.run('document.querySelector(".flag-use pre").getAttribute("aria-label")'), 'Watch this flag')
  assert.ok(await p.run('document.querySelector(".flag-use pre").getClientRects().length'), 'show the live example without expanding a disclosure')
  const command = await snippet('Watch on a server')
  assert.ok(command.includes(key) && command.includes(server.url))
  const checked = JSON.parse(execute(server, '', command.replace('--context -', '--context - --once')))
  assert.equal(checked[flag].state, 'variant')
  assert.ok(['classic', 'compact'].includes(checked[flag].value))
  const el = { hidden: true, dataset: {} }
  const groups = [], evaluations = []
  let callback, stopped = false
  const window = { bloodhog: {
    group: (kind, id) => groups.push([kind, id]),
    flag: (...args) => evaluations.push(JSON.stringify(args)),
    watchFlag: (key, run, ...args) => {
      callback = run
      evaluations.push(JSON.stringify([key, ...args]))
      return () => { stopped = true }
    },
  } }
  const document = { getElementById: id => id === flag ? el : null }
  await runInNewContext('(async () => {' + once + '})()', { window })
  const stop = runInNewContext(live + '\nstop', { window, document })
  assert.deepEqual(groups, [['company', 'team-1'], ['company', 'team-1']])
  assert.equal(evaluations[0], evaluations[1])
  assert.deepEqual(JSON.parse(evaluations[1]), [flag, { plan: 'pro' }, { company: { size: 5 } }])
  callback('classic')
  assert.equal(el.hidden, false)
  assert.equal(el.dataset.variant, 'classic')
  callback('compact')
  assert.equal(el.dataset.variant, 'compact')
  callback(false)
  assert.equal(el.hidden, true)
  assert.equal(el.dataset.variant, undefined)
  stop()
  assert.equal(stopped, true)
  await follow(p, 'main a[href*="edit=1"]')
  await set(p, 'rollout', '30')
  assert.equal(await p.text('.flag-save button'), 'Review changes')
  await follow(p, '.flag-save button')
  assert.match(await p.text('.flag-review'), /Rollout from 100% to 30%/)
  assert.match(await p.text('.flag-live-hint'), /Connected games and servers/)
  assert.equal(await p.text('.flag-save button'), 'Save live changes')
  await follow(p, '.flag-save button')
  assert.match(await p.text('main'), /30%/)
  assert.equal(await p.text('.flag-state'), 'On')
  assert.deepEqual(p.problems, [])
  p.close()
})

test('compare a request across saved versions and restore a previous rollout without scripts', async () => {
  const flag = 'jump-physics'
  const save = args => server.op('flags_write', { ...config, flag, ...args })
  await save({ enabled: false, rollout: 10 })
  const payload = '{"gravity":9.8,"airControl":0.4}'
  await save({ rollout: 100, where: ['props.level>=5'], variants: ['classic=90', 'fast=10'], payload })
  await save({ rollout: 35, actor: 'group:team', variants: ['classic=50', 'fast=50'] })
  await save({
    rollout: 100, actor: 'person', where: ['person.plan=pro|team', 'props.level>=5'],
    variants: ['classic=20', 'fast=80'], payload: '{"gravity":7.4,"airControl":0.6}',
  })
  const batch = Array.from({ length: 40 }, (_, i) => ({
    event: '$feature_flag_called', distinct_id: 'player-' + i,
    properties: { $feature_flag: flag, $feature_flag_response: i < 6 ? false : i < 13 ? 'classic' : 'fast' },
  }))
  const sent = await server.post('/v1/events', { batch }, { authorization: 'Bearer ' + key })
  assert.equal(sent.status, 200)
  const p = await open({ script: false })
  await go(p, here)
  await shot(p, 'list')
  await go(p, base + flag + '&edit=1')
  await shot(p, 'editor')
  await go(p, base + flag)
  assert.match(await p.text('[aria-label^=Exposures]'), /See related errors/)
  assert.equal(await p.text('[aria-label^=Exposures] strong'), '40')
  await shot(p, 'detail')
  const history = 'main a[href*="history=1"]'
  await follow(p, history)
  assert.equal(await p.text('h1'), 'Version history')
  assert.match(await p.text('.head'), /jump-physics · arcade · Production/)
  const versions = () => p.run('[...document.querySelectorAll(".flag-revision h2")].map(el => el.textContent)')
  assert.deepEqual(await versions(), ['Version 4', 'Version 3', 'Version 2', 'Version 1'])
  assert.equal(await p.text('.flag-revision .flag-current'), 'Current')
  assert.match(await p.text('.flag-date'), /\d\d:\d\d:\d\d UTC/)
  assert.deepEqual(await p.run('[...document.querySelectorAll(".flag-restore button")].map(e => e.getAttribute("aria-label"))'),
    [3, 2, 1].map(v => 'Review restore of version ' + v))
  assert.equal(await p.run('document.querySelector(".flag-revision .flag-current").closest("section").querySelectorAll("button").length'), 0)
  const old = 'section[aria-label="Version 2"]'
  await p.click(old + ' summary')
  assert.match(await p.text(old), /classic\s+90%/)
  await fit(p)
  await shot(p, 'history')
  await p.look({ width: 390, scale: 1, dark: true, script: false })
  await fit(p)
  await shot(p, 'mobile-history')
  await p.look({ script: false })
  await p.click('.flag-history-trial summary')
  const sample = { distinct_id: 'demo-player', person_properties: { plan: 'free', level: 8 } }
  await set(p, 'test', JSON.stringify(sample))
  await follow(p, '.flag-history-trial button')
  assert.equal(await p.run('location.search'), '')
  const answers = await p.run('[...document.querySelectorAll(".flag-version-result code")].map(e => e.textContent)')
  assert.equal(answers.length, 4)
  assert.equal(answers[0], 'false')
  assert.match(answers[2], /^"(classic|fast)"$/)
  assert.equal(answers[3], 'false')
  await shot(p, 'trial')
  await follow(p, old + ' .flag-restore button')
  assert.equal(await p.text('h1'), 'Restore version 2?')
  assert.match(await p.text('.flag-live-hint'), /Connected games and servers/)
  assert.equal(await p.run('location.search'), '')
  assert.match(await p.text('.flag-compare'), /After restore · Copy of version 2/)
  assert.deepEqual(await p.run('[...document.querySelectorAll(".flag-different th")].map(e => e.firstChild.textContent)'), ['Targeting', 'Variants', 'JSON payload'])
  assert.ok(await value(p, '.flag-apply [name=confirm]'))
  await fit(p)
  await shot(p, 'restore')
  await p.look({ width: 390, scale: 1, dark: true, script: false })
  await fit(p)
  await shot(p, 'mobile-restore')
  await p.look({ script: false })
  const evaluate = async () => (await server.post('/flags/?v=2', { token: key, flag_keys: [flag], ...sample })).json()
  assert.equal((await evaluate()).featureFlags[flag], false, 'review leaves the live version unchanged')
  await follow(p, '.flag-apply button')
  assert.match(await p.text('main'), /Flag restored as a new version/)
  assert.match(await p.text('.head'), /Version 5/)
  assert.equal(await p.text('[aria-label^=Exposures] strong'), '40')
  const restored = await evaluate()
  assert.equal(restored.featureFlags[flag], JSON.parse(answers[2]))
  assert.equal(restored.featureFlagPayloads[flag], payload)
  await follow(p, history)
  assert.deepEqual(await versions(), ['Version 5', 'Version 4', 'Version 3', 'Version 2', 'Version 1'])
  assert.deepEqual(p.problems, [])
  p.close()
})

test('the inventory, editor, history and restore fit narrow screens, wide fonts and long untrusted values', async () => {
  await server.site('long-site', { name: 'Meadow'.repeat(12) })
  const payload = JSON.stringify({ banner: '</textarea><script>window.injected=true</script>' + 'x'.repeat(650) })
  await server.op('flags_write', { ...config, sites: ['long-site'], flag: longKey, enabled: false, rollout: 65, payload, variants: [longKey + '=100'] })
  await server.op('flags_write', { ...config, sites: ['long-site'], flag: longKey, rollout: 100 })
  const detail = '/features?site=long-site&flag=' + longKey
  const p = await open()
  for (const wide of [false, true]) {
    await p.wide(wide)
    for (const path of [here, detail, detail + '&edit=1', detail + '&copy=1', detail + '&history=1', 'restore']) {
      if (path === 'restore') await follow(p, '.flag-restore button')
      else await go(p, path)
      await p.run('document.querySelectorAll("main details").forEach(el => { el.open = true })')
      for (const width of [1440, 1024, 821, 820, 621, 620, 390, 320]) {
        await p.look({ width, dark: wide })
        await fit(p)
      }
      assert.equal(await p.run('window.injected === true'), false)
    }
  }
  assert.deepEqual(p.problems, [])
  p.close()
})
