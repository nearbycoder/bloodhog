// The files that say how bloodhog is built and run must agree with each other and with the program.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8')
const names = text => new Set(text.match(/BLOODHOG_[A-Z_]+/g))
const SITE = 'deploy/docker-compose.site.yml'
const COMPOSE = ['deploy/docker-compose.yml', 'deploy/docker-compose.coolify.yml']

test('workflows use actions by commit, and the release cannot run for a pull request', () => {
  const dir = path.join(ROOT, '.github/workflows')
  for (const f of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8')
    for (const [, used] of text.matchAll(/uses: *(\S+)/g)) assert.match(used, /^[\w./-]+@[0-9a-f]{40}$/, `${f}: ${used}`)
    assert.doesNotMatch(text, /pull_request_target|workflow_run|secrets\./, f)
    assert.match(text, /^permissions: \{\}$/m, f)
  }
})

test('.env.example names every setting an operator may need, and none that does nothing', () => {
  const example = names(read('deploy/.env.example'))
  const known = names(read('app/server/config.blood'))
  // The compose files fix these two, and the sizes of the pools are for people who read the source.
  const left = ['BLOODHOG_PORT', 'BLOODHOG_DATA', 'BLOODHOG_INGEST_WORKERS', 'BLOODHOG_QUERY_WORKERS']
  assert.deepEqual([...known].filter(n => !example.has(n)).sort(), left.sort())
  const compose = names(COMPOSE.map(read).join('\n'))
  assert.deepEqual([...example].filter(n => !known.has(n) && !compose.has(n)), [])
})

test('both compose files keep the same limits, one volume at /data and an alias', () => {
  for (const f of COMPOSE) {
    const text = read(f)
    assert.ok(text.includes('BLOODHOG_BYTES_IN_FLIGHT: "${BLOODHOG_BYTES_IN_FLIGHT:-134217728}"'), f)
    for (const line of ['    read_only: true', '    cap_drop:\n      - ALL', '      - no-new-privileges:true', '      - data:/data', '      BLOODHOG_DATA: /data', '    stop_grace_period: 30s', '          - ${BLOODHOG_ALIAS:-bloodhog}']) assert.ok(text.includes(`\n${line}\n`), `${f} lacks ${line}`)
    assert.doesNotMatch(text, /replicas|scale/, f)
  }
})

test('the settings of email reach the server on both, and the image has the certificates that sending needs', () => {
  const own = read(COMPOSE[0])
  assert.match(own, /^ {4}env_file:\n {6}- path: \.env$/m, 'the whole file of settings is handed on')
  for (const name of ['BLOODHOG_NIGHTMAIL_KEY', 'BLOODHOG_MAIL_FROM', 'BLOODHOG_NIGHTMAIL_URL']) {
    assert.ok(read(COMPOSE[1]).includes(`\n      ${name}: \${${name}:-}\n`), name)
    // Written here it would win over the file with an empty value.
    assert.ok(!own.includes(name), name)
    assert.match(read('deploy/.env.example'), new RegExp(`^#${name}=`, 'm'))
  }
  assert.match(read('deploy/.env.example'), /^#BLOODHOG_NIGHTMAIL_KEY=$/m, 'an example of a key would be used by somebody')
  assert.match(read('deploy/Dockerfile').split(/^FROM /m).at(-1), /apt-get install .*\bca-certificates\b/)
})

test('the repository names no owner: images, addresses and hosts are examples', () => {
  const files = ['README.md', 'SECURITY.md', 'docs/self-hosting.md', 'docs/install.md', 'deploy/Dockerfile', 'deploy/.env.example', '.github/workflows/ci.yml', '.github/workflows/site.yml', 'deploy/site.Dockerfile', 'deploy/smoke-site.sh', SITE, ...COMPOSE]
  for (const f of files) {
    const text = read(f)
    assert.doesNotMatch(text, /ghcr\.io\/(?!\$|OWNER)/, f)
    for (const [host] of text.matchAll(/https?:\/\/[\w.-]+/g)) if (!(f === 'README.md' && ['https://bloodhog.com', 'https://buymeacoffee.com'].includes(host))) assert.match(host, /example\.com$|\/\/(github\.com|posthog\.com|nightmail\.dev|127\.0\.0\.1|localhost|bloodhog(-site)?|ghcr\.io)$/, `${f}: ${host}`)
  }
})

test('every link in the README and the docs leads to a file and a heading that exist', () => {
  const plain = text => text.replace(/^```[^]*?^```$/gm, '')
  // As GitHub makes them.
  const headings = f => [...plain(read(f)).matchAll(/^#+ (.*)$/gm)].map(([, t]) => t.replace(/<[^>]*>/g, '').trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-'))
  const guides = fs.readdirSync(path.join(ROOT, 'docs')).filter(f => f.endsWith('.md')).map(f => 'docs/' + f)
  for (const f of ['README.md', 'SECURITY.md', ...guides]) {
    const text = plain(read(f))
    const links = [...text.matchAll(/\]\(([^)\s]+)\)|(?:src|srcset|href)="([^"]+)"/g)].map(m => m[1] ?? m[2]).filter(l => !/^https?:/.test(l))
    for (const link of links) {
      const [file, heading] = link.split('#')
      const to = file ? path.join(path.dirname(f), file) : f
      assert.ok(fs.existsSync(path.join(ROOT, to)), `${f}: ${link}`)
      if (heading) assert.ok(headings(to).includes(heading), `${f}: ${link}`)
    }
  }
})

test('the README shows every picture, light and dark, and they stay small', () => {
  const dir = path.join(ROOT, 'docs/images'), files = fs.readdirSync(dir), text = read('README.md')
  const shown = [...text.matchAll(/docs\/images\/([\w.-]+)/g)].map(m => m[1])
  assert.deepEqual(shown.sort(), files.sort())
  for (const f of files) assert.ok(files.includes(f.replace(/-(light|dark)\./, (_, side) => side === 'light' ? '-dark.' : '-light.')), f)
  assert.ok(files.reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0) < 1_500_000)
})

test('the website runs with the same limits, keeps nothing and takes no setting', () => {
  const text = read(SITE)
  for (const line of ['    read_only: true', '    cap_drop:\n      - ALL', '      - no-new-privileges:true', '    networks:\n      edge:\n        aliases:\n          - bloodhog-site', '    name: coolify\n    external: true']) assert.ok(text.includes(`\n${line}\n`), `${SITE} lacks ${line}`)
  assert.doesNotMatch(text, /volumes|ports:|replicas|scale|environment/)
  // The image that is tested has the memory it gets.
  const [, memory] = text.match(/^ {4}mem_limit: (\w+)$/m)
  assert.ok(read('deploy/smoke-site.sh').includes(`--memory ${memory} `))
  assert.deepEqual(text.match(/\$\{\w+/g), ['${BLOODHOG_SITE_IMAGE'])
})

const lines = f => read(f).split('\n').filter(l => l && !l.startsWith('#'))

test('both images are built alike', () => {
  const [app, site] = ['deploy/Dockerfile', 'deploy/site.Dockerfile'].map(f => lines(f).join('\n'))
  const upTo = (text, end) => text.slice(0, text.indexOf(end))
  assert.ok(upTo(app, '\nCOPY . .').length > 200)
  assert.equal(upTo(site, '\nCOPY package.lock'), upTo(app, '\nCOPY . .'))
  for (const line of ['USER 10001:10001', 'EXPOSE 8080', 'STOPSIGNAL SIGTERM', 'CMD ["serve"]']) for (const text of [app, site]) assert.ok(text.includes(`\n${line}`), line)
  // Every member of the workspace must be there, or Blood does not open it.
  for (const [, m] of read('workspace.blood').match(/members: \[(.*)\]/)[1].matchAll(/"([\w-]+)/g)) assert.ok(site.includes(`\nCOPY ${m} ${m}\n`), m)
})

test('the image of bloodhog does not see the website, and that of the website not its sources', () => {
  const [app, site] = ['.dockerignore', 'deploy/site.Dockerfile.dockerignore'].map(lines)
  assert.ok(app.includes('site'))
  assert.ok(!site.includes('site') && site.includes('site/make') && site.includes('site/.*'))
  const rest = list => list.filter(l => !/^site|DS_Store$/.test(l))
  assert.deepEqual(rest(site), rest(app))
})

test('the website is released from the original repository only, and when something of it changed', () => {
  const text = read('.github/workflows/site.yml')
  assert.match(text, /^ {4}if: .*event_name == 'push' && github\.ref == 'refs\/heads\/main' && !github\.event\.repository\.fork$/m)
  assert.match(text, /:site-sha-\$GITHUB_SHA$/m)
  const paths = text.slice(text.indexOf('paths: &paths'), text.indexOf('  pull_request:')).match(/^ {6}- (.*)$/gm).map(l => l.trim().slice(2))
  for (const f of paths) assert.ok(fs.existsSync(path.join(ROOT, f.replace('/**', ''))), `${f} does not exist`)
  for (const f of fs.readdirSync(path.join(ROOT, 'deploy')).filter(f => f.includes('site'))) assert.ok(paths.includes(`deploy/${f}`), `a change of deploy/${f} would not be released`)
  // What the image is built from, apart from the sources of bloodhog.
  for (const [, from] of read('deploy/site.Dockerfile').matchAll(/^COPY ([\w./-]+) /gm)) if (!['app', 'bench', 'examples', 'pkg', 'site'].includes(from)) assert.ok(paths.includes(from), `a change of ${from} would not be released`)
  assert.match(text.slice(text.indexOf('\n  check:'), text.indexOf('\n  image:')), /^ {6}- run: node deploy\/site-claims\.mjs$/m)
})

test('the website is not released while it tells of something that bloodhog does not have', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodhog-claims-'))
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
  const run = () => { const r = spawnSync(process.execPath, [path.join(ROOT, 'deploy/site-claims.mjs'), dir], { encoding: 'utf8' }); return [r.status, r.stderr.trim().split('\n').length, r.stderr] }
  try {
    put('site/index.html', read('site/index.html'))
    assert.deepEqual(run().slice(0, 2), [1, 9])
    put('app/ui/issues.blood', 'pub fn issue_detail_page() {}\npriv fn replay_part() {}')
    put('pkg/ops/maps.blood', 'pub fn Desk.sourcemaps_write() {}')
    put('app/server/flags.blood', 'priv fn watch_flags() {}')
    put('pkg/core/flags.blood', 'pub fn FlagInfo.decide() {}')
    put('pkg/flagclient/watch.blood', 'pub fn Client.watch_many() {}')
    put('pkg/geo/geo.blood', '/// Countries.\nnamespace geo\n')
    put('pkg/charts/many_tests.blood', 'pub const PICKED: u64 = 8\n')
    put('app/ui/compare.blood', 'priv const GROWTH: str = "growth"\n')
    const [code, , said] = run()
    assert.equal(code, 1)
    assert.match(said, /^the website says "Pick up to eight", but pkg\/charts has no .*\n$/)
    put('pkg/charts/many.blood', 'pub const PICKED: u64 = 8\n')
    assert.deepEqual(run(), [0, 1, ''])
    fs.rmSync(path.join(dir, 'pkg'), { recursive: true })
    put('site/index.html', '<p>Nothing special')
    assert.deepEqual(run(), [0, 1, ''])
  } finally { fs.rmSync(dir, { recursive: true }) }
})
