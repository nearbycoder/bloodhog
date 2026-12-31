// A real browser and a small web of made-up hosts. The browser reaches everything through a proxy here,
// so any host name works in any browser, and the proxy can look at, delay, lose or refuse what goes to
// the server under test at http://stats.example.
import http from 'node:http'
import { chromium, firefox, webkit } from 'playwright-core'
import { wait } from './server.mjs'

const STATS = 'stats.example'
export const ORIGIN = `http://${STATS}`

/** BROWSER is chrome (the installed one, the default), chromium, firefox or webkit. */
export const BROWSER = process.env.BROWSER ?? 'chrome'

function start(server) {
  const proxy = { server }
  if (BROWSER === 'firefox' || BROWSER === 'webkit') return { firefox, webkit }[BROWSER].launch({ proxy })
  // Playwright turns the cache of whole pages off, which is one of the things to test. A headless
  // browser says so, and would count as a bot.
  const args = ['--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36']
  return chromium.launch({ channel: BROWSER, proxy, args, ignoreDefaultArgs: ['--disable-back-forward-cache'] })
}

export class Web {
  pages = new Map()
  /** Requests that reached the server's address: { path, query, headers, events, status }. */
  calls = []
  /** What happens to requests for the server: 'pass', 'down', 'hang', 'deaf' (stored, but the answer is lost) or a status. */
  mode = 'pass'
  /** The path `mode` is for. Empty for the script too. */
  only = ''
  retryAfter = 0
  delay = 0
  /** What the proxy says about the visitor. Null when it says nothing, like one that is not set up. */
  address = '203.0.113.7'

  constructor(server) {
    this.server = server
    this.proxy = http.createServer((req, res) => this.answer(req, res).catch(() => res.destroy()))
  }

  static async open(server) {
    const w = new Web(server)
    await new Promise(r => w.proxy.listen(0, '127.0.0.1', r))
    try {
      w.browser = await start(`http://127.0.0.1:${w.proxy.address().port}`)
    } catch (e) {
      await w.close()
      throw e
    }
    return w
  }

  async close() {
    await this.browser?.close()
    this.proxy.closeAllConnections()
    this.proxy.close()
  }

  /** `at` is host and path. A page is HTML, or { headers, body }. */
  put(at, page) { this.pages.set(at, typeof page === 'string' ? { body: page } : page) }

  async answer(req, res) {
    const url = new URL(req.url, `http://${req.headers.host}`)
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks)
    if (url.hostname !== STATS) {
      const page = this.pages.get(url.hostname + url.pathname)
      // Without no-store the browser may keep the page for going back.
      res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', ...page?.headers })
      return res.end(page?.body ?? 'nothing here')
    }
    const call = { path: url.pathname, query: url.search, headers: req.headers, raw: body.toString(), events: [], at: Date.now(), status: 0 }
    // Only the counter sends plain JSON batches here. SDKs can compress their own requests,
    // and dashboard forms send URL-encoded bodies. Forward all of those unchanged.
    if (url.pathname === '/i' && body.length) call.events = JSON.parse(call.raw).batch
    this.calls.push(call)
    const mode = this.only && this.only !== url.pathname ? 'pass' : this.mode
    if (mode === 'down') return req.socket.destroy()
    if (mode === 'hang') return
    if (typeof mode === 'number') {
      call.status = mode
      if (this.retryAfter) {
        res.setHeader('Retry-After', String(this.retryAfter))
        res.setHeader('Access-Control-Expose-Headers', 'Retry-After')
      }
      return res.writeHead(mode, { 'access-control-allow-origin': '*' }).end()
    }
    const deaf = mode === 'deaf'
    if (this.delay) await wait(this.delay)
    const headers = { ...req.headers, host: STATS, 'x-forwarded-for': this.address }
    if (!this.address) delete headers['x-forwarded-for']
    delete headers['proxy-connection']
    call.open = true
    await new Promise((done, failed) => {
      const up = http.request(this.server.url + url.pathname + url.search, { method: req.method, headers }, back => {
        call.status = back.statusCode
        // It is stored now. The page may be gone and never take the answer.
        call.open = false
        if (deaf) {
          back.resume().on('end', () => { req.socket.destroy(); done() })
          return
        }
        res.writeHead(back.statusCode, back.headers)
        // A browser closing a live subscription must close the proxy’s upstream stream too.
        if (url.pathname === '/flags/live/') res.once('close', () => back.destroy())
        back.pipe(res).on('close', done)
      })
      up.on('error', failed)
      up.end(body)
    }).finally(() => { call.open = false })
  }

  /** A browser profile of its own. Everything that goes wrong in its pages lands in `trouble`. */
  async person(options = {}) {
    const context = await this.browser.newContext(options)
    context.trouble = []
    context.on('weberror', e => context.trouble.push(String(e.error())))
    return context
  }

  /** All events sent so far, each as often as it was sent. */
  get sent() { return this.calls.filter(c => c.path === '/i').flatMap(c => c.events) }

  /** Each once: an event whose answer nobody saw is sent again with its id. */
  get events() { return [...new Map(this.sent.map(e => [e.uuid, e])).values()] }

  /** Whether the server still has to answer something. */
  get busy() { return this.calls.some(c => c.open) }

  /** Waits until `fits(events)` and the server has answered, and gives the events. */
  async until(fits, what = 'the events', ms = 5000) {
    for (const end = Date.now() + ms; Date.now() < end; await wait(20)) if (!this.busy && fits(this.events)) return this.events
    throw new Error(`${what} did not come. Sent: ${JSON.stringify(this.events.map(e => [e.event, e.properties.$current_url]))}`)
  }

  forget() { this.calls = [] }

  /** Waits for what closed pages still send, so it does not turn up in the next test. */
  async fresh() {
    this.mode = 'pass'
    this.only = ''
    this.retryAfter = 0
    this.delay = 0
    this.address = '203.0.113.7'
    const end = Date.now() + 10_000
    for (let seen = -1; seen !== this.calls.length || this.busy; await wait(150)) {
      if (Date.now() > end) throw new Error('pages go on sending')
      seen = this.calls.length
    }
    this.forget()
  }
}

/** What the install page and the guide give. `attributes` are options of the counter. */
export const tag = (key, attributes = '') => `<script referrerpolicy="no-referrer" ${attributes}>(async u=>{try{await fetch(u,{referrerPolicy:"no-referrer"});await import(u)}catch{}})("${ORIGIN}/t.js?k=${key}")</script>`

/** The one for pages whose policy forbids inline scripts. */
export const fileTag = (key, attributes = '') => `<script async crossorigin="anonymous" referrerpolicy="no-referrer" src="${ORIGIN}/t.js?k=${key}" ${attributes}></script>`

/** Waits until the counter runs in the page. */
export const ready = page => page.waitForFunction(() => window.bloodhog && window.bloodhog.capture)
