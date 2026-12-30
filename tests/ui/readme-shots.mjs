// Makes the pictures of the README again, and the answer in it, from the made-up sites of `sample.mjs`:
//   BLOODHOG_BIN=... node tests/ui/readme-shots.mjs [FOLDER]
// Without a folder it writes to docs/images and README.md. With one it only writes there, to look at them first.
import fs from 'node:fs'
import path from 'node:path'
import { OWNER, PASSWORD, Server, wait } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { signIn } from './pages.mjs'
import { seedSample } from './sample.mjs'
import { COUNTRY } from './seed.mjs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const folder = path.resolve(process.argv[2] ?? path.join(ROOT, 'docs/images'))
const readme = path.join(ROOT, 'README.md')

/** `to` ends the picture below that box, and `only` shows nothing but that box. Without them it is the top of the page. */
const PICTURES = [
  { name: 'overview', where: '/?avg=day', width: 1180, height: 512 },
  { name: 'compare', where: '/compare?avg=day', width: 1180, to: '.totals' },
  { name: 'site', where: '/sites/fieldnotes', width: 1180, to: '.goals-panel' },
  { name: 'map', where: '/sites/fieldnotes', width: 1180, only: '.places' },
  { name: 'phone', where: '/?avg=day', width: 390, height: 656 },
]
/** What the README asks on the command line. */
const QUESTIONS = [
  ['overview', '--from', '28d'],
  ['query', 'web', '--sites', 'fieldnotes', '--by', 'referrer', '--events', '@signup', '--from', '28d', '--limit', '5'],
]

fs.mkdirSync(folder, { recursive: true })
const s = await Server.start({ env: COUNTRY })
const b = await Browser.start()
try {
  await s.login()
  await seedSample(s.url, s.token)
  const p = await b.page()
  await signIn(p, s.url, OWNER, PASSWORD)
  let all = 0
  for (const dark of [false, true]) {
    for (const { name, where, width, height = 900, to, only } of PICTURES) {
      await p.look({ width, height, dark, scale: 2 })
      await p.go(s.url + where)
      await wait(400)
      const box = (to || only) && await p.run(`(() => { const r = document.querySelector(${JSON.stringify(to ?? only)}).getBoundingClientRect(); return [r.top + scrollY, r.bottom + scrollY] })()`)
      // The space around a box is less than what is between two of them.
      const top = only ? Math.round(box[0]) - 10 : 0, bottom = box ? Math.round(box[1]) + 10 : height
      const clip = { x: 0, y: top, width, height: bottom - top, scale: 1 }
      // At this quality Chrome loses nothing, and flat pages still pack well.
      const { data } = await p.send('Page.captureScreenshot', { format: 'webp', quality: 100, captureBeyondViewport: Boolean(box), clip })
      const file = path.join(folder, `${name}-${dark ? 'dark' : 'light'}.webp`)
      fs.writeFileSync(file, Buffer.from(data, 'base64'))
      const { size } = fs.statSync(file)
      all += size
      console.log(`${path.relative(process.cwd(), file)}  ${2 * width} x ${2 * clip.height}  ${Math.round(size / 1000)} kB`)
      if (p.problems.length) throw new Error(`${name}: ${p.problems.join('\n')}`)
    }
  }
  console.log(`${Math.round(all / 1000)} kB in all`)

  const said = []
  for (const args of QUESTIONS) {
    const r = await s.cli(args)
    if (r.code !== 0) throw new Error(`${args.join(' ')}: ${r.err}`)
    said.push(`$ bloodhog ${args.join(' ')}\n${r.out.trimEnd()}`)
  }
  const answer = said.join('\n\n')
  if (process.argv[2]) console.log(`\n${answer}`)
  else {
    const old = fs.readFileSync(readme, 'utf8')
    const next = old.replace(/(<!-- answer: tests\/ui\/readme-shots\.mjs writes this -->\n```text\n)[^]*?(\n```\n)/, (_, a, z) => a + answer + z)
    if (next === old) throw new Error('README.md has no place for the answer, or it is the same')
    fs.writeFileSync(readme, next)
  }
} finally {
  await b.stop()
  await s.remove()
}
