// Records what published PostHog SDKs really send, for pkg/wire's tests.
//
//   mkdir node-6.14.0 && cd node-6.14.0 && npm init -y && npm i --ignore-scripts posthog-node@6.14.0   (one folder per version)
//   mkdir web && cd web && npm init -y && npm i --ignore-scripts posthog-js@1.467.17
//   CHROME=/path/to/chrome node scripts/record-sdk-bodies.mjs FOLDER > pkg/wire/sdk_bodies_tests.blood
//
// FOLDER holds those folders. Everything talks to a mock on 127.0.0.1; no request leaves the machine.
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const root = path.resolve(process.argv[2] ?? '.')
const seen = []
let label = ''
let finished = () => {}

const config = {
  supportedCompression: ['gzip-js', 'base64'], hasFeatureFlags: true, analytics: { endpoint: '/i/v0/e/' },
  autocapture_opt_out: false, elementsChainAsString: true, capturePerformance: false, sessionRecording: false, surveys: false,
  heatmaps: false, defaultIdentifiedOnly: true, captureDeadClicks: false, siteApps: [], toolbarParams: {}, isAuthenticated: false,
  autocaptureExceptions: true,
}
const noFlags = { flags: {}, featureFlags: {}, featureFlagPayloads: {}, errorsWhileComputingFlags: false, requestId: '0190f3a2-0000-7000-8000-000000000001' }

const page = second => `<!doctype html><title>${second ? 'Checkout' : 'Pricing'}</title><button id=buy class="btn big">Buy now</button><div style="height:3000px"></div>
<script src="/array.js"></script><script>
const wait = ms => new Promise(r => setTimeout(r, ms))
posthog.init('pk_shop_prod', { api_host: 'http://events.example.com', defaults: '2026-05-30', opt_out_useragent_filter: true, person_profiles: 'identified_only' });
(async () => {
  await wait(1500)
  if (${!second}) {
    posthog.capture('plan viewed', { plan: 'pro', seats: 3 })
    document.getElementById('buy').click()
    posthog.identify('user_812', { email: 'ada@example.com' }, { first_plan: 'free' })
    posthog.alias('user_812_old')
    posthog.group('company', 'acct_77', { name: 'Acme' })
    posthog.setPersonProperties({ plan: 'pro' }, { source: 'web' })
    setTimeout(() => { throw new Error('boom') }, 10)
    await wait(4000)
    location.href = '/checkout?step=2'
  } else {
    posthog.capture('purchase', { value: 49.99, currency: 'EUR', transaction_id: 'T-1' })
    posthog.reset()
    posthog.capture('after reset')
    await wait(4000)
    fetch('/done')
  }
})()
</script>`

const nodeProgram = `
import { PostHog } from 'posthog-node'
const client = new PostHog('pk_shop_prod', { host: process.env.MOCK, flushAt: 100, flushInterval: 0 })
client.capture({ distinctId: 'user_812', event: 'invoice paid', timestamp: new Date('2026-01-02T03:04:05.678Z'), groups: { company: 'acct_77' },
  properties: { value: 49.99, currency: 'EUR', transaction_id: 'inv_1', $session_id: '01a2c44b-0000-7000-8000-000000000001' } })
client.capture({ distinctId: 'job-1', event: 'cron ran', properties: { $process_person_profile: false, took_ms: 12 } })
client.identify({ distinctId: 'user_812', properties: { $set: { plan: 'pro' }, $set_once: { first_plan: 'free' } } })
client.alias({ distinctId: 'user_812', alias: 'anon-9' })
client.groupIdentify({ groupType: 'company', groupKey: 'acct_77', properties: { name: 'Acme' } })
client.captureException?.(new Error('payment failed'), 'user_812')
await new Promise(r => setTimeout(r, 300))
await client.getAllFlags('user_812', { groups: { company: 'acct_77' }, personProperties: { plan: 'pro' } })
await client.shutdown()
`

const server = http.createServer((req, res) => {
  const parts = []
  req.on('data', b => parts.push(b))
  req.on('end', () => {
    const at = new URL(req.url, 'http://mock').pathname
    const send = (type, body) => { res.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }); res.end(body) }
    if (at === '/pricing' || at === '/checkout') return send('text/html', page(at === '/checkout'))
    if (at === '/array.js') return send('text/javascript', fs.readFileSync(path.join(root, 'web/node_modules/posthog-js/dist/array.js')))
    if (at === '/done') { send('text/plain', 'ok'); return setTimeout(finished, 200) }
    if (at.endsWith('.js') || at === '/favicon.ico') { res.writeHead(404); return res.end() }
    if (at.endsWith('/config')) return send('application/json', JSON.stringify(config))
    if (req.method === 'POST') {
      const h = name => req.headers[name] ?? ''
      seen.push({ sdk: label, path: at, query: req.url.split('?')[1] ?? '', encoding: h('content-encoding'), authorization: h('authorization'),
        sent_at: h('posthog-request-timestamp'), sdk_info: h('posthog-sdk-info'), origin: h('origin'), user_agent: h('user-agent'),
        body: Buffer.concat(parts).toString('base64') })
    }
    send('application/json', at.startsWith('/flags') ? JSON.stringify(noFlags) : '{"status":1,"results":{}}')
  })
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const env = { PATH: process.env.PATH, TZ: 'UTC', LANG: 'en_US.UTF-8', MOCK: `http://127.0.0.1:${port}` }

for (const dir of fs.readdirSync(root).filter(d => d.startsWith('node-')).sort()) {
  label = `posthog-${dir}`
  // Stack frames hold the program's path, so it runs from a folder that names nobody.
  const away = fs.mkdtempSync('/tmp/shop-')
  fs.cpSync(path.join(root, dir, 'node_modules'), path.join(away, 'node_modules'), { recursive: true })
  fs.writeFileSync(path.join(away, 'send.mjs'), nodeProgram)
  await new Promise((done, failed) => spawn(process.execPath, ['send.mjs'], { cwd: away, env, stdio: ['ignore', 2, 2] })
    .on('exit', code => code === 0 ? done() : failed(new Error(`${dir} exited with ${code}`))))
  fs.rmSync(away, { recursive: true })
}

if (process.env.CHROME) {
  label = 'posthog-js-' + JSON.parse(fs.readFileSync(path.join(root, 'web/node_modules/posthog-js/package.json'))).version
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-'))
  const over = new Promise((done, failed) => { finished = done; setTimeout(() => failed(new Error('the page did not finish in 40 s')), 40_000).unref() })
  const chrome = spawn(process.env.CHROME, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', '--disable-background-networking',
    '--disable-features=HttpsUpgrades', '--lang=en-US', `--host-resolver-rules=MAP *:80 127.0.0.1:${port}`,
    '--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    'http://shop.example.com/pricing?utm_source=spring-news&utm_medium=email&gclid=Cj0abc&email=ada%40example.com#plans'], { env: { ...env, HOME: profile }, stdio: 'ignore' })
  try { await over } finally { const gone = new Promise(r => chrome.on('exit', r)); chrome.kill(); await gone; fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }) }
}
server.close()

const text = s => '"' + s.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('$', '$$$$') + '"'
const lines = seen.map(r => '    Recorded { ' + Object.entries(r).map(([k, v]) => `${k}: ${text(v)}`).join(', ') + ' },')
console.log(`/// Request bodies published PostHog SDKs sent to a local mock, byte for byte.
/// Written by scripts/record-sdk-bodies.mjs on ${new Date().toISOString().slice(0, 10)}. Do not edit.
namespace wire

priv struct Recorded {
    sdk: str
    path: str
    query: str
    encoding: str
    authorization: str
    /// \`PostHog-Request-Timestamp\`
    sent_at: str
    /// \`PostHog-Sdk-Info\`
    sdk_info: str
    origin: str
    user_agent: str
    /// Base64 of the bytes on the wire.
    body: str
}

priv const RECORDED: [Recorded; ${seen.length}] = [
${lines.join('\n')}
]`)
