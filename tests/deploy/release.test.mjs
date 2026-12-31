// deploy/release.sh against a repository on this disk: what it writes, and what it refuses.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodhog-release-'))
after(() => fs.rmSync(folder, { recursive: true, force: true }))

const env = {
  PATH: process.env.PATH, HOME: folder, GIT_CONFIG_NOSYSTEM: '1', GITHUB_REPOSITORY: 'someone/bloodhog',
  GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com',
}
const image = n => `ghcr.io/someone/bloodhog@sha256:${String(n).repeat(64)}`

/** A project with an `origin`, made of the real files. */
function project(name) {
  const origin = path.join(folder, `${name}.git`)
  const dir = path.join(folder, name)
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env })
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { env })
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim()
  for (const f of ['deploy', 'docs/self-hosting.md', 'LICENSE', '.github']) fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true })
  git('remote', 'add', 'origin', origin)
  const commit = text => {
    fs.writeFileSync(path.join(dir, 'source.txt'), text)
    git('add', '-A')
    git('commit', '-qm', `${text} [skip ci]`)
    git('push', '-q', 'origin', 'main')
    return git('rev-parse', 'HEAD')
  }
  const release = (img, ...what) => {
    const r = spawnSync('bash', ['deploy/release.sh', img, ...what], { cwd: dir, env, encoding: 'utf8' })
    return { code: r.status, said: r.stdout + r.stderr }
  }
  const tip = (branch = 'production') => execFileSync('git', ['-C', origin, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`], { env, encoding: 'utf8' }).trim()
  const show = what => execFileSync('git', ['-C', origin, 'show', what], { env, encoding: 'utf8' })
  return { dir, origin, git, commit, release, tip, show }
}

test('a release is one commit that names the image by digest and holds no source', () => {
  const p = project('first')
  const source = p.commit('one')
  assert.equal(p.release(image(1)).code, 0)
  const files = execFileSync('git', ['-C', p.origin, 'ls-tree', '-r', '--name-only', 'production'], { env, encoding: 'utf8' }).trim().split('\n')
  assert.deepEqual(files, ['.env.example', 'LICENSE', 'README.md', 'docker-compose.coolify.yml', 'docker-compose.yml', 'docs/self-hosting.md'])
  for (const f of ['docker-compose.yml', 'docker-compose.coolify.yml']) {
    const text = p.show(`production:${f}`)
    assert.deepEqual(text.match(/^ *image: .*$/gm), [`    image: ${image(1)}`])
    assert.doesNotMatch(text, /build:|BLOODHOG_IMAGE|source only/)
    // Everything else is as it was tested.
    const same = fs.readFileSync(path.join(p.dir, 'deploy', f), 'utf8').split('\n').filter(l => !/source only$|^ *image:/.test(l))
    assert.deepEqual(text.split('\n').filter(l => !/^ *image:/.test(l)), same)
  }
  const guide = p.show('production:docs/self-hosting.md')
  for (const [, to] of guide.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    assert.ok(/^https:/.test(to) || files.includes(path.posix.join('docs', to)), `a link of docs/self-hosting.md leads nowhere: ${to}`)
  }
  const base = `https://github.com/${env.GITHUB_REPOSITORY}/blob/${source}/`
  for (const page of ['README.md#email', 'docs/install.md#servers-scripts-and-command-lines', 'docs/DESIGN.md#mixed-errors-and-flag-workload', 'docs/errors.md#production-error-alerts']) {
    assert.ok(guide.includes(`](${base}${page})`), `missing versioned link to ${page}`)
  }
  const message = execFileSync('git', ['-C', p.origin, 'log', '-1', '--format=%B', 'production'], { env, encoding: 'utf8' })
  assert.match(message, new RegExp(`^Source: ${source}$`, 'm'))
  // Coolify does not deploy a commit whose message says so, so nothing of main's message may get in.
  assert.doesNotMatch(message, /skip/)
  assert.equal(p.git('status', '--porcelain'), '', 'the checkout was changed')
})

test('the next release goes on top, the same one again changes nothing', () => {
  const p = project('next')
  p.commit('one')
  p.release(image(1))
  const first = p.tip()
  p.commit('two')
  assert.equal(p.release(image(2)).code, 0)
  const second = p.tip()
  assert.equal(execFileSync('git', ['-C', p.origin, 'rev-parse', 'production^'], { env, encoding: 'utf8' }).trim(), first)
  const again = p.release(image(2))
  assert.equal(again.code, 0, again.said)
  assert.equal(p.tip(), second)
})

test('an old run cannot undo a newer release, but a person can, and the next release still works', () => {
  const p = project('order')
  const one = p.commit('one')
  p.release(image(1))
  const first = p.tip()
  p.commit('two')
  p.release(image(2))
  const second = p.tip()
  p.git('checkout', '-q', one)
  const old = p.release(image(1))
  assert.equal(old.code, 1)
  assert.match(old.said, /newer than/)
  assert.equal(p.tip(), second)

  p.git('push', '-q', '--force', 'origin', `${first}:refs/heads/production`)
  p.git('checkout', '-q', 'main')
  p.commit('three')
  assert.equal(p.release(image(3)).code, 0)
  assert.match(p.show('production:docker-compose.yml'), /sha256:3{64}/)
})

test('an image without a digest is refused, and so is a compose file without the marks', () => {
  const p = project('bad')
  p.commit('one')
  for (const img of ['', 'ghcr.io/someone/bloodhog:latest', 'ghcr.io/someone/bloodhog@sha256:12', `ghcr.io/Someone/bloodhog@sha256:${'1'.repeat(64)}`, `x|e id@sha256:${'1'.repeat(64)}`]) assert.equal(p.release(img).code, 2, img)
  const file = path.join(p.dir, 'deploy/docker-compose.yml')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('# the release puts its image here', ''))
  p.commit('two')
  assert.equal(p.release(image(1)).code, 1)
  assert.throws(() => p.tip(), 'production exists although nothing was released')
})

test('the website is released on a branch of its own, which holds one compose file and no source', () => {
  const p = project('site')
  const source = p.commit('one')
  assert.equal(p.release(image(1)).code, 0)
  const app = p.tip()
  const r = p.release(image(7), 'site')
  assert.equal(r.code, 0, r.said)
  assert.equal(p.tip(), app, 'production moved with the website')
  const files = execFileSync('git', ['-C', p.origin, 'ls-tree', '-r', '--name-only', 'production-site'], { env, encoding: 'utf8' }).trim().split('\n')
  assert.deepEqual(files, ['LICENSE', 'README.md', 'docker-compose.site.yml'])
  const text = p.show('production-site:docker-compose.site.yml')
  assert.deepEqual(text.match(/^ *image: .*$/gm), [`    image: ${image(7)}`])
  assert.doesNotMatch(text, /build:|BLOODHOG_|\$\{/)
  const same = fs.readFileSync(path.join(p.dir, 'deploy/docker-compose.site.yml'), 'utf8').split('\n').filter(l => !/^ *image:/.test(l))
  assert.deepEqual(text.split('\n').filter(l => !/^ *image:/.test(l)), same)
  assert.ok(p.show('production-site:README.md').includes(image(7)))
  assert.match(execFileSync('git', ['-C', p.origin, 'log', '-1', '--format=%B', 'production-site'], { env, encoding: 'utf8' }), new RegExp(`^Source: ${source}$`, 'm'))
})

test('releases of the website keep their own order, and do not touch those of bloodhog', () => {
  const p = project('site-order')
  const one = p.commit('one')
  assert.equal(p.release(image(1), 'site').code, 0)
  const first = p.tip('production-site')
  assert.throws(() => p.tip(), 'the website made the branch production')
  p.commit('two')
  assert.equal(p.release(image(2), 'site').code, 0)
  const second = p.tip('production-site')
  assert.equal(p.release(image(2), 'site').code, 0)
  assert.equal(p.tip('production-site'), second)
  assert.equal(execFileSync('git', ['-C', p.origin, 'rev-parse', 'production-site^'], { env, encoding: 'utf8' }).trim(), first)
  p.git('checkout', '-q', one)
  const old = p.release(image(1), 'site')
  assert.equal(old.code, 1)
  assert.match(old.said, /newer than/)
  assert.equal(p.tip('production-site'), second)
  // An older commit can still be the first release of bloodhog itself.
  assert.equal(p.release(image(3)).code, 0)
  assert.equal(p.release(image(3), 'page').code, 2)
})
