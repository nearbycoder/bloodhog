// The running website over HTTP, from outside: every file of site/, and what nobody should get.
//   BLOODHOG_SITE_BIN=PATH node --test tests/site/*.test.mjs   starts the program on this checkout's site/
//   SITE_URL=http://127.0.0.1:8080 node --test ...             asks one that runs, such as a container
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

const DIR = path.resolve(import.meta.dirname, '../../site')
const BIN = process.env.BLOODHOG_SITE_BIN
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml', txt: 'text/plain; charset=utf-8', xml: 'application/xml; charset=utf-8', png: 'image/png', woff2: 'font/woff2' }
const SAFETY = {
  'content-security-policy': "default-src 'none'; script-src 'self' https://app.bloodhog.com; connect-src https://app.bloodhog.com; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
}

const files = fs.readdirSync(DIR, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
  .map(f => path.relative(DIR, path.join(f.parentPath, f.name))).filter(f => !/(^|\/)\.|^make\//.test(f) && f !== '404.html').sort()

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)) }) })

/** Starts the program and waits until it listens. */
async function start(dir = DIR) {
  const port = await freePort()
  const child = spawn(BIN, ['serve'], { env: { PATH: process.env.PATH, BLOODHOG_SITE_DIR: dir, BLOODHOG_SITE_PORT: String(port) } })
  const ended = new Promise(r => child.on('exit', (code, signal) => r(code ?? signal)))
  let said = ''
  await Promise.race([
    new Promise(r => child.stderr.on('data', d => { said += d; if (/serving \d+ files/.test(said)) r() })),
    ended.then(code => { throw new Error(`it ended with ${code}: ${said}`) }),
  ])
  return { port, child, ended, url: `http://127.0.0.1:${port}` }
}

const main = process.env.SITE_URL ? { url: process.env.SITE_URL.replace(/\/$/, '') } : await start()
after(() => main.child?.kill('SIGKILL'))
const { hostname, port } = new URL(main.url)

/** Sends bytes as they are, and gives everything that comes back until the server closes or falls silent. */
function raw(text, wait = 1500) {
  return new Promise((resolve, reject) => {
    const c = net.connect(Number(port), hostname, () => c.write(text))
    const parts = []
    c.setTimeout(wait, () => c.destroy())
    c.on('data', d => parts.push(d)).on('error', reject).on('close', () => {
      const all = Buffer.concat(parts), cut = all.indexOf('\r\n\r\n')
      const [first, ...lines] = all.subarray(0, Math.max(cut, 0)).toString('latin1').split('\r\n')
      resolve({ all: all.toString('latin1'), status: Number(first.split(' ')[1]), headers: Object.fromEntries(lines.map(l => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()])), body: all.subarray(cut + 4) })
    })
  })
}
const get = (target, headers = '', method = 'GET') => raw(`${method} ${target} HTTP/1.1\r\nHost: bloodhog.example\r\nConnection: close\r\n${headers}\r\n`)
const safe = (r, what) => { for (const [k, v] of Object.entries(SAFETY)) assert.equal(r.headers[k], v, `${what}: ${k}`) }

test('every file of the website comes with its type, its headers and a tag, packed when that is smaller', async () => {
  assert.ok(files.length > 15 && files.includes('index.html') && files.includes('js/main.js'), files.join(' '))
  for (const f of files) {
    const at = f === 'index.html' ? '/' : `/${f}`, want = fs.readFileSync(path.join(DIR, f)), ending = f.split('.').pop()
    const r = await get(at)
    assert.equal(r.status, 200, f)
    assert.equal(r.headers['content-type'], TYPES[ending], f)
    assert.equal(r.headers['content-length'], String(want.length), f)
    assert.equal(r.headers['content-encoding'], undefined, f)
    assert.ok(r.body.equals(want), `${f} is not what the folder has`)
    assert.equal(r.headers['cache-control'], ending === 'woff2' ? 'public, max-age=31536000, immutable' : 'public, no-cache', f)
    assert.match(r.headers.etag, /^"[0-9a-f]{32}"$/, f)
    safe(r, f)

    const z = await get(at, 'Accept-Encoding: gzip, deflate, br, zstd\r\n')
    const packed = !['png', 'woff2'].includes(ending) && zlib.gzipSync(want, { level: 9 }).length < want.length - 20
    if (packed) assert.equal(z.headers['content-encoding'], 'gzip', f)
    const gz = z.headers['content-encoding'] === 'gzip'
    assert.ok((gz ? zlib.gunzipSync(z.body) : z.body).equals(want), f)
    assert.ok(z.body.length <= want.length, f)
    assert.equal(z.headers.vary, gz ? 'Accept-Encoding' : undefined, f)
    assert.equal(r.headers.vary, z.headers.vary, f)
    assert.equal(z.headers.etag === r.headers.etag, !gz, `${f}: two forms need two tags`)
    safe(z, f)

    const head = await get(at, 'Accept-Encoding: gzip\r\n', 'HEAD')
    assert.deepEqual([head.status, head.headers['content-length'], head.headers.etag, head.body.length], [200, String(z.body.length), z.headers.etag, 0], f)
    for (const [tag, enc] of [[r.headers.etag, ''], [z.headers.etag, 'Accept-Encoding: gzip\r\n']]) {
      const same = await get(at, `${enc}If-None-Match: ${tag}\r\n`)
      assert.deepEqual([same.status, same.body.length, same.headers.etag, same.headers['cache-control']], [304, 0, tag, r.headers['cache-control']], f)
      safe(same, f)
    }
    assert.equal((await get(at, 'If-None-Match: "old"\r\n')).status, 200, f)
  }
})

test('every file the pages and the style sheet name is there', async () => {
  const names = new Set()
  for (const f of ['index.html', '404.html']) for (const [, to] of fs.readFileSync(path.join(DIR, f), 'utf8').matchAll(/(?:href|src)="([^"#]+)"/g)) if (!/^https?:/.test(to)) names.add(new URL(to, 'http://x/').pathname)
  for (const f of files.filter(f => /\.(css|js)$/.test(f))) for (const [, to] of fs.readFileSync(path.join(DIR, f), 'utf8').matchAll(/(?:url\(['"]?|from ['"]|import\(['"])(\.[^'")]+)/g)) names.add(new URL(to, `http://x/${f}`).pathname)
  assert.ok(names.size > 8, [...names].join(' '))
  for (const n of names) assert.equal((await get(n)).status, 200, n)
})

test('redirects, health and unknown paths', async () => {
  const login = await get('/login?next=//evil.example')
  assert.deepEqual([login.status, login.headers.location], [307, 'https://app.bloodhog.com/login'])
  safe(login, 'login')
  const index = await get('/index.html')
  assert.deepEqual([index.status, index.headers.location], [308, '/'])
  const campaign = await get('/index.html?utm_source=x&y=%0d%0aX-Evil:1')
  assert.deepEqual([campaign.status, campaign.headers.location], [308, '/?utm_source=x&y=%0d%0aX-Evil:1'])
  assert.doesNotMatch((await get('/index.html?a\rX-Evil:1\xff\xfe')).all, /^x-evil/im)
  const health = await get('/healthz')
  assert.deepEqual([health.status, health.body.toString(), health.headers['cache-control']], [200, 'ok', 'no-store'])
  for (const p of ['/nope', '/404.html', '/login/', '/make/', '/make/page.html', '/make/build.mjs', '/make/data.json', '/.vercel/project.json', '/vercel.json', '/js', '/js/', '/.git/config', '/bloodhog-site']) {
    const r = await get(p)
    assert.equal(r.status, 404, p)
    assert.ok(r.body.equals(fs.readFileSync(path.join(DIR, '404.html'))), p)
    assert.deepEqual([r.headers['content-type'], r.headers.etag], [TYPES.html, undefined], p)
    safe(r, p)
  }
})

test('no way of writing a path leads out of the folder or to a second address', async () => {
  const lost = fs.readFileSync(path.join(DIR, '404.html'))
  for (const p of ['/../', '/..', '/../../../../etc/passwd', '/css/../../../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', '/%2E%2E/', '/.%2e/etc/passwd', '/%252e%252e/etc/passwd', '/%c0%ae%c0%ae/etc/passwd', '//', '///', '//etc/passwd', '//css/site.css', '/css//site.css', '/./index.html', '/css/./site.css', '/js/../css/site.css', '/%00', '/css/site.css%00', '/css/site.css%00.html', '/%63ss/site.css', '/css/site.css.', '/css/site.css;x', '/CSS/SITE.CSS', '/index.html/', '/~root', '/C:/', '/css/site.css%20', '/%0d%0aX-Evil:1']) {
    const r = await get(p)
    assert.equal(r.status, 404, p)
    assert.ok(r.body.equals(lost), p)
    assert.doesNotMatch(r.all, /root:|x-evil/i, p)
  }
  // No addresses at all: the HTTP library ends these with a short refusal.
  for (const p of ['/..%2f..%2fetc/passwd', '/css%2Fsite.css', '/%', '/%zz', '/..\\..\\x', '/\0', '/css/site.css\0', '/\x7f', '/\xff\xfe', 'css/site.css', '../x', '*', '', '/a b']) {
    const r = await get(p)
    assert.ok([400, 404].includes(r.status), `${JSON.stringify(p)} gave ${r.status}`)
    assert.doesNotMatch(r.all, /root:/, p)
  }
  assert.equal((await get(`/${'a'.repeat(8_000)}`)).status, 404)
  assert.equal((await get(`/${'../'.repeat(4_000)}etc/passwd`)).status, 404)
  assert.equal((await get(`/${'a'.repeat(200_000)}`)).status, 414)
  // A whole address names the same file, and its host does not matter.
  assert.equal((await get('http://evil.example/css/site.css')).status, 200)
})

test('odd headers and methods', async () => {
  const page = fs.readFileSync(path.join(DIR, 'index.html'))
  for (const h of ['Range: bytes=0-10', 'Range: bytes=-1', 'Range: bytes=9-1,0-0,5-', 'Range: x', 'If-Range: "x"\r\nRange: bytes=0-1', 'If-Modified-Since: Fri, 01 Jan 2100 00:00:00 GMT', 'If-None-Match: ,,"', 'If-None-Match: x', 'Accept-Encoding: ;;,gzip;q=0,', 'Accept-Encoding: br', 'X-Forwarded-Host: evil.example\r\nX-Forwarded-Proto: http\r\nForwarded: host=evil.example', `X-Long: ${'a'.repeat(9_000)}`]) {
    const r = await get('/', `${h}\r\n`)
    assert.equal(r.status, 200, h)
    assert.ok(r.body.equals(page), h)
    assert.doesNotMatch(r.all.slice(0, 2_000), /evil/, h)
  }
  assert.equal((await get('/index.html', 'X-Forwarded-Host: evil.example\r\nX-Forwarded-Prefix: /evil\r\n')).headers.location, '/')
  assert.equal((await get('/', `X-Long: ${'a'.repeat(100_000)}\r\n`)).status, 431)
  for (const m of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const r = await get('/', 'Content-Length: 0\r\n', m)
    assert.deepEqual([r.status, r.headers.allow], [405, 'GET, HEAD'], m)
    safe(r, m)
  }
  // The refusal comes before the body does.
  assert.equal((await get('/', 'Content-Length: 99999999999\r\nExpect: 100-continue\r\n', 'POST')).status, 405)
  assert.equal((await get('/', 'Transfer-Encoding: chunked\r\n', 'POST')).status, 405)
  assert.equal((await get('/', 'Content-Length: 99999999999\r\n')).status, 413)
  for (const bad of ['Content-Length: 1\r\nContent-Length: 2', 'Content-Length: 1\r\nTransfer-Encoding: chunked', 'Content-Length: -1', ' folded: x', 'no colon']) {
    const r = await get('/', `${bad}\r\n`)
    assert.ok([400, 413].includes(r.status), `${bad} gave ${r.status}`)
  }
  assert.notEqual((await raw('\x16\x03\x01\x02\x00\x01\x00\x01\xfc\x03\x03\r\n\r\n')).status, 200)
})

test('one connection takes many requests', async () => {
  const one = 'GET /robots.txt HTTP/1.1\r\nHost: x\r\n\r\n'
  const r = await raw(one + one + 'GET /nope HTTP/1.1\r\nHost: x\r\n\r\n' + one.replace('\r\n\r\n', '\r\nConnection: close\r\n\r\n'))
  assert.deepEqual(r.all.match(/HTTP\/1\.1 \d+/g), ['HTTP/1.1 200', 'HTTP/1.1 200', 'HTTP/1.1 404', 'HTTP/1.1 200'])
})

const own = { skip: BIN ? false : 'needs BLOODHOG_SITE_BIN' }

test('files that change after the start do not matter', own, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloodhog-site-'))
  for (const f of ['index.html', '404.html']) fs.writeFileSync(path.join(dir, f), f)
  fs.writeFileSync(path.join(dir, '.env'), 'secret')
  fs.symlinkSync('/etc/hosts', path.join(dir, 'link.txt'))
  const s = await start(dir)
  try {
    fs.rmSync(dir, { recursive: true })
    assert.equal(await (await fetch(s.url)).text(), 'index.html')
    for (const p of ['/.env', '/link.txt']) assert.equal((await fetch(s.url + p)).status, 404, p)
  } finally { s.child.kill('SIGKILL') }
})

test('SIGTERM ends it with 0 after the answers are out, and the health check notices', own, async () => {
  const s = await start()
  const health = () => spawnSync(BIN, ['healthcheck'], { env: { BLOODHOG_SITE_PORT: String(s.port) }, encoding: 'utf8' }).status
  assert.equal(health(), 0)
  // It asks for a lot and reads it only after the signal.
  const c = net.connect(s.port, '127.0.0.1')
  await new Promise(r => c.once('connect', r))
  c.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n')
  await new Promise(r => c.once('readable', r))
  s.child.kill('SIGTERM')
  let size = 0
  c.on('data', d => { size += d.length })
  await new Promise(r => c.once('close', r))
  assert.ok(size > fs.statSync(path.join(DIR, 'index.html')).size)
  assert.equal(await s.ended, 0)
  assert.equal(health(), 1)
})

test('clients that ask for everything and read nothing do not take more memory than the container has', own, async () => {
  const [, limit] = fs.readFileSync(path.join(DIR, '../deploy/docker-compose.site.yml'), 'utf8').match(/^ {4}mem_limit: (\d+)m$/m)
  const all = ['/', '/css/site.css', '/js/main.js', '/assets/og.png'].map(p => `GET ${p} HTTP/1.1\r\nHost: x\r\n\r\n`).join('').repeat(100)
  const s = await start()
  try {
    let most = 0
    for (let round = 0; round < 12; round++) {
      const clients = Array.from({ length: 500 }, () => net.connect(s.port, '127.0.0.1', function () { this.write(all) }).on('error', () => {}).pause())
      await new Promise(r => setTimeout(r, 400))
      most = Math.max(most, Number(spawnSync('ps', ['-o', 'rss=', '-p', String(s.child.pid)], { encoding: 'utf8' }).stdout) / 1024)
      for (const c of clients) c.destroy()
      // Without this pause the next clients take the memory of the last, and it grows less.
      await new Promise(r => setTimeout(r, 60))
    }
    assert.ok(most > 20 && most < Number(limit), `it took ${Math.round(most)} MB, and the container has ${limit}`)
    assert.equal((await fetch(`${s.url}/healthz`)).status, 200)
  } finally { s.child.kill('SIGKILL') }
})

test('a folder or a port that cannot be used ends the start with a reason', own, () => {
  const run = env => { const r = spawnSync(BIN, ['serve'], { env, encoding: 'utf8', timeout: 5_000 }); return [r.status, r.stderr] }
  for (const [env, why] of [[{ BLOODHOG_SITE_DIR: '/nowhere' }, /BLOODHOG_SITE_DIR/], [{ BLOODHOG_SITE_DIR: DIR, BLOODHOG_SITE_PORT: '99999' }, /BLOODHOG_SITE_PORT cannot be '99999'/], [{ BLOODHOG_SITE_DIR: DIR, BLOODHOG_SITE_PORT: 'x' }, /BLOODHOG_SITE_PORT/]]) {
    const [code, said] = run(env)
    assert.equal(code, 1, said)
    assert.match(said, why)
  }
})
