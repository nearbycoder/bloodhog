// The files that say how bloodhog is built and run must agree with each other and with the program.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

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
    for (const line of ['    read_only: true', '    cap_drop:\n      - ALL', '      - no-new-privileges:true', '      - data:/data', '      BLOODHOG_DATA: /data', '    stop_grace_period: 30s', '          - ${BLOODHOG_ALIAS:-bloodhog}']) assert.ok(text.includes(`\n${line}\n`), `${f} lacks ${line}`)
    assert.doesNotMatch(text, /replicas|scale/, f)
  }
})

test('the repository names no owner: images, addresses and hosts are examples', () => {
  const files = ['README.md', 'SECURITY.md', 'docs/self-hosting.md', 'docs/install.md', 'deploy/Dockerfile', 'deploy/.env.example', '.github/workflows/ci.yml', '.github/workflows/site.yml', 'deploy/site.Dockerfile', 'deploy/smoke-site.sh', SITE, ...COMPOSE]
  for (const f of files) {
    const text = read(f)
    assert.doesNotMatch(text, /ghcr\.io\/(?!\$|OWNER)/, f)
    for (const [host] of text.matchAll(/https?:\/\/[\w.-]+/g)) assert.match(host, /example\.com$|\/\/(github\.com|posthog\.com|127\.0\.0\.1|localhost|bloodhog(-site)?|ghcr\.io)$/, `${f}: ${host}`)
  }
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
})
