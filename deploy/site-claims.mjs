// Fails when the website tells of something that this checkout of bloodhog does not have, so it is not released then.
//   node deploy/site-claims.mjs [FOLDER OF THE CHECKOUT]
// Only for sentences that were written before the feature was in the same branch.
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..'))
/** What the page says, and the folders whose source must have what it speaks of. */
const CLAIMS = [
  ['looks countries up in a table of its own', [['pkg/geo', /^namespace geo$/m]]],
  ['Pick up to eight', [['pkg/charts', /\bPICKED: u64 = 8$/m], ['app/ui', /"growth"/]]],
  ['Open a grouped error', [['app/ui', /\bfn issue_detail_page\(/], ['app/ui', /\bfn replay_part\(/], ['pkg/ops', /\bfn Desk\.sourcemaps_write\(/]]],
  ['Live feature flags update', [['app/server', /\bfn watch_flags\(/], ['pkg/core', /\bfn FlagInfo\.decide\(/], ['pkg/flagclient', /\bfn Client\.watch_many\(/]]],
]

const sources = dir => fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter(f => f.endsWith('.blood') && !f.endsWith('_tests.blood')).map(f => fs.readFileSync(path.join(dir, f), 'utf8')) : []
const page = fs.readFileSync(path.join(root, 'site/index.html'), 'utf8')
for (const [words, needs] of CLAIMS) {
  if (!page.includes(words)) continue
  for (const [dir, what] of needs) {
    if (sources(path.join(root, dir)).some(text => what.test(text))) continue
    console.error(`the website says "${words}", but ${dir} has no ${what}. Merge that feature first, or change site/make/page.html`)
    process.exitCode = 1
  }
}
