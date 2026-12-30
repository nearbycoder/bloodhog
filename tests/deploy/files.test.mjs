// The files that say how bloodhog is built and run must agree with each other and with the program.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8')
const names = text => new Set(text.match(/BLOODHOG_[A-Z_]+/g))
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
  const files = ['README.md', 'SECURITY.md', 'docs/self-hosting.md', 'docs/install.md', 'deploy/Dockerfile', 'deploy/.env.example', '.github/workflows/ci.yml', ...COMPOSE]
  for (const f of files) {
    const text = read(f)
    assert.doesNotMatch(text, /ghcr\.io\/(?!\$|OWNER)/, f)
    for (const [host] of text.matchAll(/https?:\/\/[\w.-]+/g)) assert.match(host, /example\.com$|\/\/(github\.com|posthog\.com|127\.0\.0\.1|localhost|bloodhog|ghcr\.io)$/, `${f}: ${host}`)
  }
})
