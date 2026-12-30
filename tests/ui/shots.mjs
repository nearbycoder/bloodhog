// Takes pictures of every page with made-up data, wide and narrow, light and dark:
//   BLOODHOG_BIN=... node tests/ui/shots.mjs FOLDER
import fs from 'node:fs'
import path from 'node:path'
import { OWNER, PASSWORD, Server, wait } from '../e2e/lib/server.mjs'
import { Browser } from './browser.mjs'
import { PAGES, signIn, STICKS_OUT } from './pages.mjs'
import { COUNTRY, seed } from './seed.mjs'

const folder = process.argv[2]
if (!folder) throw new Error('name the folder for the pictures')
fs.mkdirSync(folder, { recursive: true })
const fresh = await Server.start()
const s = await Server.start({ env: COUNTRY })
const b = await Browser.start()
try {
  await s.login()
  await seed(s.url, s.token)
  for (const width of [1440, 390]) {
    for (const dark of [false, true]) {
      const p = await b.page({ width, height: 900, dark })
      const shoot = async name => {
        await wait(250)
        await p.shot(path.join(folder, `${name}-${width}-${dark ? 'dark' : 'light'}.png`))
        const out = await p.run(STICKS_OUT)
        if (out.length) console.log(name, width, out)
      }
      await p.go(`${fresh.url}/`)
      await shoot('setup')
      await p.go(`${s.url}/login`)
      await shoot('sign-in')
      await signIn(p, s.url, OWNER, PASSWORD)
      for (const [name, where] of PAGES) {
        await p.go(s.url + where)
        await shoot(name)
      }
      // The two states that only a hand brings about.
      await p.go(`${s.url}/sites/fieldnotes`)
      await p.run(`document.querySelector('.over').focus()`)
      for (let i = 0; i < 9; i++) await p.key('ArrowLeft')
      await wait(100)
      await p.shot(path.join(folder, `chart-picked-${width}-${dark ? 'dark' : 'light'}.png`), { full: false })
      await p.go(`${s.url}/settings/account?open=token`)
      await p.fill('#token input[name=name]', 'Claude Code')
      await p.after(() => p.click('#token .button'))
      await shoot('token-made')
      p.close()
    }
  }
} finally {
  await b.stop()
  await s.remove()
  await fresh.remove()
}
